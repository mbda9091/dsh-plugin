import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createFixture,
  approval,
  waitFor,
  turnEndEntry,
  userMessageEntry,
  transientEntry,
} from './notify-web-client-harness.js'
import type { FakeChannelBus, Fixture } from './notify-web-client-harness.js'

/**
 * L3: D3 completion reads, click consumption, and the last-moment delivery
 * guard against the real built Client bundle.
 *
 * The shared harness supplies the VM page, SSE stream, and public Sessions
 * snapshot. Persistent notification tests use a controllable
 * `ServiceWorkerRegistration` so registration/getNotifications/showPromise
 * boundaries and API failures are deterministic rather than timed.
 */

const COMPLETION_KEY = 'notify-web:v4:/:completion:session-1'
const SEEN_KEY = 'notify-web:v4:/:seen:/'

interface PersistentItem {
  readonly title: string
  readonly data: { readonly id: string; readonly sessionId: string }
  closed: boolean
  closeFails: boolean
  close(): void
}

interface PersistentHarness {
  readonly serviceWorker: object
  readonly items: PersistentItem[]
  /** Resolve the pending worker registration. */
  releaseRegister(): void
  /** Resolve a gated `getNotifications({tag})` call. */
  releaseInventory(): void
  /** Resolve a gated `showNotification`. */
  releaseShow(): void
  readonly showCalls: Array<{ title: string; tag: string }>
  readonly registerCalls: number
  readonly inventoryCalls: number
  readonly closeAttempts: number
  readonly failedCloses: number
}

function persistentHarness(options: {
  readonly gateRegister?: boolean
  readonly gateInventory?: boolean
  readonly gateShow?: boolean
  readonly failShows?: number
  /** One-based showNotification call numbers that must reject. */
  readonly failShowNumbers?: readonly number[]
} = {}): PersistentHarness {
  const items: PersistentItem[] = []
  const showCalls: Array<{ title: string; tag: string }> = []
  let registerCalls = 0
  let inventoryCalls = 0
  let closeAttempts = 0
  let failedCloses = 0
  let releaseRegister!: () => void
  let releaseInventory!: () => void
  let releaseShow!: () => void
  const registerGate = new Promise<void>(resolve => { releaseRegister = resolve })
  const inventoryGate = new Promise<void>(resolve => { releaseInventory = resolve })
  const showGate = new Promise<void>(resolve => { releaseShow = resolve })
  let failures = options.failShows ?? 0
  const registration = {
    active: {},
    async getNotifications(query?: { tag?: string }) {
      if (query?.tag !== undefined) inventoryCalls += 1
      if (options.gateInventory === true && query?.tag !== undefined) {
        await inventoryGate
      }
      return items
        .filter(item => !item.closed)
        .filter(item => query?.tag === undefined || query.tag === `dsh-approval:${item.data.id}`
          || query.tag === `dsh-question:${item.data.id}` || query.tag === `dsh-turn-end:${item.data.id}`)
        .map(item => ({
          data: item.data,
          close: () => {
            closeAttempts += 1
            if (item.closeFails) {
              failedCloses += 1
              throw new Error('notification close failed')
            }
            item.closed = true
          },
        }))
    },
    async showNotification(title: string, notificationOptions: { tag?: string; data?: { id: string; sessionId: string } }) {
      showCalls.push({ title, tag: notificationOptions.tag ?? '' })
      if (options.failShowNumbers?.includes(showCalls.length) === true) {
        throw new Error('showNotification failed')
      }
      if (failures > 0) {
        failures -= 1
        throw new Error('showNotification failed')
      }
      if (options.gateShow === true) await showGate
      items.push({
        title,
        data: notificationOptions.data as { id: string; sessionId: string },
        closed: false,
        closeFails: false,
        close() { this.closed = true },
      })
    },
  }
  const serviceWorker = {
    register: async () => {
      registerCalls += 1
      if (options.gateRegister === true) await registerGate
      return registration
    },
    addEventListener() {},
    removeEventListener() {},
  }
  return {
    serviceWorker,
    items,
    releaseRegister,
    releaseInventory,
    releaseShow,
    showCalls,
    get registerCalls() { return registerCalls },
    get inventoryCalls() { return inventoryCalls },
    get closeAttempts() { return closeAttempts },
    get failedCloses() { return failedCloses },
  }
}

