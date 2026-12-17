import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, type Browser, type Page } from 'playwright-core'
import { markBrowser } from './browser-timing.js'

export const url = process.env.DSH_E2E_URL!, directory = process.env.DSH_E2E_ARTIFACTS!, workspace = process.env.DSH_E2E_WORKSPACE!
const timeout = Number(process.env.DSH_E2E_TIMEOUT_MS)
assert.ok(url && directory && workspace && Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 2_147_483_647, 'invalid browser verification environment')

/** Emit only observed checks. An aborted child never fills in the missing ones. */
export async function runBrowser(owner: string, body: (browser: Browser, checks: string[]) => Promise<void>) {
  mkdirSync(directory, { recursive: true })
  const checks: string[] = []
  const engine = process.env.DSH_E2E_BROWSER === 'firefox' ? firefox : chromium
  const start = Date.now()
  markBrowser('launch')
  // Browser subprocess cwd is this run's work. Avoid the Unix socket path limit on long checkouts.
  const browser = await engine.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined,
    env: { ...process.env, TMPDIR: '.' }, timeout: Math.min(30_000, timeout) })
  markBrowser('body')
  let timer: NodeJS.Timeout | undefined
  let failure: { error: unknown } | undefined
  try {
    await Promise.race([body(browser, checks), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        markBrowser('deadline')
        reject(new Error(`${owner}: browser exceeded ${timeout}ms`))
      }, timeout - (Date.now() - start))
    })])
  } catch (error) {
    failure = { error }
    markBrowser('error')
  } finally {
    clearTimeout(timer)
  }
  // The losing body may still settle during close. Snapshot before any await.
  const results = checks.map(id => ({ owner, id, status: 'passed' }))
  markBrowser('shutdown')
  try { await browser.close() } catch (error) { markBrowser('error'); failure ??= { error } }
  try { writeFileSync(join(directory, 'results.json'), JSON.stringify(results), { flag: 'wx' }) }
  catch (error) { markBrowser('error'); failure ??= { error } }
  markBrowser('end')
  if (failure) throw failure.error
}

export async function runPage(owner: string, body: (page: Page, checks: string[]) => Promise<void>) {
  await runBrowser(owner, async (browser, checks) => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1100 }, colorScheme: 'light' })
    const page = await context.newPage(), errors: string[] = []
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => {
      if (m.type() !== 'error') return
      const icon = process.platform === 'linux' ? 'vscode' : process.platform === 'win32' ? 'explorer' : undefined
      if (icon && m.location().url === new URL(`/open-in-app/icon/${icon}`, url).href && m.text() === 'Failed to load resource: the server responded with a status of 404 (Not Found)') return
      errors.push(`${m.location().url}: ${m.text()}`)
    })
    try {
      await body(page, checks)
      assert.deepEqual(errors, [])
    } catch (error) {
      await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
      writeFileSync(join(directory, 'aria.txt'), await page.locator('body').ariaSnapshot().catch(() => 'page unavailable'))
      throw error
    } finally { await context.close() }
  })
}
