import { chooseModel } from './helpers.mjs'
import { workspace } from '../../../../scripts/.build/test/harness/browser-results.js'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Real native model selection and slot rendering; only the quota response is synthetic. */
export async function checkComposerQuota(page, directory, language, models, checks) {
  const native = await page.evaluate(async () => {
    const response = await fetch(new URL('api/codex-login/usage', document.baseURI))
    return { code: response.status, cache: response.headers.get('cache-control'), value: await response.json() }
  })
  assert.equal(native.code, 200)
  assert.equal(native.cache, 'no-store')
  assert.equal(native.value.state, 'signed-out')
  const deniedUrl = new URL('api/codex-login/usage', page.url())
  assert.ok([401, 403].includes((await fetch(deniedUrl, { headers: { origin: deniedUrl.origin } })).status))
  mkdirSync(workspace, { recursive: true })
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: /^(Settings|设置)$/ }).waitFor({ state: 'hidden' })
  await page.evaluate(path => window.__DSH_WEB_UI_SUPPORT__.openWorkspace(path), workspace)
  assert.equal(await page.evaluate(() => window.__DSH_WEB_UI_SUPPORT__.error), null)
  assert.ok(await page.evaluate(() => window.__DSH_WEB_UI_SUPPORT__.sessionId))
  const trigger = () => page.getByRole('button', { name: /^(Select model|选择模型|请选择模型)/ })
  const choose = (provider, modelId) => chooseModel(page, provider, modelId)
  const ready = { ...native.value, state: 'ready', stale: false, fetchedAt: Date.now(),
    weekly: { usedPercent: 28, remainingPercent: 72, windowSeconds: 604800, resetsAt: Date.now() + 86_400_000 } }
  let usage = { ...native.value, state: 'unavailable', stale: false }
  let releaseUsage
  let started
  const firstRequest = new Promise(resolve => { started = resolve })
  let held = new Promise(resolve => { releaseUsage = resolve })
  let onRequest = () => {}
  let holdUsage = true
  let requests = 0
  await page.route('**/api/codex-login/usage', async route => {
    requests++
    started()
    onRequest()
    if (holdUsage) await held
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(usage), headers: { 'cache-control': 'no-store' } })
  })
  // Each visible subscription receives the Host's initial SSE state, triggering
  // a second read. Focus during that read is coalesced, not a third refresh.
  async function subscriptionReady() {
    let samples = 0
    const response = await page.waitForResponse(r => r.url().endsWith('/api/codex-login/usage') && ++samples === 2)
    await response.finished()
    await page.evaluate(() => new Promise(requestAnimationFrame))
  }
  const initial = subscriptionReady()
  await choose('openai-codex')
  const quota = page.getByTestId('codex-quota')
  await firstRequest
  assert.equal(await quota.count(), 0, 'pending quota must not render a placeholder')
  assert.ok(!/Loading quota|额度加载中/u.test(await trigger().innerText()))
  assert.ok(await trigger().locator('.codex-catalog-label').isVisible(), 'pending quota must preserve the model entry')
  holdUsage = false
  releaseUsage()
  await initial
  await quota.filter({ hasText: 'Quota unavailable' }).waitFor()
  usage = ready
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await quota.filter({ hasText: 'Weekly 72% left' }).waitFor()
  checks.push('composer-quota-silent-loading-and-error-recovery')
  assert.equal(await quota.count(), 1)
  assert.ok((await trigger().innerText()).indexOf('Weekly 72% left') < (await trigger().innerText()).indexOf(await trigger().locator('.codex-catalog-label').innerText()))
  // Wait for the completed sample before inspecting details.
  await page.waitForFunction(() => document.querySelector('[data-testid="codex-quota"]')?.getAttribute('aria-label')?.includes('Resets:'))
  // Backgrounding a tab is not deterministic in headless Chromium. Dispatch
  // the browser visibility events while keeping the real label and store mounted.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const suspendedRequests = requests
  const resumed = subscriptionReady()
  try {
    await page.evaluate(async () => {
      window.dispatchEvent(new Event('focus'))
      await new Promise(requestAnimationFrame)
    })
    assert.equal(requests, suspendedRequests, 'hidden composer must not refresh on focus')
    usage = { ...ready, weekly: { ...ready.weekly, usedPercent: 37, remainingPercent: 63 } }
  } finally {
    await page.evaluate(() => {
      delete document.visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }
  await resumed
  await quota.filter({ hasText: 'Weekly 63% left' }).waitFor()
  usage = ready
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await quota.filter({ hasText: 'Weekly 72% left' }).waitFor()
  await choose('ui-fixture', 'synthetic')
  await quota.waitFor({ state: 'detached' })
  holdUsage = true
  held = new Promise(resolve => { releaseUsage = resolve })
  const returningRequest = new Promise(resolve => { onRequest = resolve })
  const returning = subscriptionReady()
  await choose('openai-codex')
  await returningRequest
  assert.equal(await quota.count(), 1, 'returning to Codex must retain the previous quota while loading')
  assert.ok((await quota.innerText()).includes('Weekly 72% left'))
  usage = { ...ready, weekly: { ...ready.weekly, usedPercent: 39, remainingPercent: 61 } }
  holdUsage = false
  releaseUsage()
  await returning
  await quota.filter({ hasText: 'Weekly 61% left' }).waitFor()
  usage = ready
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await quota.filter({ hasText: 'Weekly 72% left' }).waitFor()
  checks.push('composer-quota-retains-last-state-while-reloading')
  await trigger().click()
  await page.getByRole('menuitem', { name: /^Model/ }).click()
  assert.equal(await quota.count(), 1, 'per-model menu rows must not repeat the quota')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  checks.push('composer-quota-native-selection-and-trigger-only')

  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    for (const lang of ['en', 'zh']) {
      await models(); await language(lang)
      await page.keyboard.press('Escape')
      await quota.filter({ hasText: lang === 'en' ? 'Weekly 72% left' : '周剩余 72%' }).waitFor()
      await trigger().screenshot({ path: join(directory, `quota-${theme}-${lang}.png`) })
    }
  }
  // Close the native sidebar before changing viewport so its drawer does not
  // cover the composer and conceal layout defects in the screenshot.
  const collapse = page.getByRole('button', { name: /^(Collapse sidebar|收起侧边栏)$/ })
  if (await collapse.isVisible()) await collapse.click()
  const narrowWidth = 390
  await page.setViewportSize({ width: narrowWidth, height: 844 })
  writeFileSync(join(directory, 'quota-narrow-layout.json'), JSON.stringify(await quota.evaluate(element => {
    const parents = []
    for (let parent = element; parent && parents.length < 8; parent = parent.parentElement) {
      parents.push({ tag: parent.tagName, class: parent.className, display: getComputedStyle(parent).display })
    }
    return parents
  }), null, 2))
  await quota.waitFor({ state: 'visible' })
  // The host relays the viewport change through its responsive layout while
  // the quota can still have a visible box at its previous position.
  await page.waitForFunction(width => {
    const box = document.querySelector('[data-testid="codex-quota"]')?.getBoundingClientRect()
    return window.innerWidth === width && box && box.width > 0 && box.left >= 0 && box.right <= width
  }, narrowWidth)
  await page.screenshot({ path: join(directory, 'quota-narrow.png') })
  await page.setViewportSize({ width: 1440, height: 1100 })
  checks.push('composer-quota-light-dark-locales-and-narrow')

  usage = { ...usage, state: 'unavailable', stale: true }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await quota.filter({ hasText: '已过期' }).waitFor()
  usage = { epoch: usage.epoch, generation: usage.generation + 1, state: 'signed-out', stale: false }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await quota.filter({ hasText: '未登录' }).waitFor()
  assert.ok(!(await quota.innerText()).includes('72'))
  await choose('ui-fixture', 'synthetic')
  await quota.waitFor({ state: 'detached' })
  assert.ok((await trigger().innerText()).includes('夹具'), 'non-Codex model badges must retain localized catalog text')
  const previousRequests = requests
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  // Observe one frame after focus; a detached label must not trigger a new read.
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.equal(requests, previousRequests)
  await page.unroute('**/api/codex-login/usage')
  checks.push('composer-quota-stale-signout-and-other-provider-cleanup')

  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    await trigger().click()
    await page.getByRole('menuitem', { name: /^(Model|模型)/ }).click()
    const badges = page.getByRole('menuitemradio')
      .filter({ has: page.locator('[data-provider-id="ui-fixture"]') })
      .locator('[data-model-badge]')
    assert.equal(await badges.count(), 3)
    const appearance = await badges.evaluateAll(nodes => nodes.map(element => ({
      tone: element.getAttribute('data-model-badge'),
      color: getComputedStyle(element).color,
      background: getComputedStyle(element).backgroundColor,
    })))
    assert.deepEqual(appearance.map(item => item.tone).sort(), ['info', 'success', 'warning'])
    assert.equal(new Set(appearance.map(item => item.color)).size, 3, `${theme}: badge foreground tones collapsed`)
    assert.equal(new Set(appearance.map(item => item.background)).size, 3, `${theme}: badge background tones collapsed`)
    await page.getByRole('group', { name: /Model and reasoning effort|模型与推理等级/ })
      .screenshot({ path: join(directory, `model-badge-tones-${theme}.png`) })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  }
  // Locale is persisted on the shared host, not just in this browser context.
  await models(); await language('en')
  await page.keyboard.press('Escape')
  checks.push('composer-model-badge-tones-light-dark')
}
