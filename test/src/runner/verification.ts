import { randomBytes } from 'node:crypto'
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { prepareArtifacts } from '../../../scripts/.build/commands/pack.js'
import { artifactLock, type ArtifactSet } from '../../../scripts/.build/core/artifacts.js'
import { checkTestBrowser, commandEnv, configuredDsh, configuredPnpm, type CommandContext } from '../../../scripts/.build/core/command-context.js'
import { hasUnstoppedOwnedProcesses, noteUnconfirmedWorkerExit, runToFilesAsync } from '../../../scripts/.build/core/exec.js'
import { safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { requirePlugin } from '../../../scripts/.build/core/plugins.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import { commonGroup } from '../../../scripts/.build/core/scope.js'
import type { WebHarness } from '../../../scripts/.build/core/test-contract.js'
import { startWork, finishWork, withTestSession } from '../../../scripts/.build/core/test-storage.js'
import { workspaceDsh } from '../../../scripts/.build/core/toolchain.js'
import { assertChecks, browserSuites, integrationChecks, plannedChecks, publicRealGroups, type Check, type Scope, type Report } from '../../../scripts/.build/core/verification.js'
import { registerVerification, writeReport } from '../../../scripts/.build/core/verification-store.js'
import { artifactPrerequisites, checkArtifactInstallations, installArtifacts } from '../common/harness/artifact-install.js'
import { UnconfirmedTestExit } from '../common/harness/failure.js'
import { childEnv, initProfile, runDsh, serveAndCheck } from '../common/harness/web.js'
import { prepareHost, readyHost, checkLoad, checkHost } from './host.js'
import { runNodeTests } from './node-tests.js'
import { browserSource, runUnits } from './units.js'

function diagnostic(error: unknown) { return redactLaunchTokens(String(error)).slice(0, 1500) }

/** Only the parent owns status transitions. Unreached checks keep their initial status. */
async function step<T>(checks: Check[], owner: string, id: string, fn: () => Promise<T>) {
  const item = checks.find(c => c.owner === owner && c.id === id)
  if (!item || item.status !== 'not-run') throw new Error(`unexpected step ${owner}/${id}`)
  console.log(`verify: ${owner}/${id}`)
  try {
    const result = await fn()
    item.status = 'passed'
    return result
  } catch (error) {
    item.status = 'failed'; item.error = diagnostic(error)
    throw error
  }
}

async function install(context: WebHarness, set: ArtifactSet, scope: Scope) {
  const host = prepareHost(scope), fixtures = new Map<string, string>()
  const names = scope.real.map(id => `@mbda9091/${id}`)
  const suites = scope.real.flatMap(browserSuites)
  if (suites.length) checkTestBrowser(context.settings)
  for (const relative of [...host.fixtures, ...suites.flatMap(s => s.fixtures)]) {
    const path = join(set.root, relative)
    const { name } = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
    if (typeof name !== 'string' || names.includes(name) || (fixtures.has(name) && fixtures.get(name) !== path)) throw new Error(`conflicting fixture ${name}`)
    fixtures.set(name, path)
  }
  artifactPrerequisites(context, set)
  mkdirSync(join(context.runDir, 'workspace'))
  context.webPatch = join(context.runDir, 'web.patch.yml')
  writeFileSync(context.webPatch, JSON.stringify([
    { id: 'workspace-controller', config: { documentsDirectory: join(context.runDir, 'workspace/documents') } }, ...host.patch,
  ]), { flag: 'wx' })
  await initProfile(context, 'profile-init', context.home)
  await installArtifacts(context, set)
  for (const [i, path] of [...fixtures.values()].entries()) await runDsh(context, `fixture-${i}`, ['plugin', '--profile', 'web', 'add', path], context.home)
  const profile = JSON.parse(readFileSync(join(context.home, 'profiles/web/package.json'), 'utf8'))
  const actual = profile.dsh.profile.bundles.filter((name: string) => !name.startsWith('@deepseek-ai/')).sort()
  if (JSON.stringify(actual) !== JSON.stringify([...names, ...fixtures.keys()].sort())) throw new Error('unexpected installed bundles')
}

async function real(context: WebHarness, set: ArtifactSet, report: Report, emitted: (file: string) => string) {
  const { scope, checks } = report, { runDir, logDir, signal, options: { timeoutMs } } = context
  await step(checks, 'repo', 'real-install', () => install(context, set, scope))
  await serveAndCheck(context, 'verification', async (url, stderr) => {
    const host = await step(checks, 'repo', 'real-start', () => readyHost(context, url, stderr))
    for (const id of scope.real) await step(checks, id, 'load', () => checkLoad(host, set, id))
    for (const id of scope.real) await step(checks, id, 'host', () => checkHost(host, set, id))
    async function browser(owner: string, entry: string, ids: readonly string[]) {
      const label = ids[0]!, directory = join(runDir, 'artifacts', label)
      const workspace = join(runDir, 'workspace', label)
      mkdirSync(workspace)
      const expected = checks.filter(c => c.owner === owner && ids.includes(c.id))
      console.log(`verify: ${owner}/${label} (${expected.length} checks)`)
      try {
        const result = await runToFilesAsync(process.execPath, [entry], {
          cwd: runDir, signal, timeoutMs: Math.min(timeoutMs + 30000, 2147483647),
          stdoutPath: join(logDir, `${label}.out.log`), stderrPath: join(logDir, `${label}.err.log`),
          env: { ...childEnv(context, context.home), DSH_E2E_URL: url, DSH_E2E_ARTIFACTS: directory,
            DSH_E2E_WORKSPACE: workspace, DSH_E2E_TIMEOUT_MS: String(timeoutMs),
            DSH_L6_MEMBERS: JSON.stringify(set.manifest.packages.map(({ name, client }) => ({ name, client }))) },
        })
        const path = join(directory, 'results.json')
        safeConfigPath(runDir, path)
        const actual: Check[] = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
        if (result.status !== 0 || result.timedOut) {
          if (Array.isArray(actual) && actual.length < expected.length) {
            assertChecks(expected.slice(0, actual.length), actual)
            for (const item of expected.slice(0, actual.length)) item.status = 'passed'
          }
          throw new Error(`browser ${owner} failed: ${result.stderr}`)
        }
        assertChecks(expected, actual)
        for (const item of expected) item.status = 'passed'
      } catch (error) {
        const failed = expected.find(item => item.status === 'not-run')!
        failed.status = 'failed'; failed.error = diagnostic(error)
        throw error
      }
    }
    // Exercise the empty session before any other browser has created a session.
    const suites = scope.real.flatMap(browserSuites).sort((a, b) => Number(b.plugin === 'compaction-count') - Number(a.plugin === 'compaction-count'))
    for (const suite of suites) {
      const entry = suite.compileBrowser ? emitted(browserSource(suite.entry)) : join(set.root, suite.entry)
      await browser(suite.plugin, entry, suite.fixture)
    }
    if (scope.all) await browser('repo', join(set.root, 'test/src/integration/l6/browser.mjs'), integrationChecks)
    return 'verified'
  })
  await step(checks, 'repo', 'verify-artifacts', async () => checkArtifactInstallations(context, set))
}

export async function runVerification(scope: Scope, settings: CommandContext): Promise<number> {
  const { root } = settings
  return withTestSession(root, async () => {
    // Headless Chromium's full browser uses a Unix socket under TMPDIR.
    // Keep this segment short; startWork reserves it exclusively.
    const run = randomBytes(10).toString('hex'), checks = plannedChecks(scope)
    if (process.platform !== 'linux' && process.platform !== 'darwin') throw new Error('verification requires Linux or macOS')
    const report: Report = { version: 3, startedAt: new Date().toISOString(), finishedAt: '', node: process.version,
      platform: process.platform === 'linux' ? 'linux' : 'mac', scope, checks, status: 'failed' }
    if (!checks.length) {
      report.status = 'not-applicable'; report.finishedAt = report.startedAt
      console.log(`not-applicable (no affected checks): ${writeReport(root, run, report)}`); return 0
    }
    const workDir = startWork(root, run), context = { ...settings, workDir }
    console.log(`verification ${run}: ${workDir}`)
    const controller = new AbortController(), { signal } = controller
    const interrupt = () => controller.abort(new Error('verification interrupted'))
    process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
    let release: (() => void) | undefined
    try {
      try {
        const emitted = await runUnits(scope, checks, context)
        signal.throwIfAborted()
        if (scope.real.length) {
          const set = await step(checks, 'repo', 'real-pack', async () => {
            report.dsh = workspaceDsh(root).version
            const plugins = scope.all ? undefined : scope.real.map(id => requirePlugin(root, id))
            const batch = await prepareArtifacts({ skipBuild: false, plugins }, context)
            if (typeof batch === 'number') throw new Error(`pack failed: ${batch}`)
            return batch
          })
          release = artifactLock(root)
          report.artifact = await step(checks, 'repo', 'real-register', async () => registerVerification(set, scope, report.platform, report.dsh!, run))
          const home = join(workDir, 'home'), logDir = join(workDir, 'logs')
          mkdirSync(home); mkdirSync(logDir)
          await real({ settings: context, home, logDir, runDir: workDir, signal, runner: configuredDsh(context, true), options: context.config.test }, set, report, emitted)
        }
        for (const group of publicRealGroups(scope)) await step(checks, 'repo', `environment-${group}`, async () => {
          signal.throwIfAborted()
          const files = globSync('test/src/common/environment/real/**/*.test.ts', { cwd: root }).filter(f => commonGroup(f) === group)
          const input = join(workDir, `${group}-input.json`)
          writeFileSync(input, JSON.stringify(report), { flag: 'wx' })
          const tap = join(workDir, `${group}-real.tap`)
          if (runNodeTests(files.map(emitted), { ...commandEnv(context), DSH_TEST_WORK: workDir, DSH_ENV_TEST_RUN: workDir,
            DSH_ENV_TEST_PNPM: configuredPnpm(context), DSH_VERIFICATION_INPUT: input,
            ...(scope.all ? { DSH_ENV_TEST_BROWSER: context.config.test.browser, DSH_ENV_TEST_BROWSER_PATH: context.config.test.browserPath ?? undefined } : {}) }, tap)) throw new Error(`environment ${group} failed`)
          const output = readFileSync(tap, 'utf8')
          if (!/^# pass [1-9]\d*$/m.test(output) || /^# (skipped|todo|cancelled) [1-9]/m.test(output)) throw new Error(`incomplete environment group: ${group}`)
        })
        signal.throwIfAborted()
        assertChecks(plannedChecks(scope).slice(0, -1), checks.slice(0, -1))
        report.status = 'passed'
      } catch (error) {
        if (error instanceof UnconfirmedTestExit) noteUnconfirmedWorkerExit()
        const next = checks.find(c => c.status === 'not-run' && c.id !== 'cleanup')
        if (next && !checks.some(c => c.status === 'failed')) { next.status = 'failed'; next.error = diagnostic(error) }
        console.error(diagnostic(error))
      }
      try {
        await step(checks, 'repo', 'cleanup', async () => finishWork(root, run, signal.aborted || hasUnstoppedOwnedProcesses() ? 'interrupted' : report.status === 'passed' ? 'passed' : 'failed'))
      } catch (error) {
        if (report.status === 'passed') {
          try { finishWork(root, run, 'failed') } catch { /* unconfirmed ownership: do not collect */ }
        }
        report.status = 'failed'; console.error(diagnostic(error))
      }
      if (existsSync(workDir)) report.diagnostics = relative(join(root, report.artifact ? 'dist/verification' : '.tmp/tests', run), workDir)
      report.finishedAt = new Date().toISOString()
      console.log(`${report.status}: ${writeReport(root, run, report)}`)
      return report.status === 'passed' ? 0 : 1
    } finally {
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
      release?.()
    }
  })
}
