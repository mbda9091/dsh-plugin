import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { prepareArtifacts } from '../pack/pack.js'
import { artifactLock, type ArtifactSet } from '../pack/artifacts.js'
import { checkTestBrowser, commandEnv, configuredDsh, configuredPnpm, type CommandContext } from '../command-context.js'
import { hasUnstoppedOwnedProcesses, noteUnconfirmedWorkerExit, runToFilesAsync } from '../shared/exec.js'
import { safeConfigPath } from '../shared/fs-safety.js'
import { requirePlugin } from '../repo/plugins.js'
import { diagnostic, DiagnosticError, evidence, safeText, withEvidence } from './diagnostic.js'
import { readBrowserFailure } from './harness/browser-failure.js'
import type { WebHarness } from './test-contract.js'
import { startWork, finishWork, withTestSession } from './test-storage.js'
import { workspaceDsh } from '../repo/toolchain.js'
import { assertChecks, browserPlan, integrationChecks, plannedChecks, publicRealGroups, type Check, type Scope, type Report } from './verification.js'
import { registerVerification, writeReport } from './verification-store.js'
import { artifactPrerequisites, checkArtifactInstallations, installArtifacts } from './harness/artifact-install.js'
import { UnconfirmedTestExit } from './harness/failure.js'
import { fixedBundleHarness } from './harness/fixed-bundles.js'
import { childEnv, initProfile, runDsh, serveAndCheck } from './harness/web.js'
import { prepareHost, readyHost, checkLoad, checkHost } from './host.js'
import { runNodeTests } from './node-tests.js'
import { browserSummary } from './harness/browser-timing.js'
import { publicRealFiles, runUnits } from './units.js'

export class BrowserFailure extends DiagnosticError {
  constructor(message: string, readonly checkId?: string, readonly teardown?: string) { super(message) }
}

/** No planned item owns a failure between steps. Never guess from the first missing result. */
export function recordFailure(report: Report, error: unknown) {
  report.status = 'failed'
  const stop = error instanceof UnconfirmedTestExit && 'cause' in error ? error : undefined
  const primary = stop ? stop.cause : error
  const teardown: string[] = []
  if (primary instanceof BrowserFailure && primary.teardown) teardown.push(`browser · ${primary.teardown}`)
  if (stop) teardown.push(diagnostic(stop))
  if (!report.checks.some(c => c.status === 'failed')) {
    report.runErrors = [`primary · ${diagnostic(primary)}`.slice(0, 1500)]
  }
  if (teardown.length) (report.runErrors ??= []).push(`teardown · ${teardown.join('; ')}`.slice(0, 1500))
}

/** The worker may flush its results while runToFilesAsync is stopping its process tree. */
export async function runBrowserChecks(expected: Check[], runDir: string, directory: string, execute: () => Promise<void>) {
  let failure: { error: unknown } | undefined
  try { await execute() } catch (error) { failure = { error } }
  const path = join(directory, 'results.json')
  const available = evidence(runDir, path)
  try {
    const actual: Check[] = available ? JSON.parse(readFileSync(path, 'utf8')) : []
    // Only failed workers may provide a partial set. Validate before mutating the report.
    const completed = failure && Array.isArray(actual) ? expected.slice(0, actual.length) : expected
    assertChecks(completed, actual)
    if (failure && actual.some((c, i) => c.id !== completed[i]!.id)) throw new Error('out-of-order browser progress')
    for (const item of completed) item.status = 'passed'
    const error = failure?.error
    const next = expected[completed.length]
    if (error instanceof BrowserFailure && error.checkId) {
      if (available && next && error.checkId === next.id) {
        next.status = 'failed'
        next.error = diagnostic(error)
      } else error.message += available ? ' (conflicting progress)' : ' (no verified progress)'
    }
  } catch (error) {
    if (failure) {
      if (failure.error instanceof BrowserFailure) failure.error.message += ' (invalid progress)'
    } else {
      const reason = error instanceof SyntaxError ? 'invalid JSON' : 'incomplete verification or invalid checks'
      throw new DiagnosticError(withEvidence(`browser/results · group ${expected[0]?.owner}/${expected[0]?.id} · ${reason}`, runDir, [path]))
    }
  }
  if (failure) throw failure.error
}

