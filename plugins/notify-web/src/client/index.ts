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
 * duplicates.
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
import {
  PROTOCOL_VERSION,
  decodeNotifyWebRequestMeta,
  decodeOptionsPayload,
  decodeSyncPayload,
  decodeUpdatePayload,
  legacyQuestionId,
  notificationIdKind,
  questionId,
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
import { observeQuestions } from './question-requests.js'
import { persistentNotifications } from './persistent-notifications.js'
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
  const shown = new Map<string, Pick<Notification, 'close'>>()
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
  /** Last permission value already explained in the console. */
  let explainedPermission: string | undefined
  /** Whether a permission-suppressed notification has been reported. */
  let reportedSuppression = false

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

  const installNotificationNavigation = (): void => {
    if (persistent === undefined || disposed) return
    const open = (id: string, sessionId: string): void => {
      remember(id)
      try {
        uiWorkspace.openSession(sessionId)
        setDebug({ navigationError: undefined })
      } catch {
        setDebug({ navigationError: 'session navigation failed' })
        console.warn('[notify-web] cannot open the clicked session; notifications remain active')
      }
    }
    const onNotificationClick = (event: MessageEvent): void => {
      const source = event.source as ServiceWorker | null
      if (source?.scriptURL !== persistent.script.href || event.data?.type !== 'notify-web:open') return
      if (typeof event.data.id !== 'string' || typeof event.data.sessionId !== 'string') return
      open(event.data.id, event.data.sessionId)
      event.ports[0]?.postMessage('opened')
    }
    navigator.serviceWorker.addEventListener('message', onNotificationClick)
    add(() => navigator.serviceWorker.removeEventListener('message', onNotificationClick))
    const target = new URL(window.location.href)
    const sessionId = target.searchParams.get('notify-web-session')
    const id = target.searchParams.get('notify-web-id')
    if (sessionId && id) {
      target.searchParams.delete('notify-web-session')
      target.searchParams.delete('notify-web-id')
      window.history.replaceState(window.history.state, '', target.href)
      open(id, sessionId)
    }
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

  const closeNotification = (id: string): void => {
    const notification = shown.get(id)
    if (persistent !== undefined) void persistent.close(id).catch(reportNotificationError)
    if (notification === undefined) return
    shown.delete(id)
    for (const [sessionId, value] of turnEndBySession) {
      if (value === id) turnEndBySession.delete(sessionId)
    }
    try {
      notification.close()
    } catch {
      // The peer may already be gone.
    }
  }

  const closeAll = (): void => {
    for (const id of [...shown.keys()]) closeNotification(id)
    turnEndBySession.clear()
  }

  const show = (id: string, tag: string, content: NotificationContent, sessionId: string, force = false): void => {
    const permission = explainPermission()
    if (permission !== 'granted') {
      if (!reportedSuppression) {
        reportedSuppression = true
        console.info(`[notify-web] notification suppressed: permission=${permission}`)
      }
      return
    }
    if (shown.has(id) || ((!force || persistent !== undefined) && seen.has(id))) return
    if (persistent !== undefined) {
      shown.set(id, { close() {} })
      remember(id)
      void persistent.show(id, sessionId, content.title, content.body, tag).catch(error => {
        shown.delete(id)
        seen.delete(id)
        saveSeen()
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
      })
    } catch (error) {
      console.warn('[notify-web] cannot show the browser notification:', error)
      return
    }
    notification.onclick = () => {
      closeNotification(id)
      try {
        notification.close()
      } catch {
        // Already gone.
      }
      try {
        window.focus()
      } catch {
        // Focus is best effort; the Session switch still happens.
      }
      try {
        uiWorkspace.openSession(sessionId)
      } catch (error) {
        console.warn('[notify-web] cannot open the notification session:', error)
      }
    }
    notification.onclose = () => {
      shown.delete(id)
    }
    notification.onerror = () => {
      shown.delete(id)
    }
    shown.set(id, notification)
    remember(id)
  }

  const showApproval = (update: ApprovalShowUpdate, force = false): void => {
    const content = approvalContent({ toolName: update.toolName, reason: update.reason }, t)
    show(update.id, `dsh-approval:${update.id}`, content, update.sessionId, force)
  }

  /**
   * Show one Host candidate only when this page is the leader and some page
   * received the matching Remote request. Receipts and candidates may arrive in
   * either order; both paths converge here by the complete canonical id.
   */
  const tryShowQuestion = (id: string, force = false): void => {
    const candidate = candidates.get(id)
    if (candidate === undefined || !debug.leader || !state.readReceipt(id)) return
    show(candidate.id, `dsh-question:${candidate.id}`, questionContent(candidate.question, t), candidate.sessionId, force)
  }

  const observeQuestionCandidate = (update: QuestionShowUpdate | LegacyQuestionShowUpdate, force = false): void => {
    candidates.set(update.id, update)
    tryShowQuestion(update.id, force)
  }

  add(state.subscribePeer(message => {
    if (message.type === 'question-received') tryShowQuestion(message.id)
  }))

  const onQuestionReceived = (item: ReceivedQuestion): void => {
    // Approval cards already have their own notification channel.
    if (item.request.questions.some(question => question.intent?.kind === 'approval')) return
    const sessions = ctx.get('sessions') as { scopeOf(owner: Context): string | undefined } | undefined
    const sessionId = sessions?.scopeOf(item.owner)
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
    // The Host switch already gates candidates. Record receipt before any SSE
    // round trip; a local answer/cancel/hide never clears this shared record.
    state.writeReceipt(id)
    tryShowQuestion(id)
  }
  add(observer.subscribe(onQuestionReceived))

  const showTurnEnd = (update: NotificationUpdate & { type: 'show'; kind: 'turn-end' }): void => {
    const reason: TurnEndReason = update.errorMessage === undefined
      ? { kind: update.reasonKind }
      : { kind: update.reasonKind, error: { message: update.errorMessage } }
    const content = turnEndContent(reason, t, 'stopped')
    if (content === undefined) return
    const previous = turnEndBySession.get(update.sessionId)
    if (previous !== undefined) closeNotification(previous)
    show(update.id, `dsh-turn-end:${update.id}`, content, update.sessionId)
    if (shown.has(update.id)) turnEndBySession.set(update.sessionId, update.id)
  }

  const applyUpdate = (update: NotificationUpdate): void => {
    if (update.type === 'withdraw') {
      // Only the Host's real waterfall end or durable question end reaches here.
      if (update.kind === 'question') candidates.delete(update.id)
      closeNotification(update.id)
      return
    }
    if (update.kind === 'approval') showApproval(update)
    else if (update.kind === 'question') observeQuestionCandidate(update)
    else showTurnEnd(update)
  }

  const applySync = (payload: SyncPayload): void => {
    const pending = new Map<string, PendingUpdate>()
    for (const update of payload.pending) pending.set(update.id, update)
    // The Host snapshot is authoritative for which requests are still live;
    // local receipts are shared facts and are not cleared by a sync.
    for (const id of candidates.keys()) {
      if (!pending.has(id)) candidates.delete(id)
    }
    const epochChanged = currentEpoch !== undefined && payload.epoch !== currentEpoch
    const reset = payload.reset || epochChanged
    if (reset) {
      if (persistent === undefined) closeAll()
      if (persistent === undefined) seen.clear()
      try {
        if (persistent === undefined) localStorage.removeItem(seenKey)
      } catch {
        // Storage can be unavailable.
      }
    }
    currentEpoch = payload.epoch
    for (const update of pending.values()) {
      if (update.kind === 'approval') showApproval(update, restorePending)
      else observeQuestionCandidate(update, restorePending)
    }
    setDebug({ epoch: payload.epoch, seq: payload.seq, lastEventAt: Date.now() })
    console.info(`[notify-web] sync epoch=${payload.epoch} seq=${String(payload.seq)} pending=${pending.size}`)
    for (const id of [...shown.keys()]) {
      const kind = notificationIdKind(id)
      if ((kind === 'approval' || kind === 'question' || kind === 'legacy-question') && !pending.has(id)) closeNotification(id)
    }
    for (const update of payload.replay) applyUpdate(update)
    if (persistent !== undefined) void persistent.reconcile(new Set(pending.keys())).catch(reportNotificationError)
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
    if (event === 'sync' && version !== PROTOCOL_VERSION) {
      // A pre-v4 Host or page cannot share this delivery generation.
      incompatibleProtocol = true
      currentEpoch = undefined
      closeAll()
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
    leaderAbort = controller
    const previousRun = leaderRun
    const run = async (): Promise<void> => {
      // Let the previous consumer finish cleanup before publishing new state.
      if (previousRun !== undefined) await previousRun
      if (controller.signal.aborted) return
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

  // A click may launch a cold page while the Workspace is still activating.
  // Finish the consumer and its cleanup first; navigation must never abort it.
  void Promise.resolve().then(installNotificationNavigation).catch(() => {
    if (!disposed) {
      setDebug({ navigationError: 'session navigation failed' })
      console.warn('[notify-web] cannot restore notification navigation; notifications remain active')
    }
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
        if (ctx.inject !== undefined) ctx.inject(['uiWorkspace', 'locale'], activate)
        else activate(ctx)
      },
    }
  },
})
