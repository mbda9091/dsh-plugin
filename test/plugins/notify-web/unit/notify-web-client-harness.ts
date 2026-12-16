import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'
import { repoRoot } from "../../../../scripts/.build/test/harness/tmp.js"

/**
 * L3: the browser consumer of `notify-web`.
 *
 * The Client bundle is an esbuild IIFE. A VM provides a same-origin page, a
 * fake Notification API, a fake `fetch` that returns a controllable SSE stream,
 * and minimal storage/locks services. Tests drive the exact wire frames the Host
 * produces.
 */

export interface NotificationOptions {
  readonly body?: string
  readonly tag?: string
  readonly requireInteraction?: boolean
}

export interface FakeNotificationInstance {
  readonly title: string
  readonly options: NotificationOptions
  closed: boolean
  onclick: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  close(): void
}

export interface FakeNotificationConstructor {
  permission: string
  requestCount: number
  closeAttempts: number
  instances: FakeNotificationInstance[]
  requestPermission(): Promise<string>
}

export interface ClientEntry {
  readonly id: string
  factory(require: (name: string) => unknown): {
    readonly inject: readonly string[]
    apply(ctx: unknown): void
  }
}

export interface ApprovalShow {
  readonly type: 'show'
  readonly kind: 'approval'
  readonly id: string
  readonly sessionId: string
  readonly seq: number
  readonly at: number
  readonly toolName: string
  readonly reason?: string
}

export interface FakeChannelPeer {
  onmessage: ((event: { data: unknown }) => void) | null
}

export type FakeChannelBus = Map<string, Set<FakeChannelPeer>>

/** One durable Session event window entry as the public SDK presents it. */
export interface FakeSessionEntry {
  readonly type: 'event' | 'transient'
  readonly event: {
    readonly type: string
    readonly seq: number
    readonly time?: number
    readonly data: unknown
  }
}

interface FakeSessionWindow {
  readonly entries: readonly FakeSessionEntry[]
  readonly hasMore: boolean
  readonly revision: number
  readonly change: { readonly kind: 'replace' | 'append' | 'prepend' | 'settle-assistant'; readonly entries: readonly FakeSessionEntry[] }
}

interface FakeRow {
  readonly retainedBy: Readonly<Partial<Record<'mainView', number>>>
  readonly running: boolean
  readonly displayTitle: string
}

interface FakeListState {
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, FakeRow>>
  readonly phase: 'pending' | 'ready'
  readonly projectionsBySession: Readonly<Record<string, never>>
}

interface FakeStore<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
  set(next: T): void
}

function fakeStore<T>(initial: T): FakeStore<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

function fakeWindow(entries: readonly FakeSessionEntry[], kind: FakeSessionWindow['change']['kind']): FakeSessionWindow {
  return { entries, hasMore: false, revision: 1, change: { kind, entries } }
}

/** One completion-class turn/end window entry; `kind` defaults to completed. */
export function turnEndEntry(seq: number, kind = 'completed'): FakeSessionEntry {
  return { type: 'event', event: { type: 'turn/end', seq, time: 1, data: { turn: 1, reason: { kind } } } }
}

/** One ordinary durable conversation entry that must never count as read. */
export function userMessageEntry(seq: number): FakeSessionEntry {
  return { type: 'event', event: { type: 'user/message', seq, time: 1, data: {} } }
}

/** One client-only transient row that must never count as read. */
export function transientEntry(seq: number): FakeSessionEntry {
  return { type: 'transient', event: { type: 'assistant/live-chunk', seq, time: 1, data: {} } }
}

export interface FixtureOptions {
  readonly serviceWorker?: object
  readonly channels?: FakeChannelBus
  readonly pageUrl?: string
  readonly openSessionError?: boolean
  readonly notifyOnQuestion?: boolean
  readonly permission?: string
  readonly permissionRequest?: () => string | Promise<string>
  readonly desktop?: boolean
  readonly notification?: boolean
  readonly storage?: Map<string, string>
  readonly storageFailure?: 'read-write' | 'write'
  /** Number of leading physical page-notification closes that throw. */
  readonly notificationCloseFailures?: number
  readonly manualTimers?: boolean
  readonly now?: () => number
  readonly locks?: { request(name: string, options: { mode: 'exclusive' }, callback: () => Promise<void>): Promise<void> }
}

export interface QuestionReceiptOptions {
  readonly callId?: string
  readonly metadata?: Record<string, unknown>
}