function turnEndUpdate(seq: number, sessionId = 'session-1'): Record<string, unknown> {
  return {
    version: 4,
    seq,
    update: {
      type: 'show', kind: 'turn-end', id: `${sessionId}:turn-end:${seq}`, sessionId,
      seq, at: 1, reasonKind: 'completed',
    },
  }
}

function questionUpdate(id: string, sessionId = 's'): Record<string, unknown> {
  return {
    version: 4, epoch: 'e', seq: 1, reset: false,
    pending: [{ type: 'show', kind: 'question', id, sessionId, seq: 1, at: 1, question: 'Answer?' }],
    replay: [],
  }
}

async function startedFixture(options: Parameters<typeof createFixture>[0] = {}): Promise<Fixture> {
  const fixture = createFixture(options)
  fixture.apply()
  await waitFor(() => fixture.fetchUrls.length === 1)
  return fixture
}

describe('L3 notify-web client D3: main-view completion reads', () => {
  it('confirms a candidate instead of showing while the Session is the main view and closes existing completions', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(5, 'session-1'))
    await waitFor(() => fixture.notifications.length === 1)
    assert.equal(fixture.notifications[0]?.closed, false)

    fixture.setMainView('session-1')
    await waitFor(() => fixture.notifications[0]?.closed === true)
    await waitFor(() => storage.get(COMPLETION_KEY) === '5')

    // A replayed/duplicate candidate at or below the max is already read.
    fixture.sendUpdate(turnEndUpdate(5, 'session-1'))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications.length, 1)

    // A completion that happens while still inside the main view is read at
    // its own source seq; it never becomes a system notification.
    fixture.sendUpdate(turnEndUpdate(9, 'session-1'))
    await waitFor(() => storage.get(COMPLETION_KEY) === '9')
    assert.equal(fixture.notifications.length, 1)

    // A future turn after leaving is a new notification, not blocked by max 9.
    fixture.setMainView('session-1', 0)
    fixture.sendUpdate(turnEndUpdate(12, 'session-1'))
    await waitFor(() => fixture.notifications.length === 2)
    assert.equal(fixture.notifications[1]?.closed, false)
  })

  it('reads a completion already present in the public event window on entry, ignoring ordinary tails', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.setSessionEntries('s', [userMessageEntry(1), turnEndEntry(2, 'blocked')])
    fixture.setMainView('s')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(storage.get('notify-web:v4:/:completion:s'), undefined, 'user tails and blocked turns are not reads')

    fixture.appendSessionEntry('s', transientEntry(3))
    fixture.appendSessionEntry('s', userMessageEntry(4))
    fixture.appendSessionEntry('s', turnEndEntry(5))
    await waitFor(() => storage.get('notify-web:v4:/:completion:s') === '5')

    // Leaving stops incremental observation but does not undo the capture.
    fixture.setMainView('s', 0)
    fixture.appendSessionEntry('s', turnEndEntry(8))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(storage.get('notify-web:v4:/:completion:s'), '5')
    fixture.setMainView('s')
    await waitFor(() => storage.get('notify-web:v4:/:completion:s') === '8')
  })

  it('does not read a retained event window without positive main-view retention', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.setSessionEntries('s', [turnEndEntry(7)])
    fixture.setMainView('s', 0)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(storage.get('notify-web:v4:/:completion:s'), undefined)
    fixture.setMainView('s')
    await waitFor(() => storage.get('notify-web:v4:/:completion:s') === '7')
  })

  it('reads a completion first added by prepend before leaving so a late candidate cannot notify', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.setMainView('s')
    fixture.setSessionEntries('s', [userMessageEntry(20)])
    fixture.setSessionEntries('s', [turnEndEntry(10)], 'prepend')
    await waitFor(() => storage.get('notify-web:v4:/:completion:s') === '10')
    assert.equal(fixture.notifications.length, 0)

    fixture.setMainView('s', 0)
    fixture.sendUpdate(turnEndUpdate(10, 's'))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications.length, 0, 'the prepend read must block its late candidate')
  })

  it('blocks a replay from a shared completion max even without any peer message', async t => {
    const storage = new Map<string, string>([[COMPLETION_KEY, '5']])
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: [], replay: [turnEndUpdate(5, 'session-1').update] })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications.length, 0)
  })
})

