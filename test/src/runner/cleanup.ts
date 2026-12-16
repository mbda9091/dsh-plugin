import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeConfigPath } from '../../../scripts/.build/shared/fs-safety.js'
import { errorMessage } from '../../../scripts/.build/shared/json.js'
import { readState, type CleanupState, type CleanupItem, type CleanupResult } from '../../../scripts/.build/test/test-storage.js'

export const FAILURE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Caller owns the cleanup lock. Never derive a deletion target from a report. */
export function cleanRuns(root: string, apply: boolean, now: number): CleanupResult {
  root = realpathSync(root)
  const items: CleanupItem[] = [], base = join(root, '.tmp/tests')
  const report: CleanupResult = { status: apply ? 'passed' : 'preview', items }
  try {
    safeConfigPath(root, base)
    if (existsSync(base)) for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const run = join(base, entry.name), path = join(run, 'work')
      if (!existsSync(path)) continue
      let state: CleanupState
      try { state = readState(root, run) }
      catch { items.push({ path, action: 'skip', reason: 'unregistered or invalid work' }); continue }
      const reason = state.keep ? 'keep' : state.status !== 'failed' || state.ended === null ? 'unfinished or interrupted'
        : !(now - Date.parse(state.ended) >= FAILURE_RETENTION_MS) ? 'failure retained for seven days' : ''
      if (reason) { items.push({ path, action: 'retain', reason }); continue }
      const item: CleanupItem = { path, action: 'remove', reason: 'failure ended at least seven days ago' }
      items.push(item)
      if (apply) { rmSync(path, { recursive: true }); item.removed = true }
    }
  } catch (error) { report.status = 'failed'; report.error = errorMessage(error) }
  if (apply) {
    try {
      const path = join(base, 'last-cleanup.json'); safeConfigPath(root, path)
      mkdirSync(base, { recursive: true })
      writeFileSync(path, JSON.stringify({ ...report, ended: new Date().toISOString() }, null, 2))
    } catch (error) { report.status = 'failed'; report.error ??= errorMessage(error) }
  }
  return report
}