export interface Fixture {
  receiveQuestion(sessionId: string, options?: QuestionReceiptOptions): { answer(): void; fail(error: Error): void; result: Promise<{ answers: [] }> }
  readonly client: {
    readonly inject: readonly string[]
    apply(ctx: unknown): void
  }
  readonly notifications: FakeNotificationInstance[]
  readonly notification: FakeNotificationConstructor
  readonly opened: string[]
  /** Current page URL after history.replaceState. */
  readonly href: string
  /** Replace the public Session catalog and its pending/ready phase. */
  setSessionCatalog(sessionIds: readonly string[], phase?: 'pending' | 'ready'): void
  /** Deliver one Worker notificationclick message to this page. */
  emitServiceWorkerMessage(data: { type: 'notify-web:open'; id: string; sessionId: string }, port?: { postMessage(value: string): void }): void
  /** Set the VM document visibility/focus facts and emit the matching events. */
  setPageReadability(visible: boolean, focused: boolean): void
  readonly focusCount: number
  readonly fetchUrls: string[]
  readonly retryDelays: number[]
  readonly pendingRetries: number
  /** Physical `Notification.close()` attempts made by the page fallback. */
  readonly closeAttempts: number
  readonly global: Record<string, unknown>
  runRetry(): void
  apply(): void
  emitWindow(type: string): void
  sendSync(payload: unknown): void
  sendUpdate(payload: unknown): void
  closeStream(): void
  /** Set the public native main-view retention count for one Session. */
  setMainView(sessionId: string, count?: number): void
  /** Replace, append, or prepend this Session's public event window. */
  setSessionEntries(sessionId: string, entries: readonly FakeSessionEntry[], kind?: 'replace' | 'append' | 'prepend'): void
  /** Append one durable/transient entry to a Session's event window. */
  appendSessionEntry(sessionId: string, entry: FakeSessionEntry): void
  dispose(): void
}

const CLIENT_PATH = join(repoRoot, 'plugins', 'notify-web', 'lib', 'client.js')

function createNotification(
  request?: () => string | Promise<string>,
  closeFailures = 0,
): FakeNotificationConstructor {
  class FakeNotification implements FakeNotificationInstance {
    static permission = 'granted'
    static requestCount = 0
    static closeAttempts = 0
    static closeFailures = closeFailures
    static instances: FakeNotificationInstance[] = []
    static requestPermission(): Promise<string> {
      FakeNotification.requestCount += 1
      const result = request?.() ?? 'granted'
      return Promise.resolve(result).then(permission => {
        FakeNotification.permission = permission
        return permission
      })
    }

    readonly title: string
    readonly options: NotificationOptions
    closed = false
    onclick: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null

    constructor(title: string, options: NotificationOptions) {
      this.title = title
      this.options = options
      FakeNotification.instances.push(this)
    }

    close(): void {
      FakeNotification.closeAttempts += 1
      if (FakeNotification.closeFailures > 0) {
        FakeNotification.closeFailures -= 1
        throw new Error('notification close failed')
      }
      if (this.closed) return
      this.closed = true
      this.onclose?.()
    }
  }
  return FakeNotification
}

