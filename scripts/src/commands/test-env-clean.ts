import { withTestWorkLock } from '../core/test-storage.js'
import { loadPreparedTestEntry, loadTestEntry } from '../core/test-entry.js'
import { repoRoot } from '../core/repo.js'
import type { CleanupResult } from '../core/test-storage.js'

export function printCleanup(result: CleanupResult): void {
  console.log(`test cleanup: ${result.status}`)
  for (const item of result.items) console.log(`  ${item.action}${item.removed ? 'd' : ''}: ${item.path} (${item.reason})`)
  if (result.error) console.error(`test cleanup: ${result.error}`)
}

export async function cleanupEnvironmentTests(root: string, apply: boolean, now = Date.now(), preparedOnly = false): Promise<CleanupResult> {
  const result = await withTestWorkLock(root, 'cleanup', async () => {
    const runner = await (preparedOnly ? loadPreparedTestEntry : loadTestEntry)('cleanup')
    return runner.cleanRuns(root, apply, now)
  })
  return result ?? { status: 'skipped', items: [], error: 'test/cleanup command is running or its lock needs verification' }
}

export async function runTestEnvClean(apply: boolean, root = repoRoot, preparedOnly = false): Promise<number> {
  const result = await cleanupEnvironmentTests(root, apply, Date.now(), preparedOnly)
  printCleanup(result)
  return result.status === 'failed' ? 1 : 0
}
