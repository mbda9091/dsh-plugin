import { randomUUID } from 'node:crypto'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
export const name = 'web-ui-support'
export const inject = ['connection', 'sessions', 'llm']
export function apply(ctx) {
  class Adapter extends LlmAdapter {
    async listModels(provider) { return [
      { provider, id: 'synthetic', name: 'Synthetic model', badge: { text: { en: 'Fixture', zh: '夹具' }, tone: 'info' } },
      { provider, id: 'synthetic-success', name: 'Successful fixture', badge: { text: 'Success', tone: 'success' } },
      { provider, id: 'synthetic-warning', name: 'Warning fixture', badge: { text: 'Warning', tone: 'warning' } },
    ] }
    async resolveModel(provider, id) { return { provider, id, name: id, inputModalities: ['text'] } }
    async *stream() { yield { type: 'finish', reason: { kind: 'stop' } } }
  }
  ctx.effect(() => ctx.llm.registerAdapter(['ui-fixture'], new Adapter()))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/web-ui-support/seed', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const { sessionId } = await request.json()
      const session = ctx.sessions.get(sessionId)
      if (!session) return new Response('session missing', { status: 404 })
      session.append('turn/start', { turn: 0 })
      session.append('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'UI fixture session' }] }, { surfaceOp: 'append' })
      session.append('turn/end', { turn: 0, reason: { kind: 'blocked' } })
      return Response.json({ ok: true })
    },
  }))
}
