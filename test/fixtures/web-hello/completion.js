// Deterministic model and external child backends, real DSH goal/Agent/subagent
// lifecycle and real authenticated SSE. Never calls an external model.
import { randomUUID } from 'node:crypto'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'

export function registerCompletionFixture(ctx, seedMessages) {
  const scenarios = new Map()
  const turns = new Map()
  const provider = 'notify-completion-fixture'
  const childProvider = 'notify-completion-child'
  const signal = new AbortController()

  class Adapter extends LlmAdapter {
    // Advertise the offline fixture so the browser can exercise provider switching.
    async listModels(provider) { return [
      { provider, id: 'synthetic', name: 'Synthetic model', badge: { text: { en: 'Fixture', zh: '夹具' }, tone: 'info' } },
      { provider, id: 'synthetic-success', name: 'Successful fixture', badge: { text: 'Success', tone: 'success' } },
      { provider, id: 'synthetic-warning', name: 'Warning fixture', badge: { text: 'Warning', tone: 'warning' } },
    ] }
    async resolveModel(provider, model) { return { provider, id: model, name: model, inputModalities: ['text'] } }
    async *stream(options) {
      if (options.purpose) {
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const turn = turns.get(options.sessionId)
      if (turn) {
        turn.started.resolve()
        await turn.finish.promise
        options.signal.throwIfAborted()
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Controlled reply.' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const state = scenarios.get(options.sessionId)
      if (!state) throw new Error('completion fixture scenario missing')
      const agent = state.handle.agent
      if (state.stage === 'starting') {
        if (state.withGoal) ctx.goals.create(agent, { objective: 'Collect two controlled child results and summarize.', maxGoalRounds: 8 })
        for (let n = 0; n < 2; n++) {
          await ctx.subagents.startActivation({
            provider: childProvider, label: `controlled-${n}`, delivery: 'parent', signal: signal.signal,
            parent: agent, prompt: [{ type: 'text', text: 'Synthetic child work.' }],
          })
        }
        state.stage = 'waiting'
      } else if (state.children.every(child => child.released)) {
        const goal = ctx.goals.get(agent)
        if (goal?.phase === 'active') ctx.goals.complete(agent, { id: goal.id, revision: goal.revision })
        state.stage = 'summarizing'
        await new Promise((resolve, reject) => {
          const abort = () => { cleanup(); reject(new Error('fixture stopped')) }
          const cleanup = () => options.signal.removeEventListener('abort', abort)
          options.signal.addEventListener('abort', abort, { once: true })
          if (options.signal.aborted) abort()
          state.finish.promise.then(() => { cleanup(); resolve() }, error => { cleanup(); reject(error) })
        })
        state.stage = 'finished'
      } else state.intermediateRounds++
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: state.stage === 'finished' ? 'Both results summarized and verified.' : 'Waiting for remaining child results.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  ctx.effect(() => ctx.llm.registerAdapter([provider], new Adapter()))
  ctx.effect(() => ctx.subagents.registerProvider({
    name: childProvider, inheritsParentContext: false,
    capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
    async start(request) {
      const state = scenarios.get(request.parent.session.id)
      if (!state) throw new Error('completion fixture parent missing')
      const done = Promise.withResolvers()
      const child = {
        id: randomUUID(), released: false,
        release() { this.released = true; done.resolve({ output: [{ type: 'text', text: 'Controlled child finished.' }], stopReason: 'completed' }) },
      }
      state.children.push(child)
      return { id: child.id, result: done.promise, async dispose() { child.release() } }
    },
  }))
  ctx.effect(() => async () => {
    signal.abort()
    for (const turn of turns.values()) turn.finish.resolve()
    turns.clear()
    for (const state of scenarios.values()) {
      state.finish.resolve()
      for (const child of state.children) child.release()
      await state.handle.dispose()
    }
    scenarios.clear()
  })

  // Only the real workspace sessions seeded by this fixture and their forks
  // carry one of these random message ids. Never accept arbitrary Agent ids.
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/web-hello/turn', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const { sessionId, action, goal } = await request.json()
      const agent = ctx.agents.get(sessionId)
      const session = agent?.session
      if (!session || ['side', 'subagent'].includes(session.header.origin) ||
          !(await session.readEvents(0, session.inheritedEventCount || undefined)).some(e => e.type === 'user/message' && seedMessages.has(e.data.id))) {
        return new Response('not a fixture session', { status: 404 })
      }
      const info = async () => {
        const end = (await session.readEvents()).findLast(e => e.type === 'turn/end')
        const current = ctx.goals.get(agent)
        return { sessionId, inherited: session.inheritedEventCount, seq: end?.seq, reason: end?.data.reason.kind,
          own: end && session.isOwnSeq(end.seq), status: agent.status, root: ctx.subagents.rootOf(agent).id,
          goal: current?.phase ?? null, activation: current?.activation ?? null }
      }
      if (action === 'start') {
        if (agent.status !== 'idle' || turns.has(sessionId)) return new Response('already running', { status: 409 })
        agent.model.select({ provider, model: 'synthetic' })
        const turn = { started: Promise.withResolvers(), finish: Promise.withResolvers() }
        turns.set(sessionId, turn)
        try {
          agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Controlled fork test.' }], source: { kind: 'user' } }))
          await Promise.race([turn.started.promise, agent.whenIdle()])
          if (agent.status === 'idle') throw new Error(`model did not start: ${JSON.stringify(await info())}`)
          if (goal === 'create') {
            ctx.goals.create(agent, { objective: 'Test goal inheritance.', maxGoalRounds: 8 })
            ctx.goals.disarm(agent)
          } else if (goal === 'pause' || goal === 'block') {
            const { id, revision } = ctx.goals.get(agent)
            if (goal === 'pause') ctx.goals.pause(agent, { id, revision })
            else ctx.goals.block(agent, { id, revision }, { code: 'fixture', message: 'Waiting for input.' })
          }
          return Response.json(await info())
        } catch (error) {
          turn.finish.resolve()
          turns.delete(sessionId)
          throw error
        }
      }
      const turn = turns.get(sessionId)
      if (!turn || action !== 'finish') return new Response('no pending turn', { status: 409 })
      turn.finish.resolve()
      try { await agent.whenIdle(); return Response.json(await info()) }
      finally { turns.delete(sessionId) }
    },
  }))

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/web-hello/completion', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const body = await request.json()
      let state = scenarios.get(body.sessionId)
      if (body.action === 'start') {
        const handle = await ctx.agents.create({
          sessionId: randomUUID(), meta: { cwd: process.cwd() },
          agentOptions: { provider, model: 'synthetic', maxTokens: 512 },
          setup: scope => { scope.tools.restrict({ allow: [] }) },
        })
        state = { handle, withGoal: body.withGoal !== false, stage: 'starting', children: [], finish: Promise.withResolvers(), intermediateRounds: 0 }
        scenarios.set(handle.agent.session.id, state)
        handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Run the controlled notification completion scenario.' }], source: { kind: 'user' } }))
        await handle.agent.whenIdle()
      }
      if (!state) return new Response('scenario missing', { status: 404 })
      if (body.action === 'release') state.children[body.index]?.release()
      else if (body.action === 'finish') {
        state.finish.resolve()
        await state.handle.agent.whenIdle()
      } else if (body.action === 'dispose') {
        state.finish.resolve()
        for (const child of state.children) child.release()
        await state.handle.dispose()
        scenarios.delete(body.sessionId)
        return Response.json({ disposed: true })
      } else if (body.action !== 'start' && body.action !== 'state') return new Response('invalid action', { status: 400 })
      return Response.json({
        sessionId: state.handle.agent.session.id, stage: state.stage, status: state.handle.agent.status,
        goal: ctx.goals.get(state.handle.agent)?.phase ?? null,
        remaining: state.children.filter(child => !child.released).length,
        intermediateRounds: state.intermediateRounds,
      })
    },
  }))

  // Let the loop own turn numbering and the persisted step boundaries. Cancel
  // the synthetic first request so seeding cannot emit a completion notice.
  return async function seed(agent) {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'L5 fixture session' }] })
    const turn = { started: Promise.withResolvers(), finish: Promise.withResolvers() }
    agent.model.select({ provider, model: 'synthetic' })
    turns.set(agent.session.id, turn)
    try {
      agent.followup(message)
      await Promise.race([turn.started.promise, agent.whenIdle()])
      if (agent.status === 'idle') throw new Error('seed request did not start')
      agent.cancel({ kind: 'user' })
      turn.finish.resolve()
      await agent.whenIdle()
      const seed = (await agent.session.readEvents()).findLast(event => event.type === 'user/message')
      if (!seed) throw new Error('seed message not committed')
      seedMessages.add(seed.data.id)
    } finally {
      turn.finish.resolve()
      turns.delete(agent.session.id)
    }
  }
}
