import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { markBrowser } from '../../../../tool/.build/test/harness/browser-timing.js'
import { browserCase, browserFailure, setupFailure, type BrowserFailure } from '../../../../tool/.build/test/harness/browser-failure.js'
import { runBrowser, url, directory as artifacts, workspace as workspaceRoot } from '../../../../tool/.build/test/harness/browser-results.js'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { ConsoleDiagnosticQueue, classifySidebarConsole } from './console-diagnostics.js'
import { checkLegacyQuestionIdentity } from './legacy-question-identity.js'
import { checkForkCompletion, checkForkFocus } from './fork-completion.js'
import type { LegacyIdentityRecord } from './legacy-question-identity.js'

declare global {
  interface Window {
    __DSH_WEB_HELLO__?: {
      factory: boolean; applied: boolean; registered: boolean; error: string | null; slot: string | null
      sessionId?: string
      earlyObserver: boolean
      questionRequests: LegacyIdentityRecord[]
      openWorkspace(path: string): Promise<void>
      openSession(sessionId: string): Promise<void>
      main(): string[]
      ids(): string[]
      fork(sessionId: string, atSeq?: number): Promise<string>
    }
    __L5_NOTIFICATIONS__: {
      click?(id: string): void
      requests: number
      interactionsAtRequest: number[]
      calls: Array<{ title: string; body: string; tag: string; closed: boolean; data?: { id: string; sessionId: string } }>
    }
    __NOTIFY_WEB__?: { leader?: boolean; connected?: boolean; seq?: number; lastError?: string; navigationError?: string }
  }
}

const explicit = process.env['CHROME_PATH']
const useFirefox = process.env['DSH_E2E_BROWSER'] === 'firefox'
const downloaded = useFirefox || process.env['DSH_E2E_BROWSER'] === 'chromium'
const executablePath = downloaded ? undefined : explicit
let results: string[]
let browser: Browser

/** Existing SSE/UI checks use the page fallback; worker registration is checked separately. */
async function stubNotifications(context: BrowserContext, denied = false, persistent = false): Promise<void> {
  await context.addInitScript(({ denied, persistent }) => {
    Object.defineProperty(window, '__DSH_TEST_ECHO_PANEL__', { value: true })
    if (!persistent) Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined })
    const state: Window['__L5_NOTIFICATIONS__'] = { requests: 0, interactionsAtRequest: [], calls: [] }
    window.__L5_NOTIFICATIONS__ = state
    let interactions = 0
    window.addEventListener('pointerdown', () => { interactions++ }, true)
    window.addEventListener('keydown', () => { interactions++ }, true)
    let permission = 'default'
    const notifications = new Map<string, StubNotification>()
    state.click = id => notifications.get(id)!.onclick!()
    class StubNotification {
      onclick?: () => void
      static get permission() { return permission }
      static async requestPermission() {
        state.requests++
        state.interactionsAtRequest.push(interactions)
        permission = denied ? 'denied' : 'granted'
        return permission
      }
      readonly record: Window['__L5_NOTIFICATIONS__']['calls'][number]
      constructor(title: string, options: NotificationOptions = {}) {
        this.record = { title, body: options.body ?? '', tag: options.tag ?? '', closed: false, data: options.data }
        state.calls.push(this.record)
        if (options.data?.id) notifications.set(options.data.id, this)
      }
      close() { this.record.closed = true }
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: StubNotification })
    // Init scripts also run on Chromium's initial about:blank, where the
    // secure-context-only worker API is absent. The DSH page must expose it.
    if (persistent && typeof ServiceWorkerRegistration !== 'undefined') {
      ServiceWorkerRegistration.prototype.showNotification = async function(title, options) { new StubNotification(title, options) }
      ServiceWorkerRegistration.prototype.getNotifications = async function(options) {
        return state.calls.filter(item => !item.closed && (!options?.tag || item.tag === options.tag)).map(item => ({
          data: item.data, close() { item.closed = true },
        })) as Notification[]
      }
    }
  }, { denied, persistent })
}

function monitorPages(context: BrowserContext, page: Page, diagnostics: ConsoleDiagnosticQueue) {
  const monitor = (page: Page): void => {
    page.on('pageerror', error => diagnostics.errors.push(`pageerror: ${error.message}`))
    page.on('console', message => {
      if (message.type() !== 'error') return
      const location = message.location().url
      // DSH 0.2.1-rc.2 falls back to a generic glyph when native icon extraction
      // fails: Explorer on Windows, or Windows VS Code exposed in WSL without a
      // Linux desktop entry. Retain these exact 404s in diagnostics, not all 404s.
      const missingHostIcon = process.platform === 'win32' ? 'explorer'
        : process.platform === 'linux' ? 'vscode' : undefined
      if (missingHostIcon !== undefined
        && location === new URL(`/open-in-app/icon/${missingHostIcon}`, url).href
        && message.text() === 'Failed to load resource: the server responded with a status of 404 (Not Found)') {
        diagnostics.known.push(`${location}: ${message.text()}`)
        return
      }
      diagnostics.collect(classifySidebarConsole({
        location,
        text: message.text(),
        firefox: useFirefox,
        errorDetail: async () => {
          const args = message.args()
          const errorArg = args[1]
          if (errorArg === undefined) throw new Error('console error detail argument missing')
          return errorArg.evaluate((value: unknown) => {
            if (typeof value !== 'object' || value === null) return { message: String(value) }
            const error = value as { message?: unknown; stack?: unknown }
            return {
              message: typeof error.message === 'string' ? error.message : String(value),
              ...(typeof error.stack === 'string' ? { stack: error.stack } : {}),
            }
          })
        },
      }))
    })
  }
  monitor(page)
  context.on('page', monitor)
}

async function saveFailure(page: Page | undefined, directory: string) {
  const missing = () => markBrowser('missing-evidence')
  if (!page) return missing()
  await page.locator('body').ariaSnapshot({ timeout: 1500 })
    .then(text => writeFileSync(join(directory, 'aria.txt'), text)).catch(missing)
  await page.evaluate(() => window.__DSH_WEB_HELLO__ ?? null)
    .then(data => writeFileSync(join(directory, 'fixture.json'), JSON.stringify(data, null, 2))).catch(missing)
  await page.screenshot({ path: join(directory, 'page.png'), timeout: 3000 }).catch(missing)
}

