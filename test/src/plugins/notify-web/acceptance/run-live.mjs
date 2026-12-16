// Thin bootstrap for the explicit notify-web manual A11 lifecycle.
// The test work lock is the shared test/cleanup lock; do not run cleanup while
// this manual acceptance is in progress.
import { compileScripts } from '../../../../../scripts/launch.mjs'

if (!process.argv.includes('--live')) {
  console.error('Pass --live for the explicit manual A11 acceptance')
  process.exitCode = 2
} else {
  try {
    compileScripts()
    const { prepareTestRuntime } = await import('../../../../../scripts/.build/test/test-entry.js')
    prepareTestRuntime()
    const { withTestWorkLock } = await import('../../../../../scripts/.build/test/test-storage.js')
    const { repoRoot } = await import('../../../../../scripts/.build/shared/root.js')
    const { runLive } = await import('../../../../.runtime/plugins/notify-web/acceptance/live.js')
    const code = await withTestWorkLock(repoRoot, 'test', () => runLive(process.argv.slice(2)))
    process.exitCode = code ?? 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
