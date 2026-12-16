import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import vm from 'node:vm'
import { bundleNotifyWebSource } from './notify-web-bundle.js'
import type { BundledNotifyWebModule } from './notify-web-bundle.js'

/**
 * L3: the real `notification-state.ts`, built with the native esbuild CLI and
 * evaluated as an IIFE in one VM page per tab. Each page has its own window,
 * storage facade, BroadcastChannel constructor and Web Locks facade; storage
 * events and channel messages are routed only to the other pages.
 */

interface DismissedRequest {
  readonly id: string
  readonly sessionId: string
  readonly kind: 'question' | 'approval'
}

interface PeerMessage {
  readonly type: string
  readonly id?: string
  readonly sessionId?: string
  readonly sourceSeq?: number
  readonly kind?: string
}

interface RequestRecord {
  readonly id: string
  readonly sessionId?: string
  readonly kind: 'question' | 'approval'
  readonly received: boolean
  readonly dismissed: boolean
}

interface NotificationState {
  readCompletion(sessionId: string): number | undefined
  confirmCompletion(sessionId: string, sourceSeq: number): Promise<number>
  readDismissedRequest(id: string): DismissedRequest | undefined
  confirmRequest(request: DismissedRequest): void
  readReceipt(id: string): boolean
  readReceiptSession(id: string): string | undefined
  writeReceipt(id: string, sessionId: string): void
  listRequestRecords(): RequestRecord[]
  publishRequestTerminal(request: DismissedRequest): void
  forgetRequest(id: string): void
  subscribePeer(listener: (message: PeerMessage) => void): () => void
  dispose(): void
}

interface StateModule {
  createNotificationState(basePath: string): NotificationState
}

type StorageFailure = 'none' | 'read' | 'write' | 'read-write'

interface PageOptions {
  readonly broadcastChannel?: boolean
  readonly broadcastChannelFailure?: 'constructor' | 'post'
  readonly locks?: boolean
  readonly storageFailure?: StorageFailure
}

interface Origin {
  readonly basePath: string
  readonly storage: Map<string, string>
  readonly locks: FakeLockManager
  readonly channels: Set<FakeChannel>
  readonly pages: Set<TestPage>
}

class FakeChannel {
  onmessage: ((event: { readonly data: unknown }) => void) | null = null
  closed = false
  readonly name: string
  private readonly origin: Origin

  constructor(origin: Origin, name: string) {
    this.origin = origin
    this.name = name
    origin.channels.add(this)
  }

  postMessage(data: unknown): void {
    const copy: unknown = JSON.parse(JSON.stringify(data))
    queueMicrotask(() => {
      for (const channel of [...this.origin.channels]) {
        if (channel === this || channel.closed || channel.name !== this.name) continue
        channel.onmessage?.({ data: copy })
      }
    })
  }

  close(): void {
    this.closed = true
    this.origin.channels.delete(this)
  }
}

class FakeLockManager {
  readonly requests: string[] = []
  private readonly queues = new Map<string, Promise<unknown>>()

  request<T>(name: string, _options: { readonly mode: 'exclusive' }, callback: () => Promise<T> | T): Promise<T> {
    this.requests.push(name)
    const previous = this.queues.get(name) ?? Promise.resolve()
    const result = previous.then(async () => callback())
    this.queues.set(name, result.then(() => undefined, () => undefined))
    return result
  }
}

class FakeStorage {
  private readonly origin: Origin
  private readonly page: TestPage
  private readonly failure: StorageFailure

  constructor(origin: Origin, page: TestPage, failure: StorageFailure) {
    this.origin = origin
    this.page = page
    this.failure = failure
  }

  get length(): number {
    if (this.failure === 'read' || this.failure === 'read-write') throw new Error('storage read blocked')
    return this.origin.storage.size
  }

  key(index: number): string | null {
    if (this.failure === 'read' || this.failure === 'read-write') throw new Error('storage read blocked')
    return [...this.origin.storage.keys()][index] ?? null
  }

  getItem(key: string): string | null {
    if (this.failure === 'read' || this.failure === 'read-write') throw new Error('storage read blocked')
    return this.origin.storage.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    if (this.failure === 'write' || this.failure === 'read-write') throw new Error('storage write blocked')
    const oldValue = this.origin.storage.get(key) ?? null
    this.origin.storage.set(key, value)
    this.emit(key, oldValue, value)
  }