/** Only the parent owns status transitions. Unreached checks keep their initial status. */
async function step<T>(checks: Check[], owner: string, id: string, fn: () => Promise<T>) {
  const item = checks.find(c => c.owner === owner && c.id === id)
  if (!item || item.status !== 'not-run') throw new Error(`unexpected step ${owner}/${id}`)
  console.log(`verify: ${owner}/${id}`)
  const start = performance.now()
  try {
    const result = await fn()
    item.status = 'passed'
    return result
  } catch (error) {
    item.status = 'failed'; item.error = diagnostic(error)
    throw error
  } finally {
    console.log(`timing: ${owner}/${id} ${Math.round(performance.now() - start)}ms`)
  }
}

async function install(context: WebHarness, set: ArtifactSet, scope: Scope, emitted: (file: string) => string) {
  const host = await prepareHost(scope, emitted), fixtures = new Map<string, string>()
  const names = scope.real.map(id => `@mbda9091/${id}`)
  const suites = browserPlan(scope.real)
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
  return { probes: host.probes, suites, fixed: fixedBundleHarness(context, names) }
}

async function real(context: WebHarness, set: ArtifactSet, report: Report, emitted: (file: string) => string) {
  const { scope, checks } = report, { runDir, logDir, signal, options: { timeoutMs } } = context
  const { probes, suites, fixed } = await step(checks, 'repo', 'real-install', () => install(context, set, scope, emitted))
  await serveAndCheck(fixed, 'verification', async (url, stderr) => {
    const host = await step(checks, 'repo', 'real-start', () => readyHost(fixed, url, stderr))
    for (const id of scope.real) await step(checks, id, 'load', () => checkLoad(host, set, id))
    for (const [id, probe] of probes) await step(checks, id, 'host', () => checkHost(host, probe))
    async function browser(owner: string, entry: string, ids: readonly string[]) {
      const label = ids[0]!, directory = join(runDir, 'artifacts', label)
      const workspace = join(runDir, 'workspace', label)
      mkdirSync(workspace)
      const expected = checks.filter(c => c.owner === owner && ids.includes(c.id))
      console.log(`verify: ${owner}/${label} (${expected.length} checks)`)
      await runBrowserChecks(expected, runDir, directory, async () => {
        const stdoutPath = join(logDir, `${label}.out.log`), stderrPath = join(logDir, `${label}.err.log`), start = performance.now()
        const workerTimeout = Math.min(timeoutMs + 30000, 2147483647)
        let stdout: string | undefined
        const result = await runToFilesAsync(process.execPath, [entry], {
          cwd: runDir, signal, timeoutMs: workerTimeout,
          stdoutPath, stderrPath,
          env: { ...childEnv(context, context.home), DSH_E2E_URL: url, DSH_E2E_ARTIFACTS: directory,
            DSH_E2E_WORKSPACE: workspace, DSH_E2E_TIMEOUT_MS: String(timeoutMs),
            DSH_L6_MEMBERS: JSON.stringify(set.manifest.packages.map(({ name, client }) => ({ name, client }))) },
        }).catch(error => {
          throw new BrowserFailure(withEvidence(`browser/worker · ${owner}/${label} · ${diagnostic(error)}`, runDir, [stderrPath, stdoutPath]))
        }).then(result => {
          stdout = result.stdout
          return result
        }).finally(() => {
          console.log(`timing: ${owner}/${label} worker ${Math.round(performance.now() - start)}ms`)
          try {
            if (stdout === undefined) {
              safeConfigPath(runDir, stdoutPath)
              stdout = readFileSync(stdoutPath, 'utf8')
            }
            for (const line of browserSummary(stdout, ids)) console.log(`timing: ${line}`)
          } catch { console.log('timing: unavailable') }
        })
        if (result.status !== 0 || result.timedOut) {
          const reason = result.timedOut ? `timeout after ${workerTimeout}ms` : `exit ${result.signal ?? result.status}`
          const info = result.timedOut || result.signal ? undefined : readBrowserFailure(result.stderr)
          const id = info?.phase === 'assertion' && info.id && ids.includes(info.id) ? info.id : undefined
          const detail = info ? ` · ${safeText(info.message)}` : ''
          const files = [stderrPath, join(directory, 'failure.png'), join(directory, 'aria.txt')]
          if (id) files.push(join(directory, id, 'page.png'), join(directory, id, 'trace.zip'), join(directory, id, 'aria.txt'))
          if (!info) files.push(stdoutPath)
          throw new BrowserFailure(withEvidence(`browser/${info?.phase ?? 'worker'} · group ${owner}/${label} · ${reason}${detail}`, runDir, files),
            id, info?.teardown && safeText(info.teardown))
        }
      })
    }
    for (const suite of suites) {
      const entry = suite.entry.endsWith('.ts') ? emitted(suite.entry) : join(set.root, suite.entry)
      await browser(suite.plugin, entry, suite.checks)
    }
    if (scope.all) await browser('repo', join(set.root, 'test/integration/browser.mjs'), integrationChecks())
    return 'verified'
  })
  await step(checks, 'repo', 'verify-artifacts', async () => checkArtifactInstallations(context, set))
}

