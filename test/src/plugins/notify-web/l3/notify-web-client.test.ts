import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createFixture, approval, legacyShow, waitFor } from './notify-web-client-harness.js'
import type { FakeChannelBus } from './notify-web-client-harness.js'

/**
 * L3: the browser consumer of `notify-web`.
 *
 * The Client bundle is an esbuild IIFE. A VM provides a same-origin page, a
 * fake Notification API, a fake `fetch` that returns a controllable SSE stream,
 * and minimal storage/locks services. Tests drive the exact wire frames the Host
 * produces. Shared VM plumbing lives in `notify-web-client-harness.ts`.
 */

describe('L3 notify-web client: wiring', () => {
  it('registers Remote observation before waiting for application UI services', () => {
    const fixture = createFixture()
    assert.deepEqual([...fixture.client.inject], ['remote'])
  })

  it('does nothing in the Desktop shell', () => {
    const fixture = createFixture({ desktop: true })
    fixture.apply()
    assert.equal(fixture.fetchUrls.length, 0)
  })

  it('does nothing when the browser exposes no Notification API', () => {
    const fixture = createFixture({ notification: false })
    assert.doesNotThrow(() => fixture.apply())
    assert.equal(fixture.fetchUrls.length, 0)
  })

  it('publishes permission/connection diagnostics and reconnects after a grant', async () => {
    const fixture = createFixture({ permission: 'default', permissionRequest: () => 'default' })
    fixture.apply()
    const debug = fixture.global['__NOTIFY_WEB__'] as {
      permission: string
      connected: boolean
      leader: boolean
      lastError?: string
      reconnect?: () => void
    } | undefined
    assert.equal(debug?.permission, 'default')
    assert.equal(debug?.connected, false)
    assert.equal(debug?.leader, false)
    assert.equal(typeof debug?.reconnect, 'function')
    assert.equal(fixture.fetchUrls.length, 0)

    fixture.notification.permission = 'granted'
    debug?.reconnect?.()
    await waitFor(() => fixture.fetchUrls.length === 1)
    await waitFor(() => debug?.leader === true)
    await waitFor(() => debug?.connected === true)
    assert.equal(debug?.lastError, undefined)
  })
})

