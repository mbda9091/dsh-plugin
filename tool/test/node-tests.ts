import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { relative } from 'node:path'
import { repoRoot } from '../shared/root.js'
import { noteUnconfirmedWorkerExit } from '../shared/exec.js'
import { DiagnosticError, evidence, safeText, withEvidence } from './diagnostic.js'
import { tapFailures } from './tap-failures.js'

/** Only execute the caller's explicit list; an empty list would trigger Node discovery. */
export function runNodeTests(files: readonly string[], env: NodeJS.ProcessEnv, tap: string, label: string): string {
  if (!files.length) throw new Error('no compiled tests selected')
  const github = env.GITHUB_ACTIONS === 'true'
  const result = spawnSync(process.execPath, [
    '--test',
    // Keep inherited stdio and execute serially, including under a restricted launcher.
    '--test-isolation=none', '--test-concurrency=1', '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    ...(github ? [`--test-reporter=${new URL('./github-reporter.js', import.meta.url).href}`,
      '--test-reporter-destination=stderr'] : []),
    '--test-reporter=tap',
    `--test-reporter-destination=${tap}`,
    ...files.map(file => relative(repoRoot, file)),
  ], { cwd: repoRoot, stdio: 'inherit', env })
  if (result.signal) noteUnconfirmedWorkerExit()
  const root = env.DSH_TEST_WORK ?? repoRoot
  const available = evidence(root, tap)
  if (result.error || result.status !== 0) {
    const reason = result.error ? safeText(result.error.message, 120) : result.signal ?? `exit ${result.status}`
    let detail = ''
    try {
      if (available && statSync(tap).size <= 4 * 1024 * 1024) detail = tapFailures(readFileSync(tap, 'utf8'))
    } catch { /* Missing diagnostics must not replace the process failure. */ }
    const message = [`${safeText(label, 80)} failed (${reason})`, detail].filter(Boolean).join('\n')
    throw new DiagnosticError(withEvidence(message, root, [tap]))
  }
  if (!available) throw new DiagnosticError(`${safeText(label, 80)}: missing or unsafe TAP results`)
  return readFileSync(tap, 'utf8')
}
