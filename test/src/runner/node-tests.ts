import { spawnSync } from 'node:child_process'
import { relative } from 'node:path'
import { repoRoot } from '../../../scripts/.build/shared/root.js'
import { noteUnconfirmedWorkerExit } from '../../../scripts/.build/shared/exec.js'

/** Only execute the caller's explicit list; an empty list would trigger Node discovery. */
export function runNodeTests(files: readonly string[], env: NodeJS.ProcessEnv, tap?: string): number {
  if (!files.length) throw new Error('no compiled tests selected')
  const github = env.GITHUB_ACTIONS === 'true'
  const result = spawnSync(process.execPath, [
    '--test',
    // Keep inherited stdio and execute serially, including under a restricted launcher.
    '--test-isolation=none', '--test-concurrency=1', '--test-reporter=spec',
    ...(github || tap ? ['--test-reporter-destination=stdout'] : []),
    ...(github ? [`--test-reporter=${new URL('../../../scripts/.build/test/github-reporter.js', import.meta.url).href}`,
      '--test-reporter-destination=stderr'] : []),
    ...(tap ? ['--test-reporter=tap', `--test-reporter-destination=${tap}`] : []),
    ...files.map(file => relative(repoRoot, file)),
  ], { cwd: repoRoot, stdio: 'inherit', env })
  if (result.signal) noteUnconfirmedWorkerExit()
  if (result.error) throw new Error(`cannot run node --test: ${result.error.message}`)
  return result.status ?? 1
}