describe('L3 notify-web client D3: click consumption and records', () => {
  it('advances the completion max on click and does not resurrect it after reload', async t => {
    const storage = new Map<string, string>()
    const first = await startedFixture({ storage })
    t.after(() => first.dispose())
    first.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    first.sendUpdate(turnEndUpdate(5, 'session-1'))
    await waitFor(() => first.notifications.length === 1)
    first.notifications[0]?.onclick?.()
    await waitFor(() => first.notifications[0]?.closed === true)
    assert.deepEqual(first.opened, ['session-1'])
    await waitFor(() => storage.get(COMPLETION_KEY) === '5')
    first.dispose()

    const reloaded = await startedFixture({ storage })
    t.after(() => reloaded.dispose())
    reloaded.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: [], replay: [turnEndUpdate(5, 'session-1').update] })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(reloaded.notifications.length, 0)
  })

  it('dismisses exactly the clicked pending request, preserves it across reload, then forgets it after Host end', async t => {
    const storage = new Map<string, string>()
    const first = await startedFixture({ storage })
    t.after(() => first.dispose())
    const id = 's:question:clicked'
    const sync = questionUpdate(id)
    first.sendSync(sync)
    const request = first.receiveQuestion('s', { callId: 'clicked' })
    await waitFor(() => first.notifications.length === 1)
    first.notifications[0]?.onclick?.()
    await waitFor(() => first.notifications[0]?.closed === true)
    const dismissKey = `notify-web:v4:/:dismiss:${id}`
    const receiptKey = `notify-web:v4:/:receipt:${id}`
    assert.ok(storage.has(dismissKey))
    assert.deepEqual(JSON.parse(storage.get(receiptKey) ?? 'null'), { sessionId: 's' })
    first.dispose()

    const reloaded = await startedFixture({ storage })
    t.after(() => reloaded.dispose())
    reloaded.sendSync(sync)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(reloaded.notifications.length, 0, 'a clicked request stays pending yet must not reappear')
    assert.ok(storage.has(dismissKey))

    reloaded.sendUpdate({
      version: 4, seq: 2,
      update: { type: 'withdraw', kind: 'question', id, sessionId: 's', seq: 2, at: 1 },
    })
    await waitFor(() => !storage.has(dismissKey) && !storage.has(receiptKey))
    request.answer()
    assert.deepEqual(await request.result, { answers: [] })
  })

  it('keeps a pending question and its notification when one page merely settles', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    const id = 's:question:settled'
    fixture.sendSync(questionUpdate(id))
    const request = fixture.receiveQuestion('s', { callId: 'settled' })
    await waitFor(() => fixture.notifications.length === 1)
    request.fail(new Error('one page aborted'))
    await assert.rejects(request.result, /one page aborted/u)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications[0]?.closed, false)
    assert.equal(storage.has(`notify-web:v4:/:dismiss:${id}`), false)
    assert.ok(storage.has(`notify-web:v4:/:receipt:${id}`))
  })

  it('does not show from a wrong-owner receipt and lets the real Remote callback replace it', async t => {
    const id = 's:question:cold'
    const receiptKey = `notify-web:v4:/:receipt:${id}`
    const wrongOwner = JSON.stringify({ sessionId: 'other' })
    const storage = new Map<string, string>([[receiptKey, wrongOwner]])
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync(questionUpdate(id))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications.length, 0, 'an explicit receipt owner must match the id before it is a fact')
    assert.equal(storage.get(receiptKey), wrongOwner, 'an invalid receipt value is retained for diagnosis')

    const request = fixture.receiveQuestion('s', { callId: 'cold' })
    await waitFor(() => fixture.notifications.length === 1)
    assert.deepEqual(JSON.parse(storage.get(receiptKey) ?? 'null'), { sessionId: 's' })
    request.answer()
    assert.deepEqual(await request.result, { answers: [] })
  })

  it('keeps a legacy receipt flag as a valid fact with an unknown owner', async t => {
    const id = 's:question:legacy-receipt'
    const receiptKey = `notify-web:v4:/:receipt:${id}`
    const storage = new Map<string, string>([[receiptKey, '1']])
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate({
      version: 4, seq: 1,
      update: { type: 'show', kind: 'question', id, sessionId: 's', seq: 1, at: 1, question: 'Answer?' },
    })
    await waitFor(() => fixture.notifications.length === 1)
    assert.equal(storage.get(receiptKey), '1')
  })

  it('consumes a Worker openWindow completion parameter with the persistent adapter', async t => {
    const persistent = persistentHarness()
    const storage = new Map<string, string>()
    const first = await startedFixture({ serviceWorker: persistent.serviceWorker, storage })
    t.after(() => first.dispose())
    first.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    first.sendUpdate(turnEndUpdate(5, 'session-1'))
    await waitFor(() => persistent.items.length === 1)
    const data = persistent.items[0]!.data
    first.dispose()
    const reopened = await startedFixture({
      serviceWorker: persistent.serviceWorker, storage,
      pageUrl: `http://127.0.0.1:10089/?notify-web-session=${data.sessionId}&notify-web-id=${encodeURIComponent(data.id)}`,
    })
    t.after(() => reopened.dispose())
    await waitFor(() => storage.get(COMPLETION_KEY) === '5')
    await waitFor(() => persistent.items[0]?.closed === true)
  })

  it('consumes a Worker openWindow completion parameter before the first leader replay', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({
      storage,
      pageUrl: 'http://127.0.0.1:10089/?notify-web-session=session-1&notify-web-id=session-1:turn-end:5',
    })
    t.after(() => fixture.dispose())
    await waitFor(() => storage.get(COMPLETION_KEY) === '5')
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: [], replay: [turnEndUpdate(5, 'session-1').update] })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications.length, 0)
  })
})

