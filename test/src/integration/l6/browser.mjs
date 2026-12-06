import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox } from 'playwright-core'
import { openPage, openModels, setLanguage, enableCodexRoute, chooseModel } from '../../plugins/codex-login/l5/helpers.mjs'

const url = process.env.DSH_E2E_URL, directory = process.env.DSH_E2E_ARTIFACTS, workspace = process.env.DSH_E2E_WORKSPACE
assert.ok(url && directory && workspace)
mkdirSync(directory, { recursive: true }); mkdirSync(workspace, { recursive: true })
const members = JSON.parse(process.env.DSH_L6_MEMBERS), names = members.map(m => m.name)
const definitions = JSON.parse(readFileSync(new URL('../../../contracts/l6-scenarios.v2.json', import.meta.url), 'utf8')).scenarios
const report = { version: 2, kind: 'l6-browser', passed: false, members: names, scenarios: [], errors: [] }
const browser = await (process.env.DSH_E2E_BROWSER === 'firefox' ? firefox : chromium).launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined })
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1100 }, colorScheme: 'light' })
await context.addInitScript(() => {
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
const page = await context.newPage(); page.setDefaultTimeout(15_000)
page.on('pageerror', e => report.errors.push(e.message))
page.on('console', m => {
  if (m.type() !== 'error') return
  const icon = process.platform === 'linux' ? 'vscode' : process.platform === 'win32' ? 'explorer' : undefined
  if (icon && m.location().url === new URL(`/open-in-app/icon/${icon}`, url).href && m.text() === 'Failed to load resource: the server responded with a status of 404 (Not Found)') return
  report.errors.push(`${m.location().url}: ${m.text()}`)
})
let activeSession, ready
const quota = page.getByTestId('codex-quota')
async function post(path, body) {
  const result = await page.evaluate(async ({ path, body }) => {
    const response = await fetch(new URL(path, document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, text: await response.text() }
  }, { path, body })
  assert.equal(result.status, 200, result.text)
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
  await chooseModel(page, 'openai-codex')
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
async function scenario(id, body) {
  const definition = definitions[id]
  if (!definition.requires.every(name => names.includes(name))) {
    report.scenarios.push({ id, status: 'not-applicable', checks: [], reason: 'required plugin excluded by target declarations' }); return
  }
  try {
    const evidence = await body()
    report.scenarios.push({ id, status: 'passed', checks: definition.checks, evidence })
    console.log(`PASS L6 ${id}`)
  } catch (error) { report.scenarios.push({ id, status: 'failed', checks: [], error: String(error) }); throw error }
}
try {
  const response = await openPage(page, url), html = await response.text()
  await scenario('I1', async () => {
    for (const member of members.filter(m => m.client)) assert.ok(html.includes(member.name), `missing client module ${member.name}`)
    if (names.includes('@mbda9091/notify-web')) {
      await setupSession(workspace)
      await page.waitForFunction(() => window.__L6_NOTIFICATIONS__.requests === 1)
    }
    assert.deepEqual(report.errors, [])
    return { members: names, clientModules: members.filter(m => m.client).map(m => m.name), sessionId: activeSession }
  })
  if (names.includes('@mbda9091/codex-login')) {
    await enableCodexRoute(page)
    const native = await page.evaluate(async () => (await fetch(new URL('api/codex-login/usage', document.baseURI))).json())
    ready = { ...native, state: 'ready', stale: false, fetchedAt: Date.now(), weekly: { usedPercent: 28, remainingPercent: 72, windowSeconds: 604800, resetsAt: Date.now() + 86400000 } }
    await page.route('**/api/codex-login/usage', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(ready), headers: { 'cache-control': 'no-store' } }))
    await closeSettings()
  }
  await scenario('I2', async () => {
    await showQuota()
    const approvalIndex = await approvals()
    const quotaText = await quota.innerText()
    const approvalTag = await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].tag, approvalIndex)
    assert.equal(await quota.count(), 1)
    await chooseModel(page, 'ui-fixture', 'synthetic')
    await quota.waitFor({ state: 'detached' })
    // D3 semantics: a completion in its Session's native main view is read and
    // must not produce a notification. Move to another Session first so this
    // check still proves a real background completion notification.
    const completionSession = activeSession
    await setupSession(join(workspace, 'completion-background'))
    const index = await notification('complete', completionSession)
    assert.match((await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].title, index)), /Turn completed/)
    // Report the original shared Session as the I1/I2 identity; the new tab
    // Session only moved the completion out of the native main view.
    return { sessionId: completionSession, viewSessionId: activeSession, quotaText, approvalTag, completionTag: await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].tag, index), quotaHidden: await quota.count() === 0 }
  })
  await scenario('I3', async () => {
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
    await setupSession(join(workspace, 'reloaded'))
    await showQuota(); const approvalIndex = await approvals()
    const notificationTitle = await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].title, approvalIndex)
    assert.equal(notificationTitle, '需要确认权限')
    assert.deepEqual(report.errors, [])
    await openModels(page); await setLanguage(page, 'en'); await closeSettings()
    return { sessionId: activeSession, reload: true, themes, notificationLocale: 'zh', notificationTitle }
  })
  await scenario('I4', async () => {
    const contract = await post('api/role-agent-contract', {})
    assert.equal(contract.status, 'passed')
    for (const check of ['scoped-persona', 'scoped-context', 'ordinary-mode-unchanged', 'subagent-excluded', 'blank-mode-switch-in-and-out']) assert.ok(contract.checks.includes(check))
    const normal = await post('api/l6-role-session', { preset: 'standard' })
    const role = await post('api/l6-role-session', { preset: 'role-lan' })
    assert.equal(normal.roleScoped, false); assert.equal(role.roleScoped, true)
    await post('api/web-hello/seed', { sessionId: role.sessionId })
    await page.evaluate(id => window.__DSH_WEB_UI_SUPPORT__.openSession(id), role.sessionId)
    await page.getByTestId('web-hello').waitFor()
    if (names.includes('@mbda9091/codex-login')) await showQuota()
    else await chooseModel(page, 'ui-fixture', 'synthetic')
    const roleApproval = await approvals(role.sessionId)
    await page.getByRole('banner').getByText('角色对话 · 岚', { exact: true }).waitFor()
    return { roleSessionId: role.sessionId, ordinarySessionId: normal.sessionId, roleScoped: role.roleScoped, ordinaryScoped: normal.roleScoped, scopeChecks: contract.checks, approvalTag: await page.evaluate(i => window.__L6_NOTIFICATIONS__.calls[i].tag, roleApproval), modelLabel: await page.getByRole('button', { name: /^(Select model|选择模型|请选择模型)/ }).innerText(), quotaVisible: await quota.count() === 1 }
  })
  assert.deepEqual(report.errors, [])
  report.passed = true
} catch (error) {
  await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
  writeFileSync(join(directory, 'aria.txt'), await page.locator('body').ariaSnapshot().catch(() => 'page unavailable'))
  throw error
} finally {
  for (const id of Object.keys(definitions)) if (!report.scenarios.some(s => s.id === id)) report.scenarios.push({ id, status: 'not-run', checks: [], reason: 'earlier browser stage failed' })
  await page.unroute('**/api/codex-login/usage').catch(() => {})
  await context.close(); await browser.close()
  writeFileSync(join(directory, 'results.json'), JSON.stringify(report, null, 2))
}