/** Keep recording through the check, but only export generic evidence on failure. */
async function check(name: string, body: (page: Page, context: BrowserContext, directory: string) => Promise<void>, denied = false, persistent = false): Promise<void> {
  markBrowser('context', name)
  const directory = join(artifacts!, name)
  mkdirSync(directory, { recursive: true })
  const context = await browser.newContext({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 1000 } }).catch(setupFailure)
  const diagnostics = new ConsoleDiagnosticQueue()
  let failure: BrowserFailure | undefined
  let page: Page | undefined
  try {
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
    await stubNotifications(context, denied, persistent)
    page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(30_000)
    monitorPages(context, page, diagnostics)
    markBrowser('body')
    const ready = page
    await browserCase(name, () => body(ready, context, directory))
  } catch (error) {
    markBrowser('error')
    failure = browserFailure(page ? 'body' : 'setup', error)
  }
  // Classification may read live console handles. Drain before close and again
  // afterwards: a teardown-only error must still fail, even without a trace.
  const checkConsole = () => {
    if (!diagnostics.errors.length || failure) return
    markBrowser('console-error')
    try { assert.deepEqual(diagnostics.errors, [], 'unexpected console/page errors (including slot crashes)') }
    catch (error) { failure = browserFailure('console', error) }
  }
  try {
    await diagnostics.drain()
    checkConsole()
    markBrowser('evidence')
    const capture = failure !== undefined
    if (capture) await saveFailure(page && !page.isClosed() ? page : context.pages().at(-1), directory)
    markBrowser('trace')
    await context.tracing.stop(capture ? { path: join(directory, 'trace.zip') } : undefined)
      .catch(error => { markBrowser('missing-evidence'); failure = browserFailure('evidence', error, failure) })
  } catch (error) {
    failure = browserFailure('evidence', error, failure)
  } finally {
    markBrowser('close')
    await context.close().catch(error => { markBrowser('error'); failure = browserFailure('close', error, failure) })
  }
  await diagnostics.drain().catch(error => { failure = browserFailure('evidence', error, failure) })
  if (!failure && diagnostics.errors.length) markBrowser('missing-evidence')
  checkConsole()
  try {
    writeFileSync(join(directory, 'errors.json'), JSON.stringify(diagnostics.errors, null, 2))
    writeFileSync(join(directory, 'known-host-errors.json'), JSON.stringify(diagnostics.known, null, 2))
  } catch (error) {
    markBrowser('missing-evidence')
    failure = browserFailure('evidence', error, failure)
  }
  if (failure) throw failure
  results.push(name)
  console.log(`PASS ${name}`)
}

async function open(page: Page): Promise<void> {
  return navigate(page).catch(setupFailure)
}

async function navigate(page: Page): Promise<void> {
  markBrowser('navigation')
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  markBrowser('ready')
  await page.waitForFunction(() => window.__DSH_WEB_HELLO__?.registered === true)
  // Check before dismissing onboarding or creating a session: permission is
  // requested by plugin activation, not by a notification or a user gesture.
  await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.requests === 1)
  // Playwright evaluation can itself set Chromium's userActivation flag;
  // count input events instead of treating that flag as proof of a gesture.
  assert.deepEqual(await page.evaluate(() => window.__L5_NOTIFICATIONS__.interactionsAtRequest), [0])
  assert.deepEqual(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls), [])
  const login = page.getByRole('dialog', { name: /Get started|开始使用/ })
  const sessions = page.getByRole('tree', { name: /Sessions|会话/, exact: true })
  // The host may open directly into the session UI without a login dialog.
  await login.or(sessions).first().waitFor({ state: 'visible' })
  if (await login.isVisible()) {
    await login.getByRole('button', { name: /Close|关闭/, exact: true }).click()
    await login.waitFor({ state: 'hidden' })
  }
  await sessions.waitFor({ state: 'visible' })
  markBrowser('body')
}

/** Wait for the Host settings write before reloading or opening the next context. */
async function switchLocale(page: Page, language: 'en' | 'zh'): Promise<void> {
  const fixture = page.getByTestId('web-hello')
  const send = fixture.getByRole('button', { name: language === 'en' ? 'Send to Host' : '发送到主机', exact: true })
  if (await send.isVisible()) return
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings/mutate' && response.request().method() === 'POST')
  await fixture.getByRole('button', { name: language === 'en' ? 'English' : '中文', exact: true }).click()
  const response = await saved
  assert.equal(response.status(), 200, 'locale preference did not persist')
  await response.finished()
  await send.waitFor({ state: 'visible' })
}

async function prepareFixture(page: Page, name: string, alreadyOpen = false): Promise<void> {
  return setupFixture(page, name, alreadyOpen).catch(setupFailure)
}

async function setupFixture(page: Page, name: string, alreadyOpen: boolean): Promise<void> {
  if (!alreadyOpen) await open(page)
  markBrowser('setup')
  const workspace = join(workspaceRoot!, name)
  mkdirSync(workspace, { recursive: true })
  // A restored session can already render the slot. Wait for THIS setup to
  // finish, rather than treating that previous session's DOM as readiness.
  await page.evaluate(path => window.__DSH_WEB_HELLO__!.openWorkspace(path), workspace)
  assert.equal(await page.evaluate(() => window.__DSH_WEB_HELLO__?.error), null, 'fixture setup failed')
  await page.getByTestId('web-hello').waitFor({ state: 'visible' })
  assert.equal(await page.getByTestId('web-hello').count(), 1)
  const state = await page.evaluate(() => window.__DSH_WEB_HELLO__!)
  assert.ok(state.sessionId, 'new fixture session was not created')
  assert.equal(state.factory, true)
  assert.equal(state.applied, true)
  assert.equal(state.registered, true)
  assert.equal(state.slot, 'conversation.composer.dock')
  markBrowser('body')
}

