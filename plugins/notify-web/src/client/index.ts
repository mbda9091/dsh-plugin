/**
 * Browser entry for `@mbda9091/notify-web`.
 *
 * The Host publishes notification candidates and durable lifetimes on an
 * authenticated SSE route. Questions additionally require Client receipt of the
 * Remote request. This page consumes that stream, formats copy with the
 * active Client locale, shows or withdraws OS notifications, and focuses its own
 * tab when one is clicked.
 *
 * Multi-tab delivery uses Web Locks to elect one leader. The leader owns the
 * SSE stream and notifications; other tabs wait for the lock. Without Web Locks
 * every tab consumes independently and stable notification tags reduce
 * duplicates. Reading a Session is delegated to the native main-view observer:
 * this page only confirms and closes; it never tracks question-card visibility.
 */
import {
  approvalContent,
  questionContent,
  fallbackTranslate,
  turnEndContent,
  zh,
  en,
} from '@mbda9091/notify-core'
import type { NotificationContent, Translate, TurnEndReason } from '@mbda9091/notify-core'
import type { ApprovalShowUpdate } from '@mbda9091/notify-host'
import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import {
  PROTOCOL_VERSION,
  decodeNotifyWebRequestMeta,
  decodeOptionsPayload,
  decodeSyncPayload,
  decodeUpdatePayload,
  legacyQuestionId,
  notificationIdKind,
  parseCompletionId,
  questionId,
  requestIdBelongsToSession,
} from '../protocol.js'
import type {
  LegacyQuestionShowUpdate,
  PendingUpdate,
  QuestionShowUpdate,
  SyncPayload,
  UpdatePayload,
  WebNotificationUpdate as NotificationUpdate,
} from '../protocol.js'
import { createNotificationState } from './notification-state.js'
import { observeMainViews, watchSessionKnown } from './ui-observer.js'
import type { MainViewObserver, PageReadabilityPorts } from './ui-observer.js'
import { observeQuestions } from './question-requests.js'
import { persistentNotifications } from './persistent-notifications.js'
import type { PersistentNotification } from './persistent-notifications.js'
import type { QuestionObserver, QuestionRemote, ReceivedQuestion } from './question-requests.js'
import type { Context } from '@deepseek-ai/cordis'

/** Client locale namespace owned by this plugin. */
const NS = 'notify-web'
/** Maximum remembered notification ids; older ids may be re-shown after a replay. */
const SEEN_LIMIT = 512
/** Seen ids older than this are dropped from browser storage. */
const SEEN_TTL_MS = 10 * 60_000
/** Retry bounds for the SSE consumer. */
const RETRY_BASE_MS = 500
const RETRY_MAX_MS = 30_000
/** A sustained connection resets backoff; a short 200/EOF response does not. */
const RETRY_STABLE_MS = 30_000
/** 401/403 means the browser auth is not usable yet; poll slowly. */
const AUTH_RETRY_MS = 30_000

/** The browser module-loader entry shape used by the Web shell. */
interface DshClientModuleLoader {
  load(entry: {
    readonly id: string
    factory(require: (name: string) => unknown): DshClientPlugin
  }): void
}

/** The slice of the Client plugin face this module implements. */
interface DshClientPlugin {
  readonly inject: readonly string[]
  apply(ctx: DshClientContext): void
}

/** The Client context surface used here; services are looked up by name. */
interface DshClientContext {
  get(name: string): unknown
  effect?(callback: () => () => void, label?: string): () => void
  inject?(names: string[], callback: (ctx: DshClientContext) => void): unknown
}

/** The Workspace navigation service as consumed here. */
interface UiWorkspaceService {
  openSession(sessionId: string): void
}

/** The Client locale service as consumed here. */
interface LocaleService {
  register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): () => void
  bind(namespace: string): (key: string, params?: Record<string, string>) => string
}

/** A validated resume cursor. */
interface Cursor {
  readonly epoch: string
  readonly seq: number
}

/** One request the Host currently reports as live and answerable. */
interface ValidRequest {
  readonly kind: 'question' | 'approval'
  readonly sessionId: string
}

/** One page-layer notification handle. */
interface ShownNotification {
  readonly sessionId: string
  readonly close: () => void
}

/** A notification the page should try to display. */
interface ShowSpec {
  readonly id: string
  readonly sessionId: string
  readonly tag: string
  readonly content: NotificationContent
  /** Page-fallback restore may re-show a pending item despite a seen id. */
  readonly force?: boolean
  readonly onDelivered?: () => void
}

/**
 * Live client state exposed as `window.__NOTIFY_WEB__` so a page can be
 * triaged from its own console without reading the Host or network panel.
 */
interface NotifyWebDebug {
  /** Current `Notification.permission`, or `'unsupported'`. */
  permission: string
  /** Whether the SSE response body is currently open. */
  connected: boolean
  /** Whether this tab owns the notification Web Lock. */
  leader: boolean
  /** Epoch of the latest `sync` frame. */
  epoch?: string
  /** Delivery sequence of the latest `sync` or `update` frame. */
  seq?: number
  /** Local time of the latest frame. */
  lastEventAt?: number
  /** Last stream/permission problem, cleared on a successful connect. */
  lastError?: string
  /** Navigation is independent of the SSE/notification lifecycle. */
  navigationError?: 'session navigation failed'
  /** Abort the current stream and open a fresh one; available while installed. */
  reconnect?(): void
}

/** Shared debug object; fields mutate in place so console references stay live. */
const debug: NotifyWebDebug = {
  permission: 'unknown',
  connected: false,
  leader: false,
}

/** Publish the debug object on the page's global scope. */
function publishDebug(): void {
  ;(globalThis as typeof globalThis & { __NOTIFY_WEB__?: NotifyWebDebug }).__NOTIFY_WEB__ = debug
}

/**
 * Record one or more diagnostic fields.
 *
 * @param patch - fields to merge into {@link debug}.
 */
function setDebug(patch: Partial<NotifyWebDebug>): void {
  Object.assign(debug, patch)
  publishDebug()
}

/** Widen the global object with the shell markers this module probes. */
declare global {
  interface Window {
    readonly __ModuleLoader__: DshClientModuleLoader
    readonly dshDesktopBoot?: unknown
    readonly __DSH_TRANSPORT__?: { readonly ownsHost?: boolean }
    readonly __NOTIFY_WEB__?: NotifyWebDebug
  }
}