describe('L3 notify-web client D3: last-moment delivery guard', () => {
  it('checks confirmation after worker registration settles and right before the native show', async t => {
    const persistent = persistentHarness({ gateRegister: true, gateInventory: true })
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker, storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(3, 'session-1'))
    await waitFor(() => persistent.registerCalls === 1)
    storage.set(COMPLETION_KEY, '3')
    persistent.releaseInventory()
    persistent.releaseRegister()
    persistent.releaseShow()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(persistent.showCalls.length, 0)
  })

  it('checks confirmation after getNotifications settles and immediately before showNotification', async t => {
    const persistent = persistentHarness({ gateInventory: true })
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker, storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(3, 'session-1'))
    await waitFor(() => persistent.inventoryCalls >= 1)
    storage.set(COMPLETION_KEY, '3')
    persistent.releaseInventory()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(persistent.showCalls.length, 0)
  })

  it('closes a notification confirmed while its native show was still pending', async t => {
    const persistent = persistentHarness({ gateShow: true })
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(3, 'session-1'))
    await waitFor(() => persistent.showCalls.length === 1)
    fixture.setMainView('session-1')
    persistent.releaseShow()
    await waitFor(() => persistent.items[0]?.closed === true)
  })

  it('does not mark seen or swallow the candidate after an API failure, and retries on the existing reconnect path', async t => {
    const persistent = persistentHarness({ failShows: 1 })
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker, storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(3, 'session-1'))
    await waitFor(() => String((fixture.global.__NOTIFY_WEB__ as { lastError?: string }).lastError).includes('delivery'))
    assert.equal(persistent.items.length, 0)
    assert.equal(storage.get(SEEN_KEY), undefined)

    fixture.emitWindow('pagehide')
    fixture.emitWindow('pageshow')
    await waitFor(() => fixture.fetchUrls.length === 2)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: [], replay: [turnEndUpdate(3, 'session-1').update] })
    await waitFor(() => persistent.items.length === 1)
    assert.equal(persistent.items[0]?.closed, false)
  })

  it('drains a started show when the leader releases without closing the valid notification', async t => {
    const persistent = persistentHarness({ gateShow: true })
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker })
    t.after(() => fixture.dispose())
    fixture.sendSync({
      version: 4, epoch: 'e', seq: 0, reset: false,
      pending: [approval('session-1:approval:valid', 'pwsh', 'reason')], replay: [],
    })
    await waitFor(() => persistent.showCalls.length === 1)
    fixture.emitWindow('pagehide')
    persistent.releaseShow()
    await waitFor(() => persistent.items.length === 1)
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(persistent.items[0]?.closed, false, 'losing the leader must not close a still-valid notification')
    assert.equal((fixture.global.__NOTIFY_WEB__ as { leader: boolean }).leader, false)
  })
})