export async function runVerification(run: string, report: Report, settings: CommandContext): Promise<number> {
  const { root } = settings
  const { scope, checks } = report
  return withTestSession(root, async () => {
    const workDir = startWork(root, run), context = { ...settings, workDir }
    console.log(`verification ${run}: ${workDir}`)
    const controller = new AbortController(), { signal } = controller
    const interrupt = () => controller.abort(new Error('verification interrupted'))
    process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
    let release: (() => void) | undefined
    try {
      try {
        const start = performance.now()
        const emitted = await runUnits(scope, checks, context)
        console.log(`timing: build and units ${Math.round(performance.now() - start)}ms`)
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
          const files = publicRealFiles(root, group)
          const input = join(workDir, `${group}-input.json`)
          writeFileSync(input, JSON.stringify(report), { flag: 'wx' })
          const tap = join(workDir, `${group}-real.tap`)
          const output = runNodeTests(files.map(emitted), { ...commandEnv(context), DSH_TEST_WORK: workDir, DSH_ENV_TEST_RUN: workDir,
            DSH_ENV_TEST_PNPM: configuredPnpm(context), DSH_VERIFICATION_INPUT: input,
            ...(scope.all ? { DSH_ENV_TEST_BROWSER: context.config.test.browser, DSH_ENV_TEST_BROWSER_PATH: context.config.test.browserPath ?? undefined } : {}) }, tap, `environment ${group}`)
          const incomplete = [...output.matchAll(/^# (skipped|todo|cancelled) ([1-9]\d*)/gm)].map(m => `${m[1]}: ${m[2]}`)
          if (!/^# pass [1-9]\d*$/m.test(output)) incomplete.unshift('no confirmed passes')
          if (incomplete.length) {
            throw new DiagnosticError(withEvidence(`incomplete environment group: ${group} (${incomplete.join(', ')})`, workDir, [tap]))
          }
        })
        signal.throwIfAborted()
        assertChecks(plannedChecks(scope).slice(0, -1), checks.slice(0, -1))
        report.status = 'passed'
      } catch (error) {
        if (error instanceof UnconfirmedTestExit) noteUnconfirmedWorkerExit()
        recordFailure(report, error)
        const failed = checks.find(c => c.status === 'failed')
        if (failed) console.error(`${failed.owner}/${failed.id}: ${failed.error}`)
        for (const message of report.runErrors ?? []) console.error(message)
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
      try { console.log(`${report.status}: ${writeReport(root, run, report)}`) }
      catch (error) { throw new DiagnosticError(`report/write · ${diagnostic(error)}`) }
      return report.status === 'passed' ? 0 : 1
    } finally {
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt)
      release?.()
    }
  })
}