/**
 * Whether this page is the Desktop shell's embedded Web UI. The Desktop host
 * already has its native toast.
 *
 * @returns `true` when the Host half owns notifications.
 */
function isDesktopShell(): boolean {
  const scope = globalThis as typeof globalThis & {
    dshDesktopBoot?: unknown
    __DSH_TRANSPORT__?: { readonly ownsHost?: boolean }
  }
  return scope.dshDesktopBoot !== undefined
    || (scope.__DSH_TRANSPORT__ !== undefined && scope.__DSH_TRANSPORT__.ownsHost === true)
}

/**
 * Read the browser's notification permission.
 *
 * @returns the permission, or `'unsupported'`.
 */
function notificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported'
  try {
    return Notification.permission
  } catch {
    return 'denied'
  }
}

/**
 * Sleep until the delay expires or the signal aborts.
 *
 * @param delay - milliseconds.
 * @param signal - abort signal.
 * @returns a promise resolved on expiry or abort.
 */
function sleep(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(done, delay)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Build a random jittered retry delay.
 *
 * @param base - current backoff.
 * @returns delay with up to 25% jitter.
 */
function jitter(base: number): number {
  return base + Math.floor(Math.random() * base * 0.25)
}

/** Local browser readability: visible document and focused window. */
function pageReadability(): PageReadabilityPorts {
  const available = (): boolean => typeof document !== 'undefined' && typeof window !== 'undefined'
  return {
    isPageReadable: () => available()
      && document.visibilityState === 'visible'
      && typeof document.hasFocus === 'function'
      && document.hasFocus(),
    subscribePageReadability(listener: () => void): () => void {
      if (!available()) return () => {}
      const onFocus = (): void => listener()
      const onBlur = (): void => listener()
      const onVisibility = (): void => listener()
      window.addEventListener('focus', onFocus)
      window.addEventListener('blur', onBlur)
      document.addEventListener('visibilitychange', onVisibility)
      return () => {
        window.removeEventListener('focus', onFocus)
        window.removeEventListener('blur', onBlur)
        document.removeEventListener('visibilitychange', onVisibility)
      }
    },
  }
}

/**
 * Register the SSE consumer, locale copy, permission flow, and notification UI.
 *
 * @param uiWorkspace - Workspace navigation used by notification clicks.
 * @param locale - Client locale registry, when present.
 * @returns disposer for every listener, stream, and notification.
 */
function install(uiWorkspace: UiWorkspaceService, locale: LocaleService | undefined, ctx: DshClientContext, observer: QuestionObserver): () => void {
  const disposers: Array<() => void> = []
  const add = (dispose: (() => void) | undefined): void => {
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  const lifetime = new AbortController()
  add(() => lifetime.abort())
  const t: Translate = locale === undefined || typeof locale.bind !== 'function'
    ? fallbackTranslate('zh')
    : (key, params) => locale.bind(NS)(key, params)
  if (locale !== undefined && typeof locale.register === 'function') {
    add(locale.register(NS, { zh, en }))
  }

  const base = new URL('.', document.baseURI)
  const persistent = persistentNotifications(base)
  const reportNotificationError = (error: unknown): void => {
    setDebug({ lastError: 'notification delivery failed' })
    console.warn('[notify-web] notification delivery failed:', error)
  }
  const endpoint = new URL('api/notify-web/events', base)
  endpoint.searchParams.set('protocol', String(PROTOCOL_VERSION))
  // Older consumers silently discard unknown notification kinds and can hold
  // their lock forever. They must not own this protocol's delivery or cursor.
  const storageKey = `notify-web:v${PROTOCOL_VERSION}:cursor:${base.pathname}`
  const seenKey = `notify-web:v${PROTOCOL_VERSION}:seen:${base.pathname}`
  const lockName = `notify-web:v${PROTOCOL_VERSION}:${base.pathname}`
  /** Durable receipt/click/completion records owned by the shared v4 state. */
  const state = createNotificationState(base.pathname)
  add(() => state.dispose())
  /** Host candidates keyed by their complete canonical id, regardless of family. */
  const candidates = new Map<string, QuestionShowUpdate | LegacyQuestionShowUpdate>()
  /** Requests the Host currently reports as live; replaced by each valid sync. */
  const validRequests = new Map<string, ValidRequest>()
  /** Latest completion candidate source seq learned from the Host stream. */
  const completionCandidates = new Map<string, number>()
  /** Retain seen ids at least as long as the Host replay window. */
  let seenTtlMs = SEEN_TTL_MS
  console.info(`[notify-web] client installed at ${base.pathname} (${endpoint.href})`)

  /**
   * Load the bounded set of notification ids another leader may have shown.
   * Cursor replay already covers the normal path; this only narrows the crash
   * window between `new Notification()` and saving the cursor. Aging happens
   * when the set is saved, after the Host options may have widened the window.
   */
  const loadSeen = (): Map<string, number> => {
    const result = new Map<string, number>()
    try {
      const raw = localStorage.getItem(seenKey)
      if (raw === null) return result
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return result
      for (const entry of parsed) {
        if (typeof entry !== 'object' || entry === null) continue
        const id = (entry as { id?: unknown }).id
        const at = (entry as { at?: unknown }).at
        if (typeof id !== 'string' || typeof at !== 'number') continue
        result.set(id, at)
      }
    } catch {
      // Storage can be unavailable; memory-only dedupe still applies.
    }
    return result
  }

  /** Notifications currently on screen, keyed by Host notification id. */
  const shown = new Map<string, ShownNotification>()
  /** Ids already shown; bounded to avoid replaying very old messages. */
  const seen = loadSeen()
  /** Latest turn-end notification per Session. */
  const turnEndBySession = new Map<string, string>()
  let currentEpoch: string | undefined
  let cursor: Cursor | undefined
  /** Restore pending notifications once per page activation/leader tenure. */
  let restorePending = true
  let disposed = false
  let incompatibleProtocol = false
  let leaderAbort: AbortController | undefined
  let leaderRun: Promise<void> | undefined
  /** The generation whose started show actions are still allowed to finish. */
  let activeGeneration: number | undefined
  let nextGeneration = 0
  /** Last permission value already explained in the console. */
  let explainedPermission: string | undefined
  /** Whether a permission-suppressed notification has been reported. */
  let reportedSuppression = false
  /** Whether an ownerless historical record was already diagnosed. */
  let unknownRecordReported = false

  /**
   * Read the current permission, publish it, and explain a change once.
   *
   * @returns the current permission.
   */
  const explainPermission = (): string => {
    const permission = notificationPermission()
    setDebug({ permission })
    if (permission !== explainedPermission) {
      explainedPermission = permission
      reportedSuppression = false
      if (permission === 'granted') console.info('[notify-web] notification permission granted')
      else if (permission === 'denied') console.warn('[notify-web] notification permission is denied; allow this origin in the browser site settings, then run window.__NOTIFY_WEB__.reconnect()')
      else if (permission === 'default') console.info('[notify-web] notification permission is not decided; the page asks on load and again on the next click')
      else console.info(`[notify-web] notification permission=${permission}`)
    }
    return permission
  }
  explainPermission()

  const saveSeen = (): void => {
    const cutoff = Date.now() - seenTtlMs
    for (const [id, at] of [...seen]) {
      if (at < cutoff) seen.delete(id)
    }
    while (seen.size > SEEN_LIMIT) {
      const first = seen.keys().next()
      if (first.done === true) break
      seen.delete(first.value)
    }
    try {
      localStorage.setItem(seenKey, JSON.stringify([...seen].map(([id, at]) => ({ id, at }))))
    } catch {
      // Storage can be unavailable; memory-only dedupe still applies.
    }
  }

  const remember = (id: string): void => {
    seen.set(id, Date.now())
    saveSeen()
  }

  const warnUnknownRecord = (): void => {
    if (unknownRecordReported) return
    unknownRecordReported = true
    console.warn('[notify-web] keeping request records without a known owner; recovery never guesses a Session')
  }

  const forgetIdle = (id: string): void => {
    for (const [sessionId, value] of turnEndBySession) {
      if (value === id) turnEndBySession.delete(sessionId)
    }
  }

  /**
   * Close one local notification handle and ask the persistent adapter for the
   * physical close. A missing id is a no-op; this is safe from every page.
   *
   * @returns whether the local handle was closed without throwing.
   */
  const closeNotification = (id: string): boolean => {
    const entry = shown.get(id)
    if (entry !== undefined) {
      try {
        entry.close()
      } catch {
        // Keep the handle so a later valid sync can retry the physical close
        // before its record is forgotten.
        return false
      }
    }
    shown.delete(id)
    forgetIdle(id)
    if (persistent !== undefined) void persistent.close(id).catch(reportNotificationError)
    return true
  }

  /** Close this page's handles; used for a protocol/epoch replacement of page notifications. */
  const closeAll = (): void => {
    // A failed close keeps its shown handle and Session mapping for a later
    // valid-sync retry; closeNotification already forgets each success.
    for (const id of [...shown.keys()]) closeNotification(id)
  }

  /**
   * Close one request after its authoritative Host terminal and forget its
   * durable records only after the physical close succeeded. A failed close
   * keeps them for the next reconnect/pageshow/sync recovery.
   */
  const closeRequestAndForget = (id: string): void => {
    if (persistent === undefined) {
      if (closeNotification(id)) state.forgetRequest(id)
      return
    }
    const entry = shown.get(id)
    shown.delete(id)
    forgetIdle(id)
    if (entry !== undefined) {
      try {
        entry.close()
      } catch {
        // The shared notification close below is authoritative.
      }
    }
    void persistent.close(id).then(() => {
      state.forgetRequest(id)
    }, error => {
      reportNotificationError(error)
      console.warn('[notify-web] request record retained until a later close succeeds')
    })
  }

  /**
   * Close completion notifications of one Session at or below a confirmed max.
   * Other Sessions and larger future source seqs stay untouched.
   */
  const closeCompletions = (sessionId: string, sourceSeq: number): void => {
    for (const [id] of [...shown]) {
      const parsed = parseCompletionId(id)
      if (parsed === undefined || parsed.sessionId !== sessionId || parsed.sourceSeq > sourceSeq) continue
      closeNotification(id)
    }
    if (persistent !== undefined) {
      void persistent.closeWhere(item => {
        if (item.sessionId !== undefined && item.sessionId !== sessionId) return false
        const parsed = parseCompletionId(item.id)
        return parsed !== undefined && parsed.sessionId === sessionId && parsed.sourceSeq <= sourceSeq
      }).catch(reportNotificationError)
    }
  }

  /** Largest completion seq among already-present notifications for this page. */
  const nativeCompletionMax = (sessionId: string): Promise<number | undefined> | undefined => {
    if (persistent !== undefined) return persistent.completionMax(sessionId)
    let max: number | undefined
    for (const id of shown.keys()) {
      const parsed = parseCompletionId(id)
      if (parsed === undefined || parsed.sessionId !== sessionId) continue
      if (max === undefined || parsed.sourceSeq > max) max = parsed.sourceSeq
    }
    return Promise.resolve(max)
  }

  const rememberCompletionCandidate = (sessionId: string, sourceSeq: number): void => {
    const current = completionCandidates.get(sessionId)
    if (current === undefined || sourceSeq > current) completionCandidates.set(sessionId, sourceSeq)
  }

  const sessions = ctx.get('sessions') as Partial<ISessions> | undefined
  const mainView: MainViewObserver = sessions?.list !== undefined && typeof sessions.binding === 'function'
    ? observeMainViews({
      sessions: { list: sessions.list, binding: id => sessions.binding?.(id) },
      pageReadability: pageReadability(),
      candidateSourceSeq: sessionId => completionCandidates.get(sessionId),
      confirm: (sessionId, sourceSeq) => state.confirmCompletion(sessionId, sourceSeq),
      closeUpTo: (sessionId, sourceSeq) => { closeCompletions(sessionId, sourceSeq) },
      nativeSourceSeq: sessionId => nativeCompletionMax(sessionId),
    })
    : {
      isMain: () => false,
      observeCandidate: () => false,
      dispose: () => {},
    }
  add(() => mainView.dispose())

  /**
   * One pending navigation intent for clicks already delivered to this page.
   * A newer intent received here cancels the older readiness wait; disposal
   * also cancels it. The Worker still serializes real notification clicks.
   */
  let navigationIntent: {
    readonly generation: number
    readonly id: string
    readonly sessionId: string
    readonly query: boolean
    cancel(): void
  } | undefined
  let navigationGeneration = 0
  add(() => {
    navigationGeneration += 1
    navigationIntent?.cancel()
    navigationIntent = undefined
  })

  /**
   * The one delivery guard: the generation still owns its started work, and
   * the item is neither confirmed nor a request the Host already ended.
   */
  const stillWanted = (id: string): boolean => {
    if (disposed || incompatibleProtocol) return false
    const family = notificationIdKind(id)
    if (family === 'turn-end') {
      const parsed = parseCompletionId(id)
      if (parsed === undefined) return false
      const confirmed = state.readCompletion(parsed.sessionId)
      return confirmed === undefined || parsed.sourceSeq > confirmed
    }
    const request = validRequests.get(id)
    if (request === undefined) return false
    if (state.readDismissedRequest(id) !== undefined) return false
    if (request.kind === 'question' && !state.readReceipt(id)) return false
    return true
  }

  /** Whether the item's request/completion is confirmed or terminally invalid. */
  const isSettled = (id: string): boolean => {
    const family = notificationIdKind(id)
    if (family === 'turn-end') {
      const parsed = parseCompletionId(id)
      if (parsed === undefined) return true
      const confirmed = state.readCompletion(parsed.sessionId)
      return confirmed !== undefined && parsed.sourceSeq <= confirmed
    }
    if (family === 'approval' || family === 'question' || family === 'legacy-question') {
      return state.readDismissedRequest(id) !== undefined || validRequests.get(id) === undefined
    }
    return true
  }

  /**
   * Show one candidate through the persistent adapter or the page fallback.
   *
   * @param spec - canonical item and copy to display.
   */
  const show = (spec: ShowSpec): void => {
    const { id, sessionId, tag, content, force = false } = spec
    const generation = activeGeneration
    if (disposed || generation === undefined) return
    const permission = explainPermission()
    if (permission !== 'granted') {
      if (!reportedSuppression) {
        reportedSuppression = true
        console.info(`[notify-web] notification suppressed: permission=${permission}`)
      }
      return
    }
    if (shown.has(id) || !stillWanted(id)) return
    if (persistent === undefined && !force && seen.has(id)) return
    shown.set(id, { sessionId, close() {} })
    if (persistent !== undefined) {
      void persistent.show(
        id,
        sessionId,
        content.title,
        content.body,
        tag,
        () => generation === activeGeneration && stillWanted(id),
        () => isSettled(id),
      ).then(outcome => {
        if (outcome === 'skipped') {
          shown.delete(id)
          return
        }
        remember(id)
        if (outcome === 'shown' || outcome === 'existing') {
          spec.onDelivered?.()
          return
        }
        // The post-check closed it during the native call.
        shown.delete(id)
      }, error => {
        // A failed API call must not swallow the candidate or claim seen:
        // the existing reconnect/pageshow path retries later.
        shown.delete(id)
        reportNotificationError(error)
      })
      return
    }
    let notification: Notification
    try {
      notification = new Notification(content.title, {
        body: content.body,
        tag,
        requireInteraction: true,
        data: { id, sessionId },
      })
    } catch (error) {
      shown.delete(id)
      console.warn('[notify-web] cannot show the browser notification:', error)
      return
    }
    const close = (): void => notification.close()
    notification.onclick = () => {
      try {
        window.focus()
      } catch {
        // Focus is best effort; the Session switch still happens.
      }
      void consumeClick(id, sessionId)
    }
    notification.onclose = () => {
      if (shown.get(id)?.close === close) shown.delete(id)
    }
    notification.onerror = () => {
      if (shown.get(id)?.close === close) shown.delete(id)
    }
    shown.set(id, { sessionId, close })
    remember(id)
    spec.onDelivered?.()
    if (isSettled(id)) closeNotification(id)
  }

  const showApproval = (update: ApprovalShowUpdate, force = false): void => {
    validRequests.set(update.id, { kind: 'approval', sessionId: update.sessionId })
    const content = approvalContent({ toolName: update.toolName, reason: update.reason }, t)
    show({ id: update.id, sessionId: update.sessionId, tag: `dsh-approval:${update.id}`, content, force })
  }

  /**
   * Show one Host question candidate only when this page is the leader and some
   * page received the matching Remote request. Receipts and candidates may
   * arrive in either order; both paths converge here by the complete id.
   */
  const tryShowQuestion = (id: string, force = false): void => {
    const candidate = candidates.get(id)
    if (candidate === undefined || !debug.leader) return
    const request = validRequests.get(id)
    if (request === undefined || request.kind !== 'question' || request.sessionId !== candidate.sessionId) return
    show({
      id: candidate.id,
      sessionId: candidate.sessionId,
      tag: `dsh-question:${candidate.id}`,
      content: questionContent(candidate.question, t),
      force,
    })
  }

  const observeQuestionCandidate = (update: QuestionShowUpdate | LegacyQuestionShowUpdate, force = false): void => {
    validRequests.set(update.id, { kind: 'question', sessionId: update.sessionId })
    candidates.set(update.id, update)
    tryShowQuestion(update.id, force)
  }

  const onQuestionReceived = (item: ReceivedQuestion): void => {
    // A page-local settle, abort, or hide is not a global decision and must not
    // write a receipt or clear an existing one.
    if (item.settled) return
    // Approval cards already have their own notification channel.
    if (item.request.questions.some(question => question.intent?.kind === 'approval')) return
    const sessionId = sessions?.scopeOf?.(item.owner)
    if (typeof sessionId !== 'string') return
    const callId = item.request.wait?.callId
    let id: string
    if (callId !== undefined) {
      id = questionId(sessionId, callId)
    } else {
      const metadata = decodeNotifyWebRequestMeta(item.request.__notifyWeb)
      // Without a real shared identity there is deliberately no per-page
      // fallback notification. A single page settling is not a global end.
      if (metadata === undefined) return
      id = legacyQuestionId(sessionId, metadata.hostEpoch, metadata.requestId)
    }
    // Record receipt before any SSE round trip; the owner comes from the real
    // Remote scope, and only a Host terminal physically closes the request.
    state.writeReceipt(id, sessionId)
    tryShowQuestion(id)
  }

  const showTurnEnd = (update: NotificationUpdate & { type: 'show'; kind: 'turn-end' }): void => {
    rememberCompletionCandidate(update.sessionId, update.seq)
    // A completion observed while its Session is the main view is read at its
    // own source seq; the durable max then blocks the same/lower candidate.
    if (mainView.observeCandidate(update.sessionId, update.seq)) return
    const confirmed = state.readCompletion(update.sessionId)
    if (confirmed !== undefined && update.seq <= confirmed) {
      closeCompletions(update.sessionId, confirmed)
      return
    }
    const reason: TurnEndReason = update.errorMessage === undefined
      ? { kind: update.reasonKind }
      : { kind: update.reasonKind, error: { message: update.errorMessage } }
    const content = turnEndContent(reason, t, 'stopped')
    if (content === undefined) return
    show({
      id: update.id,
      sessionId: update.sessionId,
      tag: `dsh-turn-end:${update.id}`,
      content,
      onDelivered: () => {
        // Register only after a successful show. An overlapping second show
        // then finds and closes the first; a failed second show leaves it.
        const previous = turnEndBySession.get(update.sessionId)
        if (previous !== undefined && previous !== update.id) closeNotification(previous)
        turnEndBySession.set(update.sessionId, update.id)
      },
    })
  }

  /** Remove only this click's own Worker query, never a newer navigation target. */
  const clearNotificationQuery = (id: string, sessionId: string): void => {
    const target = new URL(window.location.href)
    if (target.searchParams.get('notify-web-id') !== id
      || target.searchParams.get('notify-web-session') !== sessionId) return
    target.searchParams.delete('notify-web-session')
    target.searchParams.delete('notify-web-id')
    window.history.replaceState(window.history.state, '', target.href)
  }

  /**
   * Consume one notification click before the original navigation: completion
   * clicks advance the per-Session max, request clicks dismiss exactly that id.
   * The return value is the actual navigation result, not the confirmation
   * result. A missing ready catalog target keeps the query for refresh
   * recovery and reports false.
   */
  const consumeClick = async (id: string, sessionId: string, query = false): Promise<boolean> => {
    if (disposed) return false
    remember(id)
    const generation = ++navigationGeneration
    const previous = navigationIntent
    previous?.cancel()
    if (previous?.query === true) clearNotificationQuery(previous.id, previous.sessionId)
    let resolveReady!: (known: boolean) => void
    const ready = new Promise<boolean>(resolve => { resolveReady = resolve })
    const catalog = sessions?.list
    const cancelWatcher = catalog === undefined
      ? () => { resolveReady(true) }
      : watchSessionKnown({ list: catalog }, sessionId, result => { resolveReady(result === 'known') })
    if (catalog === undefined) resolveReady(true)
    const intent = {
      generation,
      id,
      sessionId,
      query,
      cancel: (): void => {
        cancelWatcher()
        resolveReady(false)
      },
    }
    navigationIntent = intent
    const release = (): void => {
      cancelWatcher()
      if (navigationIntent?.generation === generation) navigationIntent = undefined
    }
    const family = notificationIdKind(id)
    if (family === 'turn-end') {
      const parsed = parseCompletionId(id)
      if (parsed !== undefined && parsed.sessionId === sessionId) {
        // confirmCompletion updates its local max synchronously, before the
        // short lock, so a cold-page replay cannot show this completion again.
        try {
          const merged = await state.confirmCompletion(sessionId, parsed.sourceSeq)
          closeCompletions(sessionId, merged)
        } catch (error) {
          console.warn('[notify-web] completion click confirmation failed:', error)
        }
      } else {
        console.warn('[notify-web] clicked completion does not match its raw notification data; not confirming it')
      }
    } else if (family === 'approval' || family === 'question' || family === 'legacy-question') {
      const kind = family === 'approval' ? 'approval' : 'question'
      if (requestIdBelongsToSession(id, sessionId, kind)) {
        state.confirmRequest({ id, sessionId, kind })
        closeNotification(id)
      } else {
        console.warn('[notify-web] clicked request does not match its raw notification data; not dismissing it')
      }
    } else {
      console.warn('[notify-web] unrecognized clicked notification id; keeping its records for diagnosis')
    }
    if (disposed || navigationIntent?.generation !== generation) {
      release()
      return false
    }
    let known: boolean
    try {
      known = await ready
    } catch (error) {
      console.warn('[notify-web] clicked session readiness failed:', error)
      release()
      return false
    }
    if (disposed || navigationIntent?.generation !== generation) {
      release()
      return false
    }
    if (!known) {
      setDebug({ navigationError: 'session navigation failed' })
      console.warn('[notify-web] clicked session is not in the ready catalog; keeping the query for refresh recovery')
      release()
      return false
    }
    try {
      uiWorkspace.openSession(sessionId)
    } catch (error) {
      setDebug({ navigationError: 'session navigation failed' })
      console.warn('[notify-web] cannot open the clicked session; notifications remain active', error)
      release()
      return false
    }
    release()
    setDebug({ navigationError: undefined })
    if (query) clearNotificationQuery(id, sessionId)
    return true
  }

  const installNotificationNavigation = (): void => {
    if (persistent !== undefined && !disposed) {
      const source = persistent.script.href
      const onNotificationClick = (event: MessageEvent): void => {
        const worker = event.source as ServiceWorker | null
        if (worker?.scriptURL !== source || event.data?.type !== 'notify-web:open') return
        if (typeof event.data.id !== 'string' || typeof event.data.sessionId !== 'string') return
        void consumeClick(event.data.id, event.data.sessionId).then(opened => {
          if (!opened) return
          // Acknowledge the existing Worker message only after real navigation;
          // a failed navigation must reach the Worker's existing fallback.
          try {
            event.ports[0]?.postMessage('opened')
          } catch {
            // The Worker's existing 1500ms fallback may already own the tab.
          }
        })
      }
      navigator.serviceWorker.addEventListener('message', onNotificationClick)
      add(() => navigator.serviceWorker.removeEventListener('message', onNotificationClick))
    }
    const target = new URL(window.location.href)
    const sessionId = target.searchParams.get('notify-web-session')
    const id = target.searchParams.get('notify-web-id')
    if (sessionId && id) {
      // Keep the query until this click actually navigates. A failed cold
      // navigation therefore stays diagnosable and refresh can retry it.
      void consumeClick(id, sessionId, true)
    }
  }

  add(state.subscribePeer(message => {
    if (message.type === 'question-received') {
      if (debug.leader) tryShowQuestion(message.id)
      return
    }
    if (message.type === 'completion-confirmed') {
      closeCompletions(message.sessionId, message.sourceSeq)
      return
    }
    if (message.type === 'request-dismissed') {
      closeNotification(message.id)
      return
    }
    validRequests.delete(message.id)
    candidates.delete(message.id)
    closeRequestAndForget(message.id)
  }))
  add(observer.subscribe(onQuestionReceived))

  const applyUpdate = (update: NotificationUpdate): void => {
    if (update.type === 'withdraw') {
      // Only the Host's real waterfall end or durable question end reaches here.
      validRequests.delete(update.id)
      candidates.delete(update.id)
      state.publishRequestTerminal({
        id: update.id,
        sessionId: update.sessionId,
        kind: update.kind === 'approval' ? 'approval' : 'question',
      })
      closeRequestAndForget(update.id)
      return
    }
    if (update.kind === 'approval') showApproval(update)
    else if (update.kind === 'question') observeQuestionCandidate(update)
    else showTurnEnd(update)
  }

  /**
   * One notification's recovery decision based on current authoritative facts.
   * Completions close only when covered by the shared max; requests close when
   * the Host no longer lists them or their notification was already clicked.
   */
  const decideNotification = (item: PersistentNotification): { close: boolean } => {
    const family = notificationIdKind(item.id)
    if (family === 'turn-end') {
      const parsed = parseCompletionId(item.id)
      if (parsed === undefined) return { close: false }
      if (item.sessionId !== undefined && item.sessionId !== parsed.sessionId) return { close: false }
      const confirmed = state.readCompletion(parsed.sessionId)
      return { close: confirmed !== undefined && parsed.sourceSeq <= confirmed }
    }
    if (family !== 'approval' && family !== 'question' && family !== 'legacy-question') return { close: false }
    const kind = family === 'approval' ? 'approval' : 'question'
    if (item.sessionId === undefined) return { close: false }
    if (!requestIdBelongsToSession(item.id, item.sessionId, kind)) return { close: false }
    if (validRequests.get(item.id) === undefined) return { close: true }
    // A clicked request stays pending but its notification must not reappear.
    return { close: state.readDismissedRequest(item.id) !== undefined }
  }

  /**
   * Apply the record side of recovery after the inventory pass. Unknown-owner
   * records are retained and diagnosed; a real pending fact or notification
   * data may supply the missing owner.
   */
  const reconcileRecords = (
    present: ReadonlySet<string>,
    failed: ReadonlySet<string>,
    notificationSessions: ReadonlyMap<string, string>,
  ): void => {
    for (const record of state.listRequestRecords()) {
      const request = validRequests.get(record.id)
      if (request !== undefined) {
        if (record.received && record.sessionId === undefined) {
          state.writeReceipt(record.id, request.sessionId)
        }
        continue
      }
      let sessionId = record.sessionId ?? notificationSessions.get(record.id)
      if (record.sessionId === undefined && sessionId !== undefined) {
        if (record.received && requestIdBelongsToSession(record.id, sessionId, record.kind)) {
          state.writeReceipt(record.id, sessionId)
        } else if (!requestIdBelongsToSession(record.id, sessionId, record.kind)) {
          sessionId = undefined
        }
      }
      if (sessionId === undefined) {
        warnUnknownRecord()
        continue
      }
      // A physical close that threw keeps the record for a later recovery.
      if (present.has(record.id) && failed.has(record.id)) continue
      state.forgetRequest(record.id)
    }
  }

  /**
   * Recover after one fully valid sync: update live request facts first, queue
   * the invalid/consumed closes, then let snapshot/replay candidates through.
   */
  const reconcile = (): void => {
    if (persistent === undefined) {
      const present = new Set<string>()
      const failed = new Set<string>()
      const notificationSessions = new Map<string, string>()
      for (const [id, entry] of [...shown]) {
        present.add(id)
        notificationSessions.set(id, entry.sessionId)
        if (!decideNotification({ id, sessionId: entry.sessionId }).close) continue
        if (!closeNotification(id)) failed.add(id)
      }
      reconcileRecords(present, failed, notificationSessions)
      return
    }
    void persistent.reconcile(decideNotification).then(result => {
      const notificationSessions = new Map<string, string>()
      for (const item of result.items) {
        if (item.sessionId !== undefined) notificationSessions.set(item.id, item.sessionId)
      }
      reconcileRecords(new Set(result.present), new Set(result.failed), notificationSessions)
    }).catch(reportNotificationError)
  }

  const applySync = (payload: SyncPayload): void => {
    const pending = new Map<string, PendingUpdate>()
    for (const update of payload.pending) pending.set(update.id, update)
    // The valid sync is authoritative for which requests are live. Replace the
    // facts before queuing closes and before allowing any candidate through.
    validRequests.clear()
    candidates.clear()
    for (const update of pending.values()) {
      validRequests.set(update.id, {
        kind: update.kind === 'approval' ? 'approval' : 'question',
        sessionId: update.sessionId,
      })
      if (update.kind === 'question') candidates.set(update.id, update)
    }
    const epochChanged = currentEpoch !== undefined && payload.epoch !== currentEpoch
    const reset = payload.reset || epochChanged
    if (reset && persistent === undefined) {
      // Page notifications belong to the old generation; shared confirmations
      // and receipts are durable facts and are deliberately not cleared here.
      closeAll()
      seen.clear()
      try {
        localStorage.removeItem(seenKey)
      } catch {
        // Storage can be unavailable.
      }
    }
    currentEpoch = payload.epoch
    reconcile()
    for (const update of pending.values()) {
      if (update.kind === 'approval') showApproval(update, restorePending)
      else observeQuestionCandidate(update, restorePending)
    }
    setDebug({ epoch: payload.epoch, seq: payload.seq, lastEventAt: Date.now() })
    console.info(`[notify-web] sync epoch=${payload.epoch} seq=${String(payload.seq)} pending=${pending.size}`)
    for (const update of payload.replay) applyUpdate(update)
    restorePending = false
    cursor = { epoch: payload.epoch, seq: payload.seq }
    saveCursor(cursor)
  }

  let reportedFirstUpdate = false
  const applyUpdatePayload = (payload: UpdatePayload): void => {
    if (currentEpoch === undefined) return
    setDebug({ seq: payload.seq, lastEventAt: Date.now() })
    if (!reportedFirstUpdate) {
      reportedFirstUpdate = true
      console.info(`[notify-web] first notification update: ${payload.update.type}/${payload.update.kind}`)
    }
    console.debug?.(`[notify-web] update ${payload.update.type}/${payload.update.kind} seq=${payload.seq}`)
    applyUpdate(payload.update)
    cursor = { epoch: currentEpoch, seq: payload.seq }
    saveCursor(cursor)
  }

  const loadCursor = (): Cursor | undefined => {
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw === null) return undefined
      const value = JSON.parse(raw) as { epoch?: unknown; seq?: unknown }
      if (typeof value.epoch !== 'string' || !/^[A-Za-z0-9-]{1,64}$/u.test(value.epoch)) return undefined
      if (typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < 0) return undefined
      return { epoch: value.epoch, seq: value.seq }
    } catch {
      return undefined
    }
  }

  const saveCursor = (next: Cursor): void => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // Storage can be unavailable (private mode/quota); the stream still works.
    }
  }

  /** Host options are read once to size the seen window; they never gate a request. */
  let optionsLoaded = false
  const loadOptions = (): void => {
    if (optionsLoaded || disposed) return
    optionsLoaded = true
    void (async () => {
      const response = await fetch(new URL('api/notify-web/options', base), {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: lifetime.signal,
      })
      if (!response.ok) throw new Error(`notification options: HTTP ${response.status}`)
      const payload = decodeOptionsPayload(await response.json())
      if (payload === undefined) {
        console.warn('[notify-web] ignoring incompatible notification options')
        return
      }
      if (payload.replayWindowMs !== undefined) {
        // Keeping seen ids at least as long as the Host replay window prevents
        // an already-shown request from reappearing after a short reconnect.
        seenTtlMs = Math.max(seenTtlMs, payload.replayWindowMs)
      }
    })().catch(error => {
      if (!disposed) console.warn('[notify-web] notification options failed:', error)
    })
  }

  const handleFrame = (frame: string): void => {
    let event = 'message'
    const data: string[] = []
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) continue
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length === 0) return
    let parsed: unknown
    try {
      parsed = JSON.parse(data.join('\n'))
    } catch {
      return
    }
    const version = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { version?: unknown }).version
      : undefined
    if (event === 'sync' && typeof version === 'number' && version !== PROTOCOL_VERSION) {
      // Only an explicit, recognized-version mismatch is incompatible. A
      // missing or non-numeric version is malformed input and is ignored by
      // the decoder below, never authority to close valid notifications.
      incompatibleProtocol = true
      currentEpoch = undefined
      throw new Error('notify-web protocol mismatch; refresh this page after restarting DSH')
    }
    if (event === 'sync') {
      const payload = decodeSyncPayload(parsed)
      if (payload === undefined) {
        console.warn('[notify-web] ignoring malformed sync payload')
        return
      }
      applySync(payload)
    } else if (event === 'update') {
      const payload = decodeUpdatePayload(parsed)
      if (payload === undefined) {
        console.warn('[notify-web] ignoring malformed update payload')
        return
      }
      applyUpdatePayload(payload)
    }
  }

  const readStream = async (body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> => {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read()
        if (done || signal.aborted || disposed) break
        buffer += decoder.decode(value, { stream: true })
        buffer = buffer.replaceAll('\r\n', '\n')
        let boundary = buffer.indexOf('\n\n')
        while (boundary >= 0) {
          handleFrame(buffer.slice(0, boundary))
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }

  const connectOnce = async (signal: AbortSignal): Promise<void> => {
    const url = new URL(endpoint)
    if (cursor !== undefined) {
      url.searchParams.set('epoch', cursor.epoch)
      url.searchParams.set('seq', String(cursor.seq))
    }
    const response = await fetch(url, {
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { accept: 'text/event-stream' },
    })
    if (!response.ok) {
      if (response.status === 426) incompatibleProtocol = true
      setDebug({ connected: false, lastError: `HTTP ${response.status}` })
      const error = new Error(`notify-web stream failed: ${response.status}`) as Error & { status?: number }
      error.status = response.status
      throw error
    }
    if (response.body === null) {
      setDebug({ connected: false, lastError: 'response body is missing' })
      throw new Error('notify-web stream has no body')
    }
    setDebug({ connected: true, lastError: undefined })
    console.info(`[notify-web] notification stream open (HTTP ${response.status})`)
    try {
      await readStream(response.body, signal)
    } finally {
      setDebug({ connected: false })
    }
  }

  const consumeLoop = async (signal: AbortSignal): Promise<void> => {
    let backoff = RETRY_BASE_MS
    let lastReportedError: string | undefined
    while (!signal.aborted) {
      const startedAt = Date.now()
      let status: number | undefined
      try {
        await connectOnce(signal)
      } catch (error) {
        status = (error as { status?: number }).status
        const text = status === undefined ? String(error) : `HTTP ${status}`
        setDebug({ connected: false, lastError: text })
        if (text !== lastReportedError) {
          lastReportedError = text
          const hint = status === 401 || status === 403
            ? ' (the browser session may be unauthenticated; reopen the authenticated DSH URL)'
            : status === 426 ? ' (refresh this page to load the current notification client)' : ''
          console.warn(`[notify-web] notification stream error: ${text}${hint}`)
        }
      }
      if (signal.aborted || incompatibleProtocol) break
      if (Date.now() - startedAt >= RETRY_STABLE_MS) backoff = RETRY_BASE_MS
      const authFailure = status === 401 || status === 403
      const delay = authFailure ? AUTH_RETRY_MS : Math.min(RETRY_MAX_MS, jitter(backoff))
      if (!authFailure) backoff = Math.min(RETRY_MAX_MS, backoff * 2)
      // A clean EOF still requires retry pacing, just like a network error.
      await sleep(delay, signal)
    }
  }

  const startLeader = (): void => {
    if (disposed || leaderAbort !== undefined) return
    const permission = explainPermission()
    if (permission !== 'granted') {
      setDebug({ leader: false })
      return
    }
    const controller = new AbortController()
    const generation = ++nextGeneration
    leaderAbort = controller
    const previousRun = leaderRun
    const run = async (): Promise<void> => {
      // Let the previous consumer finish cleanup before publishing new state.
      if (previousRun !== undefined) await previousRun
      if (controller.signal.aborted) return
      activeGeneration = generation
      setDebug({ leader: true })
      loadOptions()
      console.info('[notify-web] notification leader lock acquired')
      // Read shared state only when taking over, never over an active stream's
      // newer in-memory cursor (storage may be blocked or writes may fail).
      const stored = loadCursor()
      if (stored !== undefined && (cursor === undefined || stored.epoch !== cursor.epoch || stored.seq > cursor.seq)) {
        cursor = stored
      }
      restorePending = true
      try {
        await consumeLoop(controller.signal)
      } finally {
        // Drain every show action started under this tenure, including its
        // post-check, before releasing the long-lived leader lock.
        try {
          await persistent?.drain()
        } catch (error) {
          console.warn('[notify-web] draining the notification queue failed:', error)
        }
        if (activeGeneration === generation) activeGeneration = undefined
        setDebug({ leader: false, connected: false })
      }
    }
    const locks = (navigator as Navigator & {
      locks?: {
        request(
          name: string,
          options: { mode: 'exclusive' },
          callback: () => Promise<void>,
        ): Promise<void>
      }
    }).locks
    if (locks === undefined) {
      leaderRun = run()
      return
    }
    leaderRun = locks.request(lockName, { mode: 'exclusive' }, run).catch((error) => {
      console.warn('[notify-web] notification lock failed; consuming without the lock:', error)
      if (!controller.signal.aborted) return run()
    })
  }

  /**
   * Force a fresh stream. Useful after changing the site's notification
   * permission while this page stayed focused.
   */
  const reconnect = (): void => {
    if (disposed) return
    const permission = explainPermission()
    if (permission !== 'granted') {
      console.warn(`[notify-web] reconnect ignored: permission=${permission}`)
      return
    }
    leaderAbort?.abort()
    leaderAbort = undefined
    restorePending = true
    startLeader()
  }
  debug.reconnect = reconnect

  const removeGesture = (): void => {
    window.removeEventListener('pointerdown', onGesture, true)
    window.removeEventListener('keydown', onGesture, true)
  }
  const requestPermission = async (retryOnGesture: boolean): Promise<void> => {
    const initial = explainPermission()
    if (initial !== 'default') {
      startLeader()
      return
    }
    try {
      await Notification.requestPermission()
    } catch (error) {
      console.warn('[notify-web] cannot request notification permission:', error)
    }
    if (disposed) return
    const settled = explainPermission()
    if (retryOnGesture && settled === 'default') {
      console.info('[notify-web] the browser has not decided yet; click the page once to retry the permission prompt')
      // Some browsers require user activation. Arm one fallback only after the
      // initial request settles, so interactions cannot open concurrent prompts.
      window.addEventListener('pointerdown', onGesture, true)
      window.addEventListener('keydown', onGesture, true)
    }
    startLeader()
  }
  const onGesture = (): void => {
    removeGesture()
    void requestPermission(false)
  }
  add(removeGesture)

  // Consume a Worker openWindow query parameter before the first leader sync:
  // the durable dismiss/completion max must be visible to the initial replay.
  installNotificationNavigation()

  // Request at plugin activation, before any notification event or interaction.
  // A persistent denial must be changed in browser settings; do not re-prompt.
  void requestPermission(true)

  const onPageHide = (): void => {
    // Release the leader stream, but never treat this page's exit as a global
    // request end: a valid pending notification stays until Host terminal state
    // or an explicit confirmation closes it.
    leaderAbort?.abort()
    leaderAbort = undefined
  }
  const onPageShow = (): void => {
    if (explainPermission() === 'granted') startLeader()
    for (const item of observer.snapshot()) onQuestionReceived(item)
  }
  const onFocus = (): void => {
    if (explainPermission() === 'granted') startLeader()
  }
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)
  window.addEventListener('focus', onFocus)
  add(() => {
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pageshow', onPageShow)
    window.removeEventListener('focus', onFocus)
  })

  add(() => {
    disposed = true
    leaderAbort?.abort()
    leaderAbort = undefined
    if (persistent === undefined) closeAll()
    seen.clear()
    setDebug({ connected: false, leader: false })
    delete debug.reconnect
    publishDebug()
  })

  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // Disposal is best effort.
      }
    }
    disposers.length = 0
  }
}