type FixtureAction = 'approval' | 'complete' | 'max-tokens' | 'withdraw' | 'question' | 'question-ptc' | 'question-timed' | 'question-release' | 'question-result' | 'answer' | 'approval-live' | 'approval-live-result' | 'approval-live-state' | 'approval-live-dispose'

async function notify(page: Page, action: FixtureAction, sessionId?: string, extra: Record<string, unknown> = {}): Promise<{ status: number; body: string }> {
  const status = await page.evaluate(async body => {
    const response = await fetch(new URL('api/web-hello/notify', document.baseURI), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.text() }
  }, { action, sessionId: sessionId ?? await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId), ...extra })
  try { assert.equal(status.status, 200, `Host fixture ${action} failed: ${status.body}`) }
  catch (error) { setupFailure(error) }
  return status
}

async function answerQuestion(page: Page, sessionId?: string): Promise<void> {
  await page.getByRole('radio', { name: 'A', exact: true }).click()
  await page.getByRole('button', { name: /^(Submit|提交)$/ }).click()
  await notify(page, 'answer', sessionId)
}

/** Select one existing Session through the real UI navigation service. */
async function openSession(page: Page, sessionId: string): Promise<void> {
  await page.evaluate(id => {
    const state = window.__DSH_WEB_HELLO__
    if (state?.openSession === undefined) throw new Error('web-hello openSession is unavailable')
    return state.openSession(id)
  }, sessionId)
  await page.waitForFunction(id => window.__DSH_WEB_HELLO__?.sessionId === id, sessionId)
}

/**
 * Open another tab in the same browser context (shared origin storage and
 * BroadcastChannel) and, when given, select the existing Session through the
 * real native navigation service.
 */
async function openFollower(context: BrowserContext, sessionId?: string): Promise<Page> {
  const follower = await context.newPage()
  await open(follower)
  if (sessionId !== undefined) await openSession(follower, sessionId)
  return follower
}

/**
 * Full Chromium new-headless focus/visibility assertions. Headless-shell keeps
 * all pages focused, so this subcase launches the full Chromium channel when
 * Playwright's bundled Chromium is selected; an explicit system Chrome path is
 * used as configured. Firefox never enters this helper.
 */
async function runActiveViewFocus(): Promise<Record<string, unknown>> {
  const focusBrowser = await chromium.launch({
    headless: true,
    env: { ...process.env, TMPDIR: '.' },
    ...(downloaded ? { channel: 'chromium' } : { executablePath }),
  }).catch(error => { throw browserFailure('launch', error) })
  let failure: BrowserFailure | undefined
  try {
    const context = await focusBrowser.newContext({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 1000 } })
    await stubNotifications(context)
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    page.setDefaultNavigationTimeout(30_000)
    const diagnostics = new ConsoleDiagnosticQueue()
    page.on('pageerror', error => diagnostics.errors.push(`pageerror: ${error.message}`))
    page.on('console', message => {
      if (message.type() !== 'error') return
      diagnostics.collect(classifySidebarConsole({
        location: message.location().url,
        text: message.text(),
        firefox: false,
      }))
    })
    let evidence: Record<string, unknown> | undefined
    try {
      await prepareFixture(page, 'mainview-focus-A')
      const a = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
      await prepareFixture(page, 'mainview-focus-B', true)
      markBrowser('focus')
      const b = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
      assert.notEqual(a, b)
      await openSession(page, a)
      await page.waitForFunction(() => window.__NOTIFY_WEB__?.leader === true)
      const focusedBefore = await page.evaluate(() => ({ focus: document.hasFocus(), visibility: document.visibilityState }))
      assert.deepEqual(focusedBefore, { focus: true, visibility: 'visible' })
      const callsBeforeFocused = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length)
      await notify(page, 'complete', a)
      const keyA = `notify-web:v4:/:completion:${a}`
      await page.waitForFunction(k => localStorage.getItem(k) !== null, keyA)
      await page.waitForTimeout(100)
      assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length), callsBeforeFocused,
        'focused mainView must read the completion without a notification')
      const focusedAck = await page.evaluate(k => localStorage.getItem(k), keyA)

      await openSession(page, b)
      const blank = await context.newPage()
      await blank.goto('about:blank')
      const cdpPage = await context.newCDPSession(page)
      const cdpBlank = await context.newCDPSession(blank)
      await cdpPage.send('Emulation.setFocusEmulationEnabled', { enabled: false })
      await cdpBlank.send('Emulation.setFocusEmulationEnabled', { enabled: false })
      await page.bringToFront()
      await page.waitForFunction(() => document.hasFocus())
      await blank.bringToFront()
      await page.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus() === false)
      const before = await page.evaluate(() => ({ focus: document.hasFocus(), visibility: document.visibilityState }))
      await notify(page, 'complete', b)
      await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Turn completed'))
      const keyB = `notify-web:v4:/:completion:${b}`
      const beforeAck = await page.evaluate(k => localStorage.getItem(k), keyB)
      const call = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.find(call => call.title === 'Turn completed')!)
      assert.equal(beforeAck, null, 'blurred mainView must not be auto-read')
      assert.equal(call.closed, false)
      await page.bringToFront()
      await page.waitForFunction(() => document.hasFocus())
      await page.waitForFunction(k => localStorage.getItem(k) !== null, keyB)
      await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.find(call => call.title === 'Turn completed')?.closed === true)
      await blank.bringToFront()
      await page.waitForFunction(() => document.hasFocus() === false)
      await page.bringToFront()
      await page.waitForFunction(() => document.hasFocus())
      await page.waitForTimeout(100)
      assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Turn completed').length), 1,
        'repeated focus must not duplicate the completion')
      evidence = {
        status: 'passed',
        mode: 'full-chromium-new-headless',
        fork: await checkForkFocus(page, blank, a, openSession),
        browser: 'chromium',
        version: focusBrowser.version(),
        a,
        b,
        focusedBefore,
        focusedAck,
        before,
        beforeAck,
        call,
        afterAck: await page.evaluate(k => localStorage.getItem(k), keyB),
        focusAfter: await page.evaluate(() => ({ focus: document.hasFocus(), visibility: document.visibilityState })),
        calls: await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls),
        scenarios: ['focused-mainView-no-show', 'visible-blur-no-ACK-show', 'restore-ACK-close', 'repeat-focus-no-duplicate'],
      }
    } catch (error) {
      failure = browserFailure('body', error)
    } finally {
      // Drain live handles before close; then drain diagnostics emitted by
      // teardown. The final gate below sees both late known evidence and any
      // late unknown error, so a close-time failure cannot return passed.
      await diagnostics.drain().catch(error => { failure = browserFailure('evidence', error, failure) })
      await context.close().catch(error => { failure = browserFailure('close', error, failure) })
      await diagnostics.drain().catch(error => { failure = browserFailure('evidence', error, failure) })
    }
    if (failure) throw failure
    if (evidence === undefined) throw new Error('active-view focus produced no evidence')
    try { assert.deepEqual(diagnostics.errors, []) } catch (error) { throw browserFailure('console', error) }
    return {
      ...evidence,
      errors: diagnostics.errors,
      knownHostErrors: diagnostics.known,
    }
  } catch (error) {
    failure = browserFailure('setup', error)
    throw failure
  } finally {
    try { await focusBrowser.close() } catch (error) { throw browserFailure('close', error, failure) }
  }
}

