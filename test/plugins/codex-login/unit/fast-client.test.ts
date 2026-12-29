import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { FastStore, PlusStore, type FastTransport } from './modules.js'

function deferred() {
  let resolve!: (value: unknown) => void
  const promise = new Promise<unknown>(done => { resolve = done })
  return { promise, resolve }
}

function fixture() {
  const status: { epoch: string, plusOwned?: boolean } = { epoch: 'one', plusOwned: true }
  const view = { epoch: 'one', sessionId: 'A', revision: 1, available: true, enabled: false }
  const writes: object[] = []
  let watches = 0
  let notify!: (connected: boolean) => void
  const transport: FastTransport = {
    async request(operation, body) {
      if (operation === 'status') return { ...status }
      if (operation === 'fast-state') return state.read(body!)
      writes.push(body!)
      return state.write()
    },
    watch(epoch, listener) {
      assert.equal(epoch, status.epoch)
      watches++
      notify = listener
      queueMicrotask(() => listener(true))
      return () => { watches-- }
    },
    listen() { return () => {} },
  }
  const plus = new PlusStore(transport)
  const store = new FastStore(plus, 'A')
  const state = {
    plus, store, status, view, writes,
    get watches() { return watches },
    async event(connected = true) { notify(connected); await setImmediate() },
    async read(body: object): Promise<unknown> {
      assert.deepEqual(body, { epoch: status.epoch, sessionId: 'A' })
      return { ...view }
    },
    async write(): Promise<unknown> { return { ...view, revision: 2, enabled: true } },
    stop: store.subscribe(() => {}),
  }
  return state
}

