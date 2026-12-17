import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { runToTemporaryFiles } from '../shared/exec.js'
import { repoRoot } from '../shared/root.js'
import { isolatedTestEnv, type CommandContext } from '../command-context.js'
import { plannedChecks, type Scope, type Report } from './verification.js'
import { writeReport } from './verification-store.js'
import { DiagnosticError, diagnostic, safeText } from './diagnostic.js'

/** Only a compiler diagnostic belongs in the report, not Wireit's progress or arbitrary child output. */
export function runVerificationTask(label: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): number {
  const result = runToTemporaryFiles(repoRoot, process.execPath, args, { cwd, env })
  let first = ''
  for (const [stream, text] of [[process.stdout, result.stdout], [process.stderr, result.stderr]] as const) {
    for (const raw of text.split(/\r?\n/)) {
      if (!raw) continue
      const line = stripVTControlCharacters(raw).trim()
      if (!first && /^(?:[^\r\n]+\(\d+,\d+\):\s*)?error TS\d+:/.test(line)) first = safeText(line)
      stream.write(`  ${safeText(line, 1500)}\n`)
    }
  }
  if (result.status !== 0 && label) {
    const reason = result.signal ?? `exit ${result.status}`
    throw new DiagnosticError(`${label} failed (${reason})${first ? `: ${first}` : ''}`)
  }
  return result.status ?? 1
}

function compilerArgs(project: string, flags: string[]) {
  const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
  if (!existsSync(tsc)) throw new Error('typescript is not installed; run pnpm install --frozen-lockfile first')
  return [tsc, '-p', project, ...flags]
}

export function compileTestProject(project: string, env: NodeJS.ProcessEnv, ...flags: string[]): number {
  return runVerificationTask('', compilerArgs(project, flags), repoRoot, env)
}

export function checkTestProject(project: string, env: NodeJS.ProcessEnv, ...flags: string[]): void {
  runVerificationTask(`${project === 'tool' ? 'tool' : 'test'} type-check`, compilerArgs(project, flags), repoRoot, env)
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
  let entry: typeof import('./run.js')
  let loading = false
  try {
    if (scope.repo.length) checkTestProject('tool', isolatedTestEnv(process.env), '--noEmit')
    loading = true
    entry = await import('./run.js')
  } catch (error) {
    const message = diagnostic(error)
    if (loading) report.runErrors = [`primary · tool/load · ${message}`]
    else {
      const check = checks.find(c => c.owner === 'repo' && c.id === 'type-check')!
      check.status = 'failed'; check.error = message
    }
    report.finishedAt = new Date().toISOString()
    console.error(report.runErrors?.[0] ?? message)
    try { console.error(`failed: ${writeReport(repoRoot, run, report)}`) }
    catch (publishError) { console.error(`report write failed: ${diagnostic(publishError)}`) }
    return 1
  }
  return entry.runVerification(run, report, settings)
}
