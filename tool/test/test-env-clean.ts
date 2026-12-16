import { withTestWorkLock } from './test-storage.js'
import { cleanRuns } from './cleanup.js'
import { repoRoot } from '../shared/root.js'
import type { CleanupResult } from './test-storage.js'

export function printCleanup(result: CleanupResult): void {
  console.log(`test cleanup: ${result.status}`)
  for (const item of result.items) console.log(`  ${item.action}${item.removed ? 'd' : ''}: ${item.path} (${item.reason})`)
  if (result.error) console.error(`test cleanup: ${result.error}`)
}

export async function cleanupEnvironmentTests(root: string, apply: boolean, now = Date.now()): Promise<CleanupResult> {
  const result = await withTestWorkLock(root, 'cleanup', async () => cleanRuns(root, apply, now))
  return result ?? { status: 'skipped', items: [], error: 'test/cleanup command is running or its lock needs verification' }
}

export async function runTestEnvClean(apply: boolean, root = repoRoot): Promise<number> {
  const result = await cleanupEnvironmentTests(root, apply)
  printCleanup(result)
  return result.status === 'failed' ? 1 : 0
}
