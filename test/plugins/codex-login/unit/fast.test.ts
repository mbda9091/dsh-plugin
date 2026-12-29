import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-workspace'
import type { FastView } from '../../../../plugins/codex-login/lib/protocol.js'
import { FastController, LoginController, registerRoutes } from './modules.js'

function fixture(t: TestContext) {
  const ctx = new Context()
  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('connection', { fetch: { register(route: ConnectionFetchRoute) {
    routes.set(route.path, route)
    return async () => { routes.delete(route.path) }
  } } } as unknown as Context['connection'])
  const oauth = { type: 'oauth', access: 'synthetic', refresh: 'synthetic', expires: 1 }
  let payload: unknown = oauth
  let owned = true
  let removedModel: string | undefined
  let block: Promise<void> | undefined
  ctx.provide('credentials', { async describeRecord() {
    const configured = !!payload
    await block
    return { configured, kind: 'grant' }
  }, async readRecord() {
    const record = payload && { kind: 'grant', payload }
    await block
    return record
  } } as unknown as Context['credentials'])
  const selection = { provider: 'codex-plus', model: 'gpt-6.3-astra' }
  const active = new Set(['A', 'B', 'child', 'grandchild'])
  const agent = (id: string) => ({ id, model: { current: () => selection } })
  ctx.provide('agents', {
    get: (id: string) => active.has(id) ? agent(id) : undefined,
  } as unknown as Context['agents'])
  ctx.provide('subagents', { rootOf(caller: { id: string }) {
    if (caller.id === 'B') return caller
    if (!active.has('A')) throw new Error('detached')
    return agent('A')
  } } as unknown as Context['subagents'])
  const login = new LoginController(ctx, 600_000)
  const fast = new FastController(ctx, login, model => owned && (!model || model !== removedModel))
  const unregister = registerRoutes(ctx, login, undefined, fast)
  t.after(async () => { login.dispose(); await unregister(); await ctx.fiber.dispose() })
  const query = { epoch: login.epoch, sessionId: 'A' }
  const request = (name: string, body?: object) => routes.get(`/api/codex-login/${name}`)!.fetch(
    new Request(`http://localhost/api/codex-login/${name}?epoch=${login.epoch}`,
      body && { method: 'POST', body: JSON.stringify(body) }))
  const state = async (): Promise<FastView> => {
    const response = await request('fast-state', query)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return await response.json() as FastView
  }
  const write = (revision: number, enabled: boolean) => request('fast-set', { ...query, revision, enabled })
  return {
    query, active, request, state, write, fast,
    async enable() { assert.equal((await write((await state()).revision, true)).status, 200) },
    select(provider: string, model: string) {
      Object.assign(selection, { provider, model })
      Reflect.apply(ctx.emit, ctx, ['session/event', { id: 'A' }, { type: 'model/selection', data: selection }])
    },
    grant(next: boolean, override?: object) { payload = next ? { ...oauth, ...override } : undefined; fast.credentialChanged() },
    removeModel(model?: string) { removedModel = model; fast.ownershipChanged() },
    owned(next: boolean) { owned = next; fast.ownershipChanged() },
    block(read: Promise<void>) { block = read },
    async remove() { await ctx.parallel('workspace/session-deleted', { sessionIds: ['A' as SessionId] }) },
  }
}