describe('L3 notify-web client D3: completion replacement', () => {
  it('replaces the previous same-session completion when the second show resolves later', async t => {
    const persistent = persistentHarness({ gateShow: true })
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(3, 'session-1'))
    await waitFor(() => persistent.showCalls.length === 1)

    // Both candidates arrive as replay while the first native show is pending.
    fixture.sendSync({
      version: 4, epoch: 'e', seq: 1, reset: false, pending: [],
      replay: [turnEndUpdate(3, 'session-1').update, turnEndUpdate(6, 'session-1').update],
    })
    await waitFor(() => (fixture.global.__NOTIFY_WEB__ as { seq?: number }).seq === 1)
    persistent.releaseShow()
    await waitFor(() => persistent.items.length === 2)
    await waitFor(() => persistent.items[0]?.closed === true)
    assert.equal(persistent.items[0]?.data.id, 'session-1:turn-end:3')
    assert.equal(persistent.items[1]?.data.id, 'session-1:turn-end:6')
    assert.equal(persistent.items[1]?.closed, false)

    fixture.sendUpdate(turnEndUpdate(9, 'other-session'))
    await waitFor(() => persistent.items.length === 3)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(persistent.items[2]?.closed, false, 'another Session keeps its completion')
  })

  it('keeps the first completion when the second show fails', async t => {
    const persistent = persistentHarness({ gateShow: true, failShowNumbers: [2] })
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    fixture.sendUpdate(turnEndUpdate(3, 'session-1'))
    await waitFor(() => persistent.showCalls.length === 1)
    fixture.sendUpdate(turnEndUpdate(6, 'session-1'))
    await waitFor(() => (fixture.global.__NOTIFY_WEB__ as { seq?: number }).seq === 6)
    persistent.releaseShow()
    await waitFor(() => persistent.showCalls.length === 2)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(persistent.items.length, 1)
    assert.equal(persistent.items[0]?.data.id, 'session-1:turn-end:3')
    assert.equal(persistent.items[0]?.closed, false)
  })
})

