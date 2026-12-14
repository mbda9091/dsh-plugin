import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { digest, safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { assertEnvironmentResults, environmentIds } from '../../../scripts/.build/core/environment-results.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import { failureAnnotation } from '../../../scripts/.build/core/github-annotations.js'
import { sourceState } from '../../../scripts/.build/core/artifacts.js'
import { assertEnvironmentHostEvidence, sharedHostCases, supportsSharedEnvironmentHost } from '../../../scripts/.build/core/environment-host.js'
import { finishEnvironmentCleanup, startEnvironmentCleanup } from '../../../scripts/.build/core/test-storage.js'
import { noteUnconfirmedWorkerExit } from '../../../scripts/.build/core/exec.js'
import { isolatedTestEnv } from '../../../scripts/.build/core/command-context.js'
import type { EnvironmentOutcome } from './environment-worker.js'

function reportFailure(detail: string): void {
  const message = redactLaunchTokens(detail)
  console.error(message)
  if (process.env.GITHUB_ACTIONS === 'true') console.error(failureAnnotation(message))
}

/** Parent owns the work lock. A single child keeps node:test hooks and shared host leases together. */
async function runWorker(directory: string, suite: string, env: NodeJS.ProcessEnv): Promise<EnvironmentOutcome> {
  const worker = fileURLToPath(new URL('./environment-worker.js', import.meta.url))
  const child = spawn(process.execPath, [worker, suite], { cwd: repoRoot, env, stdio: 'inherit' })
  let interrupted = false
  let timer: NodeJS.Timeout | undefined
  const cancel = () => {
    if (interrupted) return
    interrupted = true
    child.kill('SIGTERM')
    timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  }
  process.on('SIGINT', cancel); process.on('SIGTERM', cancel)
  let confirmed = false
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    const path = join(directory, 'worker.json')
    safeConfigPath(repoRoot, path)
    const outcome: EnvironmentOutcome = JSON.parse(readFileSync(path, 'utf8'))
    confirmed = outcome.pid === child.pid && outcome.stopped === true && child.signalCode === null
    if (!confirmed) outcome.failure = 'environment worker process exit unconfirmed'
    if (interrupted || code !== 0) outcome.failure ||= `worker interrupted or failed (exit ${code})`
    outcome.cancelled ||= interrupted || !confirmed
    return outcome
  } finally {
    clearTimeout(timer)
    process.off('SIGINT', cancel); process.off('SIGTERM', cancel)
    if (!confirmed && child.pid !== undefined) noteUnconfirmedWorkerExit()
  }
}