describe('Codex Plus browser state', () => {
  it('keeps only the display on failed reads and disconnects, never across roots or Hosts', async () => {
    const f = fixture()
    await setImmediate()
    assert.equal(f.store.lastEnabled('one'), false)
    await f.store.toggle()
    const read = f.read
    f.read = async () => { throw new Error('offline') }
    await f.event()
    assert.equal(f.store.snapshot().view, undefined)
    assert.equal(f.store.lastEnabled('one'), true)
    assert.equal(new FastStore(f.plus, 'B').lastEnabled('one'), undefined)
    await f.event(false)
    assert.equal(f.store.lastEnabled('one'), true)
    assert.equal(f.store.lastEnabled('two'), undefined)
    await f.store.toggle()
    assert.equal(f.writes.length, 1)
    f.status.epoch = f.view.epoch = 'two'
    await f.plus.refresh()
    await setImmediate()
    assert.equal(f.store.lastEnabled('one'), undefined)
    assert.equal(f.store.lastEnabled('two'), undefined)
    f.read = read
    await f.event()
    assert.equal(f.store.lastEnabled('two'), false)
    f.stop()
  })

  it('keeps the confirmed display but blocks stale writes throughout a connected refresh', async () => {
    const f = fixture()
    await setImmediate()
    const next = deferred()
    f.read = () => next.promise
    const refresh = f.event()
    assert.equal(f.plus.snapshot()?.ready, true)
    assert.deepEqual(f.store.snapshot().view, f.view)
    await refresh
    await f.store.toggle()
    assert.equal(f.writes.length, 0)
    assert.deepEqual(f.store.snapshot().view, f.view)
    next.resolve({ ...f.view, enabled: true, revision: 2 })
    await setImmediate()
    assert.equal(f.store.snapshot().view?.enabled, true)
    await f.event(false)
    assert.equal(f.store.snapshot().view, undefined)
    f.stop()
  })

  it('keeps the root switch during model changes and rejects obsolete responses', async () => {
    const f = fixture()
    await setImmediate()
    await f.store.toggle()
    const old = deferred()
    const next = deferred()
    f.read = () => old.promise
    f.store.recheck()
    f.read = () => next.promise
    f.store.recheck()
    old.resolve({ ...f.view, revision: 3, enabled: false })
    await setImmediate()
    assert.equal(f.store.snapshot().view?.enabled, true)
    assert.equal(f.store.snapshot().refreshing, true)
    await f.store.toggle()
    assert.equal(f.writes.length, 1)
    next.resolve({ ...f.view, revision: 4, enabled: true })
    await setImmediate()
    assert.equal(f.store.snapshot().view?.revision, 4)
    assert.ok(!f.store.snapshot().refreshing)
    f.stop()
  })

  it('requires explicit ownership and shares a stream across the quota label and control', async () => {
    const f = fixture()
    const stopLabel = f.plus.subscribe(() => {})
    delete f.status.plusOwned
    await setImmediate()
    await f.event()
    assert.equal(f.watches, 1)
    assert.equal(f.plus.snapshot(), undefined)
    assert.equal(f.store.snapshot().view, undefined)
    f.status.plusOwned = true
    await f.event()
    assert.deepEqual(f.store.snapshot().view, f.view)
    f.status.plusOwned = false
    await f.event()
    await f.store.toggle()
    assert.equal(f.writes.length, 0)
    stopLabel()
    assert.equal(f.watches, 1)
    f.stop()
    assert.equal(f.watches, 0)
  })

  it('blocks repeat clicks and ignores an old opening acknowledgement after another tab closes', async () => {
    const f = fixture()
    await setImmediate()
    const ack = deferred()
    f.write = () => ack.promise
    const writing = f.store.toggle()
    await f.store.toggle()
    assert.deepEqual(f.writes, [{ epoch: 'one', sessionId: 'A', revision: 1, enabled: true }])
    assert.equal(f.store.snapshot().view?.enabled, false)
    assert.equal(f.store.snapshot().pending, true)
    f.view.revision = 3
    await f.event()
    assert.equal(f.store.snapshot().view?.revision, 3)
    ack.resolve({ ...f.view, enabled: true, revision: 2 })
    await writing
    await setImmediate()
    assert.deepEqual(f.store.snapshot(), { view: f.view, pending: false })
    f.stop()
  })

  it('resyncs after conflict without replay; ambiguous writes and disconnects do not imply off', async () => {
    const f = fixture()
    await setImmediate()
    f.view.enabled = true
    f.view.revision++
    f.write = async () => { throw 409 }
    await f.store.toggle()
    await setImmediate()
    assert.equal(f.writes.length, 1)
    assert.equal(f.store.snapshot().view?.enabled, true)
    f.write = async () => { throw new Error('lost acknowledgement') }
    await f.store.toggle()
    assert.equal(f.store.snapshot().view, undefined)
    assert.equal(f.store.lastEnabled('one'), true)
    await f.event(false)
    await f.store.toggle()
    assert.equal(f.writes.length, 2)
    assert.equal(f.store.snapshot().view, undefined)
    await f.event()
    assert.deepEqual(f.store.snapshot().view, f.view)
    await f.event(false)
    assert.equal(f.store.snapshot().view, undefined)
    f.status.epoch = f.view.epoch = 'two'
    f.view.revision = 0
    f.view.enabled = false
    await f.plus.refresh()
    await setImmediate()
    assert.deepEqual(f.store.snapshot().view, f.view)
    assert.equal(f.watches, 1)
    f.stop()
  })

  it('fences delayed reads on invalidation, wrong sessions, wrong epochs and unmount', async () => {
    const f = fixture()
    await setImmediate()
    const old = deferred()
    const read = f.read
    f.read = () => old.promise
    await f.event()
    f.view.revision = 4
    f.read = read
    await f.event()
    old.resolve({ ...f.view, enabled: true, revision: 3 })
    await setImmediate()
    assert.deepEqual(f.store.snapshot().view, f.view)
    for (const patch of [{ revision: 2 }, { revision: '5' }, { sessionId: 'B' }, { epoch: 'two' }, { enabled: 'true' }]) {
      f.read = async () => ({ ...f.view, ...patch })
      await f.event()
      await f.store.toggle()
      assert.notEqual(f.store.snapshot().view?.enabled, true)
    }
    assert.equal(f.writes.length, 0)
    const late = deferred()
    f.read = () => late.promise
    await f.event()
    f.stop()
    late.resolve(f.view)
    await setImmediate()
    assert.equal(f.store.snapshot().view, undefined)
  })
})
