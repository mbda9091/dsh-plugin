import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkTestBrowser, commandEnv, isolatedTestEnv, loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { runToFilesAsync } from '../../../scripts/.build/core/exec.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { writeText } from '../../../scripts/.build/core/json.js'
import { assertL5Report, assertSuiteBrowser } from '../../../scripts/.build/core/l5-contract.js'
import type { L5Options, L5Report, L5SuiteEvidence } from '../../../scripts/.build/core/test-contract.js'
import { childEnv, ensurePnpmShim, initProfile, runDsh, serveAndCheck } from '../common/harness/web.js'
import { runIsolatedTest } from '../common/harness/test-run.js'
import { validateTestRoot } from '../common/harness/isolation-paths.js'
import type { BuildTask } from '../../../scripts/.build/core/test-contract.js'
import { artifactPrerequisites, installArtifactPackages, checkArtifactInstallations } from '../common/harness/artifact-install.js'
import { resolveL5Suites } from './l5-suites.js'

/** Each explicitly requested feature owns its home, server, browser and fixture. */
export async function runL5(input: L5Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: L5Report) => void, runBuild?: BuildTask): Promise<number> {
  const selected = resolveL5Suites(input.suites, input.artifacts)
  const timeoutMs = input.timeoutMs ?? settings.config.test.timeoutMs
  const base = join(settings.root, '.tmp/l5'); validateTestRoot(settings, base); mkdirSync(base, { recursive: true })
  const runDir = mkdtempSync(join(base, 'run-'))
  const report: L5Report = { version: 2, kind: 'l5', ok: false, runDir, platform: process.platform, node: process.version,
    startedAt: new Date().toISOString(), finishedAt: '', cleanup: 'retained failure', requestedSuites: [...input.suites], suites: [],
    ...(input.artifacts ? { manifestSha256: input.artifacts.hash } : {}) }
  let built = false
  try {
    for (const suite of selected) {
      const { definition } = suite
      const evidence: L5SuiteEvidence = { id: suite.id, owner: definition.owner, ownerVersion: suite.ownerVersion,
        ...(suite.ownerSha256 ? { ownerSha256: suite.ownerSha256 } : {}), installed: [], installedBundles: [], report: undefined!, browser: {} }
      let browserOut: string | undefined
      const code = await runIsolatedTest('l5-suite', settings, { keep: input.keep, timeoutMs, parentDir: join(runDir, 'suites', suite.id) }, async context => {
        const { step } = context
        await step(input.artifacts ? 'package-contracts' : 'build', async () => {
          if (input.artifacts) return artifactPrerequisites(context, input.artifacts)
          if (!built) {
            if (!runBuild || await runBuild({ check: false }, settings) !== 0) throw new Error('build failed')
            built = true
          }
          return 'current source built'
        })
        let browserEntry = join(repoRoot, definition.entry)
        if (definition.compileBrowser) await step('compile-browser', async () => {
          const relative = definition.entry.slice('test/.runtime/'.length)
          if (!definition.entry.startsWith(`test/.runtime/plugins/${definition.plugin}/l5/`) || !relative.endsWith('.js') || relative.includes('..')) throw new Error(`invalid compiled browser entry: ${definition.entry}`)
          browserOut = mkdtempSync(join(repoRoot, 'test/.tmp-browser-'))
          browserEntry = join(browserOut, relative)
          const project = join(browserOut, 'tsconfig.json')
          writeFileSync(project, JSON.stringify({
            extends: '../tsconfig.browser.json', include: [], files: [`../src/${relative.replace(/\.js$/, '.ts')}`], compilerOptions: { outDir: browserOut },
          }))
          const result = await runToFilesAsync(process.execPath, [join(repoRoot, 'node_modules/typescript/bin/tsc'), '-p', project], {
            env: isolatedTestEnv(commandEnv(settings), context.runDir), signal: context.signal, timeoutMs,
            stdoutPath: join(context.logDir, 'compile.out.log'), stderrPath: join(context.logDir, 'compile.err.log'),
          })
          if (result.status !== 0 || result.timedOut || !existsSync(browserEntry)) throw new Error(`browser compilation failed: ${result.stdout}\n${result.stderr}`)
          return 'selected browser compiled'
        })
        await step('prerequisites', async () => {
          checkTestBrowser(settings); ensurePnpmShim(context)
          mkdirSync(join(context.runDir, 'workspace'), { recursive: true })
          context.webPatch = join(context.runDir, 'workspace.patch.yml')
          writeFileSync(context.webPatch, JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: join(context.runDir, 'workspace/documents') } }]))
          return 'isolated browser, pnpm and workspace ready'
        })
        await step('profile-init', () => initProfile(context, 'profile-init', context.home))
        const browser = (mode: 'baseline' | 'fixture') => step(mode, () => serveAndCheck(context, mode, async (url, stderr) => {
          if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`unexpected loader warnings: ${stderr}`)
          const directory = join(context.runDir, 'artifacts', mode)
          const result = await runToFilesAsync(process.execPath, [browserEntry], {
            cwd: context.runDir, signal: context.signal, timeoutMs: Math.min(timeoutMs + 30_000, 2_147_483_647),
            env: { ...childEnv(context, context.home), DSH_E2E_URL: url, DSH_E2E_MODE: mode, DSH_E2E_ARTIFACTS: directory,
              DSH_E2E_WORKSPACE: join(context.runDir, 'workspace'), DSH_E2E_TIMEOUT_MS: String(timeoutMs) },
            stdoutPath: join(context.logDir, `${mode}.browser.out.log`), stderrPath: join(context.logDir, `${mode}.browser.err.log`),
          })
          if (result.status !== 0 || result.timedOut) throw new Error(`browser ${suite.id}/${mode} failed: ${result.stdout}\n${result.stderr}`)
          const value: unknown = JSON.parse(readFileSync(join(directory, 'results.json'), 'utf8'))
          assertSuiteBrowser(value, definition, mode); evidence.browser[mode] = value
          if (!existsSync(join(context.runDir, 'workspace/documents/deepseek-harness/default-workspace'))) throw new Error('default workspace was not created inside the owned test directory')
          if (mode === 'fixture' && input.artifacts) checkArtifactInstallations(context, input.artifacts, [definition.owner])
          return result.stdout.trim()
        }))
        await browser('baseline')
        await step('install-owner', async () => {
          const hashes = input.artifacts ? await installArtifactPackages(context, input.artifacts, [definition.owner]) : undefined
          if (!input.artifacts) await runDsh(context, 'install-owner', ['plugin', '--profile', 'web', 'add', join(repoRoot, 'plugins', definition.plugin)], context.home)
          evidence.installed.push(definition.owner)
          for (const [index, fixture] of definition.fixtures.entries()) {
            await runDsh(context, `install-fixture-${index}`, ['plugin', '--profile', 'web', 'add', join(repoRoot, fixture)], context.home)
            evidence.installed.push(fixture)
          }
          const profile = JSON.parse(readFileSync(join(context.home, 'profiles/web/package.json'), 'utf8'))
          evidence.installedBundles = profile.dsh.profile.bundles.filter((name: string) => name.startsWith('@mbda9091/')).sort()
          const expected = [definition.owner, ...definition.fixtureNames].sort()
          if (JSON.stringify(evidence.installedBundles) !== JSON.stringify(expected)) throw new Error('unexpected custom bundles in independent L5 profile')
          return hashes ?? JSON.stringify(evidence.installed)
        })
        await browser('fixture')
      }, result => { evidence.report = result }).finally(() => {
        if (browserOut) rmSync(browserOut, { recursive: true, force: true })
      })
      report.suites.push(evidence)
      // Interrupted or unconfirmed-exit runs cannot safely start another suite.
      if (code !== 0 && (evidence.report.terminal || evidence.report.steps.some(s => !s.ok && ['context', 'build', 'package-contracts', 'compile-browser', 'prerequisites', 'cleanup'].includes(s.name)))) break
    }
    report.finishedAt = new Date().toISOString()
    report.cleanup = report.suites.every(s => s.report.ok) ? (input.keep ? 'retained --keep' : 'removed owned suite data') : 'retained failure'
    report.ok = report.suites.length === selected.length && report.suites.every(s => s.report.ok)
    if (report.ok) assertL5Report(report, input.suites)
  } catch (error) {
    report.ok = false
    console.error(error instanceof Error ? error.message : String(error))
  } finally {
    report.finishedAt = new Date().toISOString()
    const content = `${JSON.stringify(report, null, 2)}\n`
    writeText(join(runDir, 'report.json'), content); writeText(join(base, 'last-report.json'), content)
    onReport?.(report); console.log(`l5: report -> ${join(runDir, 'report.json')}`)
  }
  return report.ok ? 0 : 1
}