export async function runTestEnv(suite: string, keep: boolean, pnpmScript?: string, only?: string, onReport?: (path: string) => void, browser?: { browser?: string | undefined; browserPath?: string | null | undefined }): Promise<number> {
  if (!['fast', 'real', 'all'].includes(suite)) throw new Error('--suite must be fast, real or all')
  const expected = only ? only.split(',') : environmentIds(suite)
  if (!expected.length || new Set(expected).size !== expected.length || expected.some(id => !environmentIds(suite).includes(id))) throw new Error('--only must name implemented cases in the selected suite')
  const base = join(repoRoot, '.tmp/environment-tests')
  safeConfigPath(repoRoot, base)
  mkdirSync(base, { recursive: true })
  const directory = mkdtempSync(join(base, 'run-'))
  startEnvironmentCleanup(repoRoot, directory, keep)
  let settled = false
  const reportPath = join(directory, 'report.json')
  const pending = join(directory, 'report.pending.json')
  const results: EnvironmentOutcome['results'] = []
  const sources: Record<string, string> = {}
  const fingerprint = (directory: string): void => {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name)
      if (item.isDirectory()) fingerprint(path)
      else sources[relative(repoRoot, path)] = digest(readFileSync(path))
    }
  }
  for (const directory of ['scripts/src', 'test/src', 'test/contracts']) fingerprint(join(repoRoot, directory))
  for (const path of ['scripts/dev.mjs', 'scripts/install.mjs', 'scripts/launch.mjs', 'scripts/bootstrap.mjs', 'scripts/tsconfig.json', 'test/tsconfig.json', 'test/tsconfig.runtime.json', 'test/tsconfig.browser.json', 'test/tsconfig.environment.json', 'package.json', 'pnpm-workspace.yaml', 'test/src/common/harness/environment.ts', 'test/src/common/harness/development.ts', 'test/src/common/harness/isolation.ts', 'profiles/web/cordis.dev.patch.yml', 'pnpm-lock.yaml']) sources[path] = digest(readFileSync(join(repoRoot, path)))
  const revision = sourceState(repoRoot)
  const report = { version: 1, suite, selected: expected, platform: process.platform, node: process.version, nodePath: process.execPath,
    commit: revision.commit, dirty: revision.dirty,
    source: digest(JSON.stringify(sources)), sourceFiles: sources,
    typescript: JSON.parse(readFileSync(join(repoRoot, 'node_modules/typescript/package.json'), 'utf8')).version as string,
    started: new Date().toISOString(), ended: '', status: 'failed', results, cleanup: 'per-case evidence', reason: '',
    sharedHost: undefined as unknown }
  try {
    if (suite !== 'fast' && !pnpmScript) throw new Error('real environment tests require explicit --pnpm-script')
    const env = isolatedTestEnv(process.env, directory)
    const compiled = spawnSync(process.execPath, [join(repoRoot, 'node_modules/typescript/bin/tsc'), '-p', join(repoRoot, 'test/tsconfig.environment.json')], { cwd: repoRoot, env, stdio: 'inherit' })
    if (compiled.error || compiled.status !== 0) throw new Error('environment test compilation failed; prepare workspace dependencies with pnpm install --frozen-lockfile')
    env.DSH_ENV_TEST_RUN = directory
    env.DSH_ENV_TEST_KEEP = keep ? '1' : '0'
    env.DSH_ENV_TEST_ONLY = expected.join(',')
    if (pnpmScript) env.DSH_ENV_TEST_PNPM = pnpmScript
    if (browser?.browser) env.DSH_ENV_TEST_BROWSER = browser.browser
    if (browser?.browserPath) env.DSH_ENV_TEST_BROWSER_PATH = browser.browserPath
    const outcome = await runWorker(directory, suite, env)
    results.push(...outcome.results)
    settled = !outcome.cancelled
    if (expected.some(id => (sharedHostCases as readonly string[]).includes(id))) {
      if (supportsSharedEnvironmentHost()) {
        const shared = join(directory, 'shared-host.json')
        safeConfigPath(repoRoot, shared)
        const evidence: unknown = JSON.parse(readFileSync(shared, 'utf8'))
        // Preserve failed proof as well; validation decides success, not visibility.
        report.sharedHost = evidence
        assertEnvironmentHostEvidence(evidence, directory, expected)
      } else {
        report.sharedHost = { mode: 'isolated', reason: 'Windows retains independent fixtures until process-tree containment is available' }
      }
    }
    if (outcome.failure || outcome.cancelled) throw new Error(outcome.failure || 'environment tests interrupted')
    // Never publish a passing report before both evidence and cleanup have been checked.
    for (const id of expected) safeConfigPath(repoRoot, join(directory, `${id}.json`))
    report.status = 'passed'
    report.ended = new Date().toISOString()
    writeFileSync(pending, redactLaunchTokens(JSON.stringify(report, null, 2)), { flag: 'wx' })
    assertEnvironmentResults(pending, expected)
    finishEnvironmentCleanup(repoRoot, directory, 'passed', true)
    renameSync(pending, reportPath)
  } catch (error) {
    report.status = 'failed'
    report.reason = redactLaunchTokens(error instanceof Error ? error.message : 'environment test runner failed')
    reportFailure(`test-env: ${report.reason}`)
    report.ended = new Date().toISOString()
    safeConfigPath(repoRoot, reportPath)
    writeFileSync(reportPath, redactLaunchTokens(JSON.stringify(report, null, 2)), { flag: 'wx' })
    settled &&= expected.every(id => {
      try {
        const path = join(directory, `${id}.json`)
        safeConfigPath(repoRoot, path)
        const evidence = JSON.parse(readFileSync(path, 'utf8'))
        return evidence.id === id && (id !== 'TOOL-04' || evidence.passed === true)
      } catch { return false }
    })
    finishEnvironmentCleanup(repoRoot, directory, 'failed', settled)
  } finally {
    onReport?.(reportPath)
    console.log(`test-env: report ${reportPath}`)
  }
  return report.status === 'passed' ? 0 : 1
}