  removeItem(key: string): void {
    if (this.failure === 'write' || this.failure === 'read-write') throw new Error('storage write blocked')
    if (!this.origin.storage.has(key)) return
    const oldValue = this.origin.storage.get(key) ?? null
    this.origin.storage.delete(key)
    this.emit(key, oldValue, null)
  }

  private emit(key: string, oldValue: string | null, newValue: string | null): void {
    for (const page of [...this.origin.pages]) {
      if (page === this.page) continue
      queueMicrotask(() => {
        page.dispatchStorage({ key, oldValue, newValue, storageArea: page.storage })
      })
    }
  }
}

class TestPage {
  readonly messages: PeerMessage[] = []
  readonly warnings: string[] = []
  readonly storage: FakeStorage
  readonly state: NotificationState
  private readonly origin: Origin
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()

  constructor(origin: Origin, moduleSource: string, options: PageOptions = {}) {
    this.origin = origin
    this.storage = new FakeStorage(origin, this, options.storageFailure ?? 'none')
    origin.pages.add(this)

    const windowObject = {
      addEventListener: (type: string, listener: (event: unknown) => void): void => {
        let listeners = this.listeners.get(type)
        if (listeners === undefined) {
          listeners = new Set()
          this.listeners.set(type, listeners)
        }
        listeners.add(listener)
      },
      removeEventListener: (type: string, listener: (event: unknown) => void): void => {
        this.listeners.get(type)?.delete(listener)
      },
    }
    const sandbox: Record<string, unknown> = {
      console: {
        info: () => {},
        debug: () => {},
        error: () => {},
        warn: (...args: unknown[]) => { this.warnings.push(args.map(String).join(' ')) },
      },
      queueMicrotask,
      localStorage: this.storage,
      navigator: options.locks === false ? {} : { locks: origin.locks },
      window: windowObject,
    }
    if (options.broadcastChannel !== false) {
      if (options.broadcastChannelFailure === 'constructor') {
        sandbox['BroadcastChannel'] = class {
          constructor(_name: string) { throw new Error('broadcast channel blocked') }
        }
      } else {
        sandbox['BroadcastChannel'] = class extends FakeChannel {
          constructor(name: string) { super(origin, name) }
          override postMessage(data: unknown): void {
            if (options.broadcastChannelFailure === 'post') throw new Error('broadcast send blocked')
            super.postMessage(data)
          }
        }
      }
    }
    const context = vm.createContext(sandbox)
    new vm.Script(moduleSource, { filename: `notification-state:${origin.basePath}` }).runInContext(context)
    const module = context['NotifyWebState'] as StateModule | undefined
    assert.ok(module !== undefined, 'the state bundle must expose NotifyWebState')
    assert.equal(typeof module.createNotificationState, 'function')
    this.state = module.createNotificationState(origin.basePath)
    this.state.subscribePeer(message => { this.messages.push(message) })
  }

  dispatchStorage(event: unknown): void {
    for (const listener of [...(this.listeners.get('storage') ?? [])]) listener(event)
  }

  storageListenerCount(): number {
    return this.listeners.get('storage')?.size ?? 0
  }

  dispose(): void {
    this.state.dispose()
    this.origin.pages.delete(this)
    this.listeners.clear()
  }
}

function createOrigin(basePath = '/'): Origin {
  return {
    basePath,
    storage: new Map<string, string>(),
    locks: new FakeLockManager(),
    channels: new Set<FakeChannel>(),
    pages: new Set<TestPage>(),
  }
}

function broadcastPeer(origin: Origin, message: unknown): void {
  const data: unknown = JSON.parse(JSON.stringify(message))
  queueMicrotask(() => {
    for (const channel of [...origin.channels]) {
      if (channel.closed) continue
      channel.onmessage?.({ data })
    }
  })
}

async function flush(): Promise<void> {
  await new Promise<void>(resolve => { setImmediate(resolve) })
  await new Promise<void>(resolve => { setImmediate(resolve) })
}

/** Copy one value out of the VM realm so deep assertion compares plain objects. */
function plain(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown
}

