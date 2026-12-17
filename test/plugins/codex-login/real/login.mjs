import assert from 'node:assert/strict'
import { join } from 'node:path'
import { runPage, url, directory } from '../../../../tool/.build/test/harness/browser-results.js'
import { browserCheck, setupFailure } from '../../../../tool/.build/test/harness/browser-failure.js'
import { openModels, setLanguage, openPage } from './helpers.mjs'

// No real account authorization or trace.
await runPage('codex-login', async (page, checks) => {
  const models = () => openModels(page)
  const language = value => setLanguage(page, value)
  const nativeStatus = () => page.evaluate(async () => {
    const response = await fetch(new URL('api/codex-login/status', document.baseURI))
    return { code: response.status, data: await response.json() }
  })
  await openPage(page, url).catch(setupFailure)
  await models().catch(setupFailure)
  const panel = page.getByTestId('codex-login')
  await panel.waitFor()
  const status = await browserCheck(checks, 'native-flow-status-and-authentication', async () => {
    assert.equal(await panel.count(), 1)
    const status = await nativeStatus()
    assert.equal(status.code, 200)
    assert.equal(status.data.credential, 'absent')
    assert.equal(status.data.environment, 'route-missing')
    const deniedUrl = new URL('api/codex-login/status', url)
    const denied = await fetch(deniedUrl, { headers: { origin: deniedUrl.origin } })
    assert.ok([401, 403].includes(denied.status))
    return status
  })

  // Materialize {} using the actual Models editor, without a key or YAML edit.
  await page.getByRole('button', { name: /^(Add model provider|添加模型提供商)$/ }).click()
  await page.getByRole('combobox', { name: /^(Provider|提供商)$/ }).selectOption('openai-codex')
  await page.getByRole('tabpanel').getByRole('button', { name: /^(Apply|保存)$/ , exact: true }).click()
  await panel.getByTestId('codex-login-environment').filter({ hasText: /Native subscription route enabled|原生订阅路由已启用/ }).waitFor()
  await browserCheck(checks, 'native-keyless-route-saved-through-model-settings', async () => {
    assert.equal((await nativeStatus()).data.environment, 'ready')
  })

  await browserCheck(checks, 'native-slot-light-dark-en-zh', async () => {
    const colors = []
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme })
      for (const locale of ['en', 'zh']) {
        await language(locale)
        await panel.getByRole('button', { name: locale === 'en' ? 'Sign in with ChatGPT' : '登录 ChatGPT', exact: true }).waitFor()
        await panel.screenshot({ path: join(directory, `${theme}-${locale}.png`) })
        const appearance = await panel.evaluate(element => {
          const style = getComputedStyle(element)
          return { color: style.color, border: style.getPropertyValue('--dsw-alias-settings-card-stroke').trim() }
        })
        assert.ok(appearance.border, 'host border token unavailable')
        if (locale === 'en') colors.push(appearance.color)
      }
    }
    assert.notEqual(colors[0], colors[1], 'panel did not follow host theme')
  })
  await language('en')

  // Synthetic transport verifies presentation/inputs only. It never runs OAuth
  // or writes a grant. Native AuthorizationService interactions have L3 tests.
  let revision = (await nativeStatus()).data.revision + 100
  let state = 'running'
  let credential = 'absent'
  let step = 0
  let begins = 0
  let prompts = []
  let epoch = status.data.epoch
  let holdBegin = false
  let failBegin = true
  let releaseBegin
  let attemptId = 'synthetic-failure'
  const view = () => ({
    epoch, revision, attemptId, state, deadline: Date.now() + 600_000,
    ...(['running', 'waiting'].includes(state) ? {
      notice: { message: '<img src=x onerror=alert(1)> synthetic text', url: 'https://example.org/authorize', code: 'SYNTHETIC-CODE' },
      prompt: step === 0 ? { id: 'select', kind: 'select', message: 'Synthetic login method', options: [{ id: 'browser', label: 'Browser' }] }
        : { id: 'text', kind: 'text', message: 'Synthetic callback URL' },
    } : {}),
  })
  await page.route('**/api/codex-login/**', async route => {
    const request = route.request()
    const operation = new URL(request.url()).pathname.split('/').at(-1)
    const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data), headers: { 'cache-control': 'no-store' } })
    if (operation === 'status') return json({ epoch, revision, environment: 'ready', credential, writable: true, busy: state === 'waiting' })
    if (operation === 'begin') {
      begins++; step = 0; revision++
      state = failBegin ? 'failed' : 'waiting'
      if (holdBegin) await new Promise(resolve => { releaseBegin = resolve })
      return json({ attemptId })
    }
    if (operation === 'events') {
      const privateStream = new URL(request.url()).searchParams.has('attemptId')
      return route.fulfill({ contentType: 'text/event-stream', body: `event: state\ndata: ${JSON.stringify(privateStream ? view() : { epoch, changed: true })}\n\n` })
    }
    if (operation === 'answer') {
      prompts.push(request.postDataJSON())
      step++; revision++
      if (step === 2) { state = 'authorized'; credential = 'grant' }
      return json({ ok: true })
    }
    if (operation === 'cancel') { state = 'cancelled'; revision++; return json({ ok: true }) }
    if (operation === 'sign-out') { credential = 'absent'; state = 'cancelled'; revision++; return json({ ok: true }) }
    throw new Error(`unexpected synthetic operation ${operation}`)
  })
  const signIn = panel.getByRole('button', { name: 'Sign in with ChatGPT', exact: true })
  await browserCheck(checks, 'synthetic-select-text-device-code-sign-out-and-sensitive-cleanup', async () => {
    await signIn.click()
    await panel.getByTestId('codex-login-attempt').filter({ hasText: 'This login failed' }).waitFor()
    assert.equal(await panel.getByRole('combobox').count(), 0)
    assert.equal(begins, 1)
    failBegin = false
    attemptId = 'synthetic-retry'
    await signIn.click()
    await panel.getByText('SYNTHETIC-CODE', { exact: true }).waitFor()
    assert.equal(await panel.locator('img').count(), 0, 'native text was interpreted as HTML')
    await panel.screenshot({ path: join(directory, 'synthetic-device-prompt.png') })
    await panel.getByRole('combobox').selectOption('browser')
    await panel.getByRole('button', { name: 'Submit answer', exact: true }).click()
    // Password inputs are intentionally masked even when the host calls them text.
    const masked = panel.locator('input[aria-label="Authorization answer"]')
    await masked.waitFor()
    assert.equal(await masked.getAttribute('type'), 'password')
    await masked.fill('SYNTHETIC_CALLBACK')
    await panel.getByRole('button', { name: 'Submit answer', exact: true }).click()
    await panel.getByTestId('codex-login-attempt').filter({ hasText: 'This authorization was saved' }).waitFor()
    assert.equal(await panel.getByText('SYNTHETIC-CODE', { exact: true }).count(), 0)
    assert.equal(begins, 2)
    assert.deepEqual(prompts.map(p => [p.promptId, p.value]), [['select', 'browser'], ['text', 'SYNTHETIC_CALLBACK']])
    assert.ok(!await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })).then(text => text.includes('SYNTHETIC')))
    await panel.getByRole('button', { name: 'Sign out locally', exact: true }).click()
    await panel.getByText(/Other profiles in the same DSH home/).waitFor()
    await panel.getByRole('button', { name: 'Continue', exact: true }).click()
    await panel.getByTestId('codex-login-credential').filter({ hasText: 'No saved authorization' }).waitFor()
  })
  holdBegin = true
  const beginRequested = page.waitForRequest(request => request.url().endsWith('/api/codex-login/begin'))
  await panel.getByRole('button', { name: 'Sign in with ChatGPT', exact: true }).click()
  await beginRequested
  assert.ok(releaseBegin, 'begin was not held')
  epoch = 'synthetic-replacement-host'
  state = 'cancelled'
  revision++
  const refreshed = page.waitForResponse(response => response.url().endsWith('/api/codex-login/status'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refreshed
  releaseBegin()
  await panel.getByRole('alert').filter({ hasText: 'The host reloaded' }).waitFor()
  await browserCheck(checks, 'synthetic-old-host-begin-response-rejected', async () => {
    assert.equal(await panel.getByTestId('codex-login-attempt').count(), 0)
  })
  await page.unroute('**/api/codex-login/**')
  await page.reload({ waitUntil: 'domcontentloaded' })
  // RC restores the main session after mounting the sidebar. Opening settings
  // before that navigation finishes can immediately dismiss the dialog.
  await page.getByRole('treeitem', { selected: true }).first().waitFor()
  await models()
  await panel.waitFor()
  await browserCheck(checks, 'reload-single-panel-native-credentials-unchanged', async () => {
    assert.equal(await panel.count(), 1)
    assert.equal((await nativeStatus()).data.credential, 'absent', 'synthetic UI test changed native credentials')
  })
})
