import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import type { CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-authorization'
import { QuotaController } from '../../../../../plugins/codex-login/lib/quota.js'
import { parseQuota } from '../../../../../plugins/codex-login/lib/quota-protocol.js'
import type { QuotaView } from '../../../../../plugins/codex-login/lib/quota-protocol.js'
import { QuotaStore, decodeQuota } from '../../../../../plugins/codex-login/lib/client/quota-store.js'
import { registerRoutes } from '../../../../../plugins/codex-login/lib/http.js'
import { LoginController } from '../../../../../plugins/codex-login/lib/controller.js'
import { KEY } from '../../../../../plugins/codex-login/lib/environment.js'
import { modelBadgeStyle } from '../../../../../plugins/codex-login/lib/client/model-badge.js'

const window = (used = 28, seconds = 604_800) => ({ used_percent: used, limit_window_seconds: seconds,
  reset_at: Math.floor(Date.now() / 1000) + seconds, reset_after_seconds: seconds })
const payload = () => ({ rate_limit: { allowed: true, secondary_window: window() } })
const grant = (accountId = 'SYNTHETIC_ACCOUNT', access = 'SYNTHETIC_ACCESS'): CredentialRecord => ({ kind: 'grant', payload: { type: 'oauth', access,
  refresh: 'SYNTHETIC_UNUSED_REFRESH', accountId, expires: Date.now() + 3_600_000 } })

function fixture(fetcher: typeof fetch = async () => Response.json(payload())) {
  const ctx = new Context()
  let record: CredentialRecord | undefined = grant()
  let profile: Record<string, unknown> = {}
  let calls = 0
  ctx.provide('credentials', { readRecord: async (key: string) => {
    assert.equal(key, KEY)
    return record
  } } as unknown as CredentialProvider)
  ctx.provide('authorization', { describe: () => ({ methods: [{ id: 'oauth' }] }) } as unknown as Context['authorization'])
  ctx.provide('llm', {
    listProviders: () => [{ id: 'openai-codex' }],
    listConfigurableProviders: () => [{ provider: 'openai-codex', settingsNs: 'models', settingsPath: ['providers', 'openai-codex'], nativeAuth: { oauth: true } }],
  } as unknown as Context['llm'])
  ctx.provide('settings', { describe: () => [{ ns: 'models', value: { providers: { 'openai-codex': profile } } }] } as unknown as Context['settings'])
  const quota = new QuotaController(ctx, 'host-epoch', { cacheMs: 60_000, timeoutMs: 1000 }, async (url, init) => {
    calls++
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')
    assert.equal(init?.redirect, 'error')
    const headers = new Headers(init?.headers)
    assert.ok(record?.kind === 'grant' && typeof record.payload === 'object' && record.payload !== null)
    assert.equal(headers.get('authorization'), `Bearer ${Reflect.get(record.payload, 'access')}`)
    assert.equal(headers.get('ChatGPT-Account-Id'), Reflect.get(record.payload, 'accountId'))
    return fetcher(url, init)
  })
  return { ctx, quota, get calls() { return calls }, record(value?: CredentialRecord) { record = value },
    profile(value: Record<string, unknown>) { profile = value }, async dispose() { quota.dispose(); await ctx.fiber.dispose() } }
}

describe('L3 Codex subscription quota', () => {
  it('uses duration rather than window position and does not infer a weekly allowance', () => {
    assert.equal(parseQuota({ rate_limit: { primary_window: window(28), secondary_window: window(3, 18_000) } }).weekly?.remainingPercent, 72)
    assert.equal(parseQuota({ rate_limit: { primary_window: window(100) } }).weekly?.remainingPercent, 0)
    assert.equal(parseQuota({ rate_limit: { secondary_window: window(0) } }).weekly?.remainingPercent, 100)
    assert.equal(parseQuota({ rate_limit: { secondary_window: window(5, 18_000) }, additional_rate_limits: [{ rate_limit: payload().rate_limit }] }).state, 'no-weekly-window')
    assert.equal(parseQuota({ rate_limit: null }).state, 'no-weekly-window')
    assert.equal(parseQuota({ rate_limit: { allowed: false, primary_window: window() } }).allowed, false)
    for (const used of [-1, 101, NaN, Infinity]) assert.throws(() => parseQuota({ rate_limit: { primary_window: window(used) } }))
    assert.throws(() => parseQuota({ rate_limit: { primary_window: window(), secondary_window: window() } }))
    assert.throws(() => decodeQuota({ epoch: 'e', generation: 0, state: 'ready', stale: false }))
  })

  it('coalesces concurrent calls, caches usage and exposes only safe fields on the authenticated route', async () => {
    const f = fixture()
    try {
      assert.equal(f.calls, 0, 'construction must not perform I/O')
      const [one, two] = await Promise.all([f.quota.get(), f.quota.get()])
      assert.deepEqual(one, two)
      assert.equal(one.weekly?.remainingPercent, 72)
      await f.quota.get()
      assert.equal(f.calls, 1)
      const routes = new Map<string, ConnectionFetchRoute>()
      f.ctx.provide('connection', { fetch: { register(route: ConnectionFetchRoute) {
        routes.set(route.path, route); return async () => { routes.delete(route.path) }
      } } } as unknown as Context['connection'])
      const login = new LoginController(f.ctx, 60_000)
      const unregister = registerRoutes(f.ctx, login, f.quota)
      const response = await routes.get('/api/codex-login/usage')!.fetch(new Request('http://localhost/api/codex-login/usage'))
      assert.equal(response.headers.get('cache-control'), 'no-store')
      const text = await response.text()
      assert.ok(!text.includes('SYNTHETIC'))
      assert.equal(decodeQuota(JSON.parse(text)).weekly?.remainingPercent, 72)
      await unregister(); login.dispose()
      assert.equal(routes.size, 0)
    } finally { await f.dispose() }
  })

  it('makes no provider request for missing, malformed, expired or overridden authorization', async () => {
    const f = fixture()
    try {
      f.record()
      assert.equal((await f.quota.get()).state, 'signed-out')
      f.record({ kind: 'grant', payload: { access: 'not-a-native-grant' } })
      assert.equal((await f.quota.get()).state, 'unsupported')
      const expired = grant()
      assert.equal(expired.kind, 'grant')
      if (expired.kind === 'grant') f.record({ kind: 'grant', payload: { ...(expired.payload as object), expires: 1 } })
      assert.equal((await f.quota.get()).state, 'auth-required')
      f.record(grant())
      f.profile({ baseURL: 'https://example.org' })
      assert.equal((await f.quota.get()).state, 'unsupported')
      assert.equal(f.calls, 0)
    } finally { await f.dispose() }
  })

  it('accepts only the RC Codex grant fields and treats expires as milliseconds without refreshing', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const f = fixture()
    try {
      const base = { type: 'oauth', access: 'SYNTHETIC_ACCESS', accountId: 'SYNTHETIC_ACCOUNT', expires: Date.now() + 1001 }
      for (const patch of [{ type: 'api_key' }, { access: 'bad\u0000input' }, { accountId: ' ' },
        { expires: String(base.expires) }, { expires: 1.5 }, { expires: Number.MAX_VALUE }]) {
        f.record({ kind: 'grant', payload: { ...base, ...patch } })
        assert.equal((await f.quota.get()).state, 'unsupported')
      }
      // An epoch in seconds is never scaled up into a valid future grant.
      for (const expires of [Math.floor(Date.now() / 1000) + 3600, Date.now() + 1000]) {
        f.record({ kind: 'grant', payload: { ...base, expires } })
        assert.equal((await f.quota.get()).state, 'auth-required')
      }
      assert.equal(f.calls, 0)
      f.record({ kind: 'grant', payload: { ...base, get refresh(): string { throw new Error('must not read refresh') } } })
      assert.equal((await f.quota.get()).state, 'ready')
      t.mock.timers.tick(1)
      assert.equal((await f.quota.get()).state, 'auth-required')
      assert.equal(f.calls, 1)
    } finally { await f.dispose() }
  })

  it('rejects late usage after logout even if the transport ignores cancellation', async () => {
    let release!: (response: Response) => void
    const f = fixture(async () => new Promise(resolve => { release = resolve }))
    try {
      const pending = f.quota.get()
      await setImmediate()
      f.record(); f.quota.invalidate()
      const loggedOut = await f.quota.get()
      assert.equal(loggedOut.state, 'signed-out')
      release(Response.json(payload()))
      const late = await pending
      assert.equal(late.state, 'signed-out')
      assert.equal(late.weekly, undefined)
    } finally { await f.dispose() }
  })

  it('marks old samples stale and respects 429 cooldown without discarding evidence', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let response = () => Response.json(payload())
    const f = fixture(async () => response())
    try {
      await f.quota.get()
      t.mock.timers.tick(61_000)
      response = () => new Response('SYNTHETIC_SECRET_ERROR', { status: 429, headers: { 'retry-after': '120' } })
      const failed = await f.quota.get()
      assert.equal(failed.state, 'unavailable')
      assert.equal(failed.stale, true)
      assert.equal(failed.weekly?.remainingPercent, 72)
      assert.equal(failed.retryAt, Date.now() + 120_000)
      t.mock.timers.tick(60_000)
      await f.quota.get()
      assert.equal(f.calls, 2)
      t.mock.timers.tick(60_000)
      response = () => new Response('SYNTHETIC_SECRET_ERROR', { status: 401 })
      const unauthorized = await f.quota.get()
      assert.equal(unauthorized.state, 'auth-required')
      assert.equal(unauthorized.weekly, undefined)
      assert.ok(!JSON.stringify(unauthorized).includes('SYNTHETIC'))
    } finally { await f.dispose() }
  })

  it('rejects old 401/403 responses when body cancellation finishes after an account switch', async () => {
    for (const status of [401, 403]) {
      let releaseCancel!: () => void
      let started!: () => void
      const cancelStarted = new Promise<void>(resolve => { started = resolve })
      let calls = 0
      const f = fixture(async () => ++calls === 1
        ? new Response(new ReadableStream({ cancel() {
          started()
          return new Promise<void>(resolve => { releaseCancel = resolve })
        } }), { status })
        : Response.json(payload()))
      try {
        const previous = f.quota.get()
        await cancelStarted
        f.record(grant('SYNTHETIC_ACCOUNT_B')); f.quota.invalidate()
        const current = await f.quota.get()
        assert.equal(current.state, 'ready')
        releaseCancel()
        assert.deepEqual(await previous, current, `${status}: old response must not overwrite the new account`)
        assert.deepEqual(await f.quota.get(), current, `${status}: old response must not replace the cache`)
        assert.equal(f.calls, 2)
      } finally { releaseCancel?.(); await f.dispose() }
    }
  })

  it('preserves per-account Retry-After through configuration invalidation, token refresh and account switches', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let calls = 0
    const f = fixture(async () => ++calls === 1
      ? new Response('', { status: 429, headers: { 'retry-after': '120' } })
      : Response.json(payload()))
    try {
      const limited = await f.quota.get()
      f.quota.invalidate() // The public settings/document-updated listener does this.
      assert.equal((await f.quota.get()).retryAt, limited.retryAt)
      assert.equal(f.calls, 1, 'configuration changes cannot bypass Retry-After')
      f.record(grant('SYNTHETIC_ACCOUNT', 'SYNTHETIC_REFRESHED_ACCESS')); f.quota.invalidate()
      assert.equal((await f.quota.get()).retryAt, limited.retryAt)
      assert.equal(f.calls, 1, 'refreshing the same account must keep its cooldown')
      f.record(grant('SYNTHETIC_ACCOUNT_B')); f.quota.invalidate()
      assert.equal((await f.quota.get()).state, 'ready', 'another account must not inherit the cooldown')
      assert.equal(f.calls, 2)
      f.record(grant()); f.quota.invalidate()
      assert.equal((await f.quota.get()).retryAt, limited.retryAt)
      assert.equal(f.calls, 2, 'switching back must preserve the original account cooldown')
      t.mock.timers.tick(120_001)
      assert.equal((await f.quota.get()).state, 'ready')
      assert.equal(f.calls, 3)
    } finally { await f.dispose() }
  })

  it('keeps exponential failure backoff across view invalidation', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    const f = fixture(async () => new Response('', { status: 503 }))
    try {
      assert.equal((await f.quota.get()).retryAt, Date.now() + 30_000)
      t.mock.timers.tick(30_000)
      f.quota.invalidate()
      assert.equal((await f.quota.get()).retryAt, Date.now() + 60_000)
      assert.equal(f.calls, 2)
    } finally { await f.dispose() }
  })

  it('registers Retry-After before awaiting response cleanup so invalidation cannot open a retry window', async () => {
    let releaseCancel!: () => void
    let started!: () => void
    const cancelStarted = new Promise<void>(resolve => { started = resolve })
    let calls = 0
    const f = fixture(async () => ++calls === 1 ? new Response(new ReadableStream({ cancel() {
      started()
      return new Promise<void>(resolve => { releaseCancel = resolve })
    } }), { status: 429, headers: { 'retry-after': '120' } }) : Response.json(payload()))
    let previous: Promise<QuotaView> | undefined
    try {
      previous = f.quota.get()
      await cancelStarted
      f.quota.invalidate()
      const current = await f.quota.get()
      assert.equal(f.calls, 1, 'configuration invalidation must not bypass the known server cooldown')
      assert.equal(current.state, 'unavailable')
      assert.ok(current.retryAt! > Date.now() + 110_000)
      releaseCancel()
      await previous
    } finally { releaseCancel?.(); await previous; await f.dispose() }
  })
})

