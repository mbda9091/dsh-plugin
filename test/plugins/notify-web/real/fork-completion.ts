import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Page } from 'playwright-core'

interface Helpers {
  prepareFixture(page: Page, name: string, alreadyOpen?: boolean): Promise<void>
  openSession(page: Page, id: string): Promise<void>
  openFollower(context: BrowserContext, id?: string): Promise<Page>
  open(page: Page): Promise<void>
}
interface Turn {
  sessionId: string; inherited: number; seq: number; reason: string; own: boolean
  status: string; root: string; goal: string | null; activation: string | null
}
const key = (id: string) => `notify-web:v4:/:completion:${id}`
const notification = (t: Turn) => `${t.sessionId}:turn-end:${t.seq}`

type GoalAction = 'create' | 'pause' | 'block'
async function drive(page: Page, sessionId: string, action: 'start' | 'finish', goal?: GoalAction): Promise<Turn> {
  return page.evaluate(async body => {
    const response = await fetch(new URL('api/web-hello/turn', document.baseURI), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${body.action}: ${response.status} ${await response.text()}`)
    return response.json()
  }, { sessionId, action, goal })
}

async function main(page: Page, id: string) {
  await page.waitForFunction(id => {
    const ids = window.__DSH_WEB_HELLO__!.main()
    return ids.length === 1 && ids[0] === id && document.visibilityState === 'visible' && document.hasFocus()
  }, id)
}

async function forkFromMenu(page: Page, id: string) {
  const before = await page.evaluate(() => window.__DSH_WEB_HELLO__!.ids())
  await page.locator(`[role="treeitem"][data-row-key="session:${id}"]`).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^(Fork session|分叉会话)/ }).click()
  await page.waitForFunction(ids => window.__DSH_WEB_HELLO__!.ids().some(id => !ids.includes(id)), before)
  const added = await page.evaluate(ids => window.__DSH_WEB_HELLO__!.ids().filter(id => !ids.includes(id)), before)
  assert.equal(added.length, 1)
  return added[0]!
}

export async function checkForkCompletion(page: Page, context: BrowserContext, directory: string, helpers: Helpers) {
  const evidence: object[] = []
  const pending = new Set<string>()
  const expected: string[] = []
  const checkCalls = async () => {
    const calls = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls)
    assert.deepEqual(calls.map(c => c.data?.id), expected)
    evidence.push({ calls })
  }
  const view = async (id: string) => { await helpers.openSession(page, id); await main(page, id) }
  const start = async (id: string, goal?: GoalAction) => {
    const state = await drive(page, id, 'start', goal)
    pending.add(id)
    evidence.push({ start: state })
    assert.equal(state.root, id)
    return state
  }
  const finish = async (id: string, reason: 'completed' | 'aborted' = 'completed') => {
    const before = await page.evaluate(() => window.__NOTIFY_WEB__!.seq!)
    const state = await drive(page, id, 'finish')
    pending.delete(id)
    evidence.push({ finish: state })
    assert.equal(state.status, 'idle')
    assert.equal(state.reason, reason)
    assert.equal(state.own, true)
    if (!state.goal || state.goal === 'complete') {
      await page.waitForFunction(previous => window.__NOTIFY_WEB__!.seq! > previous, before, { polling: 50 })
    }
    evidence.push(await page.evaluate(id => ({ sessionId: id, seq: window.__NOTIFY_WEB__!.seq,
      main: window.__DSH_WEB_HELLO__!.main(), focus: document.hasFocus(), visibility: document.visibilityState,
      confirmed: localStorage.getItem(`notify-web:v4:/:completion:${id}`) }), id))
    return state
  }
  const read = async (t: Turn) => {
    await page.waitForFunction(({ k, seq }) => Number(localStorage.getItem(k)) >= seq, { k: key(t.sessionId), seq: t.seq })
    await page.waitForFunction(id => !window.__L5_NOTIFICATIONS__.calls.some(c => c.data?.id === id && !c.closed), notification(t))
  }
  const shown = async (t: Turn) => {
    expected.push(notification(t))
    await page.waitForFunction(id => window.__L5_NOTIFICATIONS__.calls.some(c => c.data?.id === id && !c.closed), notification(t))
    const calls = await page.evaluate(id => window.__L5_NOTIFICATIONS__.calls.filter(c => c.data?.id === id), notification(t))
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.data?.sessionId, t.sessionId)
    assert.ok(await page.evaluate(k => Number(localStorage.getItem(k)), key(t.sessionId)) < t.seq)
  }
  const ready = async () => { await page.waitForFunction(() => window.__NOTIFY_WEB__?.leader && window.__NOTIFY_WEB__.connected && window.__NOTIFY_WEB__.seq !== undefined && !!localStorage.getItem('notify-web:v4:cursor:/')) }
  try {
    await helpers.prepareFixture(page, 'fork-source')
    const a = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    await main(page, a)
    await ready()
    await start(a)
    const first = await finish(a)
    await read(first)
    await helpers.prepareFixture(page, 'fork-control', true)
    const d = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    await main(page, d)
    assert.equal((await start(d)).inherited, 0)
    await view(a)
    const control = await finish(d)
    await shown(control)
    await view(d)
    await read(control)
    await view(a)
    const b = await forkFromMenu(page, a)
    await view(b)
    await view(a)
    await view(b)
    const initial = await start(b)
    assert.equal(initial.inherited, first.seq + 1)
    assert.equal(initial.own, false)
    assert.equal(initial.goal, null)
    await view(a)
    const branch = await finish(b)
    await shown(branch)
    await view(b)
    await read(branch)
    await checkCalls() // F09: only D and B's own new turn, no inherited reminders

    // F01d, F01a and F06: force overlapping source sequences with a later A.
    await start(b)
    const foreground = await finish(b)
    await read(foreground)
    await view(a)
    for (let i = 0; i < 2; i++) {
      await start(a)
      await read(await finish(a))
    }
    const fork = (id: string, seq?: number) => page.evaluate(({ id, seq }) => window.__DSH_WEB_HELLO__!.fork(id, seq), { id, seq })
    const early = await fork(a, first.seq)
    await view(early)
    assert.equal((await start(early)).inherited, first.seq + 1)
    await view(a)
    const historical = await finish(early)
    assert.ok(await page.evaluate(k => Number(localStorage.getItem(k)), key(a)) >= historical.seq)
    await shown(historical)
    await checkCalls()
    // F07: invoke the actual click handler installed on the page notification.
    await page.evaluate(id => window.__L5_NOTIFICATIONS__.click!(id), notification(historical))
    await main(page, early)
    await read(historical)
    await start(early)
    await view(a)
    const afterClick = await finish(early)
    await shown(afterClick)
    await view(early)
    await read(afterClick)

    // F08: fork B after its own reply, not the common prefix with A.
    const c = await fork(b)
    await view(c)
    assert.equal((await start(c)).inherited, foreground.seq + 1)
    await view(a)
    const nested = await finish(c)
    await shown(nested)
    await view(c)
    await read(nested)

    // F05: both orders, with neither A nor B in the main view at delivery.
    for (const order of [[a, b], [b, a]]) {
      await view(a); await start(a)
      await view(b); await start(b)
      await view(d)
      const left = await finish(order[0]!)
      await shown(left)
      const right = await finish(order[1]!)
      await shown(right)
      await view(left.sessionId)
      await read(left)
      assert.ok(await page.evaluate(id => window.__L5_NOTIFICATIONS__.calls.some(c => c.data?.id === id && !c.closed), notification(right)))
      await view(right.sessionId)
      await read(right)
    }

    // F10: keep B in the background between turns so reading it cannot close the first.
    await view(a)
    await start(b)
    const older = await finish(b)
    await shown(older)
    await start(b)
    const newer = await finish(b)
    assert.ok(newer.seq > older.seq)
    await shown(newer)
    await page.waitForFunction(id => window.__L5_NOTIFICATIONS__.calls.find(c => c.data?.id === id)?.closed, notification(older))
    await view(b)
    await read(newer)
    await checkCalls()

    // F12: reload with durable v4 confirmations, then F11: another tab reads B.
    await helpers.open(page)
    expected.length = 0
    await ready()
    await view(b)
    await read(newer)
    await start(b)
    await view(a)
    const follower = await helpers.openFollower(context, a)
    try {
      await main(follower, a)
      assert.equal(await follower.evaluate(() => window.__NOTIFY_WEB__!.leader), false)
      const resumed = await finish(b)
      await shown(resumed)
      await helpers.openSession(follower, b)
      await main(follower, b)
      await read(resumed)
      assert.deepEqual(await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls), [])
    } finally { await follower.close() }
    await page.bringToFront()
    await view(a)
    // G01: measure inherited goal state independently of the notification.
    await start(a, 'create')
    const source = await finish(a)
    assert.equal(source.goal, 'active')
    const withGoal = await fork(a)
    await view(withGoal)
    const inherited = await start(withGoal)
    assert.equal(inherited.inherited, source.seq + 1)
    assert.equal(inherited.goal, 'active')
    assert.equal(inherited.activation, 'disarmed')
    await view(d)
    const result = await finish(withGoal)
    assert.equal(result.goal, inherited.goal)
    assert.equal(result.activation, 'disarmed')
    await shown(result)
    await view(withGoal)
    await read(result)
    // The operation itself stays silent. A new human turn is a separate reply,
    // both on the original session and on an inherited goal in a fork.
    const beforeGoal = await page.evaluate(() => window.__NOTIFY_WEB__!.seq!)
    for (const [id, action, phase] of [[a, 'pause', 'paused'], [withGoal, 'block', 'blocked']] as const) {
      await view(id)
      await start(id, action)
      await view(d)
      // The DSH round driver cancels a live turn on a Host-initiated pause.
      assert.equal((await finish(id, action === 'pause' ? 'aborted' : 'completed')).goal, phase)
      await view(id)
      await start(id)
      await view(d)
      const ordinary = await finish(id)
      assert.equal(ordinary.goal, phase)
      await shown(ordinary)
      await view(id)
      await read(ordinary)
    }
    assert.equal(await page.evaluate(() => window.__NOTIFY_WEB__!.seq), beforeGoal + 2, 'only the two subsequent user turns should be published')
    await checkCalls()
  } finally {
    for (const id of pending) await drive(page, id, 'finish')
    evidence.push(await page.evaluate(() => ({ debug: window.__NOTIFY_WEB__, main: window.__DSH_WEB_HELLO__?.main(), calls: window.__L5_NOTIFICATIONS__.calls })))
    writeFileSync(join(directory, 'fork.json'), JSON.stringify(evidence, null, 2))
  }
}

/** F01b uses real window blur. Headless Chromium keeps the background tab
 * visible on macOS, so label the F01c visibility input separately. */
export async function checkForkFocus(page: Page, blank: Page, source: string, open: Helpers['openSession']) {
  await open(page, source)
  await main(page, source)
  await drive(page, source, 'start')
  const parent = await drive(page, source, 'finish')
  assert.equal(parent.reason, 'completed')
  const id = await page.evaluate(id => window.__DSH_WEB_HELLO__!.fork(id), source)
  await open(page, id)
  const evidence = []
  for (const hidden of [false, true]) {
    await main(page, id)
    const started = await drive(page, id, 'start')
    let simulated = false
    let released = false
    try {
      assert.equal(started.inherited, parent.seq + 1)
      await blank.bringToFront()
      await page.waitForFunction(() => !document.hasFocus(), undefined, { polling: 50 })
      if (hidden && !await page.evaluate(() => document.hidden)) {
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
          Object.defineProperty(document, 'hidden', { configurable: true, value: true })
          document.dispatchEvent(new Event('visibilitychange'))
        })
        simulated = true
      }
      const before = await page.evaluate(() => ({ focus: document.hasFocus(), visibility: document.visibilityState }))
      assert.deepEqual(before, { focus: false, visibility: hidden ? 'hidden' : 'visible' })
      released = true
      const turn = await drive(page, id, 'finish')
      assert.equal(turn.reason, 'completed')
      assert.ok(turn.own)
      await page.waitForFunction(target => window.__L5_NOTIFICATIONS__.calls.some(c => c.data?.id === target && !c.closed), notification(turn), { polling: 50 })
      assert.ok(await page.evaluate(k => Number(localStorage.getItem(k)), key(id)) < turn.seq)
      evidence.push({ before, simulated, turn })
    } finally {
      if (!released) await drive(page, id, 'finish')
      if (simulated) await page.evaluate(() => {
        Reflect.deleteProperty(document, 'visibilityState')
        Reflect.deleteProperty(document, 'hidden')
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await page.bringToFront()
    }
    const turn = evidence.at(-1)!.turn
    await main(page, id)
    await page.waitForFunction(({ k, seq, target }) => Number(localStorage.getItem(k)) >= seq &&
      window.__L5_NOTIFICATIONS__.calls.find(c => c.data?.id === target)?.closed, { k: key(id), seq: turn.seq, target: notification(turn) })
  }
  assert.equal(await page.evaluate(id => window.__L5_NOTIFICATIONS__.calls.filter(c => c.data?.sessionId === id).length, id), 2)
  return evidence
}
