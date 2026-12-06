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
import { PROTOCOL_VERSION } from '../protocol.js'
import type { PendingUpdate, QuestionShowUpdate, WebNotificationUpdate as NotificationUpdate } from '../protocol.js'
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

/** The `sync` payload sent by the Host. */
interface SyncPayload {
  readonly version?: number
  readonly epoch?: string
  readonly seq?: number
  readonly reset?: boolean
  readonly pending?: readonly PendingUpdate[]
  readonly replay?: readonly NotificationUpdate[]
}

/** The `update` payload sent by the Host. */
interface UpdatePayload {
  readonly version?: number
  readonly seq?: number
  readonly update?: NotificationUpdate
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
 * Extract one notification id's family from its stable identity.
 *
 * @param id - notification id.
 * @returns the pending/turn-end family, or `undefined`.
 */
function idKind(id: string): 'approval' | 'question' | 'turn-end' | undefined {
  if (id.includes(':question:')) return 'question'
  if (id.includes(':approval:')) return 'approval'
  if (id.includes(':turn-end:')) return 'turn-end'
  return undefined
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
  const receiptKey = `notify-web:v${PROTOCOL_VERSION}:question-received:${base.pathname}`
  const candidates = new Map<string, QuestionShowUpdate>()
  const legacyQuestions = new Set<string>()
  const loadReceipts = (): string[] => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(receiptKey) ?? '[]')
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(-SEEN_LIMIT) : []
    } catch { return [] }
  }
  const received = new Set(loadReceipts())
  const saveReceipt = (id: string, remove = false): void => {
    const ids = new Set([...loadReceipts(), ...received])
    if (remove) { ids.delete(id); received.delete(id) }
    else { ids.add(id); received.add(id) }
    try { localStorage.setItem(receiptKey, JSON.stringify([...ids].slice(-SEEN_LIMIT))) } catch { /* BroadcastChannel still covers live peers. */ }
  }
  const receipts = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(receiptKey)
  add(() => receipts?.close())
  console.info(`[notify-web] client installed at ${base.pathname} (${endpoint.href})`)

  /**
   * Load the bounded, expiring set of notification ids another leader may have
   * shown. Cursor replay already covers the normal path; this only narrows the
   * crash window between `new Notification()` and saving the cursor.
   */
  const loadSeen = (): Map<string, number> => {
    const result = new Map<string, number>()
    try {
      const raw = localStorage.getItem(seenKey)
      if (raw === null) return result
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return result
      const cutoff = Date.now() - SEEN_TTL_MS
      for (const entry of parsed) {
        if (typeof entry !== 'object' || entry === null) continue
        const id = (entry as { id?: unknown }).id
        const at = (entry as { at?: unknown }).at
        if (typeof id !== 'string' || typeof at !== 'number' || at < cutoff) continue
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
    const cutoff = Date.now() - SEEN_TTL_MS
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

  const closeAll = (preserveLegacy = false): void => {
    for (const id of [...shown.keys()]) if (!preserveLegacy || !legacyQuestions.has(id)) closeNotification(id)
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

  const showQuestion = (update: QuestionShowUpdate, force = false): void => {
    candidates.set(update.id, update)
    if (!received.has(update.id) && !loadReceipts().includes(update.id)) return
    show(update.id, `dsh-question:${update.id}`, questionContent(update.question, t), update.sessionId, force)
  }

  const receive = (id: string): void => {
    received.add(id)
    while (received.size > SEEN_LIMIT) received.delete(received.values().next().value!)
    const candidate = candidates.get(id)
    if (candidate !== undefined && debug.leader) showQuestion(candidate)
  }
  if (receipts !== undefined) receipts.onmessage = event => {
    if (typeof event.data === 'string') receive(event.data)
  }
  const onReceiptStorage = (event: StorageEvent): void => {
    if (event.key === receiptKey) for (const id of loadReceipts()) receive(id)
  }
  window.addEventListener('storage', onReceiptStorage)
  add(() => window.removeEventListener('storage', onReceiptStorage))
  const onQuestionReceived = (item: ReceivedQuestion, restore = false): void => {
    // Approval cards already have their own notification channel.
    if (item.request.questions.some(question => question.intent?.kind === 'approval')) return
    const sessions = ctx.get('sessions') as { scopeOf(owner: Context): string | undefined } | undefined
    const sessionId = sessions?.scopeOf(item.owner)
    if (sessionId === undefined) return
    const callId = item.request.wait?.callId
    const id = `${sessionId}:question:${callId ?? `request-${item.id}`}`
    if (item.settled) {
      // Legacy requests have no logged call identity: their own waterfall owns
      // their lifetime. Identified questions use the durable SSE withdrawal.
      if (callId === undefined) { closeNotification(id); legacyQuestions.delete(id) }
      return
    }
    if (callId !== undefined) {
      // The Host switch already gates these SSE candidates. Record receipt now,
      // even when the foreground wait ends before a later network round trip.
      saveReceipt(id)
      receive(id)
      receipts?.postMessage(id)
      return
    }
    void (async () => {
      const response = await fetch(new URL('api/notify-web/options', base), { cache: 'no-store', credentials: 'same-origin', signal: lifetime.signal })
      if (!response.ok) throw new Error(`notification options: HTTP ${response.status}`)
      const options = await response.json() as { version?: number; notifyOnQuestion?: boolean }
      if (disposed || item.settled || item.request.signal?.aborted || options.version !== PROTOCOL_VERSION || options.notifyOnQuestion !== true) return
      // The Host forwards a blocking waterfall to one browser answerer.
      // No guessed mapping from question text to a tool call is needed.
      legacyQuestions.add(id)
      show(id, `dsh-question:${id}`, questionContent(item.request.questions[0]?.question ?? '', t), sessionId, restore)
    })().catch(error => { if (!disposed) console.warn('[notify-web] question receipt failed:', error) })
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
      if (update.kind === 'question') { candidates.delete(update.id); saveReceipt(update.id, true) }
      closeNotification(update.id)
      return
    }
    if (update.kind === 'approval') showApproval(update)
    else if (update.kind === 'question' && 'seq' in update) showQuestion(update)
    else if (update.kind === 'turn-end') showTurnEnd(update)
  }

  const applySync = (payload: SyncPayload): void => {
    const activeQuestions = new Set((payload.pending ?? []).filter(item => item.kind === 'question').map(item => item.id))
    for (const id of candidates.keys()) {
      if (!activeQuestions.has(id)) { candidates.delete(id); saveReceipt(id, true) }
    }
    const epochChanged = currentEpoch !== undefined && payload.epoch !== currentEpoch
    const reset = payload.reset === true || epochChanged
    if (reset) {
      if (persistent === undefined) closeAll(true)
      if (persistent === undefined) seen.clear()
      try {
        if (persistent === undefined) localStorage.removeItem(seenKey)
      } catch {
        // Storage can be unavailable.
      }
    }
    if (typeof payload.epoch !== 'string') return
    currentEpoch = payload.epoch
    const pending = new Map<string, PendingUpdate>()
    for (const update of payload.pending ?? []) {
      if (typeof update.id !== 'string' || typeof update.sessionId !== 'string') continue
      pending.set(update.id, update)
      if (update.kind === 'approval') showApproval(update, restorePending)
      else if (update.kind === 'question' && 'seq' in update) showQuestion(update, restorePending)
    }
    setDebug({
      epoch: payload.epoch,
      ...typeof payload.seq === 'number' ? { seq: payload.seq } : {},
      lastEventAt: Date.now(),
    })
    console.info(`[notify-web] sync epoch=${payload.epoch} seq=${String(payload.seq)} pending=${pending.size}`)
    for (const id of [...shown.keys()]) {
      if ((idKind(id) === 'approval' || (idKind(id) === 'question' && !legacyQuestions.has(id))) && !pending.has(id)) closeNotification(id)
    }
    for (const update of payload.replay ?? []) applyUpdate(update)
    if (persistent !== undefined) void persistent.reconcile(new Set([...pending.keys(), ...legacyQuestions])).catch(reportNotificationError)
    restorePending = false
    if (typeof payload.seq === 'number' && Number.isSafeInteger(payload.seq) && payload.seq >= 0) {
      cursor = { epoch: payload.epoch, seq: payload.seq }
      saveCursor(cursor)
    }
  }

  let reportedFirstUpdate = false
  const applyUpdatePayload = (payload: UpdatePayload): void => {
    if (currentEpoch === undefined) return
    if (payload.update === undefined || typeof payload.seq !== 'number' || !Number.isSafeInteger(payload.seq)) return
    setDebug({ seq: payload.seq, lastEventAt: Date.now() })
    if (!reportedFirstUpdate) {
      reportedFirstUpdate = true
      console.info(`[notify-web] first notification update: ${payload.update.type}/${payload.update.kind}`)
    }
    console.debug?.(`[notify-web] update ${payload.update.type}/${payload.update.kind} seq=${payload.seq}`)
    applyUpdate(payload.update)
    if (currentEpoch !== undefined) {
      cursor = { epoch: currentEpoch, seq: payload.seq }
      saveCursor(cursor)
    }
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
    if (event === 'sync' && (parsed as SyncPayload)?.version !== PROTOCOL_VERSION) {
      incompatibleProtocol = true
      currentEpoch = undefined
      closeAll()
      throw new Error('notify-web protocol mismatch; refresh this page after restarting DSH')
    }
    if (event === 'sync') applySync(parsed as SyncPayload)
    else if (event === 'update') applyUpdatePayload(parsed as UpdatePayload)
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
    leaderAbort?.abort()
    leaderAbort = undefined
    if (persistent === undefined) closeAll()
  }
  const onPageShow = (): void => {
    if (explainPermission() === 'granted') startLeader()
    for (const item of observer.snapshot()) onQuestionReceived(item, true)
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
