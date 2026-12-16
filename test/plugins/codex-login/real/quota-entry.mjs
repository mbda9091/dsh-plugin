import { runPage, url, directory } from '../../../../scripts/.build/test/harness/browser-results.js'
import { checkComposerQuota } from './quota.mjs'
import { openPage, openModels, setLanguage, expectCodexRoute } from './helpers.mjs'

await runPage('codex-login', async (page, checks) => {
  await openPage(page, url)
  await expectCodexRoute(page)
  await checkComposerQuota(page, directory, value => setLanguage(page, value), () => openModels(page), checks)
})
