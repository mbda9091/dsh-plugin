import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import { detachedSession, MemorySessionData } from '../../../common/harness/session-data.js'
import { type Session, SessionId } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '@mbda9091/notify-web'
import vm from 'node:vm'
import type { MessagePort } from 'node:worker_threads'

/**
 * L3: the Web Host notification broker.
 *
 * The test drives the exact route the plugin registers on DSH Connection and
 * reads the SSE response directly, so no HTTP server or browser is involved.
 */

interface FakeAgent {
  readonly session: Session
  readonly status: 'idle'
  readonly inbox: { nextTurn: never[]; nextStep: never[] }
  whenIdle(): Promise<void>
}

interface Route {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: string
  readonly fetch: (request: Request) => Promise<Response>
}

interface Frame {
  readonly event: string
  readonly data: unknown
}

function agents(): { get(id: string): FakeAgent | undefined; list(): FakeAgent[] } {
  const root: FakeAgent = { session: detachedSession(SessionId('root')), status: 'idle', inbox: { nextTurn: [], nextStep: [] }, whenIdle: async () => {} }
  const sub: FakeAgent = { ...root, session: detachedSession(SessionId('sub'), { ...root.session.header, id: SessionId('sub'), origin: 'subagent' }) }
  return {
    get: id => [root, sub].find(agent => agent.session.id === id),
    list: () => [root, sub],
  }
}

function createHost(): {
  ctx: Context
  emit(event: string, ...args: unknown[]): void
  ask(request: unknown, next: () => Promise<unknown>): Promise<unknown>
  route(path?: string): Route
  session: Session
  rootAgent: FakeAgent
  subAgent: FakeAgent
  dispose(): void
} {
  const listeners: Array<{ event: string; handler: (...args: unknown[]) => unknown }> = []
  const disposers: Array<() => void> = []
  const agentRegistry = agents()
  const projectionCtx = new Context()
  new MemorySessionData(projectionCtx)
  const projections = new SessionProjectionRegistry(projectionCtx)
  const routes = new Map<string, Route>()
  const connection = {
    fetch: {
      register(value: Route) {
        routes.set(value.path, value)
        return async () => {}
      },
    },
  }
  const ctx = {
    get(name: string) {
      if (name === 'agents') return agentRegistry
      if (name === 'sessionProjections') return projections
      if (name === 'connection') return connection
      if (name === 'profileContext') return { startedBundles: ['@deepseek-ai/dsh-web-app'] }
      return undefined
    },
    on(event: string, handler: (...args: unknown[]) => unknown) {
      listeners.push({ event, handler })
      return () => {
        const index = listeners.findIndex((item) => item.event === event && item.handler === handler)
        if (index !== -1) listeners.splice(index, 1)
      }
    },
    effect(callback: () => () => void) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
  }
  return {
    ctx: ctx as unknown as Context,
    session: agentRegistry.list()[0]!.session,
    rootAgent: agentRegistry.list()[0]!,
    subAgent: agentRegistry.list()[1]!,
    emit(event, ...args) {
      for (const listener of listeners.filter((item) => item.event === event)) listener.handler(...args)
    },
    ask(request, next) {
      const listener = listeners.find(item => item.event === 'user-questions/request')
      assert.ok(listener !== undefined, 'legacy user-questions hook must be registered')
      return listener.handler.call({}, request, next) as Promise<unknown>
    },
    route(path = '/api/notify-web/events') {
      const route = routes.get(path)
      assert.ok(route !== undefined, 'SSE route must be registered')
      return route
    },
    dispose() {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      for (const listener of [...listeners]) {
        const index = listeners.indexOf(listener)
        if (index !== -1) listeners.splice(index, 1)
      }
    },
  }
}

function approvalAsked(id: string, seq = 1): unknown {
  return { type: 'approval/asked', seq, time: 1_000, data: { id, toolName: 'pwsh', reason: 'need' } }
}