describe('L3 codex-login Fast root switch', () => {
  it('validates the exact wire contract and never accepts a child, missing root or previous epoch', async t => {
    const f = fixture(t)
    const { revision, enabled, available } = await f.state()
    assert.equal(enabled, false)
    assert.equal(available, true)
    const write = { ...f.query, revision, enabled: true }
    for (const patch of [{ enabled: 'true' }, { revision: -1 }, { revision: 0.1 }, { revision: 2 ** 53 }, { model: 'other' }]) {
      assert.equal((await f.request('fast-set', { ...write, ...patch })).status, 400)
    }
    assert.equal((await f.request('fast-state', write)).status, 400)
    for (const sessionId of ['child', 'grandchild', 'missing']) {
      assert.equal((await f.request('fast-set', { ...write, sessionId })).status, 404)
      assert.equal((await f.request('fast-state', { ...f.query, sessionId })).status, 404)
    }
    assert.equal((await f.request('fast-set', { ...write, epoch: 'previous' })).status, 409)
    assert.equal((await f.state()).revision, revision)
  })

  it('commits one competing write, notifies both pages, and resolves live ownership on every dispatch', async t => {
    const f = fixture(t)
    const { revision } = await f.state()
    const readers = await Promise.all([1, 2].map(async () => (await f.request('events')).body!.getReader()))
    for (const reader of readers) await reader.read()
    const responses = await Promise.all([f.write(revision, true), f.write(revision, true)])
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
    for (const reader of readers) {
      assert.match(new TextDecoder().decode((await reader.read()).value), /"changed":true/)
      await reader.cancel()
    }
    for (const id of ['A', 'child', 'grandchild']) assert.equal(f.fast.useFast(id), true)
    for (const id of ['B', 'missing']) assert.equal(f.fast.useFast(id), false)
    f.active.delete('A')
    assert.equal(f.fast.useFast('child'), false)
    f.active.add('A')
    assert.equal(f.fast.useFast('grandchild'), true)
    const current = await f.state()
    assert.ok(current.revision > revision)
    assert.equal((await f.write(current.revision, false)).status, 200)
    assert.equal(f.fast.useFast('child'), false)
    await f.enable()
    await f.remove()
    assert.equal((await f.state()).enabled, false)
  })

  it('retains Fast across supported models but invalidates writes during asynchronous checks', async t => {
    const f = fixture(t)
    await f.enable()
    const { revision } = await f.state()
    let release!: () => void
    f.block(new Promise<void>(resolve => { release = resolve }))
    const pending = f.fast.state(f.query.epoch, 'A', { revision, enabled: false })
    f.select('codex-plus', 'gpt-6.2-astra')
    release()
    await assert.rejects(pending, /stale-revision/)
    assert.equal((await f.state()).enabled, true)
    f.select('openai-codex', 'gpt-6.3-astra')
    f.select('codex-plus', 'gpt-6.3-astra')
    assert.equal((await f.state()).enabled, false)
    await f.enable()
    f.select('codex-plus', 'unknown')
    assert.equal(f.fast.useFast('child'), false)
    const unsupported = await f.state()
    assert.equal(unsupported.reason, 'unsupported')
    assert.equal((await f.write(unsupported.revision, true)).status, 409)
  })

  it('retains normal refresh but clears on logout and loss of the registration', async t => {
    const f = fixture(t)
    await f.enable()
    const current = await f.state()
    f.grant(true)
    assert.deepEqual(await f.state(), current)
    f.grant(false)
    await setImmediate()
    assert.equal(f.fast.useFast('child'), false)
    const absent = await f.state()
    assert.equal(absent.reason, 'auth-required')
    assert.equal((await f.write(absent.revision, true)).status, 409)
    f.grant(true)
    assert.equal((await f.write(current.revision, true)).status, 409)
    assert.equal((await f.state()).enabled, false)
    await f.enable()
    f.owned(false)
    assert.equal((await f.state()).reason, 'unavailable')
    const status = await f.request('status')
    assert.equal(status.status, 200)
    assert.equal((await status.json() as { plusOwned: boolean }).plusOwned, false)
    f.owned(true)
    assert.equal((await f.state()).enabled, false)
  })

  it('does not accelerate children when their root model leaves the configured directory', async t => {
    const f = fixture(t)
    await f.enable()
    f.removeModel('gpt-6.3-astra')
    assert.equal(f.fast.useFast('child'), false)
    assert.equal((await f.state()).reason, 'unavailable')
    f.removeModel()
    assert.equal((await f.state()).enabled, false)
  })

  it('only clears an unloaded root when the directory drops its own model, even if restored before resume', async t => {
    const f = fixture(t)
    await f.enable()
    f.active.delete('A')
    f.removeModel('gpt-6.2-astra')
    f.active.add('A')
    assert.equal((await f.state()).enabled, true)

    f.active.delete('A')
    f.removeModel('gpt-6.3-astra')
    f.removeModel()
    f.active.add('A')
    const resumed = await f.state()
    assert.equal(resumed.available, true)
    assert.equal(resumed.enabled, false)
  })

  it('requires a usable OAuth shape and blocks a rejected refresh until the record changes', async t => {
    const f = fixture(t)
    for (const invalid of [{ type: 'api_key' }, { access: '' }, { refresh: ' ' }, { expires: '1' }, { expires: NaN }]) {
      f.grant(true, invalid)
      const state = await f.state()
      assert.equal(state.reason, 'auth-required')
      assert.equal((await f.write(state.revision, true)).status, 409)
    }
    f.grant(true, { expires: 1 })
    await f.enable()
    const current = await f.state()
    f.fast.invalidGrant()
    assert.equal(f.fast.useFast('child'), false)
    const rejected = await f.state()
    assert.equal(rejected.reason, 'auth-required')
    assert.equal((await f.write(current.revision, true)).status, 409)
    f.grant(true)
    assert.equal((await f.write(rejected.revision, true)).status, 409)
    const next = await f.state()
    assert.ok(next.revision > rejected.revision)
    assert.equal(next.available, true)
    assert.equal(next.enabled, false)
  })
})
