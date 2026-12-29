import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { directory, runPage, url, workspace } from '../../../../tool/.build/test/harness/browser-results.js'
import { browserCheck, setupFailure } from '../../../../tool/.build/test/harness/browser-failure.js'
import { chooseModel, expectCodexRoute, openModels, openPage, setLanguage } from './helpers.mjs'

const model = 'gpt-6.3-astra'
const button = page => page.getByTestId('codex-fast')
const ready = (page, on) => page.locator(`[data-testid="codex-fast"][aria-checked="${on}"]:enabled`).waitFor()

async function appearance(page, on) {
  const sample = await button(page).evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    const { backgroundColor, color, borderWidth } = getComputedStyle(el)
    const svg = el.querySelector('svg[aria-hidden="true"]')
    const { fill, stroke } = getComputedStyle(svg.querySelector(':scope > path'))
    const motion = svg.getAnimations({ subtree: true })[0]?.playState
    // Resolve relative CSS colors to sRGB without depending on the engine's serialization.
    let rgb
    if (fill !== 'none') {
      const ctx = new OffscreenCanvas(1, 1).getContext('2d')
      ctx.fillStyle = fill
      ctx.fillRect(0, 0, 1, 1)
      rgb = [...ctx.getImageData(0, 0, 1, 1).data]
    }
    return { text: el.innerText, state: el.dataset.state, title: el.title, x, y, width, height,
      backgroundColor, color, borderWidth, fill, stroke, rgb, motion, disabled: el.disabled }
  })
  assert.equal(sample.text, 'Fast')
  assert.equal(sample.state, on ? 'on' : 'off')
  assert.equal(sample.borderWidth, '0px')
  if (!on || sample.disabled) assert.equal(sample.motion, undefined)
  if (on) {
    assert.notEqual(sample.fill, 'none')
    assert.equal(sample.stroke, 'none')
    const [r, g, b, a] = sample.rgb
    assert.ok(r > g && g >= 140 && b < 100 && a === 255, `expected gold Fast bolt, got ${sample.fill}`)
  } else {
    assert.equal(sample.fill, 'none')
    assert.equal(sample.stroke, sample.color)
  }
  return sample
}

// Seek the actual CSS animation instead of waiting for a brief pulse in real time.
async function checkCurrent(page) {
  const pulse = await button(page).locator('.codex-fast-current').evaluate(group => {
    const [animation] = group.getAnimations()
    const { duration, iterations } = animation.effect.getTiming()
    animation.pause()
    const paths = [...group.querySelectorAll('path')]
    // An offset can animate even on a solid line. Check where the stroke actually lands.
    const at = ms => {
      animation.currentTime = ms
      return paths.map(path => [0.2, 0.7].map(fraction =>
        path.isPointInStroke(path.getPointAtLength(path.getTotalLength() * fraction))))
    }
    const start = at(140), end = at(350)
    animation.currentTime = 560
    const fading = Number(getComputedStyle(group).opacity)
    animation.currentTime = 600
    const rest = getComputedStyle(group).opacity
    animation.currentTime = 260
    return { start, end, fading, rest, duration, iterations, opacity: getComputedStyle(group).opacity,
      gold: getComputedStyle(group).color, strokes: paths.map(path => getComputedStyle(path).stroke) }
  })
  assert.equal(pulse.duration, 2800)
  assert.equal(pulse.iterations, Infinity)
  assert.deepEqual(pulse.strokes, ['rgb(255, 255, 255)', pulse.gold, pulse.gold])
  for (const points of pulse.start) assert.deepEqual(points, [true, false])
  for (const points of pulse.end) assert.deepEqual(points, [false, true])
  assert.equal(pulse.opacity, '1')
  assert.ok(pulse.fading > 0 && pulse.fading < 1)
  assert.equal(pulse.rest, '0')
}