await runBrowser('notify-web', async (instance, checks) => {
  browser = instance
  results = checks
  await check('fork-completion', (page, context, directory) => checkForkCompletion(page, context, directory,
    { prepareFixture, openSession, openFollower, open }))
  await check('notification-reopen-continues', async (page, context) => {
    await prepareFixture(page, 'persistent-before-close')
    assert.equal(await page.evaluate(() => typeof ServiceWorkerRegistration), 'function', 'persistent notification check requires the real worker API on the DSH page')
    const background = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    // A completion in a background Session is a real notification; opening a
    // second fixture Session keeps the first out of the main view.
    await prepareFixture(page, 'persistent-foreground', true)
    const foreground = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    writeFileSync(join(artifacts!, 'notification-reopen-continues', 'sessions.json'), JSON.stringify({ background, foreground }, null, 2))
    await notify(page, 'complete', background)
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.length === 1)
    const data = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls[0]!.data!)
    assert.equal(data.sessionId, background, 'the notification must belong to the completed background Session')
    await page.close()
    const reopened = await context.newPage()
    // The Worker opens the plain application root (never the token-bearing
    // bootstrap URL) with the click parameters. The context is already
    // authenticated, so the page must load without a token redirect.
    const target = new URL('/', url!)
    target.searchParams.set('notify-web-session', data.sessionId)
    target.searchParams.set('notify-web-id', data.id)
    await reopened.goto(target.href)
    await reopened.waitForFunction(() => (window as unknown as { __NOTIFY_WEB__?: unknown }).__NOTIFY_WEB__ !== undefined)
    // Consuming the Worker openWindow parameters must advance the completion
    // max before the fresh leader can replay the same turn-end.
    const completionSeq = Number(data.id.slice(data.id.lastIndexOf(':') + 1))
    try {
      await reopened.waitForFunction(({ sessionId, seq }) =>
        localStorage.getItem(`notify-web:v4:/:completion:${sessionId}`) === String(seq),
      { sessionId: background, seq: completionSeq }, { timeout: 10_000 })
    } catch (error) {
      const failure = browserFailure('body', error)
      try {
        writeFileSync(join(artifacts!, 'notification-reopen-continues', 'reopen-debug.json'), JSON.stringify({
          data, background, completionSeq,
          href: reopened.url(),
          debug: await reopened.evaluate(() => (window as unknown as { __NOTIFY_WEB__?: unknown }).__NOTIFY_WEB__ ?? null),
          keys: await reopened.evaluate(() => Object.keys(localStorage)),
        }, null, 2))
      } catch (e) { throw browserFailure('evidence', e, failure) }
      throw failure
    }
    // A cold click must select the clicked Session itself, not merely write
    // its completion ACK and then restore the previous foreground Session.
    try {
      await reopened.waitForFunction(sessionId =>
        document.querySelector(`[data-row-key="session:${sessionId}"][aria-selected="true"]`) !== null,
      background, { timeout: 10_000 })
    } catch (error) {
      const failure = browserFailure('body', error)
      try {
        writeFileSync(join(artifacts!, 'notification-reopen-continues', 'reopen-navigation-debug.json'), JSON.stringify({
          data, background, completionSeq,
          href: reopened.url(),
          debug: await reopened.evaluate(() => (window as unknown as { __NOTIFY_WEB__?: unknown }).__NOTIFY_WEB__ ?? null),
          selected: await reopened.evaluate(() => [...document.querySelectorAll('[data-row-key^="session:"][aria-selected="true"]')]
            .map(row => row.getAttribute('data-row-key'))),
          current: await reopened.evaluate(() => localStorage.getItem('dsh.sessions.current')),
        }, null, 2))
      } catch (e) { throw browserFailure('evidence', e, failure) }
      throw failure
    }
    assert.equal(await reopened.evaluate(() => (window as unknown as { __NOTIFY_WEB__?: { navigationError?: string } }).__NOTIFY_WEB__?.navigationError), undefined,
      'a cold Worker click must navigate to its own Session without a navigation error')
    // Continue in the clicked Session. Creating a new fixture Session here
    // would add a second rapid navigation and hide the cold-click result.
    await reopened.getByTestId('web-hello').waitFor({ state: 'visible' })
    await reopened.waitForTimeout(300)
    assert.equal(await reopened.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Turn completed').length), 0,
      'an acknowledged completion must not be re-shown by a fresh page')
    await notify(reopened, 'question', background)
    await notify(reopened, 'question-release', background)
    await reopened.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Reply needed'))
    await answerQuestion(reopened, background)
  }, false, true)
  await check('slot-interaction-theme-locale-reload', async (page, _context, directory) => {
    await prepareFixture(page, 'matrix')
    // Exercise the real authenticated worker route and browser activation;
    // OS click delivery remains a manual check, not simulated by this assertion.
    assert.equal(await page.evaluate(async () => {
      const container = Reflect.get(Object.getPrototypeOf(navigator), 'serviceWorker', navigator) as ServiceWorkerContainer
      const registration = await container.register(new URL('api/notify-web/worker.js', document.baseURI), { updateViaCache: 'none' })
      if (!registration.active) {
        const worker = registration.installing ?? registration.waiting
        if (!worker) throw new Error('worker not installed')
        await new Promise<void>((resolve, reject) => {
          const changed = () => {
            if (worker.state === 'activated') resolve()
            if (worker.state === 'redundant') reject(new Error('worker redundant'))
          }
          worker.addEventListener('statechange', changed)
          changed()
        })
      }
      return registration.scope === new URL('api/notify-web/', document.baseURI).href
    }), true)
    // Real authenticated SSE must connect and persist its initial cursor.
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
    assert.deepEqual(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls), [])
    let count = 0
    const colors: string[] = []
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      const fixture = page.getByTestId('web-hello')
      for (const locale of ['en', 'zh'] as const) {
        await switchLocale(page, locale)
        const send = fixture.getByRole('button', { name: locale === 'en' ? 'Send to Host' : '发送到主机', exact: true })
        await send.waitFor({ state: 'visible' })
        const text = `${theme}-${locale}-回声`
        await page.getByTestId('web-hello-input').fill(text)
        await send.click()
        await page.getByTestId('web-hello-result').getByText(`${text} #${++count}`, { exact: true }).waitFor({ state: 'visible' })
        await page.screenshot({ path: join(directory, `${theme}-${locale}.png`) })
      }
      colors.push(await fixture.evaluate(element => {
        const style = getComputedStyle(element)
        if (!style.getPropertyValue('--dsw-alias-label-primary').trim()) throw new Error('host theme token missing')
        return style.color
      }))
    }
    assert.notEqual(colors[0], colors[1], 'host theme did not change the fixture text color')
    await switchLocale(page, 'en')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByTestId('web-hello').waitFor({ state: 'visible' })
    assert.equal(await page.getByTestId('web-hello').count(), 1, 'reload duplicated the slot')
    await page.getByTestId('web-hello-input').fill('after-reload')
    await page.getByTestId('web-hello').getByRole('button', { name: 'Send to Host', exact: true }).click()
    await page.getByTestId('web-hello-result').getByText(`after-reload #${++count}`, { exact: true }).waitFor({ state: 'visible' })
  })

  await check('question-real-tool-sse', async (page, context) => {
    // Keep an old page's pre-question Web Lock held throughout this check.
    // A current client must still receive the real tool's notification.
    const legacy = await context.newPage()
    const legacyUrl = new URL('/l5-legacy-notification-client', url).href
    await legacy.route(legacyUrl, route => route.fulfill({ contentType: 'text/html', body: '<title>Legacy lock fixture</title>' }))
    await legacy.goto(legacyUrl)
    await legacy.evaluate(() => new Promise<void>(resolve => {
      void navigator.locks.request('notify-web:v3:/', async () => {
        resolve()
        await new Promise(() => {})
      })
    }))
    await prepareFixture(page, 'question-real-tool')
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
    await page.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
    await notify(page, 'question')
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length), 0, 'tool call before Remote delivery must not notify')
    await notify(page, 'question-release')
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Reply needed'))
    const questions = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed'))
    assert.equal(questions.length, 1)
    assert.equal(questions[0]?.body, 'Which option should we use?')
    await answerQuestion(page)
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').every(call => call.closed))
    await legacy.close()
  })

  await check('question-ptc-received-sse', async page => {
    await prepareFixture(page, 'question-ptc-start')
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
    await page.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
    await notify(page, 'question-ptc')
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length), 0, 'PTC start before Remote delivery must not notify')
    await notify(page, 'question-release')
    // The child is blocked awaiting its answer, so no dispatch result exists yet.
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Reply needed'))
    const calls = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed'))
    assert.equal(calls.length, 1)
    assert.match(calls[0]!.tag, /:question-request:/)
    await answerQuestion(page)
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').every(call => call.closed))
  })

  await check('question-leader-handover', async (page, context) => {
    await prepareFixture(page, 'question-handover')
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
    const sessionId = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId)
    assert.ok(sessionId)
    const follower = await context.newPage()
    await follower.goto(page.url(), { waitUntil: 'domcontentloaded' })
    await follower.waitForFunction(() => window.__L5_NOTIFICATIONS__.requests === 1)
    // The original page still receives the Remote request, but the second
    // page owns notifications. Receipt must cross that tab boundary.
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await follower.waitForFunction(() => (window as unknown as { __NOTIFY_WEB__?: { leader: boolean; connected: boolean } }).__NOTIFY_WEB__?.connected === true)
    await notify(page, 'question-timed')
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length), 0)
    await notify(page, 'question-release')
    await follower.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Reply needed'))
    assert.equal(await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').length), 1)
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length), 0, 'receipt observer must not duplicate the other tab leader')
    await follower.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Reply needed'))
    await answerQuestion(page)
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').every(call => call.closed))
    await follower.close()
  })

  await check('legacy-question-identity-three-tabs', async (page, context, directory) => {
    await checkLegacyQuestionIdentity({ page, context, directory, open, prepareFixture, notify })
  })

  for (const withGoal of [true, false]) {
    await check(withGoal ? 'completion-goal' : 'completion-subagents', async (page, _context, directory) => {
      await prepareFixture(page, withGoal ? 'completion-goal' : 'completion-subagents')
      await switchLocale(page, 'en')
      await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
      await page.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
      interface State { sessionId: string; stage: string; status: string; goal: string | null; remaining: number; intermediateRounds: number }
      const evidence: State[] = []
      let sessionId: string | undefined
      const action = async (action: string, index?: number): Promise<State> => {
        const result = await page.evaluate(async body => {
          const response = await fetch(new URL('api/web-hello/completion', document.baseURI), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
          })
          return { status: response.status, text: await response.text() }
        }, { action, sessionId, index, withGoal })
        try { assert.equal(result.status, 200, result.text) } catch (error) { setupFailure(error) }
        return JSON.parse(result.text) as State
      }
      const checkpoint = async (predicate: (state: State) => boolean): Promise<State> => {
        const deadline = Date.now() + 15_000
        do {
          const state = await action('state')
          if (predicate(state)) { evidence.push(state); return state }
          await page.waitForTimeout(25)
        } while (Date.now() < deadline)
        throw new Error('controlled completion checkpoint timed out')
      }
      const silent = async (): Promise<void> => {
        // Observe real SSE beyond any microtask scheduling, not as a production delay.
        await page.waitForTimeout(150)
        assert.deepEqual(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls), [])
      }
      let failure: BrowserFailure | undefined
      try {
        const initial = await action('start'); sessionId = initial.sessionId; evidence.push(initial)
        assert.equal(initial.remaining, 2)
        assert.equal(initial.status, 'idle')
        assert.equal(initial.goal, withGoal ? 'active' : null)
        await silent()
        await action('release', 0)
        await checkpoint(state => state.intermediateRounds > 0 && state.status === 'idle')
        await silent()
        await action('release', 1)
        const summarizing = await checkpoint(state => state.stage === 'summarizing')
        assert.equal(summarizing.goal, withGoal ? 'complete' : null)
        assert.equal(summarizing.status, 'running')
        await silent() // Marking the goal complete must not precede the final reply.
        evidence.push(await action('finish'))
        await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.length === 1)
        const notifications = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls)
        assert.equal(notifications[0]?.title, 'Turn completed')
        assert.ok(notifications[0]?.tag.startsWith(`dsh-turn-end:${sessionId}:turn-end:`))
        await page.waitForTimeout(150)
        assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.length), 1)
        writeFileSync(join(directory, 'completion.json'), JSON.stringify({ evidence, notifications }, null, 2))
      } catch (error) {
        failure = browserFailure('body', error)
        throw failure
      } finally {
        if (sessionId) await action('dispose').catch(error => { throw browserFailure('close', error, failure) })
      }
    })
  }

  await check('mainview-completion-retract', async (page, context, directory) => {
    await prepareFixture(page, 'mainview-read-foreground')
    await switchLocale(page, 'en')
    const background = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    await prepareFixture(page, 'mainview-read-secondary', true)
    const secondary = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    assert.notEqual(background, secondary)
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
    // The first tab owns the notification leader lock for this whole case.
    await page.waitForFunction(() => window.__NOTIFY_WEB__?.leader === true)
    await page.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })

    // A completion for the background Session is a real notification.
    await notify(page, 'complete', background)
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.length === 1)
    const first = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls[0]!)
    assert.equal(first.title, 'Turn completed')
    assert.equal(first.data?.sessionId, background)
    await page.waitForTimeout(300)
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls[0]!.closed), false,
      'a background completion must stay pending until the Session is read')

    // A genuinely non-leader tab reads the Session through real native
    // navigation; its mainView confirmation must retract the leader's
    // notification without the leader ever opening that Session.
    const follower = await openFollower(context)
    assert.equal(await follower.evaluate(() => window.__NOTIFY_WEB__?.leader), false,
      'the tab opened after the leader must be a notification follower')
    try {
      await follower.bringToFront()
      await openSession(follower, background)
      await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls[0]!.closed === true)
    } catch (error) {
      const failure = browserFailure('body', error)
      try {
        writeFileSync(join(directory, 'mainview-debug.json'), JSON.stringify({
          background, secondary,
          leader: await page.evaluate(() => window.__NOTIFY_WEB__),
          leaderCalls: await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls),
          follower: await follower.evaluate(() => window.__NOTIFY_WEB__),
          followerCalls: await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls),
          completion: await page.evaluate(id => localStorage.getItem(`notify-web:v4:/:completion:${id}`), background),
        }, null, 2))
      } catch (e) { throw browserFailure('evidence', e, failure) }
      throw failure
    }
    assert.equal(await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Turn completed').length), 0,
      'the non-leader reader must not display a completion itself')

    // A completion appended while the follower already reads that Session is
    // confirmed through the native event window while the follower is visible
    // and focused. The leader's notification is then withdrawn.
    const maxBefore = await page.evaluate(id => Number(localStorage.getItem(`notify-web:v4:/:completion:${id}`)), background)
    await notify(page, 'complete', background)
    await page.waitForFunction(({ id, previous }) => Number(localStorage.getItem(`notify-web:v4:/:completion:${id}`)) > previous,
      { id: background, previous: maxBefore })
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Turn completed' && !call.closed).length === 0,
      undefined, { timeout: 15_000 })
    const maxInView = await page.evaluate(id => Number(localStorage.getItem(`notify-web:v4:/:completion:${id}`)), background)

    // Leaving the native main view makes a later turn a fresh notification;
    // re-entering on the follower retracts exactly that future completion.
    await openSession(follower, secondary)
    await page.waitForTimeout(200)
    await notify(page, 'complete', background)
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Turn completed' && !call.closed).length === 1)
    const pending = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Turn completed' && !call.closed)[0]!)
    const pendingSeq = Number(pending.tag.slice(pending.tag.lastIndexOf(':') + 1))
    assert.ok(pendingSeq > maxInView, 'a future turn must not be blocked by a previous read')
    await page.waitForTimeout(200)
    assert.equal(await page.evaluate(tag => window.__L5_NOTIFICATIONS__.calls.find(call => call.tag === tag)!.closed, pending.tag), false,
      'leaving the Session must not mark its new completion as read')
    await follower.bringToFront()
    await openSession(follower, background)
    await page.waitForFunction(tag => window.__L5_NOTIFICATIONS__.calls.find(call => call.tag === tag)?.closed === true, pending.tag)
    writeFileSync(join(directory, 'mainview-completion.json'), JSON.stringify({
      background, secondary, maxInView, pendingSeq,
      leaderCalls: await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls),
      followerCalls: await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls),
      followerLeader: await follower.evaluate(() => window.__NOTIFY_WEB__?.leader),
    }, null, 2))
    markBrowser('focus')
    const focusEvidence = useFirefox
      ? {
        status: 'not-executed',
        reason: 'Playwright Firefox headless cannot produce native visible-but-blurred; Chromium full new headless owns this focus subcase',
        browser: 'firefox',
        version: browser?.version(),
        scenarios: ['focused-mainView-no-show', 'visible-blur-no-ACK-show', 'restore-ACK-close', 'repeat-focus-no-duplicate'],
        notExecuted: ['focused-mainView-no-show', 'visible-blur-no-ACK-show', 'restore-ACK-close', 'repeat-focus-no-duplicate'],
      }
      : await runActiveViewFocus()
    writeFileSync(join(directory, 'active-view-focus.json'), JSON.stringify(focusEvidence, null, 2))
  })

  await check('approval-live-service', async (page, context, directory) => {
    await prepareFixture(page, 'approval-live')
    await switchLocale(page, 'en')
    const sessionId = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
    // The first tab owns the notification leader lock; the other two are
    // ordinary same-origin pages that share storage and BroadcastChannel.
    await page.waitForFunction(() => window.__NOTIFY_WEB__?.leader === true)
    const followerAllow = await openFollower(context, sessionId)
    const followerReject = await openFollower(context, sessionId)
    assert.equal(await followerAllow.evaluate(() => window.__NOTIFY_WEB__?.leader), false,
      'the first extra tab must be a notification follower')
    assert.equal(await followerReject.evaluate(() => window.__NOTIFY_WEB__?.leader), false,
      'the second extra tab must be a notification follower')
    for (const target of [page, followerAllow, followerReject]) {
      await target.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
    }

    const started = JSON.parse((await notify(page, 'approval-live', sessionId, { count: 2 })).body) as {
      ok: true; count: number; asked: Array<{ type: 'asked'; id: string; seq: number; toolName: string }>
    }
    assert.equal(started.count, 2)
    assert.equal(started.asked.length, 2, 'the real approval service must append two asked audit events')
    const askedIds = started.asked.map(event => event.id)
    assert.equal(new Set(askedIds).size, 2, 'the service must generate independent approval ids')
    try {
      await page.waitForFunction(({ ids, sessionId }) => ids.every(id => window.__L5_NOTIFICATIONS__.calls.some(
        call => call.title === 'Approval required' && call.tag === `dsh-approval:${sessionId}:approval:${id}`)),
      { ids: askedIds, sessionId })
    } catch (error) {
      const failure = browserFailure('body', error)
      try {
        const state = await notify(page, 'approval-live-state', sessionId)
        writeFileSync(join(directory, 'approval-live-debug.json'), JSON.stringify({
          started,
          calls: await page.evaluate(() => window.__L5_NOTIFICATIONS__),
          debug: await page.evaluate(() => window.__NOTIFY_WEB__ ?? null),
          state: JSON.parse(state.body),
          keys: await page.evaluate(() => Object.keys(localStorage)),
        }, null, 2))
      } catch (e) { throw browserFailure('evidence', e, failure) }
      throw failure
    }
    const leaderCalls = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Approval required'))
    assert.equal(leaderCalls.length, 2)
    assert.deepEqual(leaderCalls.map(call => call.tag).sort(),
      askedIds.map(id => `dsh-approval:${sessionId}:approval:${id}`).sort(), 'notification ids must derive from the real audit events')
    for (const follower of [followerAllow, followerReject]) {
      assert.equal(await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Approval required').length), 0,
        'a non-leader tab must not duplicate an approval API show')
    }

    // Decide both live requests through the native cards on the two
    // non-leader tabs. Handling one must close only its own notification.
    await followerAllow.getByRole('button', { name: /^(Allow once|允许一次)$/ }).waitFor({ state: 'visible' })
    await followerAllow.getByRole('button', { name: /^(Allow once|允许一次)$/ }).click()
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Approval required' && call.closed).length === 1)
    const afterFirst = JSON.parse((await notify(page, 'approval-live-state', sessionId)).body) as {
      events: Array<{ type: string; id: string; outcome?: string }>
    }
    const firstDecided = afterFirst.events.filter(event => event.type === 'decided')
    assert.equal(firstDecided.length, 1, 'one native decision must append exactly one decided event')
    const closedTags = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls
      .filter(call => call.title === 'Approval required' && call.closed).map(call => call.tag))
    assert.deepEqual(closedTags, [`dsh-approval:${sessionId}:approval:${firstDecided[0]!.id}`],
      'deciding one live approval must retract exactly that approval notification')
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Approval required' && !call.closed).length), 1,
      'deciding one concurrent approval must not retract the other')

    await followerReject.waitForFunction(() => Array.from(document.querySelectorAll('button'))
      .some(button => !button.disabled && /^(Reject|拒绝)$/.test((button.textContent ?? '').trim())))
    await followerReject.getByRole('button', { name: /^(Reject|拒绝)$/ }).click()
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Approval required').every(call => call.closed))

    const result = JSON.parse((await notify(page, 'approval-live-result', sessionId)).body) as {
      ok: true
      outcomes: string[]
      events: Array<{ type: string; id: string; outcome?: string }>
    }
    assert.deepEqual([...result.outcomes].sort(), ['allowed-once', 'rejected'])
    const asked = result.events.filter(event => event.type === 'asked').map(event => event.id)
    const decided = result.events.filter(event => event.type === 'decided')
    assert.deepEqual([...asked].sort(), [...askedIds].sort(), 'Host asked ids must match the page-observed events')
    assert.deepEqual(decided.map(event => event.id).sort(), [...askedIds].sort())
    assert.deepEqual(decided.map(event => event.outcome).sort(), [...result.outcomes].sort())

    const pageStates = await Promise.all([page, followerAllow, followerReject].map(target => target.evaluate(() => ({
      leader: window.__NOTIFY_WEB__?.leader ?? null,
      calls: window.__L5_NOTIFICATIONS__.calls,
    }))))
    const approvalCalls = pageStates.flatMap(state => state.calls).filter(call => call.title === 'Approval required')
    assert.equal(approvalCalls.length, 2, 'three same-origin tabs must aggregate exactly one API show per approval id')
    for (const id of askedIds) {
      assert.equal(approvalCalls.filter(call => call.tag === `dsh-approval:${sessionId}:approval:${id}`).length, 1,
        `approval ${id} must be shown exactly once across all tabs`)
    }
    assert.ok(approvalCalls.every(call => call.closed), 'both native decisions must close their notifications')
    assert.deepEqual(pageStates.map(state => state.leader), [true, false, false],
      'the API shows belong to the leader; both deciders remain non-leaders')
    assert.deepEqual(pageStates.slice(1).map(state => state.calls.filter(call => call.title === 'Approval required').length), [0, 0],
      'non-leader tabs must not own an approval API show')
    writeFileSync(join(directory, 'approval-live.json'), JSON.stringify({
      started, result, askedIds, firstDecided, pageStates,
    }, null, 2))
  })

  await check('question-hide-cross-page', async (page, context, directory) => {
    await prepareFixture(page, 'question-hide')
    await switchLocale(page, 'en')
    const sessionId = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)

    // Both pages retain the same Session before the request starts, so the
    // real timed Remote request reaches both native answerers.
    const follower = await context.newPage()
    const followerResult = (async () => {
      await open(follower)
      await openSession(follower, sessionId)
      return follower
    })()
    await followerResult
    await page.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
    await notify(page, 'question-timed')
    await notify(page, 'question-release')
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.some(call => call.title === 'Reply needed'))
    const notification = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.find(call => call.title === 'Reply needed')!)
    const id = notification.tag.slice('dsh-question:'.length)
    assert.ok(notification.tag.includes(':question:'), 'timed questions use the call-id identity')
    assert.equal(await page.evaluate(tag => tag.startsWith('dsh-question:') && !tag.includes('question-request:'), notification.tag), true)

    // Closing the native panel only hides it: the request stays answerable
    // and no dismiss record is written.
    await page.getByRole('button', { name: /Close the panel|收起问题面板/ }).click()
    await page.waitForTimeout(300)
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.find(call => call.title === 'Reply needed')!.closed), false,
      'hiding an answerable question must keep its notification')
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').length), 1,
      'hiding an answerable question must not add a duplicate reminder')
    assert.equal(await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').length), 0,
      'the non-leader answerer must not duplicate the question notification')
    assert.equal(await page.evaluate(key => localStorage.getItem(key), `notify-web:v4:/:dismiss:${id}`), null)

    // Answer on the other page; the Host terminal retracts the notification
    // and the receipt record is forgotten only after that physical close.
    await follower.getByRole('radio', { name: 'A', exact: true }).click()
    await follower.getByRole('button', { name: /^(Submit|提交)$/ }).click()
    await notify(page, 'answer')
    await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.find(call => call.title === 'Reply needed')?.closed === true)
    await page.waitForFunction(key => localStorage.getItem(key) === null, `notify-web:v4:/:receipt:${id}`)
    assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').length), 1,
      'answering the hidden question must not append another notification')
    assert.equal(await follower.evaluate(() => window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed').length), 0,
      'the answering page must not add a second notification')
    assert.equal(await page.evaluate(key => localStorage.getItem(key), `notify-web:v4:/:dismiss:${id}`), null)
    writeFileSync(join(directory, 'question-hide.json'), JSON.stringify({
      sessionId, id, calls: await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls),
    }, null, 2))
    await follower.close()
  })

  for (const language of ['en', 'zh', 'denied'] as const) {
    await check(`notification-${language}`, async page => {
      let streams = 0
      let asked = false
      let settled = false
      let failure: BrowserFailure | undefined
      let targetSession: string | undefined
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/notify-web/events') streams++
      })
      try {
        await prepareFixture(page, `notification-${language}`)
        targetSession = await page.evaluate(() => window.__DSH_WEB_HELLO__!.sessionId!)
        const fixture = page.getByTestId('web-hello')
        await switchLocale(page, language === 'zh' ? 'zh' : 'en')
        await fixture.getByRole('button', { name: language === 'zh' ? '发送到主机' : 'Send to Host', exact: true }).waitFor({ state: 'visible' })
        if (language !== 'denied') {
          // Completion copy must be observed for a background Session: a
          // completion received inside the main view is confirmed as read.
          await prepareFixture(page, `notification-${language}-background`, true)
          await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)
        }
        await page.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
        await notify(page, 'approval', targetSession)
        asked = true
        if (language === 'denied') {
          await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.requests === 1)
          assert.deepEqual(await page.evaluate(() => window.__L5_NOTIFICATIONS__.interactionsAtRequest), [0], 'permission request must precede user interaction')
          await notify(page, 'complete', targetSession)
          // Observe beyond the Host's default 300ms approval delay.
          await page.waitForTimeout(600)
          assert.equal(streams, 0, 'denied permission must not open the notification stream')
          assert.deepEqual(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls), [])
        } else {
          await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.length === 1)
          await notify(page, 'complete', targetSession)
          await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.length === 2)
          const calls = await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls)
          assert.deepEqual(calls.map(call => [call.title, call.body]), language === 'en' ? [
            ['Approval required', 'shell-test is requesting permission: L5 test'],
            ['Turn completed', 'The reply has finished; you can come back now.'],
          ] : [
            ['需要确认权限', 'shell-test 正在请求授权：L5 test'],
            ['对话已完成', '本轮回复已结束，可以回来查看了。'],
          ])
          assert.ok(streams >= 1)
          await notify(page, 'max-tokens', targetSession)
          await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls.length === 3)
          assert.equal(await page.evaluate(() => window.__L5_NOTIFICATIONS__.calls[2]?.title),
            language === 'en' ? 'Output limit reached' : '本轮已达到输出上限')
          await notify(page, 'withdraw', targetSession)
          settled = true
          await page.waitForFunction(() => window.__L5_NOTIFICATIONS__.calls[0]?.closed === true)
        }
        // Leave persisted host locale predictable for the next fresh context.
        await switchLocale(page, 'en')
      } catch (error) {
        failure = browserFailure('body', error)
        throw failure
      } finally {
        if (asked && !settled && targetSession !== undefined) await notify(page, 'withdraw', targetSession)
          .catch(error => { throw browserFailure('close', error, failure) })
      }
    }, language === 'denied')
  }
})
