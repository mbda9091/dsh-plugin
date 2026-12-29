import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { directory, runPage, url, workspace } from '../../../../tool/.build/test/harness/browser-results.js'
import { browserCheck, setupFailure } from '../../../../tool/.build/test/harness/browser-failure.js'
import { chooseModel, expectCodexRoute, openModels, openPage, setLanguage } from './helpers.mjs'

const model = 'gpt-6.3-astra'
const button = page => page.getByTestId('codex-fast')
const ready = (page, on) => page.locator(`[data-testid="codex-fast"][aria-checked="${on}"]:enabled`).waitFor()

/** Deliver the first tab's actual success only after the second tab has switched off. */
async function delayedAck(page, peer) {
  const hold = Promise.withResolvers()
  await page.route('**/api/codex-login/fast-set', async route => {
    const response = await route.fetch()
    await hold.promise
    await route.fulfill({ response })
  }, { times: 1 })
  try {
    await button(page).click()
    await ready(peer, true)
    await page.locator('[data-testid="codex-fast"][aria-checked="true"]:disabled').waitFor()
    await button(peer).click()
    await ready(peer, false)
    await page.locator('[data-testid="codex-fast"][aria-checked="false"]:disabled').waitFor()
  } finally {
    hold.resolve()
  }
  await ready(page, false)
}

// Both tabs use the installed Host's real selection, state and event routes. The fixture
// supplies an expired synthetic OAuth grant, and neither tab submits a model prompt.
await runPage('codex-login', async (page, checks) => {
  await openPage(page, url).catch(setupFailure)
  await expectCodexRoute(page).catch(setupFailure)
  await page.keyboard.press('Escape')
  await page.evaluate(path => window.__DSH_WEB_UI_SUPPORT__.openWorkspace(path), workspace)
  const sessionId = await page.evaluate(() => window.__DSH_WEB_UI_SUPPORT__.sessionId)
  assert.ok(sessionId)
  const base = await page.evaluate(() => document.baseURI)
  const headers = { origin: new URL(base).origin }
  const endpoint = op => new URL(`api/codex-login/${op}`, base).href
  const status = async () => (await page.request.get(endpoint('status'), { headers })).json()
  const { epoch } = await status()
  const state = async () => {
    const response = await page.request.post(endpoint('fast-state'), { headers, data: { epoch, sessionId } })
    assert.equal(response.status(), 200)
    assert.equal(response.headers()['cache-control'], 'no-store')
    const data = await response.json()
    assert.equal(data.sessionId, sessionId)
    assert.equal(data.epoch, epoch)
    return data
  }
  const enable = (tab, revision) => tab.request.post(endpoint('fast-set'), {
    headers, data: { epoch, sessionId, revision, enabled: true },
  })
  await browserCheck(checks, 'plus-native-selector-and-signed-out-fast', async () => {
    await chooseModel(page, 'openai-codex', model)
    assert.equal(await button(page).count(), 0)
    await chooseModel(page, 'codex-plus', model)
    await page.getByRole('switch', { name: /Sign in to Codex first/ }).waitFor()
    assert.ok(await button(page).isDisabled())
    const off = await state()
    assert.equal(off.reason, 'auth-required')
    assert.equal((await enable(page, off.revision)).status(), 409)
    assert.equal((await state()).enabled, false)
  })

  const seed = await page.request.post(new URL('api/codex-fast-fixture/seed', base).href, { headers, data: {} })
  assert.equal(seed.status(), 200)
  let seeded = true
  const signOut = async () => {
    const response = await page.request.post(endpoint('sign-out'), {
      headers, data: { epoch, requestId: `${Date.now()}-${randomUUID()}` },
    })
    assert.equal(response.status(), 200)
    seeded = false
    assert.equal((await status()).credential, 'absent')
  }
  try {
    await browserCheck(checks, 'fast-synthetic-grant-light-dark-locales', async () => {
      await ready(page, false)
      const quota = await page.request.get(endpoint('usage'), { headers })
      assert.equal(quota.status(), 200)
      assert.equal((await quota.json()).state, 'auth-required')
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme })
        for (const lang of ['zh', 'en']) {
          await openModels(page)
          await setLanguage(page, lang)
          await page.keyboard.press('Escape')
          await ready(page, false)
          assert.match(await button(page).getAttribute('title'), lang === 'en' ? /scheduled tasks.*more quota/i : /定时任务.*更多额度/)
          await button(page).screenshot({ path: join(directory, `fast-${theme}-${lang}.png`) })
        }
      }
    })
    await browserCheck(checks, 'fast-two-tabs-conflict-and-refresh', async () => {
      const peer = await page.context().newPage()
      const errors = []
      peer.on('pageerror', error => errors.push(error.message))
      peer.on('console', msg => {
        if (msg.type() !== 'error') return
        // Match runPage's known Linux native icon exception for the additional tab.
        if (process.platform === 'linux' && msg.location().url === new URL('/open-in-app/icon/vscode', base).href
          && msg.text() === 'Failed to load resource: the server responded with a status of 404 (Not Found)') return
        errors.push(msg.text())
      })
      await peer.goto(page.url(), { waitUntil: 'domcontentloaded' })
      await peer.getByRole('treeitem', { selected: true }).first().waitFor()
      await peer.evaluate(id => window.__DSH_WEB_UI_SUPPORT__.openSession(id), sessionId)
      await ready(peer, false)
      for (const tab of [page, peer]) assert.equal(await button(tab).getAttribute('data-session-id'), sessionId)
      const off = await state()
      const writes = await Promise.all([page, peer].map(tab => enable(tab, off.revision)))
      assert.deepEqual(writes.map(response => response.status()).sort(), [200, 409])
      await Promise.all([ready(page, true), ready(peer, true)])
      const on = await state()
      assert.ok(on.enabled && on.revision > off.revision)
      await peer.reload({ waitUntil: 'domcontentloaded' })
      await ready(peer, true)
      assert.equal(await button(peer).getAttribute('data-session-id'), sessionId)
      await button(peer).press('Space')
      await Promise.all([ready(page, false), ready(peer, false)])
      await delayedAck(page, peer)
      assert.equal((await state()).enabled, false)
      await peer.close()
      assert.deepEqual(errors, [])
    })
    await browserCheck(checks, 'fast-running-agent-switch', async () => {
      const activity = async start => {
        const response = await page.request.post(new URL('api/codex-fast-fixture/activity', base).href, {
          headers, data: { sessionId, start },
        })
        assert.equal(response.status(), 200)
        assert.equal((await response.json()).status, 'running')
      }
      await activity(true)
      try {
        for (const enabled of [true, false]) {
          await button(page).click()
          await ready(page, enabled)
          assert.equal((await state()).enabled, enabled)
        }
      } finally { await activity(false) }
    })
    await browserCheck(checks, 'fast-model-switch-and-signout-reset', async () => {
      await button(page).click()
      await ready(page, true)
      await chooseModel(page, 'openai-codex', model)
      await button(page).waitFor({ state: 'detached' })
      assert.equal((await state()).enabled, false)
      await chooseModel(page, 'codex-plus', model)
      await ready(page, false)
      await button(page).click()
      await ready(page, true)
      const on = await state()
      await signOut()
      await page.getByRole('switch', { name: /Sign in to Codex first/ }).waitFor()
      const off = await state()
      assert.ok(!off.enabled && !off.available && off.revision > on.revision)
      await chooseModel(page, 'ui-fixture', 'synthetic')
      await button(page).waitFor({ state: 'detached' })
    })
  } finally {
    if (seeded) await signOut()
  }
})