function frame(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

export function createFixture(options: FixtureOptions = {}): Fixture {
  const notification = createNotification(options.permissionRequest, options.notificationCloseFailures ?? 0)
  if (options.permission !== undefined) notification.permission = options.permission

  const windowListeners = new Map<string, Set<() => void>>()
  const documentListeners = new Map<string, Set<() => void>>()
  let documentVisible = true
  let documentFocused = true
  let focusCount = 0
  let currentHref = options.pageUrl ?? 'http://127.0.0.1:10089/'
  const windowObject = {
    location: { get href(): string { return currentHref } },
    history: {
      state: null,
      replaceState(_state: unknown, _title: string, url?: string | URL | null): void {
        if (url !== undefined && url !== null) currentHref = String(url)
      },
    },
    focus: () => {
      focusCount += 1
    },
    addEventListener: (type: string, handler: () => void) => {
      let handlers = windowListeners.get(type)
      if (handlers === undefined) {
        handlers = new Set()
        windowListeners.set(type, handlers)
      }
      handlers.add(handler)
    },
    removeEventListener: (type: string, handler: () => void) => {
      windowListeners.get(type)?.delete(handler)
    },
  }
  const emitWindow = (type: string): void => {
    for (const handler of [...(windowListeners.get(type) ?? [])]) handler()
  }

  const opened: string[] = []
  const uiWorkspace = {
    openSession: (sessionId: string) => {
      if (options.openSessionError) throw new Error('session navigation not ready')
      opened.push(sessionId)
    },
  }

  const zh: Record<string, string> = {
    'question.title': '需要你的回复',
    'question.body': '有问题等待你回答，请返回会话查看。',
    'approval.title': '需要确认权限',
    'approval.body': '{toolName} 正在请求授权',
    'approval.body.reason': '{toolName} 正在请求授权：{reason}',
    'approval.toolFallback': '工具',
    'turnEnd.completed.title': '对话已完成',
    'turnEnd.completed.body': '本轮回复已结束，可以回来查看了。',
    'turnEnd.maxTokens.title': '本轮已达到输出上限',
    'turnEnd.maxTokens.body': '任务可能尚未完成，请返回会话查看。',
    'turnEnd.error.title': '对话出错',
    'turnEnd.error.body': '{message}',
  }
  const en: Record<string, string> = {
    'question.title': 'Reply needed',
    'question.body': 'A question needs your answer; return to the conversation.',
    'approval.title': 'Approval required',
    'approval.body': '{toolName} is requesting permission',
    'approval.body.reason': '{toolName} is requesting permission: {reason}',
    'approval.toolFallback': 'Tool',
    'turnEnd.completed.title': 'Turn completed',
    'turnEnd.completed.body': 'The reply has finished; you can come back now.',
    'turnEnd.maxTokens.title': 'Output limit reached',
    'turnEnd.maxTokens.body': 'The task may be unfinished; return to the conversation.',
    'turnEnd.error.title': 'Turn failed',
    'turnEnd.error.body': '{message}',
  }
  const locale = {
    register: (_namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }) => {
      assert.deepEqual(JSON.parse(JSON.stringify(dictionaries)), { zh, en })
      return () => {}
    },
    bind: () => (key: string, params?: Record<string, string>) => {
      const template = zh[key] ?? key
      if (params === undefined) return template
      return template.replace(/\{(\w+)\}/g, (match, name: string) => Object.hasOwn(params, name) ? String(params[name]) : match)
    },
  }

  /** Public Sessions surface: one list snapshot plus per-Session event windows. */
  const sessionList = fakeStore<FakeListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
  const sessionWindows = new Map<string, FakeStore<FakeSessionWindow>>()
  const windowFor = (sessionId: string): FakeStore<FakeSessionWindow> => {
    let window = sessionWindows.get(sessionId)
    if (window === undefined) {
      window = fakeStore(fakeWindow([], 'replace'))
      sessionWindows.set(sessionId, window)
    }
    return window
  }
  const sessions = {
    scopeOf: (owner: { sessionId: string }) => owner.sessionId,
    list: sessionList,
    binding: (sessionId: string) => ({ sessionId, eventSource: windowFor(sessionId) }),
  }

  const disposers: Array<() => void> = []
  type QuestionListener = (this: { sessionId: string }, request: {
    questions: Array<{ id: string; question: string }>
    wait?: { callId: string }
    __notifyWeb?: Record<string, unknown>
  }, next: () => Promise<{ answers: [] }>) => Promise<{ answers: [] }>
  let questionListener: QuestionListener | undefined
  const ctx = {
    get: (name: string): unknown => {
      if (name === 'uiWorkspace') return uiWorkspace
      if (name === 'locale') return locale
      if (name === 'remote') return { $on: (_event: string, listener: QuestionListener) => {
        questionListener = listener
        return () => { questionListener = undefined }
      } }
      if (name === 'sessions') return sessions
      return undefined
    },
    effect: (callback: () => () => void) => {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
  }

  const storage = options.storage ?? new Map<string, string>()
  const localStorage = {
    get length() {
      if (options.storageFailure === 'read-write') throw new Error('storage blocked')
      return storage.size
    },
    key: (index: number) => {
      if (options.storageFailure === 'read-write') throw new Error('storage blocked')
      return [...storage.keys()][index] ?? null
    },
    getItem: (key: string) => {
      if (options.storageFailure === 'read-write') throw new Error('storage blocked')
      return storage.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (options.storageFailure !== undefined) throw new Error('storage write failed')
      storage.set(key, value)
    },
    removeItem: (key: string) => {
      storage.delete(key)
    },
  }

  const fetchUrls: string[] = []
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
  const fetchImpl = async (input: URL | string, init: { signal: AbortSignal }): Promise<unknown> => {
    if (new URL(input).pathname.endsWith('/options')) return {
      ok: true,
      json: async () => ({
        version: 4,
        notifyOnQuestion: options.notifyOnQuestion ?? true,
        replayWindowMs: 120_000,
      }),
    }
    fetchUrls.push(String(input))
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        init.signal.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
      },
    })
    return { ok: true, status: 200, body }
  }

  const retryDelays: number[] = []
  const timers = new Map<number, () => void>()
  let timerId = 0
  let loaded: ClientEntry | undefined
  const serviceWorkerMessages = new Set<(event: MessageEvent) => void>()
  const baseServiceWorker = options.serviceWorker as {
    addEventListener?: (type: string, handler: (event: MessageEvent) => void) => void
    removeEventListener?: (type: string, handler: (event: MessageEvent) => void) => void
  } | undefined
  const serviceWorker = baseServiceWorker === undefined ? undefined : {
    ...baseServiceWorker,
    addEventListener: (type: string, handler: (event: MessageEvent) => void): void => {
      if (type === 'message') serviceWorkerMessages.add(handler)
      else baseServiceWorker.addEventListener?.(type, handler)
    },
    removeEventListener: (type: string, handler: (event: MessageEvent) => void): void => {
      if (type === 'message') serviceWorkerMessages.delete(handler)
      else baseServiceWorker.removeEventListener?.(type, handler)
    },
  }
  const sandbox: Record<string, unknown> = {
    window: Object.assign(windowObject, {
      __ModuleLoader__: { load: (entry: ClientEntry) => { loaded = entry } },
    }),
    document: {
      baseURI: 'http://127.0.0.1:10089/',
      get visibilityState(): 'visible' | 'hidden' { return documentVisible ? 'visible' : 'hidden' },
      get hidden(): boolean { return !documentVisible },
      hasFocus: (): boolean => documentFocused,
      addEventListener(type: string, handler: () => void): void {
        let handlers = documentListeners.get(type)
        if (handlers === undefined) { handlers = new Set(); documentListeners.set(type, handlers) }
        handlers.add(handler)
      },
      removeEventListener(type: string, handler: () => void): void {
        documentListeners.get(type)?.delete(handler)
      },
    },
    navigator: { locks: options.locks, serviceWorker },
    Notification: notification,
    localStorage,
    BroadcastChannel: options.channels === undefined ? undefined : class FakeBroadcastChannel implements FakeChannelPeer {
      onmessage: ((event: { data: unknown }) => void) | null = null
      private readonly peers: Set<FakeChannelPeer>

      constructor(name: string) {
        let peers = options.channels?.get(name)
        if (peers === undefined) {
          peers = new Set()
          options.channels?.set(name, peers)
        }
        this.peers = peers
        peers.add(this)
      }

      postMessage(data: unknown): void {
        for (const peer of [...this.peers]) if (peer !== this) peer.onmessage?.({ data })
      }

      close(): void {
        this.peers.delete(this)
      }
    },
    fetch: fetchImpl,
    URL,
    TextEncoder,
    TextDecoder,
    ReadableStream,
    AbortController,
    crypto: { randomUUID },
    console: { info: () => {}, warn: () => {}, error: () => {} },
    setTimeout: options.manualTimers === true ? (callback: () => void, delay: number) => {
      retryDelays.push(delay)
      timers.set(++timerId, callback)
      return timerId
    } : setTimeout,
    clearTimeout: options.manualTimers === true ? (id: number) => { timers.delete(id) } : clearTimeout,
  }
  const now = options.now
  if (now !== undefined) sandbox['Date'] = class extends Date { static override now(): number { return now?.() ?? Date.now() } }
  if (options.desktop === true) sandbox['dshDesktopBoot'] = {}
  if (options.notification === false) delete sandbox['Notification']

  const context = vm.createContext(sandbox)
  new vm.Script(readFileSync(CLIENT_PATH, 'utf8')).runInContext(context)
  assert.ok(loaded !== undefined, 'client.js must register a ModuleLoader entry')
  const plugin = loaded.factory(() => {
    throw new Error('client.js must not require a module')
  })

  let applied = false
  return {
    receiveQuestion(sessionId, receiptOptions = {}) {
      assert.ok(questionListener, 'early Remote listener must be registered')
      let answer!: () => void
      let fail!: (error: Error) => void
      const next = new Promise<{ answers: [] }>((resolve, reject) => { answer = () => resolve({ answers: [] }); fail = reject })
      const result = questionListener.call({ sessionId }, {
        questions: [{ id: 'q', question: 'A or B?' }],
        ...(receiptOptions.callId === undefined ? {} : { wait: { callId: receiptOptions.callId } }),
        ...(receiptOptions.metadata === undefined ? {} : { __notifyWeb: receiptOptions.metadata }),
      }, () => next)
      return { answer, fail, result }
    },
    get client() {
      return plugin
    },
    notifications: notification.instances,
    notification,
    opened,
    get href() { return windowObject.location.href },
    setSessionCatalog(sessionIds, phase = 'ready') {
      const byId: Record<string, FakeRow> = {}
      for (const sessionId of sessionIds) byId[sessionId] = { retainedBy: {}, running: false, displayTitle: sessionId }
      sessionList.set({ ids: [...sessionIds], byId, phase, projectionsBySession: {} })
    },
    emitServiceWorkerMessage(data, port = { postMessage: () => {} }) {
      const scriptURL = new URL('api/notify-web/worker.js', 'http://127.0.0.1:10089/').href
      for (const handler of [...serviceWorkerMessages]) {
        handler({ data, source: { scriptURL }, ports: [port] } as unknown as MessageEvent)
      }
    },
    setPageReadability(visible, focused) {
      const visibilityChanged = documentVisible !== visible
      const focusChanged = documentFocused !== focused
      documentVisible = visible
      documentFocused = focused
      if (visibilityChanged) {
        for (const handler of [...(documentListeners.get('visibilitychange') ?? [])]) handler()
      }
      if (focusChanged) {
        for (const handler of [...(windowListeners.get(focused ? 'focus' : 'blur') ?? [])]) handler()
      }
    },
    get focusCount() {
      return focusCount
    },
    fetchUrls,
    retryDelays,
    global: sandbox,
    get closeAttempts() { return notification.closeAttempts },
    get pendingRetries() { return timers.size },
    runRetry() {
      const next = timers.entries().next().value
      assert.ok(next !== undefined, 'retry must be scheduled')
      timers.delete(next[0])
      next[1]()
    },
    apply() {
      if (applied) return
      applied = true
      plugin.apply(ctx)
    },
    emitWindow,
    sendSync(payload) {
      assert.ok(streamController !== undefined, 'SSE stream must be open')
      streamController.enqueue(frame('sync', payload))
    },
    sendUpdate(payload) {
      assert.ok(streamController !== undefined, 'SSE stream must be open')
      streamController.enqueue(frame('update', payload))
    },
    closeStream() {
      streamController?.close()
    },
    setMainView(sessionId, count = 1) {
      const current = sessionList.getSnapshot()
      const byId: Record<string, FakeRow> = { ...current.byId }
      byId[sessionId] = {
        retainedBy: count > 0 ? { mainView: count } : {},
        running: false,
        displayTitle: sessionId,
      }
      const ids = count > 0
        ? [...new Set([...current.ids, sessionId])]
        : current.ids.filter(id => id !== sessionId)
      sessionList.set({ ids, byId, phase: 'ready', projectionsBySession: {} })
    },
    setSessionEntries(sessionId, entries, kind = 'replace') {
      const window = windowFor(sessionId)
      const current = window.getSnapshot()
      const next = kind === 'append'
        ? [...current.entries, ...entries]
        : kind === 'prepend' ? [...entries, ...current.entries] : entries
      window.set({ entries: next, hasMore: false, revision: current.revision + 1, change: { kind, entries } })
    },
    appendSessionEntry(sessionId, entry) {
      const window = windowFor(sessionId)
      const current = window.getSnapshot()
      window.set({
        entries: [...current.entries, entry],
        hasMore: false,
        revision: current.revision + 1,
        change: { kind: 'append', entries: [entry] },
      })
    },
    dispose() {
      for (const dispose of disposers.reverse()) dispose()
      disposers.length = 0
    },
  }
}

export function approval(id: string, toolName: string, reason: string): ApprovalShow {
  return { type: 'show', kind: 'approval', id, sessionId: 'session-1', seq: 1, at: Date.now(), toolName, reason }
}

export function legacyShow(id: string, sessionId: string, hostEpoch: string, requestId: string): Record<string, unknown> {
  return { type: 'show', kind: 'question', id, sessionId, at: Date.now(), question: 'A or B?', hostEpoch, requestId }
}

export async function waitFor(condition: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition did not become true')
}