describe('L3 notify-web client D3: recovery', () => {
  it('closes invalid notifications only after a valid sync and keeps records when close fails', async t => {
    const persistent = persistentHarness()
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ serviceWorker: persistent.serviceWorker, storage })
    t.after(() => fixture.dispose())
    const id = 's:question:recover'
    fixture.sendSync(questionUpdate(id))
    const request = fixture.receiveQuestion('s', { callId: 'recover' })
    await waitFor(() => persistent.items.length === 1)
    request.answer()
    assert.deepEqual(await request.result, { answers: [] })

    // The Host terminal closes the notification; make that close fail once.
    persistent.items[0]!.closeFails = true
    fixture.sendUpdate({
      version: 4, seq: 2,
      update: { type: 'withdraw', kind: 'question', id, sessionId: 's', seq: 2, at: 1 },
    })
    await waitFor(() => persistent.failedCloses === 1)
    assert.equal(persistent.items[0]?.closed, false)
    const receiptKey = `notify-web:v4:/:receipt:${id}`
    assert.ok(storage.has(receiptKey), 'a failed physical close retains the request record')

    // A later valid sync sees no live request, retries the close and forgets.
    persistent.items[0]!.closeFails = false
    fixture.sendSync({ version: 4, epoch: 'e', seq: 3, reset: false, pending: [], replay: [] })
    await waitFor(() => persistent.items[0]?.closed === true)
    await waitFor(() => !storage.has(receiptKey))
  })

  it('retries a failed page close on a valid sync before forgetting its receipt', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage, notificationCloseFailures: 1 })
    t.after(() => fixture.dispose())
    const id = 's:question:close-retry'
    const receiptKey = `notify-web:v4:/:receipt:${id}`
    fixture.sendSync(questionUpdate(id))
    fixture.receiveQuestion('s', { callId: 'close-retry' })
    await waitFor(() => fixture.notifications.length === 1)
    const notification = fixture.notifications[0]!

    // A real Host terminal asks for the physical close; it fails and must keep
    // both the native handle and the receipt record for recovery.
    fixture.sendUpdate({
      version: 4, seq: 2,
      update: { type: 'withdraw', kind: 'question', id, sessionId: 's', seq: 2, at: 1 },
    })
    await waitFor(() => fixture.closeAttempts === 1)
    assert.equal(notification.closed, false, 'the failed close keeps the native handle')
    assert.ok(storage.has(receiptKey), 'the failed close keeps the receipt record')

    fixture.sendSync({ version: 4, epoch: 'e', seq: 3, reset: false, pending: [], replay: [] })
    await waitFor(() => fixture.closeAttempts === 2)
    await waitFor(() => notification.closed === true)
    await waitFor(() => !storage.has(receiptKey))
  })

  it('does not treat an invalid sync as authority to clear live notifications', async t => {
    const storage = new Map<string, string>()
    const fixture = await startedFixture({ storage })
    t.after(() => fixture.dispose())
    fixture.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [approval('session-1:approval:a1', 'pwsh', 'x')], replay: [] })
    await waitFor(() => fixture.notifications.length === 1)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 1, reset: false, pending: 'not-a-list', replay: [] })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fixture.notifications[0]?.closed, false)
    fixture.sendSync({ version: 4, epoch: 'e', seq: 2, reset: false, pending: [], replay: [] })
    await waitFor(() => fixture.notifications[0]?.closed === true)
  })

  it('ignores malformed syncs and keeps valid notifications on an explicit incompatible version', async t => {
    const fixture = await startedFixture({ manualTimers: true })
    t.after(() => fixture.dispose())
    fixture.sendSync({
      version: 4, epoch: 'e', seq: 0, reset: false,
      pending: [approval('session-1:approval:a1', 'pwsh', 'x')], replay: [],
    })
    await waitFor(() => fixture.notifications.length === 1)
    const notification = fixture.notifications[0]!

    // Missing version and a non-object payload are malformed, not authority.
    fixture.sendSync({ epoch: 'e', seq: 1, pending: [], replay: [] })
    fixture.sendSync(null)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(notification.closed, false)
    assert.equal(fixture.fetchUrls.length, 1)

    // An explicit incompatible version stops the stream and new shows, but
    // keeps already-valid notifications alive.
    fixture.sendSync({ version: 3, epoch: 'e', seq: 2, reset: false, pending: [], replay: [] })
    await waitFor(() => String((fixture.global.__NOTIFY_WEB__ as { lastError?: string }).lastError).includes('refresh'))
    assert.equal(notification.closed, false)
    assert.equal(fixture.pendingRetries, 0)
    assert.equal(fixture.fetchUrls.length, 1)
  })

  it('closes a peer-confirmed shared worker notification from a non-leader page', async t => {
    const persistent = persistentHarness()
    const storage = new Map<string, string>()
    const channels: FakeChannelBus = new Map()
    persistent.items.push({
      title: 'Turn completed', data: { id: 'session-1:turn-end:4', sessionId: 'session-1' },
      closed: false, closeFails: false, close() { this.closed = true },
    })
    const follower = createFixture({
      serviceWorker: persistent.serviceWorker, storage, channels,
      locks: { request: () => new Promise<void>(() => {}) },
    })
    // The confirming page uses page notifications; the non-leader follower owns
    // the shared worker adapter and closes the existing OS notification on the
    // peer confirmation broadcast.
    const leader = createFixture({ storage, channels })
    t.after(() => follower.dispose())
    t.after(() => leader.dispose())
    follower.apply()
    leader.apply()
    await waitFor(() => leader.fetchUrls.length === 1)
    leader.sendSync({ version: 4, epoch: 'e', seq: 0, reset: false, pending: [], replay: [] })
    leader.sendUpdate(turnEndUpdate(4, 'session-1'))
    await waitFor(() => leader.notifications.length === 1)
    leader.setMainView('session-1')
    await waitFor(() => persistent.items[0]?.closed === true)
  })
})