describe('L3 notify-web client: SSE notifications', () => {
  it('starts notifications even when the clicked session cannot be opened during startup', async t => {
    const calls: string[] = []
    const serviceWorker = { addEventListener() {}, removeEventListener() {}, register: async () => ({
      active: {}, getNotifications: async () => [], showNotification: async (title: string) => { calls.push(title) },
    }) }
    const fixture = createFixture({ serviceWorker, openSessionError: true,
      pageUrl: 'http://127.0.0.1:10089/?notify-web-session=old&notify-web-id=old:turn-end:1' })
    fixture.setSessionCatalog(['old'])
    t.after(() => fixture.dispose())
    assert.doesNotThrow(() => fixture.apply())
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [approval('session-1:approval:1', 'test', 'test')], replay: [] })
    await waitFor(() => calls.length === 1)
  })
  it('keeps worker notifications on page exit, dedupes reopen and withdraws across owners', async t => {
    const notifications: Array<{ data: { id: string }; closed: boolean; close(): void }> = []
    const registration = {
      active: {},
      async getNotifications() { return notifications.filter(item => !item.closed) },
      async showNotification(_title: string, options: { data: { id: string } }) {
        const item = { data: options.data, closed: false, close() { item.closed = true } }
        notifications.push(item)
      },
    }
    const serviceWorker = { register: async () => registration, addEventListener() {}, removeEventListener() {} }
    const storage = new Map<string, string>()
    const first = createFixture({ serviceWorker, storage }); t.after(() => first.dispose())
    first.apply()
    await waitFor(() => first.fetchUrls.length === 1)
    const id = 'session-1:approval:keep'
    const sync = { version: 4, epoch: 'e', seq: 0, reset: true, pending: [approval(id, 'test', 'test')], replay: [] }
    first.sendSync(sync)
    await waitFor(() => notifications.length === 1)
    first.emitWindow('pagehide')
    first.dispose()
    assert.equal(notifications[0]!.closed, false)
    const second = createFixture({ serviceWorker, storage }); t.after(() => second.dispose())
    second.apply()
    await waitFor(() => second.fetchUrls.length === 1)
    second.sendSync(sync)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(notifications.length, 1, 'reopening must not show the same notification again')
    second.sendUpdate({ version: 4, seq: 1, update: { type: 'withdraw', kind: 'approval', id, sessionId: 'session-1', seq: 1, at: Date.now() } })
    await waitFor(() => notifications[0]!.closed)
    assert.equal(second.notifications.length, 0, 'persistent path must not create page notifications')
    second.dispose()
    const reopened = createFixture({ serviceWorker, storage, now: () => Date.now() + 60 * 60_000,
      pageUrl: `http://127.0.0.1:10089/?notify-web-session=session-1&notify-web-id=${encodeURIComponent(id)}` })
    reopened.setSessionCatalog(['session-1'])
    t.after(() => reopened.dispose())
    reopened.apply()
    await waitFor(() => reopened.opened.length === 1)
    assert.deepEqual(reopened.opened, ['session-1'])
    await waitFor(() => reopened.fetchUrls.length === 1)
    reopened.sendSync(sync)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(notifications.length, 1, 'click receipt survives reset even when old seen records expired')
  })
  it('joins a legacy candidate with its shared receipt and closes only on Host withdrawal', async t => {
    const fixture = createFixture(); t.after(() => fixture.dispose())
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    const metadata = { protocol: 4, hostEpoch: 'legacy-epoch', requestId: 'legacy-request' }
    const id = 's:question-request:legacy-epoch:legacy-request'
    const request = fixture.receiveQuestion('s', { metadata })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 0, 'a Remote receipt alone must not show a notification')
    fixture.sendSync({
      version: 4, epoch: 'e', seq: 1, reset: false,
      pending: [legacyShow(id, 's', 'legacy-epoch', 'legacy-request')], replay: [],
    })
    await waitFor(() => fixture.notifications.length === 1)
    assert.equal(fixture.notifications[0]!.options.tag, `dsh-question:${id}`)
    assert.equal(fixture.notifications[0]!.options.body, 'A or B?')
    const error = new Error('card cancelled')
    request.fail(error)
    await assert.rejects(request.result, value => value === error)
    assert.equal(fixture.notifications[0]!.closed, false, 'a single page settling is not a global terminal')
    fixture.sendUpdate({
      version: 4, seq: 2,
      update: { type: 'withdraw', kind: 'question', id, sessionId: 's', at: Date.now(),
        hostEpoch: 'legacy-epoch', requestId: 'legacy-request' },
    })
    await waitFor(() => fixture.notifications[0]?.closed === true)
  })

  it('stores a leader candidate until its shared receipt arrives', async t => {
    const fixture = createFixture(); t.after(() => fixture.dispose())
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    const id = 's:question-request:late-epoch:late-request'
    fixture.sendSync({
      version: 4, epoch: 'e', seq: 1, reset: false,
      pending: [legacyShow(id, 's', 'late-epoch', 'late-request')], replay: [],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 0, 'an SSE candidate alone must not show a notification')
    const request = fixture.receiveQuestion('s', {
      metadata: { protocol: 4, hostEpoch: 'late-epoch', requestId: 'late-request' },
    })
    await waitFor(() => fixture.notifications.length === 1)
    assert.equal(fixture.notifications[0]!.options.tag, `dsh-question:${id}`)
    request.answer()
    assert.deepEqual(await request.result, { answers: [] })
  })

  it('shows once when the leader receives another page legacy request and answer still passes through', async t => {
    const storage = new Map<string, string>()
    const channels: FakeChannelBus = new Map()
    const follower = createFixture({ storage, channels, locks: { request: () => new Promise<void>(() => {}) } })
    const leader = createFixture({ storage, channels })
    t.after(() => follower.dispose())
    t.after(() => leader.dispose())
    follower.apply()
    leader.apply()
    await waitFor(() => leader.fetchUrls.length === 1)
    const id = 's:question-request:cross-epoch:cross-request'
    leader.sendSync({
      version: 4, epoch: 'e', seq: 1, reset: false,
      pending: [legacyShow(id, 's', 'cross-epoch', 'cross-request')], replay: [],
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(leader.notifications.length, 0)
    const request = follower.receiveQuestion('s', {
      metadata: { protocol: 4, hostEpoch: 'cross-epoch', requestId: 'cross-request' },
    })
    await waitFor(() => leader.notifications.length === 1)
    assert.equal(leader.notifications[0]!.options.tag, `dsh-question:${id}`)
    assert.equal(follower.notifications.length, 0, 'the non-leader page must not deliver')
    request.answer()
    assert.deepEqual(await request.result, { answers: [] })
  })

  it('does not notify from a request without a shared identity and preserves the answer', async t => {
    const fixture = createFixture(); t.after(() => fixture.dispose())
    fixture.apply()
    const plain = fixture.receiveQuestion('s')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 0)
    plain.answer()
    assert.deepEqual(await plain.result, { answers: [] })
    const invalid = fixture.receiveQuestion('s2', {
      metadata: { protocol: 3, hostEpoch: 'x', requestId: 'y' },
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 0)
    invalid.answer()
    assert.deepEqual(await invalid.result, { answers: [] })
  })

  it('remembers receipt before the SSE candidate arrives without notifying from the tool alone', async t => {
    const fixture = createFixture(); t.after(() => fixture.dispose())
    fixture.apply()
    fixture.receiveQuestion('s', { callId: 'c' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 0)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: [{
      type: 'show', kind: 'question', id: 's:question:c', sessionId: 's', seq: 1, at: 1, question: 'Ready?',
    }], replay: [] })
    await waitFor(() => fixture.notifications.length === 1)
  })

  it('deduplicates a question across sync/replay, opens its session, and never resurrects its click after reload', async () => {
    const storage = new Map<string, string>()
    const fixture = createFixture({ storage })
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    const question = { type: 'show', kind: 'question', id: 's:question:c', sessionId: 's',
      seq: 1, at: Date.now(), question: ' Which\n option? ' }
    const sync = { version: 4, epoch: 'e', seq: 1, reset: false, pending: [question], replay: [question] }
    fixture.sendSync(sync)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 0, 'tool events alone must not notify')
    fixture.receiveQuestion('s', { callId: 'c' })
    await waitFor(() => fixture.notifications.length === 1)
    assert.equal(fixture.notifications[0]?.title, '需要你的回复')
    assert.equal(fixture.notifications[0]?.options.body, 'Which option?')
    fixture.sendSync(sync)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 1)
    assert.ok([...storage.values()].every(value => !value.includes('Which')))
    fixture.setSessionCatalog(['s'])
    fixture.notifications[0]?.onclick?.()
    await waitFor(() => fixture.opened.length === 1)
    assert.deepEqual(fixture.opened, ['s'])
    const dismissKey = 'notify-web:v4:/:dismiss:s:question:c'
    assert.ok(storage.has(dismissKey), 'a clicked pending request keeps its dismiss record')
    fixture.dispose()
    const reloaded = createFixture({ storage })
    reloaded.apply()
    await waitFor(() => reloaded.fetchUrls.length === 1)
    reloaded.sendSync(sync)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(reloaded.notifications.length, 0, 'a clicked request must not reappear while still pending')
    assert.ok(storage.has(dismissKey))
    reloaded.sendSync({ ...sync, seq: 2, pending: [], replay: [] })
    await waitFor(() => !storage.has(dismissKey))
    assert.equal(reloaded.notifications.length, 0)
    reloaded.dispose()
  })

  it('withdraws only the answered question and leaves other pending questions visible', async () => {
    const fixture = createFixture()
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    const first = { type: 'show', kind: 'question', id: 's:question:c1', sessionId: 's', seq: 1, at: 1, question: 'First?' }
    const second = { ...first, id: 's:question:c2', question: 'Second?' }
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: [first, second], replay: [] })
    fixture.receiveQuestion('s', { callId: 'c1' })
    fixture.receiveQuestion('s', { callId: 'c2' })
    await waitFor(() => fixture.notifications.length === 2)
    fixture.sendUpdate({ version: 4, seq: 2, update: { ...first, type: 'withdraw' } })
    await waitFor(() => fixture.notifications[0]?.closed === true)
    assert.equal(fixture.notifications[1]?.closed, false)
    fixture.dispose()
  })

  it('rejects an unknown protocol without retrying or displaying unsupported payloads', async () => {
    const fixture = createFixture({ manualTimers: true })
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({ version: 99, epoch: 'e', seq: 0, pending: [approval('s:approval:a', 'x', '')], replay: [] })
    await waitFor(() => String((fixture.global.__NOTIFY_WEB__ as { lastError?: string }).lastError).includes('refresh'))
    assert.equal(fixture.pendingRetries, 0)
    assert.equal(fixture.notifications.length, 0)
    fixture.dispose()
  })

  it('shows a synced approval and opens its Session on click', async () => {
    const fixture = createFixture()
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({
      version: 4,
      epoch: 'epoch-1',
      seq: 0,
      reset: false,
      pending: [approval('session-1:approval:a1', 'pwsh', '  need\n access  ')],
      replay: [],
    })
    await waitFor(() => fixture.notifications.length === 1)
    const notification = fixture.notifications[0]
    assert.ok(notification !== undefined)
    assert.equal(notification.title, '需要确认权限')
    assert.equal(notification.options.body, 'pwsh 正在请求授权：need access')
    assert.equal(notification.options.tag, 'dsh-approval:session-1:approval:a1')

    fixture.setSessionCatalog(['session-1'])
    notification.onclick?.()
    assert.equal(notification.closed, true)
    assert.equal(fixture.focusCount, 1)
    await waitFor(() => fixture.opened.length === 1)
    assert.deepEqual(fixture.opened, ['session-1'])
  })

  it('handles live show, withdraw, and turn-end updates', async () => {
    const fixture = createFixture()
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate({
      version: 4,
      seq: 1,
      update: approval('session-1:approval:a1', 'pwsh', 'x'),
    })
    await waitFor(() => fixture.notifications.length === 1)
    fixture.sendUpdate({
      version: 4,
      seq: 2,
      update: { type: 'withdraw', kind: 'approval', id: 'session-1:approval:a1', sessionId: 'session-1', seq: 2, at: Date.now() },
    })
    await waitFor(() => fixture.notifications[0]?.closed === true)
    assert.equal(fixture.notifications[0]?.closed, true)

    fixture.sendUpdate({
      version: 4,
      seq: 3,
      update: { type: 'show', kind: 'turn-end', id: 'session-1:turn-end:3', sessionId: 'session-1', seq: 3, at: Date.now(), reasonKind: 'error', errorMessage: 'boom' },
    })
    await waitFor(() => fixture.notifications.length === 2)
    assert.equal(fixture.notifications[1]?.title, '对话出错')
    assert.equal(fixture.notifications[1]?.options.body, 'boom')
  })

  it('closes approvals that disappear from a reset sync', async () => {
    const fixture = createFixture()
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [approval('session-1:approval:a1', 'pwsh', 'x')], replay: [] })
    await waitFor(() => fixture.notifications.length === 1)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 3, reset: true, pending: [], replay: [] })
    await waitFor(() => fixture.notifications[0]?.closed === true)
    assert.equal(fixture.notifications[0]?.closed, true)
  })

  it('resumes with the stored cursor after a stream ends', async (t) => {
    const fixture = createFixture({ manualTimers: true })
    t.after(() => fixture.dispose())
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({ version: 4, epoch: 'epoch-1', seq: 5, reset: false, pending: [], replay: [] })
    fixture.closeStream()
    await waitFor(() => fixture.pendingRetries === 1)
    fixture.runRetry()
    await waitFor(() => fixture.fetchUrls.length === 2)
    const second = new URL(fixture.fetchUrls[1] ?? '')
    assert.equal(second.searchParams.get('epoch'), 'epoch-1')
    assert.equal(second.searchParams.get('seq'), '5')
  })

  it('replays only approvals not withdrawn in the replay window', async () => {
    const fixture = createFixture()
    fixture.apply()
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.sendSync({
      version: 4,
      epoch: 'e',
      seq: 2,
      reset: false,
      pending: [approval('session-1:approval:a2', 'pwsh', 'pending')],
      replay: [
        { type: 'show', kind: 'approval', id: 'session-1:approval:a1', sessionId: 'session-1', seq: 1, at: Date.now(), toolName: 'pwsh', reason: 'gone' },
        { type: 'withdraw', kind: 'approval', id: 'session-1:approval:a1', sessionId: 'session-1', seq: 2, at: Date.now() },
      ],
    })
    await waitFor(() => fixture.notifications.some((notification) => notification.options.tag === 'dsh-approval:session-1:approval:a2'))
    const pendingNotification = fixture.notifications.find((notification) => notification.options.tag === 'dsh-approval:session-1:approval:a2')
    assert.ok(pendingNotification !== undefined)
    assert.equal(pendingNotification.closed, false)
  })
})

