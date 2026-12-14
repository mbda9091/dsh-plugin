import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkTestBrowser, loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import type { L6Options, L6Report, TestReport } from '../../../scripts/.build/core/test-contract.js'
import { assertL6Report, assertL6Browser, integrationFixtures, readIntegrationScenarios } from '../../../scripts/.build/core/l6-contract.js'
import { workspaceDsh, declaredDshVersion } from '../../../scripts/.build/core/toolchain.js'
import { resolveTarget } from '../../../scripts/.build/core/targets.js'
import { discoverPlugins } from '../../../scripts/.build/core/plugins.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { runToFilesAsync } from '../../../scripts/.build/core/exec.js'
import { writeText } from '../../../scripts/.build/core/json.js'
import type { BuildTask } from '../../../scripts/.build/core/test-contract.js'
import { runIsolatedTest } from '../common/harness/test-run.js'
import { childEnv, ensurePnpmShim, initProfile, runDsh, serveAndCheck } from '../common/harness/web.js'
import { artifactPrerequisites, installArtifactPackages, checkArtifactInstallations } from '../common/harness/artifact-install.js'
import { assertRow, parseRows } from '../common/l4/profile.js'
import { integrationMembers } from './l6-scenarios.js'

/** One installation, one live application, one browser context for the whole combination. */
export async function runL6(input: L6Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: L6Report) => void, runBuild?: BuildTask): Promise<number> {
  const expectedHost = declaredDshVersion(settings.root)
  if (input.artifacts && input.artifacts.manifest.tools.dsh !== expectedHost) throw new Error('L6 requires a fixed manifest bound to the exact declared DSH host')
  const target = resolveTarget({ surface: 'web' }), members = integrationMembers(input.artifacts, target)
  const timeoutMs = input.timeoutMs ?? settings.config.test.timeoutMs, startedAt = new Date().toISOString()
  let host = 'unavailable'
  let lifecycle!: TestReport, browser: unknown, installedMembers: string[] = [], installedFixtures: string[] = [], installedBundles: string[] = []
  const names = members.map(m => m.name), plugins = discoverPlugins(repoRoot)
  const code = await runIsolatedTest('l6', settings, { keep: input.keep, timeoutMs }, async context => {
    const step = context.step
    host = workspaceDsh(settings.root).version
    await step(input.artifacts ? 'package-contracts' : 'build', async () => {
      if (input.artifacts) return artifactPrerequisites(context, input.artifacts)
      if (!runBuild || await runBuild({ check: false }, settings) !== 0) throw new Error('build failed')
      return 'current source built'
    })
    await step('prerequisites', async () => {
      checkTestBrowser(settings); ensurePnpmShim(context)
      mkdirSync(join(context.runDir, 'workspace'), { recursive: true })
      context.webPatch = join(context.runDir, 'integration.patch.yml')
      writeFileSync(context.webPatch, JSON.stringify([
        { id: 'workspace-controller', config: { documentsDirectory: join(context.runDir, 'workspace/documents') } },
        ...(names.includes('@mbda9091/role-agent') ? [{ id: 'role-agent-contract', config: { integrationProof: true } }] : []),
      ]))
      return JSON.stringify({ target, members: names })
    })
    await step('profile-init', () => initProfile(context, 'profile-init', context.home))
    await step('install-all', async () => {
      let hashes = ''
      if (input.artifacts) hashes = await installArtifactPackages(context, input.artifacts, names)
      else for (const member of members) {
        const plugin = plugins.find(p => p.packageName === member.name)!
        await runDsh(context, `install-${plugin.dirName}`, ['plugin', '--profile', 'web', 'add', plugin.dir], context.home)
      }
      const fixtures = integrationFixtures(names)
      for (const [i, fixture] of fixtures.entries()) await runDsh(context, `fixture-${i}`, ['plugin', '--profile', 'web', 'add', join(repoRoot, fixture.path)], context.home)
      const profile = JSON.parse(readFileSync(join(context.home, 'profiles/web/package.json'), 'utf8'))
      installedBundles = profile.dsh.profile.bundles.filter((name: string) => !name.startsWith('@deepseek-ai/')).sort()
      const expectedFixtures = fixtures.map(f => f.name).sort()
      if (JSON.stringify(installedBundles) !== JSON.stringify([...names, ...expectedFixtures].sort())) throw new Error('unexpected custom bundles in L6 combination')
      installedMembers = installedBundles.filter(name => names.includes(name))
      installedFixtures = installedBundles.filter(name => expectedFixtures.includes(name))
      return hashes || JSON.stringify(installedMembers)
    })
    await step('composition', async () => {
      const result = await runDsh(context, 'dump-combination', ['--profile', 'web', '--dump-config'], context.home)
      const rows = parseRows(result.stdout)
      for (const member of members) assertRow(rows, plugins.find(p => p.packageName === member.name)!.dirName, member.name)
      return 'all combination loader rows enabled'
    })
    await step('integration', () => serveAndCheck(context, 'combination', async (url, stderr) => {
      if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`combination activation failed: ${stderr}`)
      const directory = join(context.runDir, 'artifacts')
      const result = await runToFilesAsync(process.execPath, [join(repoRoot, 'test/src/integration/l6/browser.mjs')], {
        cwd: context.runDir, timeoutMs, signal: context.signal,
        env: { ...childEnv(context, context.home), DSH_E2E_URL: url, DSH_E2E_ARTIFACTS: directory, DSH_L6_MEMBERS: JSON.stringify(members), DSH_E2E_WORKSPACE: join(context.runDir, 'workspace/integration') },
        stdoutPath: join(context.logDir, 'integration.browser.out.log'), stderrPath: join(context.logDir, 'integration.browser.err.log'),
      })
      try { browser = JSON.parse(readFileSync(join(directory, 'results.json'), 'utf8')) }
      catch { browser = { version: 2, kind: 'l6-browser', passed: false, members: names, errors: ['browser evidence missing or malformed'], scenarios: Object.keys(readIntegrationScenarios()).map(id => ({ id, status: 'not-run', checks: [], reason: 'browser stopped without valid evidence' })) } }
      if (result.status !== 0 || result.timedOut) throw new Error(`L6 browser failed: ${result.stdout}\n${result.stderr}`)
      assertL6Browser(browser, members)
      if (!existsSync(join(context.runDir, 'workspace/documents/deepseek-harness/default-workspace'))) throw new Error('default workspace escaped owned directory')
      if (input.artifacts) checkArtifactInstallations(context, input.artifacts, names)
      return result.stdout.trim()
    }))
  }, r => { lifecycle = r })
  if (browser === undefined) browser = { version: 2, kind: 'l6-browser', passed: false, members: names, errors: [], scenarios: Object.keys(readIntegrationScenarios()).map(id => ({ id, status: 'not-run', checks: [], reason: 'integration stage was not reached' })) }
  const report: L6Report = { version: 2, kind: 'l6', ok: code === 0, runDir: lifecycle.runDir, startedAt, finishedAt: new Date().toISOString(), platform: process.platform, node: process.version,
    host, target, members, installedMembers, installedFixtures, installedBundles, lifecycle, browser, cleanup: lifecycle.cleanup,
    ...(input.artifacts ? { manifestSha256: input.artifacts.hash } : {}) }
  try { if (report.ok) assertL6Report(report, members, { host: expectedHost, target, ...(input.artifacts ? { manifestSha256: input.artifacts.hash } : {}), startedAfter: startedAt }) }
  catch (error) { report.ok = false; console.error(error instanceof Error ? error.message : String(error)) }
  const content = `${JSON.stringify(report, null, 2)}\n`
  writeText(join(report.runDir, 'report.json'), content); writeText(join(settings.root, '.tmp/l6/last-report.json'), content); onReport?.(report)
  return report.ok ? 0 : 1
}
