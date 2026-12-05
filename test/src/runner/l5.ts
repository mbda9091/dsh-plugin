import type { L5Options } from '../../../scripts/.build/core/test-contract.js'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkTestBrowser, commandEnv, loadCommandContext } from '../../../scripts/.build/core/command-context.js'
import type { CommandContext } from '../../../scripts/.build/core/command-context.js'
import { assertBrowserResults } from '../plugins/notify-web/l5/results.js'
import { runToFilesAsync } from '../../../scripts/.build/core/exec.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { childEnv, ensurePnpmShim, initProfile, runDsh, serveAndCheck } from '../common/harness/web.js'
import { runIsolatedTest } from '../common/harness/test-run.js'
import type { TestReport } from '../../../scripts/.build/core/test-contract.js'
import { runBuild } from '../../../scripts/.build/commands/build.js'
import { artifactPrerequisites, installArtifacts, checkArtifactInstallations } from '../common/harness/artifact-install.js'
import { discoverPlugins } from '../../../scripts/.build/core/plugins.js'
import { isTargetCompatible, resolveTarget } from '../../../scripts/.build/core/targets.js'
import { assertCodexBrowserReport } from '../plugins/codex-login/l5/results.js'


/** Own both server and browser; never use an ambient GUI URL/profile. */
export async function runL5(input: L5Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: TestReport) => void): Promise<number> {
  const options = { ...input, timeoutMs: input.timeoutMs ?? settings.config.test.timeoutMs }
  const codexPlugin = discoverPlugins(repoRoot).find(plugin => plugin.dirName === 'codex-login')
  const checkCodex = codexPlugin !== undefined && isTargetCompatible(codexPlugin, resolveTarget({ surface: 'web' }))
    && (!options.artifacts || options.artifacts.packages.has(codexPlugin.packageName))
  return runIsolatedTest('l5', settings, options, async context => {
    const { runDir, step } = context
    await step(options.artifacts ? 'package-contracts' : 'build', async () => {
      if (options.artifacts) {
        if (!options.artifacts.packages.has('@mbda9091/notify-web')) throw new Error('artifact L5 currently requires notify-web; no generic UI pass is inferred')
        return artifactPrerequisites(context, options.artifacts)
      }
      const code = await runBuild({ check: false }, settings)
      if (code !== 0) throw new Error(`build exited with ${code}`)
      return 'built current source'
    })
    await step('compile-browser', async () => {
      const result = await runToFilesAsync(process.execPath, [join(repoRoot, 'node_modules/typescript/bin/tsc'), '-p', join(repoRoot, 'test/tsconfig.browser.json')], {
        env: commandEnv(settings), signal: context.signal, timeoutMs: options.timeoutMs,
        stdoutPath: join(context.logDir, 'compile.out.log'), stderrPath: join(context.logDir, 'compile.err.log'),
      })
      if (result.status !== 0 || result.timedOut) throw new Error(`browser compilation failed: ${result.stdout}\n${result.stderr}`)
      return 'browser tests compiled'
    })
    await step('prerequisites', async () => {
      checkTestBrowser(settings); ensurePnpmShim(context)
      mkdirSync(join(runDir, 'workspace'), { recursive: true })
      context.webPatch = join(runDir, 'workspace.patch.yml')
      writeFileSync(context.webPatch, JSON.stringify([{
        id: 'workspace-controller',
        config: { documentsDirectory: join(runDir, 'workspace/documents') },
      }]))

      return 'browser and pinned pnpm ready'
    })
    await step('profile-init', () => initProfile(context, 'profile-init', context.home))
    const codexBrowser = async (url: string, mode: 'baseline' | 'fixture'): Promise<string> => {
      if (!checkCodex) return ''
      const directory = join(runDir, 'artifacts', `codex-${mode}`)
      const result = await runToFilesAsync(process.execPath, [join(repoRoot, 'test/src/plugins/codex-login/l5/web-l5.mjs')], {
        cwd: runDir, signal: context.signal, timeoutMs: options.timeoutMs,
        env: { ...childEnv(context, context.home), DSH_E2E_URL: url, DSH_E2E_MODE: mode, DSH_E2E_ARTIFACTS: directory },
        stdoutPath: join(context.logDir, `codex-${mode}.out.log`), stderrPath: join(context.logDir, `codex-${mode}.err.log`),
      })
      if (result.status !== 0 || result.timedOut) throw new Error(`Codex browser check failed: ${result.stdout}\n${result.stderr}`)
      assertCodexBrowserReport(JSON.parse(readFileSync(join(directory, 'results.json'), 'utf8')), mode)
      return result.stdout.trim()
    }
    const browser = (mode: 'baseline' | 'fixture') => step(mode, () => serveAndCheck(context, mode, async (url, stderr) => {
      if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`unexpected loader warnings: ${stderr}`)
      const result = await runToFilesAsync(process.execPath, [join(repoRoot, 'test/.runtime/plugins/notify-web/l5/web-l5.js')], {
        cwd: runDir, signal: context.signal,
        env: { ...childEnv(context, context.home), DSH_E2E_URL: url, DSH_E2E_MODE: mode,
          DSH_E2E_ARTIFACTS: join(runDir, 'artifacts', mode), DSH_E2E_WORKSPACE: join(runDir, 'workspace'),
          DSH_E2E_TIMEOUT_MS: String(options.timeoutMs) },
        timeoutMs: Math.min(options.timeoutMs + 30_000, 2_147_483_647),
        stdoutPath: join(context.logDir, `${mode}.browser.out.log`), stderrPath: join(context.logDir, `${mode}.browser.err.log`),
      })
      if (result.status !== 0 || result.timedOut) throw new Error(`browser checks failed (${result.status}, timedOut=${result.timedOut}):\n${result.stdout}\n${result.stderr}`)
      assertBrowserResults(join(runDir, 'artifacts', mode), mode)
      const codexEvidence = await codexBrowser(url, mode)
      if (!existsSync(join(runDir, 'workspace/documents/deepseek-harness/default-workspace'))) {
        throw new Error('default workspace was not created inside the owned test directory')
      }
      if (mode === 'fixture' && options.artifacts) checkArtifactInstallations(context, options.artifacts)
      return [result.stdout.trim(), codexEvidence].filter(Boolean).join('\n')
    }))
    await browser('baseline')
    await step(options.artifacts ? 'install-artifacts' : 'install-fixture', async () => {
      const evidence = options.artifacts ? await installArtifacts(context, options.artifacts) : ''
      const fixtures: readonly (readonly [string, string])[] = options.artifacts ? [['web-hello', 'test/fixtures/common/web-hello']] : [
        ['web-hello', 'test/fixtures/common/web-hello'], ['notify-web', 'plugins/notify-web'],
        ...(checkCodex ? [['codex-login', 'plugins/codex-login'] as const] : []),
      ]
      for (const [name, target] of fixtures) {
        await runDsh(context, `install-${name}`, ['plugin', '--profile', 'web', 'add', join(repoRoot, target)], context.home)
      }
      return evidence || 'fixtures installed'
    })
    await browser('fixture')
  }, onReport)
}