const SESSION = 'session-1'
const QUESTION_ID = `${SESSION}:question:call:with:colons`
const LEGACY_ID = `${SESSION}:question-request:epoch-1:request-1`
const APPROVAL_ID = `${SESSION}:approval:approval-1`

let bundle: BundledNotifyWebModule
let moduleSource: string

before(() => {
  bundle = bundleNotifyWebSource('client/notification-state.ts', 'iife', 'NotifyWebState')
  moduleSource = bundle.source
})

after(() => { bundle?.dispose() })

describe('L3 notify-web state: completion confirmations', () => {
  it('merges two pages to the same per-session max under reverse writes', async () => {
    const origin = createOrigin()
    const first = new TestPage(origin, moduleSource)
    const second = new TestPage(origin, moduleSource)
    try {
      assert.equal(first.state.readCompletion('session-a'), undefined)
      const [firstResult, secondResult] = await Promise.all([
        first.state.confirmCompletion('session-a', 5),
        second.state.confirmCompletion('session-a', 3),
      ])
      await flush()
      assert.deepEqual([firstResult, secondResult], [5, 5])
      assert.equal(first.state.readCompletion('session-a'), 5)
      assert.equal(second.state.readCompletion('session-a'), 5)
      assert.equal(origin.storage.get('notify-web:v4:/:completion:session-a'), '5')
      assert.equal(second.messages.some(message => message.type === 'completion-confirmed' && message.sourceSeq === 3), false)
      assert.ok(second.messages.some(message => message.type === 'completion-confirmed' && message.sourceSeq === 5))
      assert.ok(first.messages.some(message => message.type === 'completion-confirmed' && message.sourceSeq === 5))

      const [later, earlier] = await Promise.all([
        second.state.confirmCompletion('session-b', 7),
        first.state.confirmCompletion('session-b', 2),
      ])
      await flush()
      assert.deepEqual([later, earlier], [7, 7])
      assert.equal(origin.storage.get('notify-web:v4:/:completion:session-b'), '7')
      assert.ok(first.messages.some(message => message.type === 'completion-confirmed'
        && message.sessionId === 'session-b' && message.sourceSeq === 7))
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it('keeps sourceSeq 0 and sessions independent', async () => {
    const origin = createOrigin()
    const first = new TestPage(origin, moduleSource)
    const second = new TestPage(origin, moduleSource)
    try {
      assert.equal(first.state.readCompletion('zero'), undefined)
      assert.equal(await first.state.confirmCompletion('zero', 0), 0)
      assert.equal(await second.state.confirmCompletion('zero', 0), 0)
      assert.equal(first.state.readCompletion('zero'), 0)
      assert.equal(second.state.readCompletion('zero'), 0)
      assert.equal(origin.storage.get('notify-web:v4:/:completion:zero'), '0')

      await first.state.confirmCompletion('first', 5)
      await second.state.confirmCompletion('second', 2)
      assert.equal(first.state.readCompletion('first'), 5)
      assert.equal(first.state.readCompletion('second'), 2)
      assert.equal(second.state.readCompletion('first'), 5)
      assert.equal(second.state.readCompletion('second'), 2)
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it('does not let a smaller peer confirmation lower the cached max', async () => {
    const origin = createOrigin()
    const first = new TestPage(origin, moduleSource)
    const second = new TestPage(origin, moduleSource)
    try {
      await first.state.confirmCompletion('session-c', 5)
      await flush()
      broadcastPeer(origin, { type: 'completion-confirmed', sessionId: 'session-c', sourceSeq: 2 })
      await flush()
      assert.equal(second.state.readCompletion('session-c'), 5)
      const seen = second.messages.length
      broadcastPeer(origin, { type: 'completion-confirmed', sessionId: 'session-c', sourceSeq: -1 })
      await flush()
      assert.equal(second.state.readCompletion('session-c'), 5)
      assert.equal(second.messages.length, seen)
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it('falls back to the simple direct write when Web Locks are unavailable', async () => {
    const origin = createOrigin()
    const page = new TestPage(origin, moduleSource, { locks: false })
    try {
      assert.equal(await page.state.confirmCompletion('session-d', 2), 2)
      assert.equal(page.state.readCompletion('session-d'), 2)
      assert.deepEqual(origin.locks.requests, [])
    } finally {
      page.dispose()
    }
  })

  it('merges a pre-existing stored max before any read or peer warms the cache', async () => {
    const origin = createOrigin()
    const completionKey = 'notify-web:v4:/:completion:cold'
    origin.storage.set(completionKey, '5')
    const sender = new TestPage(origin, moduleSource)
    const receiver = new TestPage(origin, moduleSource)
    try {
      assert.equal(origin.storage.get(completionKey), '5')
      assert.equal(await sender.state.confirmCompletion('cold', 3), 5)
      assert.equal(origin.storage.get(completionKey), '5')
      await flush()
      assert.equal(receiver.state.readCompletion('cold'), 5)
      assert.ok(receiver.messages.some(message => message.type === 'completion-confirmed'
        && message.sessionId === 'cold' && message.sourceSeq === 5))
      assert.equal(receiver.messages.some(message => message.type === 'completion-confirmed'
        && message.sessionId === 'cold' && message.sourceSeq === 3), false)
      assert.equal(sender.messages.length, 0)
    } finally {
      sender.dispose()
      receiver.dispose()
    }
  })

  it('re-reads the durable max under the shared short lock with peer delivery paused', async () => {
    const origin = createOrigin()
    const completionKey = 'notify-web:v4:/:completion:cold-lock'
    origin.storage.set(completionKey, '5')
    const first = new TestPage(origin, moduleSource, { broadcastChannel: false })
    const second = new TestPage(origin, moduleSource, { broadcastChannel: false })
    try {
      // Keep the shared storage and short lock, but stop storage-event fan-out
      // so neither page's cache can be warmed by the other.
      origin.pages.delete(first)
      origin.pages.delete(second)
      const [left, right] = await Promise.all([
        first.state.confirmCompletion('cold-lock', 3),
        second.state.confirmCompletion('cold-lock', 3),
      ])
      assert.deepEqual([left, right], [5, 5])
      assert.equal(origin.storage.get(completionKey), '5')
      assert.equal(first.state.readCompletion('cold-lock'), 5)
      assert.equal(second.state.readCompletion('cold-lock'), 5)
      assert.equal(first.messages.length, 0)
      assert.equal(second.messages.length, 0)
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it('reads storage inside the short-lock callback after the stored max advances during the wait', async () => {
    const origin = createOrigin()
    const completionKey = 'notify-web:v4:/:completion:cold-wait'
    origin.storage.set(completionKey, '3')
    const page = new TestPage(origin, moduleSource, { broadcastChannel: false })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const held = origin.locks.request('notify-web:v4:/:confirm', { mode: 'exclusive' }, () => gate)
    try {
      await flush()
      const pending = page.state.confirmCompletion('cold-wait', 3)
      origin.storage.set(completionKey, '5')
      release()
      await held
      assert.equal(await pending, 5)
      assert.equal(origin.storage.get(completionKey), '5')
      assert.equal(page.messages.length, 0)
    } finally {
      page.dispose()
    }
  })
})

describe('L3 notify-web state: request records', () => {
  it('keeps click confirmation and receipt separate and retains both until forget', async () => {
    const origin = createOrigin()
    const first = new TestPage(origin, moduleSource)
    const second = new TestPage(origin, moduleSource)
    const request: DismissedRequest = { id: QUESTION_ID, sessionId: SESSION, kind: 'question' }
    try {
      first.state.writeReceipt(QUESTION_ID, SESSION)
      assert.equal(first.state.readReceipt(QUESTION_ID), true)
      assert.equal(first.state.readDismissedRequest(QUESTION_ID), undefined)
      await flush()
      assert.ok(second.messages.some(message => message.type === 'question-received' && message.id === QUESTION_ID))
      assert.equal(second.state.readReceipt(QUESTION_ID), true)

      first.state.confirmRequest(request)
      assert.deepEqual(plain(first.state.readDismissedRequest(QUESTION_ID)), request)
      assert.equal(first.state.readReceipt(QUESTION_ID), true)
      await flush()
      assert.ok(second.messages.some(message => message.type === 'request-dismissed' && message.id === QUESTION_ID))
      assert.deepEqual(plain(second.state.readDismissedRequest(QUESTION_ID)), request)

      const dismissMessages = second.messages.filter(message => message.type === 'request-dismissed').length
      first.state.confirmRequest(request)
      await flush()
      assert.equal(second.messages.filter(message => message.type === 'request-dismissed').length, dismissMessages)

      const dismissStorageKey = `notify-web:v4:/:dismiss:${QUESTION_ID}`
      const receiptStorageKey = `notify-web:v4:/:receipt:${QUESTION_ID}`
      assert.equal(origin.storage.has(dismissStorageKey), true)
      assert.equal(origin.storage.has(receiptStorageKey), true)

      first.state.publishRequestTerminal(request)
      await flush()
      assert.ok(second.messages.some(message => message.type === 'request-withdrawn' && message.id === QUESTION_ID))
      assert.deepEqual(plain(first.state.readDismissedRequest(QUESTION_ID)), request)
      assert.equal(first.state.readReceipt(QUESTION_ID), true)
      assert.equal(origin.storage.has(dismissStorageKey), true)
      assert.equal(origin.storage.has(receiptStorageKey), true)

      first.state.writeReceipt(`${SESSION}:question:independent-approval`, SESSION)
      first.state.forgetRequest(QUESTION_ID)
      assert.equal(first.state.readDismissedRequest(QUESTION_ID), undefined)
      assert.equal(first.state.readReceipt(QUESTION_ID), false)
      assert.equal(origin.storage.has(dismissStorageKey), false)
      assert.equal(origin.storage.has(receiptStorageKey), false)
      assert.equal(first.state.readReceipt(`${SESSION}:question:independent-approval`), true)
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  it('accepts a legacy canonical request id for click confirmation', () => {
    const origin = createOrigin()
    const page = new TestPage(origin, moduleSource)
    const request: DismissedRequest = { id: LEGACY_ID, sessionId: SESSION, kind: 'question' }
    try {
      page.state.writeReceipt(LEGACY_ID, SESSION)
      page.state.confirmRequest(request)
      assert.equal(page.state.readReceipt(LEGACY_ID), true)
      assert.deepEqual(plain(page.state.readDismissedRequest(LEGACY_ID)), request)
    } finally {
      page.dispose()
    }
  })

  it('keeps separate questions and approvals in one session independent', () => {
    const origin = createOrigin()
    const page = new TestPage(origin, moduleSource)
    const first: DismissedRequest = { id: `${SESSION}:question:call-a`, sessionId: SESSION, kind: 'question' }
    const second: DismissedRequest = { id: `${SESSION}:question:call-b`, sessionId: SESSION, kind: 'question' }
    const approval: DismissedRequest = { id: APPROVAL_ID, sessionId: SESSION, kind: 'approval' }
    try {
      page.state.writeReceipt(first.id, SESSION)
      page.state.confirmRequest(first)
      assert.deepEqual(plain(page.state.readDismissedRequest(first.id)), first)
      assert.equal(page.state.readDismissedRequest(second.id), undefined)
      assert.equal(page.state.readDismissedRequest(approval.id), undefined)

      page.state.writeReceipt(second.id, SESSION)
      page.state.confirmRequest(second)
      page.state.confirmRequest(approval)
      page.state.forgetRequest(first.id)
      assert.equal(page.state.readDismissedRequest(first.id), undefined)
      assert.equal(page.state.readReceipt(first.id), false)
      assert.deepEqual(plain(page.state.readDismissedRequest(second.id)), second)
      assert.deepEqual(plain(page.state.readDismissedRequest(approval.id)), approval)
      assert.equal(page.state.readReceipt(second.id), true)
    } finally {
      page.dispose()
    }
  })

  it('keeps records out of notification lifecycle and follows the v4 namespace', async () => {
    const origin = createOrigin('/app/')
    const page = new TestPage(origin, moduleSource)
    try {
      assert.deepEqual([...origin.channels].map(channel => channel.name), ['notify-web:v4:/app/:events'])
      await page.state.confirmCompletion('session-e', 1)
      assert.deepEqual(origin.locks.requests, ['notify-web:v4:/app/:confirm'])
      assert.ok(origin.storage.has('notify-web:v4:/app/:completion:session-e'))
      assert.equal(page.messages.length, 0)
    } finally {
      page.dispose()
    }
  })

  it('writes a required JSON owner, keeps a legacy flag as an ownerless fact and upgrades it', () => {
    const origin = createOrigin()
    const receiptKey = `notify-web:v4:/:receipt:${QUESTION_ID}`
    origin.storage.set(receiptKey, '1')
    const page = new TestPage(origin, moduleSource)
    try {
      assert.equal(page.state.readReceipt(QUESTION_ID), true)
      assert.equal(page.state.readReceiptSession(QUESTION_ID), undefined)
      assert.equal(origin.storage.has(receiptKey), true)
      assert.deepEqual(plain(page.state.listRequestRecords()), [{
        id: QUESTION_ID, kind: 'question', received: true, dismissed: false,
      }])

      page.state.writeReceipt(QUESTION_ID, SESSION)
      assert.equal(origin.storage.get(receiptKey), JSON.stringify({ sessionId: SESSION }))
      assert.equal(page.state.readReceiptSession(QUESTION_ID), SESSION)
      assert.deepEqual(plain(page.state.listRequestRecords()), [{
        id: QUESTION_ID, sessionId: SESSION, kind: 'question', received: true, dismissed: false,
      }])

      // A mismatched owner is a transport/programming error, never a retarget.
      page.state.writeReceipt(QUESTION_ID, 'another-session')
      assert.equal(page.state.readReceiptSession(QUESTION_ID), SESSION)
      assert.equal(JSON.parse(origin.storage.get(receiptKey) ?? '{}').sessionId, SESSION)
    } finally {
      page.dispose()
    }
  })

  it('reports malformed historical receipt and dismiss values without deleting them', () => {
    const origin = createOrigin()
    const malformedReceipt = `notify-web:v4:/:receipt:${SESSION}:question:broken`
    const malformedDismiss = `notify-web:v4:/:dismiss:${SESSION}:question:broken-dismiss`
    origin.storage.set(malformedReceipt, '{"sessionId":')
    origin.storage.set(malformedDismiss, '{"id":')
    const page = new TestPage(origin, moduleSource)
    try {
      assert.equal(page.state.readReceipt(`${SESSION}:question:broken`), false)
      assert.deepEqual(plain(page.state.listRequestRecords()), [])
      assert.equal(origin.storage.get(malformedReceipt), '{"sessionId":')
      assert.equal(origin.storage.get(malformedDismiss), '{"id":')
      assert.ok(page.warnings.some(warning => warning.includes('malformed')))
    } finally {
      page.dispose()
    }
  })

  it('rejects a wrong explicit receipt owner without dropping the stored value', () => {
    const origin = createOrigin()
    const receiptKey = `notify-web:v4:/:receipt:${QUESTION_ID}`
    const wrongOwner = JSON.stringify({ sessionId: 'other' })
    origin.storage.set(receiptKey, wrongOwner)
    const page = new TestPage(origin, moduleSource)
    try {
      assert.equal(page.state.readReceipt(QUESTION_ID), false)
      assert.equal(page.state.readReceiptSession(QUESTION_ID), undefined)
      assert.deepEqual(plain(page.state.listRequestRecords()), [])
      assert.equal(origin.storage.get(receiptKey), wrongOwner)
      assert.ok(page.warnings.some(warning => warning.includes('malformed')))

      // A real Remote callback carrying the owner repairs the record.
      page.state.writeReceipt(QUESTION_ID, SESSION)
      assert.equal(page.state.readReceipt(QUESTION_ID), true)
      assert.equal(page.state.readReceiptSession(QUESTION_ID), SESSION)
      assert.equal(origin.storage.get(receiptKey), JSON.stringify({ sessionId: SESSION }))
      assert.deepEqual(plain(page.state.listRequestRecords()), [{
        id: QUESTION_ID, sessionId: SESSION, kind: 'question', received: true, dismissed: false,
      }])
    } finally {
      page.dispose()
    }
  })

  it('enumerates and merges request records written by an earlier page', () => {
    const origin = createOrigin()
    const receipt = `${SESSION}:question:recovered`
    const dismissal = `${SESSION}:question:recovered-dismiss`
    const approval = `${SESSION}:approval:recovered-approval`
    origin.storage.set(`notify-web:v4:/:receipt:${receipt}`, JSON.stringify({ sessionId: SESSION }))
    origin.storage.set(`notify-web:v4:/:dismiss:${dismissal}`,
      JSON.stringify({ id: dismissal, sessionId: SESSION, kind: 'question' }))
    origin.storage.set(`notify-web:v4:/:dismiss:${approval}`,
      JSON.stringify({ id: approval, sessionId: SESSION, kind: 'approval' }))
    // A canonical approval id is not a question receipt and must not be guessed.
    origin.storage.set(`notify-web:v4:/:receipt:${approval}`, JSON.stringify({ sessionId: SESSION }))
    const page = new TestPage(origin, moduleSource)
    try {
      assert.deepEqual(plain(page.state.listRequestRecords()), [
        { id: approval, sessionId: SESSION, kind: 'approval', received: false, dismissed: true },
        { id: receipt, sessionId: SESSION, kind: 'question', received: true, dismissed: false },
        { id: dismissal, sessionId: SESSION, kind: 'question', received: false, dismissed: true },
      ])
      assert.equal(origin.storage.has(`notify-web:v4:/:receipt:${approval}`), true)
      assert.equal(page.warnings.some(warning => warning.includes('malformed')), true)
    } finally {
      page.dispose()
    }
  })
})

describe('L3 notify-web state: fallback and failure boundaries', () => {
  const mixedCases: Array<{ name: string; sender: PageOptions; receiver: PageOptions }> = [
    { name: 'no-bc-to-bc', sender: { broadcastChannel: false }, receiver: {} },
    { name: 'bc-to-no-bc', sender: {}, receiver: { broadcastChannel: false } },
    { name: 'constructor-failure-to-bc', sender: { broadcastChannelFailure: 'constructor' }, receiver: {} },
    { name: 'post-failure-to-bc', sender: { broadcastChannelFailure: 'post' }, receiver: {} },
  ]

  for (const testCase of mixedCases) {
    it(`delivers every peer message across mixed transports: ${testCase.name}`, async () => {
      const origin = createOrigin()
      const sender = new TestPage(origin, moduleSource, testCase.sender)
      const receiver = new TestPage(origin, moduleSource, testCase.receiver)
      const request: DismissedRequest = { id: QUESTION_ID, sessionId: SESSION, kind: 'question' }
      try {
        assert.equal(sender.storageListenerCount(), 1)
        assert.equal(receiver.storageListenerCount(), 1)
        assert.equal(await sender.state.confirmCompletion('mixed', 4), 4)
        sender.state.writeReceipt(QUESTION_ID, SESSION)
        sender.state.confirmRequest(request)
        sender.state.publishRequestTerminal(request)
        await flush()

        assert.ok(receiver.messages.some(message => message.type === 'completion-confirmed'
          && message.sessionId === 'mixed' && message.sourceSeq === 4))
        assert.ok(receiver.messages.some(message => message.type === 'question-received' && message.id === QUESTION_ID))
        assert.ok(receiver.messages.some(message => message.type === 'request-dismissed' && message.id === QUESTION_ID))
        assert.ok(receiver.messages.some(message => message.type === 'request-withdrawn' && message.id === QUESTION_ID))
        assert.equal(receiver.state.readCompletion('mixed'), 4)
        assert.equal(receiver.state.readReceipt(QUESTION_ID), true)
        assert.deepEqual(plain(receiver.state.readDismissedRequest(QUESTION_ID)), request)
        assert.equal(sender.messages.length, 0, 'a page must not receive its own message')

        if (testCase.sender.broadcastChannelFailure === 'constructor') {
          assert.ok(sender.warnings.some(warning => warning.includes('broadcast channel is unavailable')))
        }
        if (testCase.sender.broadcastChannelFailure === 'post') {
          assert.ok(sender.warnings.some(warning => warning.includes('broadcast channel send failed')))
        }

        receiver.dispose()
        assert.equal(receiver.storageListenerCount(), 0)
        const received = receiver.messages.length
        sender.state.writeReceipt(`${SESSION}:question:after-dispose`, SESSION)
        sender.state.publishRequestTerminal({ id: `${SESSION}:question:after-dispose`, sessionId: SESSION, kind: 'question' })
        await flush()
        assert.equal(receiver.messages.length, received)
      } finally {
        sender.dispose()
        receiver.dispose()
      }
    })
  }

  it('routes every peer message through storage events when BroadcastChannel is absent', async () => {
    const origin = createOrigin()
    const first = new TestPage(origin, moduleSource, { broadcastChannel: false })
    const second = new TestPage(origin, moduleSource, { broadcastChannel: false })
    const request: DismissedRequest = { id: QUESTION_ID, sessionId: SESSION, kind: 'question' }
    try {
      assert.equal(origin.channels.size, 0)
      assert.equal(first.storageListenerCount(), 1)
      await first.state.confirmCompletion('fallback', 4)
      await flush()
      assert.equal(second.state.readCompletion('fallback'), 4)
      assert.ok(second.messages.some(message => message.type === 'completion-confirmed' && message.sourceSeq === 4))

      first.state.writeReceipt(QUESTION_ID, SESSION)
      await flush()
      assert.equal(second.state.readReceipt(QUESTION_ID), true)
      assert.ok(second.messages.some(message => message.type === 'question-received' && message.id === QUESTION_ID))

      first.state.confirmRequest(request)
      await flush()
      assert.deepEqual(plain(second.state.readDismissedRequest(QUESTION_ID)), request)
      assert.ok(second.messages.some(message => message.type === 'request-dismissed' && message.id === QUESTION_ID))

      first.state.publishRequestTerminal(request)
      await flush()
      assert.ok(second.messages.some(message => message.type === 'request-withdrawn' && message.id === QUESTION_ID))
      assert.deepEqual(plain(second.state.readDismissedRequest(QUESTION_ID)), request)
      assert.equal(first.messages.length, 0, 'a page must not receive its own storage event')
    } finally {
      first.dispose()
      second.dispose()
    }
  })

  for (const failure of ['read-write', 'write'] as const) {
    it(`keeps this page usable, diagnoses once and still broadcasts when storage is ${failure}`, async () => {
      const origin = createOrigin()
      const broken = new TestPage(origin, moduleSource, { storageFailure: failure })
      const healthy = new TestPage(origin, moduleSource)
      const request: DismissedRequest = { id: QUESTION_ID, sessionId: SESSION, kind: 'question' }
      try {
        assert.equal(await broken.state.confirmCompletion('failure', 3), 3)
        await flush()
        assert.equal(broken.state.readCompletion('failure'), 3)
        assert.equal(healthy.state.readCompletion('failure'), 3)
        assert.equal(broken.warnings.filter(warning => warning.includes('storage')).length, 1)

        broken.state.writeReceipt(QUESTION_ID, SESSION)
        assert.equal(broken.state.readReceipt(QUESTION_ID), true)
        broken.state.confirmRequest(request)
        assert.deepEqual(plain(broken.state.readDismissedRequest(QUESTION_ID)), request)
        await flush()
        assert.equal(healthy.state.readReceipt(QUESTION_ID), true)
        assert.deepEqual(plain(healthy.state.readDismissedRequest(QUESTION_ID)), request)
        assert.equal(broken.warnings.filter(warning => warning.includes('storage')).length, 1)
      } finally {
        broken.dispose()
        healthy.dispose()
      }
    })
  }

  it('closes its own channel and removes the storage listener on dispose', async () => {
    const origin = createOrigin()
    const first = new TestPage(origin, moduleSource)
    const second = new TestPage(origin, moduleSource)
    try {
      assert.equal(origin.channels.size, 2)
      assert.equal(first.storageListenerCount(), 1)
      first.dispose()
      assert.equal(origin.channels.size, 1)
      assert.equal(first.storageListenerCount(), 0)
      const received = first.messages.length
      await second.state.confirmCompletion('disposed', 6)
      await flush()
      assert.equal(first.messages.length, received)
    } finally {
      first.dispose()
      second.dispose()
    }

    const fallbackOrigin = createOrigin()
    const fallback = new TestPage(fallbackOrigin, moduleSource, { broadcastChannel: false })
    try {
      assert.equal(fallback.storageListenerCount(), 1)
      fallback.dispose()
      assert.equal(fallback.storageListenerCount(), 0)
    } finally {
      fallback.dispose()
    }
  })
})
