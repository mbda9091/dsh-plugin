// Thin bootstrap for the explicit notify-web manual A11 lifecycle.
// The test work lock is the shared test/cleanup lock; do not run cleanup while
// this manual acceptance is in progress.
import { compileScripts } from '../../../launch.mjs'

if (!process.argv.includes('--live')) {
  console.error('Pass --live for the explicit manual A11 acceptance')
  process.exitCode = 2
} else {
  try {
    compileScripts()
    const { withTestWorkLock } = await import('../../../.build/test/test-storage.js')
    const { repoRoot } = await import('../../../.build/shared/root.js')
    const { runLive } = await import('../../../.build/test/acceptance/live.js')
    const { prepareSessions } = await import('../../../../test/plugins/notify-web/acceptance/live.mjs')
    const code = await withTestWorkLock(repoRoot, 'test', () => runLive(process.argv.slice(2), prepareSessions))
    process.exitCode = code ?? 1
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