function turnEnd(seq = 2): unknown {
  return { type: 'turn/end', seq, time: 1_001, data: { turn: 1, reason: { kind: 'completed' } } }
}

class SseReader {
  private buffer = ''
  private readonly decoder = new TextDecoder()
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly frames: Frame[] = []

  constructor(response: Response) {
    assert.ok(response.body !== null)
    this.reader = response.body.getReader()
  }

  async next(count = 1): Promise<Frame[]> {
    while (this.frames.length < count) {
      const { done, value } = await this.reader.read()
      if (done) break
      this.buffer += this.decoder.decode(value, { stream: true })
      let boundary = this.buffer.indexOf('\n\n')
      while (boundary >= 0) {
        this.frames.push(this.parse(this.buffer.slice(0, boundary)))
        this.buffer = this.buffer.slice(boundary + 2)
        boundary = this.buffer.indexOf('\n\n')
      }
    }
    return this.frames.splice(0, count)
  }

  async cancel(): Promise<void> {
    await this.reader.cancel()
  }

  private parse(frame: string): Frame {
    let event = 'message'
    const data: string[] = []
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    return { event, data: data.length === 0 ? undefined : JSON.parse(data.join('\n')) as unknown }
  }
}

function protocolRequest(input: string, init?: RequestInit): Request {
  const url = new URL(input)
  url.searchParams.set('protocol', '4')
  return new Request(url, init)
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('L3 notify-web host: SSE route', () => {
  it('serves a worker that closes before opening and reuses a live page', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx)
    const response = await host.route('/api/notify-web/worker.js').fetch(new Request('http://localhost/api/notify-web/worker.js'))
    assert.match(response.headers.get('content-type')!, /javascript/)
    const handlers = new Map<string, (event: unknown) => void>()
    const calls: string[] = []
    let windows: Array<{ url: string; focus(): Promise<void>; postMessage(data: unknown, ports: MessagePort[]): void }> = []
    const scope = {
      location: { href: 'http://localhost/nested/api/notify-web/worker.js' },
      addEventListener: (name: string, callback: (event: unknown) => void) => handlers.set(name, callback),
      clients: { matchAll: async () => windows, openWindow: async (url: string) => { calls.push(url) } },
    }
    vm.runInNewContext(await response.text(), { self: scope, URL, MessageChannel, setTimeout, clearTimeout })
    async function click() {
      let work: Promise<void> | undefined
      handlers.get('notificationclick')!({
        notification: { data: { id: 'test:question:1', sessionId: 'test-session' }, close: () => calls.push('close') },
        waitUntil: (value: Promise<void>) => { work = value },
      })
      assert.equal(calls.at(-1), 'close', 'close synchronously, before navigation')
      await work
    }
    await click()
    assert.deepEqual(calls, ['close', 'http://localhost/nested/?notify-web-session=test-session&notify-web-id=test%3Aquestion%3A1'])
    windows = [{ url: 'http://localhost/nested/', focus: async () => { calls.push('focus') },
      postMessage: (_data, ports) => { calls.push('message'); ports[0]!.postMessage('opened'); ports[0]!.close() } }]
    calls.length = 0
    await click()
    assert.deepEqual(calls, ['close', 'focus', 'message'])
  })
  it('exposes the question switch to the receiving page without session data', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx, { notifyOnQuestion: false })
    const response = await host.route('/api/notify-web/options').fetch(new Request('http://localhost/api/notify-web/options'))
    assert.deepEqual(await response.json(), { version: 4, notifyOnQuestion: false, replayWindowMs: 120000 })
    assert.equal(response.headers.get('cache-control'), 'no-store')
  })
  it('rejects legacy clients before sending notifications they cannot understand', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx)
    for (const query of ['', '?protocol=1', '?protocol=3']) {
      const response = await host.route().fetch(new Request(`http://localhost/api/notify-web/events${query}`))
      assert.equal(response.status, 426)
      await response.body?.cancel()
    }
  })
  it('never replays an answered question, even when its show remains in the cache', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx)
    const connect = async (query = '') => {
      const reader = new SseReader(await host.route().fetch(protocolRequest(`http://localhost/api/notify-web/events${query}`)))
      const [frame] = await reader.next()
      await reader.cancel()
      return frame?.data as { epoch: string; seq: number; pending: Array<{ kind: string }>; replay: Array<{ type: string; kind: string }> }
    }
    const initial = await connect()
    const call = host.session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('question'),
      name: 'ask_user_question', arguments: '{"questions":[{"id":"q","question":"Which?"}]}' })
    host.emit('session/event', host.session, call)
    assert.deepEqual((await connect()).pending.map(item => item.kind), ['question'])
    const answer = host.session.append('tool/result', { turn: 1, step: 1, message: {
      id: MessageId('answer'), role: 'tool', source: { kind: 'tool', callId: ToolCallId('question') },
      toolCallId: ToolCallId('question'), content: [{ type: 'text', text: '{"answers":[]}' }],
    } }, { surfaceOp: 'append' })
    host.emit('session/event', host.session, answer)
    const replay = await connect(`?epoch=${initial.epoch}&seq=0`)
    assert.deepEqual(replay.pending, [])
    assert.deepEqual(replay.replay.map(item => [item.type, item.kind]), [['withdraw', 'question']])
  })

  it('can disable questions without disabling existing completion notifications', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx, { notifyOnQuestion: false })
    const reader = new SseReader(await host.route().fetch(protocolRequest('http://localhost/api/notify-web/events')))
    await reader.next()
    host.emit('session/event', host.session, host.session.append('tool/call', { turn: 1, step: 1,
      callId: ToolCallId('off'), name: 'ask_user_question', arguments: '{"questions":[{"id":"q","question":"Hidden?"}]}' }))
    host.emit('session/event', host.session, turnEnd())
    const [frame] = await reader.next()
    assert.equal((frame?.data as { update: { kind: string } }).update.kind, 'turn-end')
    await reader.cancel()
  })

  it('expires idle replay entries before reconnect while keeping current pending approvals', async (t) => {
    let now = 1_000
    t.mock.method(Date, 'now', () => now)
    const host = createHost()
    t.after(() => host.dispose())
    await apply(host.ctx, { approvalDelayMs: 0, replayWindowMs: 100 })
    const route = host.route()
    const first = new SseReader(await route.fetch(protocolRequest('http://localhost/api/notify-web/events')))
    const [initial] = await first.next()
    const epoch = (initial?.data as { epoch: string }).epoch
    await first.cancel()
    host.emit('session/event', host.session, approvalAsked('pending'))
    await delay(10)
    host.emit('session/event', host.session, turnEnd(2))
    await setImmediate() // Completion is published after root retirement.
    const resume = async (): Promise<{ reset: boolean; replay: unknown[]; pending: Array<{ id: string }> }> => {
      const reader = new SseReader(await route.fetch(protocolRequest(`http://localhost/api/notify-web/events?epoch=${epoch}&seq=0`)))
      const [frame] = await reader.next()
      await reader.cancel()
      return frame?.data as { reset: boolean; replay: unknown[]; pending: Array<{ id: string }> }
    }
    now += 50
    const recent = await resume()
    assert.equal(recent.reset, false)
    assert.equal(recent.replay.length, 2)
    now += 51 // No broadcasts or heartbeat pruning between these two requests.
    const expired = await resume()
    assert.equal(expired.reset, true)
    assert.deepEqual(expired.replay, [])
    assert.deepEqual(expired.pending.map((update) => update.id), ['root:approval:pending'])
  })

  it('attaches one legacy identity, streams the candidate, and withdraws after the real answer', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx)
    const reader = new SseReader(await host.route().fetch(protocolRequest('http://127.0.0.1/api/notify-web/events')))
    const [initial] = await reader.next()
    const initialSync = initial?.data as { version: number; epoch: string }
    assert.equal(initialSync.version, 4)
    const request: Record<string, unknown> = {
      questions: [{ id: 'q', question: '  Which\n option?  ' }],
      agent: host.rootAgent,
      signal: new AbortController().signal,
    }
    let release!: (value: unknown) => void
    const settled = new Promise(resolve => { release = resolve })
    let nextCalls = 0
    const pending = host.ask(request, () => {
      nextCalls += 1
      // The identity must be visible before the waterfall continues, so the
      // Remote page receives it with the same request object.
      const attached = request.__notifyWeb as { protocol: number; hostEpoch: string; requestId: string }
      assert.equal(attached.protocol, 4)
      assert.equal(typeof attached.hostEpoch, 'string')
      assert.equal(typeof attached.requestId, 'string')
      return settled
    })
    assert.equal(nextCalls, 1)
    const metadata = request.__notifyWeb as { protocol: number; hostEpoch: string; requestId: string }
    assert.deepEqual(Object.keys(metadata).sort(), ['hostEpoch', 'protocol', 'requestId'])
    assert.equal(Object.getOwnPropertyDescriptor(request, '__notifyWeb')?.enumerable, true)
    assert.equal(metadata.protocol, 4)
    assert.match(metadata.hostEpoch, /^[0-9a-f-]{36}$/u)
    assert.match(metadata.requestId, /^[0-9a-f-]{36}$/u)
    const id = `root:question-request:${metadata.hostEpoch}:${metadata.requestId}`

    const [showFrame] = await reader.next()
    const show = showFrame?.data as { version: number; seq: number; update: Record<string, unknown> }
    assert.equal(show.version, 4)
    assert.equal(show.seq, 1)
    assert.deepEqual(show.update, {
      type: 'show', kind: 'question', id, sessionId: 'root', at: show.update['at'],
      question: 'Which option?', hostEpoch: metadata.hostEpoch, requestId: metadata.requestId,
    })
    assert.equal('seq' in show.update, false, 'legacy shows must not fake a source seq')

    const pendingReader = new SseReader(await host.route().fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${initialSync.epoch}&seq=0`)))
    const [pendingSync] = await pendingReader.next()
    const pendingData = pendingSync?.data as { pending: Array<{ id: string; seq?: number }>; replay: Array<{ id: string; type: string }> }
    assert.deepEqual(pendingData.pending.map(item => item.id), [id])
    assert.equal('seq' in pendingData.pending[0]!, false)
    assert.deepEqual(pendingData.replay.map(item => [item.type, item.id]), [['show', id]])
    await pendingReader.cancel()

    const answer = { answers: [{ id: 'q', selected: ['A'] }] }
    release(answer)
    assert.deepEqual(await pending, answer, 'the original answer must pass through')
    const [withdrawFrame] = await reader.next()
    const withdraw = withdrawFrame?.data as { seq: number; update: Record<string, unknown> }
    assert.equal(withdraw.seq, 2)
    assert.deepEqual(withdraw.update, {
      type: 'withdraw', kind: 'question', id, sessionId: 'root', at: withdraw.update['at'],
      hostEpoch: metadata.hostEpoch, requestId: metadata.requestId,
    })

    const replayReader = new SseReader(await host.route().fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${initialSync.epoch}&seq=0`)))
    const [replaySync] = await replayReader.next()
    const replayData = replaySync?.data as { pending: unknown[]; replay: Array<{ type: string; id: string }> }
    assert.deepEqual(replayData.pending, [])
    assert.deepEqual(replayData.replay.map(item => [item.type, item.id]), [['withdraw', id]])
    await replayReader.cancel()
    await reader.cancel()
  })

  it('keeps two concurrent legacy questions independent in one Session', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx)
    const reader = new SseReader(await host.route().fetch(protocolRequest('http://127.0.0.1/api/notify-web/events')))
    const [initial] = await reader.next()
    const epoch = (initial?.data as { epoch: string }).epoch
    const makeRequest = () => {
      const request: Record<string, unknown> = {
        questions: [{ id: 'q', question: 'Concurrent?' }],
        agent: host.rootAgent,
        signal: new AbortController().signal,
      }
      return request
    }
    let releaseFirst!: (value: unknown) => void
    let releaseSecond!: (value: unknown) => void
    const firstGate = new Promise(resolve => { releaseFirst = resolve })
    const secondGate = new Promise(resolve => { releaseSecond = resolve })
    const firstRequest = makeRequest()
    const secondRequest = makeRequest()
    const firstPending = host.ask(firstRequest, () => firstGate)
    const secondPending = host.ask(secondRequest, () => secondGate)
    const firstMeta = firstRequest.__notifyWeb as { hostEpoch: string; requestId: string }
    const secondMeta = secondRequest.__notifyWeb as { hostEpoch: string; requestId: string }
    assert.equal(firstMeta.hostEpoch, epoch)
    assert.equal(secondMeta.hostEpoch, epoch)
    assert.notEqual(firstMeta.requestId, secondMeta.requestId)
    const firstId = `root:question-request:${firstMeta.hostEpoch}:${firstMeta.requestId}`
    const secondId = `root:question-request:${secondMeta.hostEpoch}:${secondMeta.requestId}`

    const [firstShow, secondShow] = await reader.next(2)
    assert.deepEqual(
      [firstShow?.data, secondShow?.data].map(frame => (frame as { update: { id: string } }).update.id),
      [firstId, secondId],
    )
    const pendingReader = new SseReader(await host.route().fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${epoch}&seq=0`)))
    const [pendingFrame] = await pendingReader.next()
    assert.deepEqual(
      (pendingFrame?.data as { pending: Array<{ id: string }> }).pending.map(item => item.id).sort(),
      [firstId, secondId].sort(),
    )
    await pendingReader.cancel()

    releaseFirst({ answers: [] })
    assert.deepEqual(await firstPending, { answers: [] })
    const [firstWithdraw] = await reader.next()
    assert.equal((firstWithdraw?.data as { update: { id: string } }).update.id, firstId)
    const stillPending = new SseReader(await host.route().fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${epoch}&seq=0`)))
    const [stillPendingFrame] = await stillPending.next()
    assert.deepEqual(
      (stillPendingFrame?.data as { pending: Array<{ id: string }> }).pending.map(item => item.id),
      [secondId],
    )
    await stillPending.cancel()

    releaseSecond({ answers: [] })
    assert.deepEqual(await secondPending, { answers: [] })
    const [secondWithdraw] = await reader.next()
    assert.equal((secondWithdraw?.data as { update: { id: string } }).update.id, secondId)
    await reader.cancel()
  })

  it('filters legacy candidates by root, intent, wait, and attachability without changing next', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx)
    const reader = new SseReader(await host.route().fetch(protocolRequest('http://127.0.0.1/api/notify-web/events')))
    const [initial] = await reader.next()
    const epoch = (initial?.data as { epoch: string }).epoch
    const next = async () => ({ answers: [] })
    const cases: Array<[string, Record<string, unknown>]> = [
      ['non-root', { questions: [{ id: 'q', question: 'Sub?' }], agent: host.subAgent }],
      ['approval intent', { questions: [{ id: 'q', question: 'Approve?', intent: {
        kind: 'approval', approve: 'A', reject: 'B', detail: 'scope',
      } }], agent: host.rootAgent }],
      ['foreground wait', { questions: [{ id: 'q', question: 'Timed?' }], agent: host.rootAgent,
        wait: { callId: 'call-1', timed: true } }],
      ['missing agent', { questions: [{ id: 'q', question: 'Ownerless?' }] }],
    ]
    for (const [name, request] of cases) {
      let calls = 0
      const result = await host.ask(request, () => { calls += 1; return next() })
      assert.deepEqual(result, { answers: [] }, name)
      assert.equal(calls, 1, name)
      assert.equal('__notifyWeb' in request, false, `${name} must not be attached`)
    }
    const conflicting = { questions: [{ id: 'q', question: 'Conflict?' }], agent: host.rootAgent,
      __notifyWeb: { protocol: 4, hostEpoch: 'foreign', requestId: 'foreign' } }
    let conflictCalls = 0
    assert.deepEqual(await host.ask(conflicting, () => { conflictCalls += 1; return next() }), { answers: [] })
    assert.equal(conflictCalls, 1)
    assert.deepEqual(conflicting.__notifyWeb, { protocol: 4, hostEpoch: 'foreign', requestId: 'foreign' },
      'a foreign producer must not be overwritten')
    const frozen = Object.preventExtensions({ questions: [{ id: 'q', question: 'Frozen?' }], agent: host.rootAgent })
    assert.deepEqual(await host.ask(frozen, next), { answers: [] })
    const pendingReader = new SseReader(await host.route().fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${epoch}&seq=0`)))
    const [pendingFrame] = await pendingReader.next()
    assert.deepEqual((pendingFrame?.data as { pending: unknown[] }).pending, [])
    await pendingReader.cancel()
    await reader.cancel()
  })

  it('preserves the original rejection and exposes the configured replay window', async t => {
    const host = createHost(); t.after(() => host.dispose())
    await apply(host.ctx, { replayWindowMs: 5000 })
    const response = await host.route('/api/notify-web/options').fetch(
      new Request('http://localhost/api/notify-web/options'))
    assert.deepEqual(await response.json(), { version: 4, notifyOnQuestion: true, replayWindowMs: 5000 })
    const request = { questions: [{ id: 'q', question: 'Reject?' }], agent: host.rootAgent }
    const error = Object.assign(new Error('user cancelled'), { code: 'ASK_CANCELLED' })
    const result = host.ask(request, () => Promise.reject(error))
    await assert.rejects(result, value => value === error)
  })

  it('registers the authenticated GET route and starts with an empty sync', async () => {
    const host = createHost()
    await apply(host.ctx, { approvalDelayMs: 0 })
    const route = host.route()
    assert.equal(route.path, '/api/notify-web/events')
    assert.deepEqual(route.methods, ['GET'])
    assert.equal(route.requestBody, 'buffered')

    const controller = new AbortController()
    const response = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events', { signal: controller.signal }))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = new SseReader(response)
    const frames = await reader.next(1)
    assert.equal(frames[0]?.event, 'sync')
    assert.deepEqual(frames[0]?.data, {
      version: 4,
      epoch: (frames[0]?.data as { epoch: string }).epoch,
      seq: 0,
      reset: false,
      pending: [],
      replay: [],
    })
    assert.equal('pending' in (frames[0]?.data as object), true)
    await reader.cancel()
    controller.abort()
    host.dispose()
  })

  it('streams approval, turn-end, and withdrawal updates', async () => {
    const host = createHost()
    await apply(host.ctx, { approvalDelayMs: 0 })
    const route = host.route()
    const controller = new AbortController()
    const response = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events', { signal: controller.signal }))
    const reader = new SseReader(response)
    await reader.next(1)

    host.emit('session/event', host.session, approvalAsked('a1'))
    await delay(10)
    host.emit('session/event', host.session, turnEnd(2))
    await setImmediate() // Completion is published after root retirement.
    host.emit('session/event', host.session, { type: 'approval/decided', seq: 3, time: 1_002, data: { id: 'a1', outcome: 'rejected' } })

    const frames = await reader.next(3)
    const updates = frames.map((frame) => frame.data as { seq: number; update: { type: string; kind?: string } })
    assert.deepEqual(updates.map((entry) => entry.update.type === 'show' ? entry.update.kind : entry.update.type), ['approval', 'turn-end', 'withdraw'])
    assert.deepEqual(updates.map((entry) => entry.seq), [1, 2, 3])
    await reader.cancel()
    controller.abort()
    host.dispose()
  })

  it('replays cached updates for a same-epoch cursor', async () => {
    const host = createHost()
    await apply(host.ctx, { approvalDelayMs: 0 })
    const route = host.route()
    const controller = new AbortController()
    const response = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events', { signal: controller.signal }))
    const reader = new SseReader(response)
    const [first] = await reader.next(1)
    const epoch = (first?.data as { epoch: string }).epoch
    await reader.cancel()
    host.emit('session/event', host.session, approvalAsked('a1'))
    await delay(10)
    host.emit('session/event', host.session, turnEnd(2))
    await setImmediate() // Completion is published after root retirement.

    const replayResponse = await route.fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${encodeURIComponent(epoch)}&seq=0`,
      { signal: controller.signal },
    ))
    const replayReader = new SseReader(replayResponse)
    const frames = await replayReader.next(1)
    const sync = frames[0]?.data as { reset: boolean; replay: Array<{ type: string; kind?: string }>; pending: unknown[] }
    assert.equal(sync.reset, false)
    assert.deepEqual(sync.replay.map((update) => update.kind ?? update.type), ['approval', 'turn-end'])
    await replayReader.cancel()
    controller.abort()
    host.dispose()
  })

  it('syncs a still-pending approval to a new connection', async () => {
    const host = createHost()
    await apply(host.ctx, { approvalDelayMs: 0 })
    const route = host.route()
    host.emit('session/event', host.session, approvalAsked('a1'))
    await delay(10)
    const controller = new AbortController()
    const response = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events', { signal: controller.signal }))
    const reader = new SseReader(response)
    const [frame] = await reader.next(1)
    const sync = frame?.data as { pending: Array<{ id: string }> }
    assert.deepEqual(sync.pending.map((update) => update.id), ['root:approval:a1'])
    await reader.cancel()
    controller.abort()
    host.dispose()
  })

  it('does not replay an approval show that was already withdrawn', async () => {
    const host = createHost()
    await apply(host.ctx, { approvalDelayMs: 0 })
    const route = host.route()
    const controller = new AbortController()
    const first = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events', { signal: controller.signal }))
    const firstReader = new SseReader(first)
    const [initial] = await firstReader.next(1)
    const epoch = (initial?.data as { epoch: string }).epoch
    await firstReader.cancel()

    host.emit('session/event', host.session, approvalAsked('a1'))
    await delay(10)
    host.emit('session/event', host.session, { type: 'approval/decided', seq: 2, time: 1_001, data: { id: 'a1', outcome: 'rejected' } })

    const replayResponse = await route.fetch(protocolRequest(
      `http://127.0.0.1/api/notify-web/events?epoch=${encodeURIComponent(epoch)}&seq=0`,
      { signal: controller.signal },
    ))
    const replayReader = new SseReader(replayResponse)
    const [frame] = await replayReader.next(1)
    const sync = frame?.data as { replay: Array<{ type: string; id?: string; kind?: string }>; pending: unknown[] }
    assert.deepEqual(sync.pending, [])
    assert.deepEqual(sync.replay.map((update) => update.type === 'withdraw' ? update.type : update.kind), ['withdraw'])
    await replayReader.cancel()
    controller.abort()
    host.dispose()
  })

  it('returns 400 for a malformed cursor and resets for another epoch', async () => {
    const host = createHost()
    await apply(host.ctx, { approvalDelayMs: 0 })
    const route = host.route()
    const controller = new AbortController()
    const invalid = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events?epoch=e&seq=nope', { signal: controller.signal }))
    assert.equal(invalid.status, 400)

    const resetResponse = await route.fetch(protocolRequest('http://127.0.0.1/api/notify-web/events?epoch=other&seq=0', { signal: controller.signal }))
    const resetReader = new SseReader(resetResponse)
    const frames = await resetReader.next(1)
    assert.equal((frames[0]?.data as { reset: boolean }).reset, true)
    await resetReader.cancel()
    controller.abort()
    host.dispose()
  })
})