window.__ModuleLoader__.load({
  id: '@mbda9091/notify-web',
  factory(_require: (name: string) => unknown): DshClientPlugin {
    return {
      inject: ['remote'],
      apply(ctx) {
        setDebug({ permission: notificationPermission() })
        console.info('[notify-web] client module activated')
        if (isDesktopShell()) {
          console.info('[notify-web] desktop shell detected; browser notifications stay with the desktop host')
          return
        }
        if (typeof Notification === 'undefined') {
          console.info('[notify-web] this browser has no Notification API; browser notifications are off')
          return
        }
        const remote = ctx.get('remote') as QuestionRemote | undefined
        if (remote === undefined) throw new Error('[notify-web] Remote events are unavailable')
        const observer = observeQuestions(remote)
        ctx.effect?.(() => () => observer.dispose(), 'notify-web: early question observer')
        const activate = (ctx: DshClientContext): void => {
          const uiWorkspace = ctx.get('uiWorkspace') as UiWorkspaceService | undefined
          if (uiWorkspace === undefined || typeof uiWorkspace.openSession !== 'function') {
            console.warn('[notify-web] uiWorkspace is unavailable; browser notifications are off')
            return
          }
          const locale = ctx.get('locale') as LocaleService | undefined
          if (typeof ctx.effect === 'function') {
            ctx.effect(() => install(uiWorkspace, locale, ctx, observer), 'notify-web: SSE notification consumer')
            return
          }
          install(uiWorkspace, locale, ctx, observer)
        }
        if (ctx.inject !== undefined) ctx.inject(['uiWorkspace', 'locale', 'sessions'], activate)
        else activate(ctx)
      },
    }
  },
})
