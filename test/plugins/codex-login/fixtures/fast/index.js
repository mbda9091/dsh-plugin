import { realpathSync } from 'node:fs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'codex-fast-fixture'
export const inject = ['connection', 'credentials', 'agents']

/** Only the verification runner's disposable home. No real credentials or inference. */
export function apply(ctx) {
  const home = process.env.DSH_HOME
  if (!home || !/\/\.tmp\/tests\/[\w-]+\/work\/home$/.test(realpathSync(home))) {
    throw new Error('Codex Fast fixture requires the isolated verification home')
  }
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    if (['codex-plus', 'openai-codex'].includes(request.provider)) throw new Error('Offline Web fixture')
    return next()
  })
  // Keep the real driver running without admitting a model call. The test
  // releases it after toggling both ways; the timeout also rejects the step.
  let held
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/codex-fast-fixture/activity', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const { sessionId, start } = await request.json()
      const agent = ctx.agents.get(sessionId)
      if (!agent) return new Response(null, { status: 404 })
      if (start) {
        if (held || agent.status !== 'idle') return new Response(null, { status: 409 })
        const gate = Promise.withResolvers()
        const remove = agent.ctx.on('agent/pre-step', async () => {
          await gate.promise
          return { kind: 'reject' }
        })
        const timer = setTimeout(gate.resolve, 30_000)
        held = { agent, release: gate.resolve }
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Offline UI check' }] }))
        void agent.whenIdle().finally(() => { clearTimeout(timer); remove(); held = undefined })
        return Response.json({ status: agent.status })
      }
      if (held?.agent !== agent) return new Response(null, { status: 409 })
      const status = agent.status
      held.release()
      await agent.whenIdle()
      return Response.json({ status })
    },
  }))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/codex-fast-fixture/seed', methods: ['POST'], requestBody: 'buffered',
    async fetch() {
      let seeded = false
      await ctx.credentials.modifyRecord('llm-pi-ai/openai-codex', async current => {
        if (current !== undefined) return undefined
        seeded = true
        // Already expired: the quota controller must stop before any network request.
        return { kind: 'grant', payload: {
          type: 'oauth', access: 'synthetic-access', refresh: 'synthetic-refresh',
          accountId: 'synthetic-account', expires: 1,
        } }
      })
      return Response.json({ seeded }, { status: seeded ? 200 : 409 })
    },
  }))
}
