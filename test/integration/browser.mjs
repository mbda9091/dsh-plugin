import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { runPage, url, directory, workspace } from '../../tool/.build/test/harness/browser-results.js'
import { browserCase, browserCheck, setupFailure } from '../../tool/.build/test/harness/browser-failure.js'
import { openPage, openModels, setLanguage, expectCodexRoute, chooseModel } from '../plugins/codex-login/real/helpers.mjs'

const members = JSON.parse(process.env.DSH_L6_MEMBERS), names = members.map(m => m.name)
await runPage('repo', async (page, checks) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__DSH_TEST_ECHO_PANEL__', { value: true })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined })
    const calls = [], state = { calls, requests: 0 }; window.__L6_NOTIFICATIONS__ = state
    let permission = 'default'
    class NotificationStub {
      static get permission() { return permission }
      static async requestPermission() { state.requests++; permission = 'granted'; return permission }
      constructor(title, options = {}) { this.record = { title, body: options.body, tag: options.tag, closed: false }; calls.push(this.record) }
      close() { this.record.closed = true }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: NotificationStub })
  })
  let activeSession
  const quota = page.getByTestId('codex-quota')
  async function post(path, body) {
    const result = await page.evaluate(async ({ path, body }) => {
      const response = await fetch(new URL(path, document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, text: await response.text() }
    }, { path, body })
    try { assert.equal(result.status, 200, result.text) } catch (error) { setupFailure(error) }
    return JSON.parse(result.text)
  }
  async function notify(action, sessionId = activeSession) { return post('api/web-hello/notify', { action, sessionId }) }
  async function notification(action, sessionId = activeSession) {
    const count = await page.evaluate(() => window.__L6_NOTIFICATIONS__.calls.length)
    await notify(action, sessionId)
    await page.waitForFunction(count => window.__L6_NOTIFICATIONS__.calls.length > count, count)
    return count
  }
  async function setupSession(path) {
    mkdirSync(path, { recursive: true })
    await page.waitForFunction(() => window.__DSH_WEB_HELLO__?.applied && window.__DSH_WEB_UI_SUPPORT__?.applied)
    await page.evaluate(path => window.__DSH_WEB_HELLO__.openWorkspace(path), path)
    assert.equal(await page.evaluate(() => window.__DSH_WEB_HELLO__.error), null)
    activeSession = await page.evaluate(() => window.__DSH_WEB_HELLO__.sessionId)
    assert.ok(activeSession)
    await page.getByTestId('web-hello').waitFor()
  }
  async function closeSettings() {
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: /^(Settings|设置)$/ }).waitFor({ state: 'hidden' })
  }
  async function showQuota() {
    await chooseModel(page, 'openai-codex').catch(setupFailure)
    await quota.filter({ hasText: /Weekly 72% left|周剩余 72%/ }).waitFor()
    assert.equal(await quota.count(), 1)
  }
  async function approvals(sessionId = activeSession) {
    const index = await notification('approval', sessionId)
    const call = await page.evaluate(index => window.__L6_NOTIFICATIONS__.calls[index], index)
    assert.ok(call.tag.includes(sessionId), 'notification belongs to another conversation')
    await notify('withdraw', sessionId)
    await page.waitForFunction(index => window.__L6_NOTIFICATIONS__.calls[index]?.closed, index)
    return index
  }
  await browserCase('I1', async () => {
    for (const id of ['notify-web', 'codex-login', 'role-agent']) assert.ok(names.includes(`@mbda9091/${id}`), `missing cooperation member ${id}`)
    const response = await openPage(page, url).catch(setupFailure), html = await response.text()
    for (const member of members.filter(m => m.client)) assert.ok(html.includes(member.name), `missing client module ${member.name}`)
  })
  await setupSession(workspace).catch(setupFailure)
  await page.waitForFunction(() => window.__L6_NOTIFICATIONS__.requests === 1)
  const firstSession = activeSession
  checks.push('I1')
  await browserCheck(checks, 'I2', async () => {
    await expectCodexRoute(page).catch(setupFailure)
    const native = await page.evaluate(async () => (await fetch(new URL('api/codex-login/usage', document.baseURI))).json())
    const ready = { ...native, state: 'ready', stale: false, fetchedAt: Date.now(), weekly: { usedPercent: 28, remainingPercent: 72, windowSeconds: 604800, resetsAt: Date.now() + 86400000 } }
    await page.route('**/api/codex-login/usage', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(ready), headers: { 'cache-control': 'no-store' } }))
    await closeSettings()
    await showQuota()
    await approvals()
    assert.match(await quota.innerText(), /72%/)
    assert.equal(await quota.count(), 1)
    await chooseModel(page, 'ui-fixture', 'synthetic')
    await quota.waitFor({ state: 'detached' })
    // D3 semantics: a completion in its Session's native main view is read and
    // must not produce a notification. Move to another Session first so this
    // check still proves a real background completion notification.
    const completionSession = activeSession
    await setupSession(join(workspace, 'completion-background')).catch(setupFailure)
    const index = await notification('complete', completionSession)
    assert.match((await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].title, index)), /Turn completed/)
    assert.equal(completionSession, firstSession)
    assert.notEqual(activeSession, firstSession)
    assert.ok((await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].tag, index)).includes(firstSession))
    assert.equal(await quota.count(), 0)
  })
  await browserCheck(checks, 'I3', async () => {
    await showQuota()
    const themes = []
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme })
      for (const locale of ['en', 'zh']) {
        await openModels(page); await setLanguage(page, locale); await closeSettings()
        await quota.filter({ hasText: locale === 'en' ? 'Weekly 72% left' : '周剩余 72%' }).waitFor()
        await page.screenshot({ path: join(directory, `${theme}-${locale}.png`) })
      }
      themes.push({ theme, quotaColor: await quota.evaluate(e => getComputedStyle(e).color), fixtureColor: await page.getByTestId('web-hello').evaluate(e => getComputedStyle(e).color) })
    }
    assert.equal(new Set(themes.map(t => t.quotaColor)).size, 2)
    assert.equal(new Set(themes.map(t => t.fixtureColor)).size, 2)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await quota.filter({ hasText: '周剩余 72%' }).waitFor()
    assert.equal(await quota.count(), 1)
    await openModels(page); await page.getByTestId('codex-login').waitFor(); assert.equal(await page.getByTestId('codex-login').count(), 1); await closeSettings()
    await setupSession(join(workspace, 'reloaded')).catch(setupFailure)
    await showQuota(); const approvalIndex = await approvals()
    const notificationTitle = await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].title, approvalIndex)
    assert.equal(notificationTitle, '需要确认权限')
    await openModels(page); await setLanguage(page, 'en'); await closeSettings()
  })
  await browserCheck(checks, 'I4', async () => {
    const normal = await post('api/l6-role-session', { preset: 'standard' })
    const role = await post('api/l6-role-session', { preset: 'role-lan' })
    assert.ok(normal.sessionId && role.sessionId && normal.sessionId !== role.sessionId)
    assert.equal(normal.roleScoped, false); assert.equal(role.roleScoped, true)
    await post('api/web-hello/seed', { sessionId: role.sessionId })
    await page.evaluate(id => window.__DSH_WEB_UI_SUPPORT__.openSession(id), role.sessionId)
    await page.getByTestId('web-hello').waitFor()
    await showQuota()
    await approvals(role.sessionId)
    await page.getByRole('banner').getByText('角色对话 · 岚', { exact: true }).waitFor()
    assert.ok((await page.getByRole('button', { name: /^(Select model|选择模型|请选择模型)/ }).innerText()).trim())
    assert.equal(await quota.count(), 1)
  })
})
