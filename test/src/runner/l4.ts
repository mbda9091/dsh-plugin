import { join } from 'node:path'
import { loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import type { L4Options, TestReport } from '../../../scripts/.build/core/test-contract.js'
import { initProfile, serveAndCheck } from '../common/harness/web.js'
import { runIsolatedTest } from '../common/harness/test-run.js'
import { artifactPrerequisites, installArtifacts, checkArtifactInstallations, webArtifacts } from '../common/harness/artifact-install.js'
import { checkHostCapabilities, checkRoleAgentCapability } from '../common/l4/host-capability.js'
import { selectL4Plugins } from '../common/l4/plugins.js'
import { fetchHtml, fetchAuthorizedPage } from '../common/l4/http.js'
import { assertRow, parseRows, dumpConfig, checkPrerequisites, installLinks, installMismatch, installTarball } from '../common/l4/profile.js'
import type { L4Context } from '../common/l4/profile.js'

// The compiler receives only applicable probe roots. A literal import would pull
// every plugin into even a single-package verification's TypeScript program.
async function checkCodexLogin(pageUrl: string, cookie: string): Promise<void> {
  const probe = await import(new URL('../plugins/codex-login/l4/routes.js', import.meta.url).href)
  return probe.checkCodexLogin(pageUrl, cookie)
}
async function checkSse(pageUrl: string, cookie: string): Promise<string> {
  const probe = await import(new URL('../plugins/notify-web/l4/sse.js', import.meta.url).href)
  return probe.checkSse(pageUrl, cookie)
}

/**
 * L4: install into a disposable profile, then assert the loader's observable
 * state — no browser.
 *
 * The phases follow docs/testing-plan.md §4:
 *   1. a fresh workspace-local `DSH_HOME` assembles the shipped web profile;
 *   2. `link:` install puts a Web fixture and a real dual-target plugin in;
 *   3. `dsh web` serves HTTP 200 and its boot HTML contains the client module;
 *   4. a plugin whose declared target cannot match is reported as *failed*
 *      (`dsh: warning: N entry did not activate`), not silently ignored;
 *   5. the same plugin installed from a packed tarball is a real copy and still
 *      loads (`files`/`exports` are correct for the stable install mode).
 *
 * Everything the child prints goes to files (DSH's sandbox denies pipes), and
 * the server is a direct child so it can be stopped deterministically.
 */

export async function runL4(input: L4Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: TestReport) => void): Promise<number> {
  const options = { ...input, timeoutMs: input.timeoutMs ?? settings.config.test.timeoutMs }
  return runIsolatedTest('l4', settings, options, async run => {
    const context: L4Context = { ...run, artifactDir: join(run.runDir, 'artifacts'), options }
    const step = run.step
    if (options.artifacts) {
      const artifacts = options.artifacts
      if (options.skipTarball) throw new Error('artifact mode cannot skip tarball checks')
      await step('package-contracts', async () => artifactPrerequisites(context, artifacts))
      await step('profile-init', () => initProfile(context, 'profile-init', context.home))
      await step('install-artifacts', async () => {
        const evidence = await installArtifacts(context, artifacts)
        const rows = parseRows(await dumpConfig(context, 'dump-artifacts', context.home))
        for (const item of webArtifacts(artifacts)) assertRow(rows, item.name.split('/').at(-1)!, item.name)
        return evidence
      })
      await step('host-capabilities', () => (options.hostCapabilityCheck ?? checkHostCapabilities)(context, artifacts))
      await step('web-artifacts', () => serveAndCheck(context, 'artifacts', async (url, stderr) => {
        const page = await fetchAuthorizedPage(url)
        if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`artifact activation failed: ${stderr}`)
        for (const item of webArtifacts(artifacts).filter(p => p.client)) if (!page.html.includes(item.name)) throw new Error(`missing client: ${item.name}`)
        const installed = webArtifacts(artifacts)
        if (installed.some(p => p.name === '@mbda9091/notify-web')) await checkSse(page.pageUrl, page.cookie)
        if (installed.some(p => p.name === '@mbda9091/codex-login')) await checkCodexLogin(page.pageUrl, page.cookie)
        checkArtifactInstallations(context, artifacts)
        return `HTTP, client modules and applicable SSE passed; manifest ${artifacts.hash}`
      }))
      return
    }
    await step('prerequisites', () => checkPrerequisites(context))
    await step('profile-init', () => initProfile(context, 'profile-init', context.home))
    await step('install-link', () => installLinks(context))
    if (selectL4Plugins().links.some(p => p.dirName === 'role-agent')) await step('role-agent-capability', async () => JSON.stringify(await checkRoleAgentCapability(context)))
    await step('web-link', () =>
      serveAndCheck(context, 'link', async (url, stderr) => {
        const page = await fetchAuthorizedPage(url)
        for (const module of ['@mbda9091/web-hello', '@mbda9091/notify-web']) {
          if (!page.html.includes(module)) throw new Error(`boot HTML is missing the ${module} client module`)
        }
        if (stderr.includes('did not activate')) throw new Error(`compatible plugins failed to activate:\n${stderr}`)
        if (/@mbda9091\//.test(stderr)) throw new Error(`unexpected @mbda9091 warning in server stderr:\n${stderr}`)
        const sse = await checkSse(page.pageUrl, page.cookie)
        if (selectL4Plugins().links.some(p => p.dirName === 'codex-login')) {
          if (!page.html.includes('@mbda9091/codex-login')) throw new Error('Codex client module is missing')
          await checkCodexLogin(page.pageUrl, page.cookie)
        }
        return `HTTP 200, boot HTML contains both client modules, no activation warnings, ${sse}`
      }),
    )
    await step('install-mismatch', () => installMismatch(context))
    await step('web-mismatch', () =>
      serveAndCheck(context, 'mismatch', async (url, stderr) => {
        if (!/entry did not activate/.test(stderr)) {
          throw new Error(`a target-mismatched plugin was not reported as failed; stderr:\n${stderr || '(empty)'}`)
        }
        if (!/target-mismatch/.test(stderr)) throw new Error(`failure does not name the plugin; stderr:\n${stderr}`)
        if (!/target mismatch/.test(stderr)) throw new Error(`failure does not explain the target mismatch; stderr:\n${stderr}`)
        const html = await fetchHtml(url)
        if (html === '') throw new Error('server did not serve the page')
        return 'failed row is reported by the loader and the server stays up'
      }),
    )
    if (!options.skipTarball) {
      await step('install-tarball', () => installTarball(context))
      await step('web-tarball', () =>
        serveAndCheck(
          context,
          'tarball',
          async (url, stderr) => {
            const html = await fetchHtml(url)
            if (html === '') throw new Error('server did not serve the page')
            if (stderr.includes('did not activate')) throw new Error(`tarball-installed plugin failed to activate:\n${stderr}`)
            return 'HTTP 200, tarball-installed plugin activates'
          },
          context.tarballHome,
        ),
      )
    }
  }, onReport)
}
