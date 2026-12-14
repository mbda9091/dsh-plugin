import { repoRoot } from '../core/repo.js'
import { loadTestEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'

/** Deliberately dispatched before local configuration loading. */
export async function runTestEnv(suite: string, keep: boolean, pnpmScript?: string, only?: string, onReport?: (path: string) => void, browser?: { browser?: string | undefined; browserPath?: string | null | undefined }): Promise<number> {
  return withTestSession(repoRoot, async () => {
    const runner = await loadTestEntry('environment')
    return runner.runTestEnv(suite, keep, pnpmScript, only, onReport, browser)
  })
}
