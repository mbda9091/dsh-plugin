import { randomUUID } from 'node:crypto'
/** Role/ordinary sessions for the shared L6 browser, no online backend or model calls. */
export function registerIntegration(ctx) {
  const handles = new Set()
  ctx.effect(() => async () => { for (const handle of handles) await handle.dispose(); handles.clear() })
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/l6-role-session', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      try {
      const { preset } = await request.json()
      if (!['role-lan', 'standard'].includes(preset)) return new Response('invalid preset', { status: 400 })
      const signal = AbortSignal.timeout(30_000)
      const handle = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd(), agentPreset: preset },
        agentOptions: { provider: 'ui-fixture', model: 'synthetic' }, setup: async scope => { await ctx.agentPresets.mount(scope, preset) } })
      handles.add(handle)
      const tools = await ctx.tools.resolve({ agent: handle.agent, modelSelection: { provider: 'ui-fixture', model: 'synthetic' }, signal })
      try {
        const names = [...tools.view(handle.agent).keys()]
        return Response.json({ sessionId: handle.agent.session.id, preset, roleScoped: names.includes('role_recall'), tools: names })
      } finally { tools.dispose() }
      } catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 }) }
    },
  }))
}
