import { runPage, url, directory } from '../../../../tool/.build/test/harness/browser-results.js'
import { setupFailure } from '../../../../tool/.build/test/harness/browser-failure.js'
import { checkComposerQuota } from './quota.mjs'
import { openPage, openModels, setLanguage, expectCodexRoute } from './helpers.mjs'

await runPage('codex-login', async (page, checks) => {
  await openPage(page, url).catch(setupFailure)
  await expectCodexRoute(page).catch(setupFailure)
  await checkComposerQuota(page, directory, value => setLanguage(page, value), () => openModels(page), checks)
})