// Catch even a transient removal, unknown state or collapse of the composer model text.
async function stableSelection(page, change, { refreshOnly = false } = {}) {
  const trace = await button(page).evaluateHandle(fast => {
    const width = fast.getBoundingClientRect().width
    const failures = new Set()
    const disabled = { refreshOnly: false, overlap: false }
    const sample = () => {
      const quota = document.querySelector('[data-testid="codex-quota"]')
      const { status, routable, pending } = window.__CODEX_FAST_FIXTURE__.selection(fast.dataset.sessionId)
      if (routable === null && fast.disabled && fast.getAttribute('aria-busy') === 'true') {
        if (status === 'loading' && !pending) disabled.refreshOnly = true
        if (status === 'selecting' && pending) disabled.overlap = true
      }
      if (!fast.isConnected) failures.add('Fast removed')
      if (!fast.checkVisibility({ visibilityProperty: true, opacityProperty: true })) failures.add('Fast hidden')
      if (fast.textContent !== 'Fast' || fast.dataset.state !== 'on'
        || fast.querySelector('svg')?.getAttribute('fill') !== 'currentColor') failures.add('Fast changed')
      if (fast.getBoundingClientRect().width !== width) failures.add('Fast resized')
      if (!quota?.getClientRects().length) failures.add('quota hidden')
      if (!document.querySelector('[data-codex-label="trigger"] .codex-catalog-label')?.getClientRects().length) failures.add('model hidden')
    }
    sample()
    const observer = new MutationObserver(sample)
    observer.observe(document.body, { childList: true, characterData: true, subtree: true,
      attributeFilter: ['data-state', 'fill', 'disabled', 'aria-busy', 'style', 'class', 'hidden'] })
    return () => { observer.disconnect(); sample(); return { failures: [...failures], disabled } }
  })
  const trigger = page.getByRole('button', { name: /^Select model/ })
  const before = await trigger.getAttribute('aria-label')
  let result
  try {
    await change()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await ready(page, true)
    const after = await trigger.getAttribute('aria-label')
    if (refreshOnly) assert.equal(after, before)
    else assert.notEqual(after, before)
  } finally {
    result = await trace.evaluate(stop => stop())
    await trace.dispose()
  }
  // CI retains the assertion location, not the browser's assertion message.
  assert.ok(!result.failures.includes('Fast removed'))
  assert.ok(!result.failures.includes('Fast hidden'))
  assert.ok(!result.failures.includes('Fast changed'))
  assert.ok(!result.failures.includes('Fast resized'))
  assert.ok(!result.failures.includes('quota hidden'))
  assert.ok(!result.failures.includes('model hidden'))
  return result.disabled
}