describe('L3 shared Codex quota Client store', () => {
  it('preserves each model badge tone using host theme tokens', () => {
    const styles = (['neutral', 'info', 'success', 'warning'] as const).map(modelBadgeStyle)
    assert.equal(new Set(styles.map(style => style.color)).size, 4)
    assert.equal(new Set(styles.map(style => style.background)).size, 4)
    for (const style of styles) {
      assert.match(style.color!, /^var\(--dsw-alias-/u)
      assert.match(style.background!, /^var\(--dsw-alias-/u)
    }
  })
  it('shares one read between labels, cancels on logout notifications and releases all subscriptions', async () => {
    let calls = 0
    let notify!: () => void
    let unwatched = 0
    let unlistened = 0
    const releases: Array<(value: QuotaView) => void> = []
    const value: QuotaView = { epoch: 'epoch', generation: 0, state: 'ready', stale: false, fetchedAt: Date.now(),
      weekly: { usedPercent: 28, remainingPercent: 72, windowSeconds: 604_800, resetsAt: Date.now() + 100_000 } }
    const store = new QuotaStore({
      async read() { calls++; return calls === 1 ? value : new Promise(resolve => { releases.push(resolve) }) },
      visible: () => true,
      listen: () => () => { unlistened++ },
      watch(_epoch, onChange) { notify = onChange; return () => { unwatched++ } },
    })
    const one = store.subscribe(() => {})
    const two = store.subscribe(() => {})
    try {
      await setImmediate()
      assert.equal(calls, 1)
      assert.equal(store.snapshot()?.weekly?.remainingPercent, 72)
      const pending = store.refresh()
      notify()
      assert.equal(store.snapshot(), value, 'a replacement read must keep the previous display until it settles')
      // The invalidation starts a replacement request; release only that latest response.
      releases[1]!({ epoch: 'epoch', generation: 1, state: 'signed-out', stale: false })
      await setImmediate()
      assert.equal(store.snapshot()?.state, 'signed-out')
      one(); two()
      assert.equal(unlistened, 1)
      assert.equal(unwatched, 1)
      assert.equal(store.snapshot()?.state, 'signed-out')
      releases[0]!(value)
      await pending
      assert.equal(store.snapshot()?.state, 'signed-out', 'a late result cannot undo the confirmed sign-out')
    } finally { store.stop() }
  })

  it('retains the last completed state across hidden pages, model switches and loading responses', async () => {
    let visible = true
    let notify!: () => void
    let release!: (value: QuotaView) => void
    const previous: QuotaView = { epoch: 'epoch', generation: 0, state: 'no-weekly-window', stale: false }
    let read = async (): Promise<QuotaView> => previous
    const store = new QuotaStore({
      read: () => read(), visible: () => visible,
      listen(onChange) { notify = onChange; return () => {} }, watch: () => () => {},
    })
    let unsubscribe = store.subscribe(() => {})
    try {
      await setImmediate()
      visible = false; notify()
      assert.equal(store.snapshot(), previous)
      unsubscribe()
      read = () => new Promise(resolve => { release = resolve })
      visible = true
      unsubscribe = store.subscribe(() => {})
      assert.equal(store.snapshot(), previous, 'returning to Codex must preserve its last completed state')
      release({ epoch: 'epoch', generation: 1, state: 'loading', stale: false })
      await setImmediate()
      assert.equal(store.snapshot(), previous, 'an intermediate loading response must not replace the display')
      const next: QuotaView = { epoch: 'epoch', generation: 2, state: 'signed-out', stale: false }
      read = async () => next
      await store.refresh()
      assert.equal(store.snapshot(), next, 'a completed sign-out response must replace the retained state')
    } finally { unsubscribe() }
  })

  it('does not resurrect older generations after logout or carry samples into a replacement Host', async () => {
    let value: QuotaView = { epoch: 'a', generation: 3, state: 'signed-out', stale: false }
    const store = new QuotaStore({ read: async () => value, visible: () => true,
      listen: () => () => {}, watch: () => () => {} })
    const stop = store.subscribe(() => {})
    try {
      await setImmediate()
      value = { epoch: 'a', generation: 2, state: 'ready', stale: false,
        weekly: { usedPercent: 28, remainingPercent: 72, windowSeconds: 604_800, resetsAt: Date.now() + 100_000 } }
      await store.refresh()
      assert.equal(store.snapshot()?.state, 'signed-out')
      value = { ...value, generation: 4 }
      await store.refresh()
      assert.equal(store.snapshot()?.weekly?.remainingPercent, 72)
      value = { epoch: 'b', generation: 0, state: 'loading', stale: false }
      await store.refresh()
      assert.equal(store.snapshot(), undefined)
      value = { ...value, state: 'signed-out' }
      await store.refresh()
      assert.equal(store.snapshot(), value)
    } finally { stop() }
  })

  it('shows initial errors as unavailable and does not request while hidden', async () => {
    let visible = false
    let calls = 0
    const store = new QuotaStore({
      async read() { calls++; throw new Error('network') }, visible: () => visible,
      listen: () => () => {}, watch: () => () => {},
    })
    const stop = store.subscribe(() => {})
    try {
      await store.refresh()
      assert.equal(calls, 0)
      visible = true
      await store.refresh()
      assert.equal(store.snapshot()?.state, 'unavailable')
    } finally { stop() }
  })
})
