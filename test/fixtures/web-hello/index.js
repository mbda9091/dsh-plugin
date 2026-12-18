import { randomUUID } from 'node:crypto'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { apply as applyAskUser } from '@deepseek-ai/dsh-tool-ask-user'
import { registerCompletionFixture } from './completion.js'
import { detachQuestionMetadata, summarizeError, summarizeToolBatch } from './identity.js'

export const name = 'web-hello'
export const inject = ['connection', 'sessions', 'agents', 'llm', 'goals', 'subagents', 'approval']

// Keep temporary tools and PTC listeners on a disposable fiber in this Agent.
// A disposed setRoot() would leave a tombstone, not restore the inherited root.
async function executeQuestion(agent, action, signal) {
  const ptc = action === 'question-ptc'
  const args = { questions: [{ id: 'q', question: 'Which option should we use?', options: [{ label: 'A' }, { label: 'B' }] }] }
  let fiber
  try {
    if (ptc && !agent.ctx.tools.get('run_code', agent)) {
      fiber = agent.ctx.inject(['tools', 'ptcRuntime'], scope => {
        const ask = scope.tools.get('ask_user_question', agent)
        if (!ask) throw new Error('fixture requires the native ask_user_question tool')
        const registry = new PtcToolRegistry(scope, { name: 'run_code', host: 'bound' })
        scope.effect(() => registry.register(ask))
        scope.tools.include(registry)
      })
    } else if (action === 'question-timed') {
      fiber = agent.ctx.inject(['tools', 'userQuestions'], scope => applyAskUser(scope, { mode: 'timed', timeout: -1 }))
    }
    if (fiber) await fiber
    return await agent.ctx.tools.execute({
      agent, signal, log: { turn: 2, step: 1 },
      calls: [{ type: 'tool-call', id: `l5-question-${randomUUID()}`,
        name: ptc ? 'run_code' : 'ask_user_question',
        arguments: JSON.stringify(ptc
          ? { code: `await tools.ask_user_question(${JSON.stringify(args)})`, description: 'L5 controlled user question' }
          : args) }],
    })
  } finally {
    await fiber?.dispose()
  }
}

