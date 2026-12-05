import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox } from 'playwright-core'
import { checkComposerQuota } from './quota.mjs'
import { openPage, openModels, setLanguage, enableCodexRoute } from './helpers.mjs'

const url = process.env.DSH_E2E_URL, directory = process.env.DSH_E2E_ARTIFACTS, mode = process.env.DSH_E2E_MODE
assert.ok(url && directory && ['baseline', 'fixture'].includes(mode))
mkdirSync(directory, { recursive: true })
const browser = await (process.env.DSH_E2E_BROWSER === 'firefox' ? firefox : chromium).launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined })
const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1100 }, colorScheme: 'light' })
const page = await context.newPage(), checks = [], errors = []
page.setDefaultTimeout(15_000)
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => { if (m.type() === 'error' && !m.location().url.includes('/open-in-app/icon/')) errors.push(m.text()) })
try {
  await openPage(page, url)
  if (mode === 'baseline') {
    assert.equal(await page.getByTestId('codex-quota').count(), 0)
    assert.equal(await page.evaluate(() => window.__DSH_WEB_UI_SUPPORT__), undefined)
    checks.push('independent-baseline-no-quota')
  } else {
    await enableCodexRoute(page)
    await checkComposerQuota(page, directory, value => setLanguage(page, value), () => openModels(page), checks)
  }
  assert.deepEqual(errors, [])
  writeFileSync(join(directory, 'results.json'), JSON.stringify({ passed: true, mode, checks }, null, 2))
  console.log(`PASS codex-quota ${mode}: ${checks.join(', ')}`)
} catch (error) {
  await page.screenshot({ path: join(directory, 'failure.png') }).catch(() => {})
  writeFileSync(join(directory, 'aria.txt'), await page.locator('body').ariaSnapshot().catch(() => 'page unavailable'))
  writeFileSync(join(directory, 'results.json'), JSON.stringify({ passed: false, mode, checks, errors }, null, 2))
  throw error
} finally { await context.close(); await browser.close() }
