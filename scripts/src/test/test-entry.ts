import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { repoRoot } from '../shared/root.js'
import { isolatedTestEnv, type CommandContext } from '../command-context.js'
import { plannedChecks, type Scope, type Report } from './verification.js'
import { writeReport } from './verification-store.js'
import { redactLaunchTokens } from '../shared/redaction.js'

interface TestEntries {
  verification: { runVerification(run: string, report: Report, settings: CommandContext): Promise<number> }
  cleanup: { cleanRuns(root: string, apply: boolean, now: number): import('./test-storage.js').CleanupResult }
}

export function prepareTestRuntime(): void {
  if (compileTestProject(join(repoRoot, 'test/tsconfig.runtime.json'), isolatedTestEnv(process.env))) throw new Error('test runtime compilation failed')
}

export function compileTestProject(project: string, env: NodeJS.ProcessEnv, ...flags: string[]): number {
  const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
  if (!existsSync(tsc)) throw new Error('typescript is not installed; run pnpm install --frozen-lockfile first')
  const result = spawnSync(process.execPath, [tsc, '-p', project, ...flags], { cwd: repoRoot, stdio: 'inherit', env })
  if (result.error) throw new Error(`cannot run tsc: ${result.error.message}`)
  return result.status ?? 1
}

export async function verify(scope: Scope, settings: CommandContext): Promise<number> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') throw new Error('verification requires Linux or macOS')
  const run = randomBytes(10).toString('hex'), checks = plannedChecks(scope)
  const report: Report = { version: 3, startedAt: new Date().toISOString(), finishedAt: '', node: process.version,
    platform: process.platform === 'linux' ? 'linux' : 'mac', scope, checks, status: 'failed' }
  if (!checks.length) {
    report.status = 'not-applicable'; report.finishedAt = report.startedAt
    console.log(`not-applicable (no affected checks): ${writeReport(repoRoot, run, report)}`); return 0
  }
  let entry: TestEntries['verification']
  try {
    if (scope.repo.length && compileTestProject('scripts', isolatedTestEnv(process.env), '--noEmit')) throw new Error('scripts type-check failed')
    entry = await loadTestEntry('verification')
  } catch (error) {
    const check = checks.find(c => c.owner === 'repo' && c.id === 'type-check')!
    check.status = 'failed'; check.error = redactLaunchTokens(String(error))
    report.finishedAt = new Date().toISOString()
    console.error(`${check.error}; failed: ${writeReport(repoRoot, run, report)}`); return 1
  }
  return entry.runVerification(run, report, settings)
}

export async function loadTestEntry<K extends keyof TestEntries>(name: K): Promise<TestEntries[K]> {
  if (!existsSync(join(repoRoot, 'test/src/runner', `${name}.ts`))) {
    throw new Error(`test source entry is missing: ${name}`)
  }
  prepareTestRuntime()
  return loadPreparedTestEntry(name)
}

export function loadPreparedTestEntry<K extends keyof TestEntries>(name: K): Promise<TestEntries[K]> {
  return import(pathToFileURL(join(repoRoot, 'test/.runtime/runner', `${name}.js`)).href) as Promise<TestEntries[K]>
}