describe('L3 notify-web client: reconnect regressions', () => {
  it('does not wait for a legacy leader and explicitly negotiates the question protocol', async t => {
    let requested = ''
    const fixture = createFixture({ locks: { request: async (name, _options, callback) => {
      requested = name
      if (name === 'notify-web:v3:/') return // A legacy tab holds the old-version lock indefinitely.
      await callback()
    } } })
    t.after(() => fixture.dispose())
    fixture.apply()
    await waitFor(() => requested !== '')
    assert.equal(requested, 'notify-web:v4:/')
    await waitFor(() => fixture.fetchUrls.length === 1)
    assert.equal(new URL(fixture.fetchUrls[0]!).searchParams.get('protocol'), '4')
    fixture.sendSync({ version: 4, epoch: 'new', seq: 1, reset: false, pending: [{
      type: 'show', kind: 'question', id: 'session-1:question:new', sessionId: 'session-1', seq: 1, at: 1000, question: 'A or B?',
    }], replay: [] })
    fixture.receiveQuestion('session-1', { callId: 'new' })
    await waitFor(() => fixture.notifications.length === 1)
    assert.equal(fixture.notifications[0]!.options.body, 'A or B?')
  })
  it('keeps diagnostics accurate after active reconnects without Web Locks', async (t) => {
    const fixture = createFixture()
    t.after(() => fixture.dispose())
    fixture.apply()
    const debug = fixture.global['__NOTIFY_WEB__'] as {
      connected: boolean
      leader: boolean
      reconnect(): void
    }
    await waitFor(() => debug.connected)
    debug.reconnect()
    debug.reconnect()
    assert.equal(fixture.fetchUrls.length, 1, 'replacement waits for old consumer cleanup')
    await waitFor(() => fixture.fetchUrls.length === 2 && debug.connected)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(debug.leader, true)
    assert.equal(debug.connected, true)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false,
      pending: [approval('session-1:approval:a1', 'pwsh', 'x')], replay: [] })
    await waitFor(() => fixture.notifications.length === 1)
  })

  for (const storageFailure of ['read-write', 'write'] as const) {
    it(`keeps the in-memory cursor when storage fails (${storageFailure})`, async (t) => {
      const fixture = createFixture({ manualTimers: true, storageFailure, storage: new Map([
        ['notify-web:v4:cursor:/', JSON.stringify({ epoch: 'e', seq: 1 })],
      ]) })
      t.after(() => fixture.dispose())
      fixture.apply()
      fixture.sendSync({ version: 4, epoch: 'e', seq: 5, reset: false, pending: [], replay: [] })
      fixture.closeStream()
      await waitFor(() => fixture.pendingRetries === 1)
      fixture.runRetry()
      await waitFor(() => fixture.fetchUrls.length === 2)
      const url = new URL(fixture.fetchUrls[1] ?? '')
      assert.equal(url.searchParams.get('epoch'), 'e')
      assert.equal(url.searchParams.get('seq'), '5')
      fixture.sendSync({ version: 4, epoch: 'e', seq: 6, reset: false, pending: [], replay: [
        { type: 'show', kind: 'turn-end', id: 's:turn-end:6', sessionId: 's', seq: 6, at: 1, reasonKind: 'completed' },
      ] })
      await waitFor(() => fixture.notifications.length === 1)
      assert.equal(fixture.notifications[0]?.title, '对话已完成')
    })
  }

  it('loads the handover cursor when the lock is acquired, not while waiting', async (t) => {
    const storage = new Map<string, string>()
    let acquire: (() => Promise<void>) | undefined
    const fixture = createFixture({ storage, locks: { request: async (_name, _options, callback) => { acquire = callback } } })
    t.after(() => fixture.dispose())
    fixture.apply()
    assert.equal(fixture.fetchUrls.length, 0)
    storage.set('notify-web:v4:cursor:/', JSON.stringify({ epoch: 'other-leader', seq: 9 }))
    assert.ok(acquire !== undefined)
    const running = acquire()
    await waitFor(() => fixture.fetchUrls.length === 1)
    const url = new URL(fixture.fetchUrls[0] ?? '')
    assert.equal(url.searchParams.get('epoch'), 'other-leader')
    assert.equal(url.searchParams.get('seq'), '9')
    fixture.dispose()
    await running
  })

  it('does not re-show a dismissed approval on ordinary reconnect, but restores it after reload', async (t) => {
    const storage = new Map<string, string>()
    const fixture = createFixture({ storage, manualTimers: true })
    t.after(() => fixture.dispose())
    const sync = { version: 4, epoch: 'e', seq: 1, reset: false, pending: [approval('session-1:approval:a1', 'pwsh', 'x')], replay: [] }
    fixture.apply()
    fixture.sendSync(sync)
    await waitFor(() => fixture.notifications.length === 1)
    fixture.notifications[0]?.close()
    fixture.closeStream()
    await waitFor(() => fixture.pendingRetries === 1)
    fixture.runRetry()
    await waitFor(() => fixture.fetchUrls.length === 2)
    fixture.sendSync(sync)
    fixture.closeStream()
    await waitFor(() => fixture.pendingRetries === 1)
    assert.equal(fixture.notifications.length, 1)
    fixture.dispose()

    const reloaded = createFixture({ storage })
    t.after(() => reloaded.dispose())
    reloaded.apply()
    reloaded.sendSync(sync)
    await waitFor(() => reloaded.notifications.length === 1)
  })

  it('keeps valid notifications through pagehide and only re-shows after an epoch reset', async (t) => {
    const fixture = createFixture()
    t.after(() => fixture.dispose())
    const sync = { version: 4, epoch: 'e', seq: 1, reset: false, pending: [approval('session-1:approval:a1', 'pwsh', 'x')], replay: [] }
    fixture.apply()
    fixture.sendSync(sync)
    await waitFor(() => fixture.notifications.length === 1)
    fixture.emitWindow('pagehide')
    assert.equal(fixture.notifications[0]?.closed, false, 'page exit is not a request terminal')
    fixture.emitWindow('pageshow')
    await waitFor(() => fixture.fetchUrls.length === 2)
    fixture.sendSync(sync)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(fixture.notifications.length, 1, 'a valid notification must not be re-shown')
    fixture.sendSync({ ...sync, epoch: 'new-epoch', reset: true })
    await waitFor(() => fixture.notifications.length === 2)
    assert.equal(fixture.notifications[0]?.closed, true)
    assert.equal(fixture.notifications[1]?.closed, false)
  })

  it('backs off repeated EOF responses, caps delays, resets after stability, and cancels on disposal', async (t) => {
    let now = 0
    const fixture = createFixture({ manualTimers: true, now: () => now })
    t.after(() => fixture.dispose())
    fixture.apply()
    for (let index = 0; index < 8; index += 1) {
      fixture.closeStream()
      await waitFor(() => fixture.pendingRetries === 1)
      assert.equal(fixture.fetchUrls.length, index + 1, 'no fetch before the retry timer fires')
      const delay = fixture.retryDelays[index]
      const base = Math.min(30_000, 500 * 2 ** index)
      assert.ok(delay !== undefined && delay >= base && delay <= Math.min(30_000, base * 1.25))
      fixture.runRetry()
      await waitFor(() => fixture.fetchUrls.length === index + 2)
    }
    now += 30_000
    fixture.closeStream()
    await waitFor(() => fixture.pendingRetries === 1)
    const stableDelay = fixture.retryDelays.at(-1)
    assert.ok(stableDelay !== undefined && stableDelay >= 500 && stableDelay <= 625)
    fixture.dispose()
    assert.equal(fixture.pendingRetries, 0)
    assert.equal(fixture.fetchUrls.length, 9)
  })
})