// Test-only authenticated endpoint: proves a UI interaction reaches the Host.
export function apply(ctx) {
  const seeded = new Set()
  const seedMessages = new Set()
  registerCompletionFixture(ctx, seedMessages)
  const questions = new Map()
  /** Real `ctx.approval.request` invocations, one state per fixture Session. */
  const liveApprovals = new Map()
  /** Actual approval audit events observed for each Session, never expectations. */
  const approvalEvents = new Map()
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'approval/asked' && event.type !== 'approval/decided') return
    const events = approvalEvents.get(session.id) ?? []
    approvalEvents.set(session.id, events)
    events.push(event.type === 'approval/asked'
      ? {
        type: 'asked', seq: event.seq, id: String(event.data.id), toolName: event.data.toolName,
        ...(event.data.callId === undefined ? {} : { callId: event.data.callId }),
        ...(event.data.reason === undefined ? {} : { reason: event.data.reason }),
      }
      : { type: 'decided', seq: event.seq, id: String(event.data.id), outcome: event.data.outcome })
  }, { global: true })
  ctx.effect(() => () => {
    for (const live of liveApprovals.values()) live.controller.abort()
    liveApprovals.clear()
  })
  // Hold forwarding at the Host boundary, then delegate to the real Client card.
  // The production notify-web hook owns the shared identity; this fixture only
  // retains the real request object so question-result can report what it saw.
  ctx.on('user-questions/request', async (request, next) => {
    const pending = questions.get(request.agent?.session.id)
    if (!pending) return next()
    pending.request = request
    pending.started()
    const abort = () => pending.release()
    request.signal?.addEventListener('abort', abort, { once: true })
    if (request.signal?.aborted) abort()
    try { await pending.gate; return await next() } finally { request.signal?.removeEventListener('abort', abort) }
  }, { global: true, prepend: true })
  ctx.effect(() => async () => {
    const active = [...questions.values()]
    for (const pending of active) pending.controller.abort()
    await Promise.allSettled(active.map(pending => pending.execution))
    questions.clear()
  })
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/web-hello/seed', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const { sessionId } = await request.json()
      const session = ctx.sessions.get(sessionId)
      if (!session) return new Response('session missing', { status: 404 })
      if (seeded.has(sessionId)) return Response.json({ ok: true })
      // A durable supported event makes the conversation nonblank without a model call.
      session.append('turn/start', { turn: 0 })
      const messageId = randomUUID()
      session.append('user/message', {
        id: messageId, role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: 'L5 fixture session' }],
      }, { surfaceOp: 'append' })
      session.append('turn/end', { turn: 0, reason: { kind: 'blocked' } })
      seeded.add(sessionId)
      seedMessages.add(messageId)
      return Response.json({ ok: true })
    },
  }))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/web-hello/notify', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const body = await request.json()
      const { sessionId, action } = body
      const session = seeded.has(sessionId) ? ctx.sessions.get(sessionId) : undefined
      if (!session) return new Response('fixture session required', { status: 404 })
      let payload = { ok: true }
      if (action === 'approval-live') {
        if (liveApprovals.has(sessionId)) return new Response('live approval already running', { status: 409 })
        const agent = ctx.agents.list().find(agent => agent.session === session && ctx.subagents.rootOf(agent) === agent)
        if (!agent) return new Response('root missing', { status: 404 })
        const count = body.count === 2 ? 2 : 1
        // approval.request requires an open turn: the service appends the
        // asked/decided audit pair inside the requesting session's turn.
        session.append('turn/start', { turn: 1 })
        const controller = new AbortController()
        const live = { controller, pending: [], done: false }
        liveApprovals.set(sessionId, live)
        for (let index = 0; index < count; index += 1) {
          // The real service generates the UUID and emits the actual asked
          // event before its first await; the page decides through native UI.
          const pending = ctx.approval.request({
            agent, toolName: 'shell-test', reason: `L5 live approval ${index + 1}`, signal: controller.signal,
          })
          live.pending.push(pending)
          // Teardown may abort an undecided request; keep that rejection handled
          // while the endpoint still observes the original promise.
          pending.catch(() => {})
        }
        payload = {
          ok: true, count,
          asked: (approvalEvents.get(sessionId) ?? []).filter(event => event.type === 'asked'),
        }
      } else if (action === 'approval-live-result') {
        const live = liveApprovals.get(sessionId)
        if (!live) return new Response('live approval missing', { status: 404 })
        const outcomes = await Promise.all(live.pending)
        if (!live.done) {
          live.done = true
          session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
          liveApprovals.delete(sessionId)
        }
        payload = { ok: true, outcomes, events: approvalEvents.get(sessionId) ?? [] }
      } else if (action === 'approval-live-state') {
        const live = liveApprovals.get(sessionId)
        const agent = ctx.agents.list().find(agent => agent.session === session && ctx.subagents.rootOf(agent) === agent)
        payload = {
          ok: true, running: live !== undefined, root: agent !== undefined,
          events: approvalEvents.get(sessionId) ?? [],
        }
      } else if (action === 'approval-live-dispose') {
        const live = liveApprovals.get(sessionId)
        if (live !== undefined) {
          live.controller.abort()
          await Promise.allSettled(live.pending)
          if (!live.done) session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
          liveApprovals.delete(sessionId)
        }
        payload = { ok: true }
      } else if (action === 'question' || action === 'question-ptc' || action === 'question-timed') {
        if (questions.has(sessionId)) return new Response('question already running', { status: 409 })
        const agent = ctx.agents.list().find(agent => agent.session === session && ctx.subagents.rootOf(agent) === agent)
        if (!agent) return new Response('root missing', { status: 404 })
        const controller = new AbortController()
        let release, started
        const gate = new Promise(resolve => { release = resolve })
        const ready = new Promise(resolve => { started = resolve })
        const pending = { gate, release, started, controller, request: undefined }
        questions.set(sessionId, pending)
        // The executor commits tool/call and tool/result; no synthetic notification intent.
        try {
          pending.execution = executeQuestion(agent, action, controller.signal)
          await Promise.race([ready, pending.execution.then(result => { throw new Error(`ask tool did not reach the answerer: ${JSON.stringify(result)}`) })])
        } catch (error) {
          questions.delete(sessionId)
          return Response.json({ error: String(error) }, { status: 500 })
        }
      } else if (action === 'question-release') {
        const pending = questions.get(sessionId)
        if (!pending) return new Response('question missing', { status: 404 })
        pending.release()
      } else if (action === 'question-result') {
        const pending = questions.get(sessionId)
        if (!pending) return new Response('question missing', { status: 404 })
        let outcome
        try { outcome = summarizeToolBatch(await pending.execution) } catch (error) { outcome = { isError: true, rejected: true, error: summarizeError(error) } }
        // Report the metadata the real production hook attached to this
        // request; never mint or forward an expected identity from the fixture.
        const request = detachQuestionMetadata(pending.request)
        questions.delete(sessionId)
        return Response.json({ ok: true, outcome, request })
      } else if (action === 'answer') {
        const pending = questions.get(sessionId)
        if (!pending) return new Response('question missing', { status: 404 })
        await pending.execution
        questions.delete(sessionId)
      } else if (action === 'approval') {
        session.append('approval/asked', { id: 'l5-approval', toolName: 'shell-test', reason: 'L5 test' })
      } else if (action === 'complete' || action === 'max-tokens') {
        session.append('turn/start', { turn: 1 })
        session.append('turn/end', { turn: 1, reason: { kind: action === 'complete' ? 'completed' : 'max-tokens' } })
      } else if (action === 'withdraw') {
        session.append('approval/decided', { id: 'l5-approval', outcome: 'rejected' })
      } else return new Response('invalid action', { status: 400 })
      return Response.json(payload)
    },
  }))
  let count = 0
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/web-hello/echo',
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const { text } = await request.json()
      if (typeof text !== 'string') return new Response('text required', { status: 400 })
      return Response.json({ text, count: ++count })
    },
  }))
}
