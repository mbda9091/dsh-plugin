import assert from 'node:assert/strict'
import { it } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { apply } from '../../../../plugins/codex-login/lib/index.js'
import { finish, fixture, grant, request } from './plus-fixtures.js'

// Within pi-ai's five-minute renewal window, usage may still have a valid cache.
// Exercise the bundled entry's wiring rather than calling invalidate() ourselves.
for (const pending of [false, true]) {
  it(`drops ${pending ? 'in-flight' : 'cached'} usage on a rejected Plus refresh`, async t => {
    const routes = new Map<string, ConnectionFetchRoute>()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let reads = 0
    const { ctx, db, wire, owned } = await fixture(t, {}, ctx => {
      ctx.provide('profileContext', { startedBundles: ['@deepseek-ai/dsh-web-app'] })
      ctx.provide('connection', { fetch: { register(route: ConnectionFetchRoute) {
        routes.set(route.path, route)
        return async () => { routes.delete(route.path) }
      } } } as unknown as Context['connection'])
      const usage = t.mock.method(globalThis, 'fetch', async () => {
        if (++reads === 1 && pending) await gate
        return Response.json({ rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 604800, reset_at: Math.floor(Date.now() / 1000) + 600 } } })
      })
      try { apply(ctx) } finally { usage.mock.restore() }
    })
    assert.equal(owned(), false, 'the bundled entry owns Plus instead of the fixture adapter')
    db.record = grant(Date.now() + 120_000)
    const read = async () => {
      const path = '/api/codex-login/usage'
      const response = await routes.get(path)!.fetch(new Request('http://localhost' + path))
      return await response.json() as { generation: number; state: string }
    }
    const first = read()
    await setImmediate()
    assert.equal(reads, 1)
    if (!pending) assert.equal((await first).state, 'ready')
    wire.rejectRefresh = 400
    try { await finish(ctx.llm.stream(request()), 'error') } finally { release() }
    assert.equal(wire.refreshes, 1)
    assert.equal(wire.sent.length, 0)
    const old = await first
    if (pending) assert.equal(old.state, 'loading')
    const next = await read()
    assert.equal(next.state, 'ready')
    assert.equal(reads, 2)
    if (!pending) assert.ok(next.generation > old.generation)
  })
}