describe('L3 notify-web client: permission', () => {
  it('requests permission immediately without events or gestures, then starts the stream', async () => {
    const fixture = createFixture({ permission: 'default' })
    fixture.apply()
    assert.equal(fixture.notification.requestCount, 1)
    assert.equal(fixture.fetchUrls.length, 0)
    fixture.emitWindow('pointerdown')
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.emitWindow('keydown')
    assert.equal(fixture.notification.requestCount, 1)
    fixture.dispose()
  })

  it('does not duplicate a pending startup permission request on interaction', async () => {
    let resolve!: (permission: string) => void
    const permission = new Promise<string>(done => { resolve = done })
    const fixture = createFixture({ permission: 'default', permissionRequest: () => permission })
    fixture.apply()
    fixture.emitWindow('pointerdown')
    fixture.emitWindow('keydown')
    assert.equal(fixture.notification.requestCount, 1)
    assert.equal(fixture.fetchUrls.length, 0)
    resolve('granted')
    await waitFor(() => fixture.fetchUrls.length === 1)
    fixture.dispose()
  })

  for (const failure of ['default', 'reject', 'throw'] as const) {
    it(`falls back to one gesture after startup permission ${failure}`, async () => {
      let requests = 0
      const fixture = createFixture({ permission: 'default', permissionRequest: () => {
        if (++requests > 1) return 'granted'
        if (failure === 'throw') throw new Error('user activation required')
        if (failure === 'reject') return Promise.reject(new Error('user activation required'))
        return 'default'
      } })
      fixture.apply()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(fixture.notification.requestCount, 1)
      assert.equal(fixture.fetchUrls.length, 0)
      fixture.emitWindow('pointerdown')
      fixture.emitWindow('keydown')
      await waitFor(() => fixture.fetchUrls.length === 1)
      assert.equal(fixture.notification.requestCount, 2)
      fixture.dispose()
    })
  }

  it('does not prompt on every gesture when the fallback is also dismissed', async () => {
    const fixture = createFixture({ permission: 'default', permissionRequest: () => 'default' })
    fixture.apply()
    await new Promise(resolve => setImmediate(resolve))
    fixture.emitWindow('keydown')
    await new Promise(resolve => setImmediate(resolve))
    fixture.emitWindow('pointerdown')
    fixture.emitWindow('keydown')
    assert.equal(fixture.notification.requestCount, 2)
    assert.equal(fixture.fetchUrls.length, 0)
    fixture.dispose()
  })

  for (const permission of ['granted', 'denied']) {
    it(`does not request permission already ${permission}`, () => {
      const fixture = createFixture({ permission })
      fixture.apply()
      fixture.emitWindow('pointerdown')
      fixture.emitWindow('keydown')
      assert.equal(fixture.notification.requestCount, 0)
      assert.equal(fixture.fetchUrls.length, permission === 'granted' ? 1 : 0)
      fixture.dispose()
    })
  }

  it('does not retry or subscribe after the startup request is denied', async () => {
    const fixture = createFixture({ permission: 'default', permissionRequest: () => 'denied' })
    fixture.apply()
    await new Promise(resolve => setImmediate(resolve))
    fixture.emitWindow('pointerdown')
    fixture.emitWindow('keydown')
    assert.equal(fixture.notification.requestCount, 1)
    assert.equal(fixture.fetchUrls.length, 0)
    fixture.dispose()
  })

  for (const result of ['granted', 'default']) {
    it(`ignores a late ${result} permission result after disposal`, async () => {
      let resolve!: (permission: string) => void
      const permission = new Promise<string>(done => { resolve = done })
      const fixture = createFixture({ permission: 'default', permissionRequest: () => permission })
      fixture.apply()
      fixture.dispose()
      resolve(result)
      await new Promise(resolve => setImmediate(resolve))
      fixture.emitWindow('pointerdown')
      assert.equal(fixture.notification.requestCount, 1)
      assert.equal(fixture.fetchUrls.length, 0)
    })
  }
})
