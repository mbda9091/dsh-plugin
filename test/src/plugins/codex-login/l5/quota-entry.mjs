import { runPage, url, directory } from '../../../common/harness/browser-results.ts'
import { checkComposerQuota } from './quota.mjs'
import { openPage, openModels, setLanguage, expectCodexRoute } from './helpers.mjs'

await runPage('codex-login', async (page, checks) => {
  await openPage(page, url)
  await expectCodexRoute(page)
  await checkComposerQuota(page, directory, value => setLanguage(page, value), () => openModels(page), checks)
})