/** Deliver the first tab's actual success only after the second tab has switched off. */
async function delayedAck(page, peer) {
  const quota = await page.getByTestId('codex-quota').elementHandle()
  const width = await button(page).evaluate(el => el.getBoundingClientRect().width)
  const stable = async on => {
    assert.equal(await quota.evaluate(el => el.isConnected), true)
    assert.equal((await appearance(page, on)).width, width)
  }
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
    assert.equal(await button(page).getAttribute('aria-busy'), 'true')
    await stable(true)
    await button(peer).click()
    await ready(peer, false)
    await page.locator('[data-testid="codex-fast"][aria-checked="false"]:disabled').waitFor()
    await stable(false)
  } finally {
    hold.resolve()
  }
  await ready(page, false)
  await stable(false)
  await quota.dispose()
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
    await appearance(page, false)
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
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'no-preference' })
        for (const lang of ['zh', 'en']) {
          await openModels(page)
          await setLanguage(page, lang)
          await page.keyboard.press('Escape')
          await ready(page, false)
          await page.mouse.move(0, 0)
          const off = await appearance(page, false)
          assert.equal(off.backgroundColor, 'rgba(0, 0, 0, 0)')
          assert.match(off.title, lang === 'en' ? /^Fast off.*scheduled tasks.*more quota/i : /^Fast 关.*定时任务.*更多额度/)
          const clip = { x: off.x - 10, y: off.y - 10, width: page.viewportSize().width - off.x + 10, height: off.height + 20 }
          await page.screenshot({ clip, path: join(directory, `fast-${theme}-${lang}.png`) })
          await button(page).click()
          await ready(page, true)
          await button(page).hover()
          const hovered = await appearance(page, true)
          assert.equal(hovered.motion, 'running')
          await page.screenshot({ clip, path: join(directory, `fast-hover-${theme}-${lang}.png`) })
          await page.mouse.move(0, 0)
          const on = await appearance(page, true)
          assert.equal(on.motion, 'running')
          await checkCurrent(page)
          for (const active of [on, hovered]) {
            assert.equal(active.width, off.width)
            assert.equal(active.height, off.height)
          }
          assert.notEqual(on.color, off.color)
          assert.equal(hovered.fill, on.fill)
          assert.notEqual(on.backgroundColor, off.backgroundColor)
          assert.match(on.title, lang === 'en' ? /^Fast on/ : /^Fast 开/)
          await page.screenshot({ clip, path: join(directory, `fast-on-${theme}-${lang}.png`) })
          await page.emulateMedia({ reducedMotion: 'reduce' })
          assert.equal((await appearance(page, true)).motion, undefined)
          await page.emulateMedia({ reducedMotion: 'no-preference' })
          await button(page).click()
          await ready(page, false)
        }
      }
    })
    await browserCheck(checks, 'fast-stable-across-effort-and-model-changes', async () => {
      await button(page).click()
      await ready(page, true)
      // No pending selection can mask a missing lock during a catalog-only refresh.
      const refreshLock = await stableSelection(page,
        () => page.evaluate(() => window.__CODEX_FAST_FIXTURE__.refresh()), { refreshOnly: true })
      assert.equal(refreshLock.refreshOnly, true)
      const selectionLock = await stableSelection(page, async () => {
        await page.getByRole('button', { name: /^Select model/ }).click()
        await page.getByRole('menuitem', { name: /^Effort/ }).click()
        // Start both real operations in one task, before the catalog RPC can settle.
        await page.getByRole('menuitemradio', { checked: false }).first().evaluate(async option => {
          const refresh = window.__CODEX_FAST_FIXTURE__.refresh()
          option.click()
          await refresh
        })
        await page.getByRole('group', { name: /Model and reasoning effort/ }).waitFor({ state: 'hidden' })
      })
      assert.equal(selectionLock.overlap, true)
      await stableSelection(page, () => chooseModel(page, 'codex-plus', 'gpt-6.2-astra'))
      await stableSelection(page, () => chooseModel(page, 'codex-plus', model))
      assert.equal((await state()).enabled, true)
      await button(page).click()
      await ready(page, false)
    })
    await browserCheck(checks, 'fast-two-labels-on-read-failure-and-recovery', async () => {
      const route = '**/api/codex-login/fast-state'
      for (const enabled of [false, true]) {
        await ready(page, enabled)
        const width = await button(page).evaluate(el => el.getBoundingClientRect().width)
        // A malformed reply invalidates write access without changing the Host switch.
        const invalid = request => request.fulfill({ json: {} })
        await page.route(route, invalid)
        try {
          await page.evaluate(() => window.dispatchEvent(new Event('focus')))
          await page.locator('[data-testid="codex-fast"]:disabled[title*="Showing the last confirmed state"]').waitFor()
          assert.equal((await appearance(page, enabled)).width, width)
          assert.equal(await button(page).getAttribute('aria-checked'), null)
          assert.equal((await state()).enabled, enabled)
        } finally { await page.unroute(route, invalid) }
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await ready(page, enabled)
        await button(page).click()
        await ready(page, !enabled)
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
      const hold = Promise.withResolvers()
      const route = '**/api/codex-login/fast-state'
      const delay = async request => { await hold.promise; await request.continue() }
      await peer.route(route, delay)
      let reservedWidth
      try {
        await Promise.all([
          peer.waitForRequest(route),
          peer.reload({ waitUntil: 'domcontentloaded' }),
        ])
        await button(peer).waitFor({ state: 'attached' })
        assert.ok(await button(peer).isHidden(), 'never show a provisional off on reload')
        assert.ok(await button(peer).isDisabled())
        reservedWidth = await button(peer).evaluate(el => el.getBoundingClientRect().width)
        assert.ok(reservedWidth > 0)
      } finally {
        hold.resolve()
        // Removing a paused route can resume it a second time. Drain its handler first.
        await peer.unrouteAll({ behavior: 'wait' })
      }
      await ready(peer, true)
      assert.equal((await appearance(peer, true)).width, reservedWidth)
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
