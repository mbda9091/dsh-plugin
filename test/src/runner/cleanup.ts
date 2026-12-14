import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { errorMessage } from '../../../scripts/.build/core/json.js'
import { readState, type CleanupState, type CleanupItem, type CleanupResult } from '../../../scripts/.build/core/test-storage.js'

export const FAILURE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Diagnose conservatively: package assets are not screenshots; command evidence is. */
function hasEvidence(path: string, dependency: boolean): boolean {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) return false // Only unlink this entry, never traverse its target.
  if (stat.isDirectory()) return readdirSync(path).some(name =>
    (!dependency && ['logs', 'artifacts', 'screenshots', 'traces', 'dist'].includes(name)) || hasEvidence(join(path, name), dependency))
  return /^(report|results|manifest|.*-details|.*\.report)\.json$|\.(jsonl|log|out|err|tgz)$|^trace\.zip$/i.test(basename(path))
    || (!dependency && /\.(png|jpe?g|webp|zip)$/i.test(path))
}

/** Caller owns the cleanup lock, including while loading this module. */
export function cleanRuns(root: string, apply: boolean, now: number): CleanupResult {
  root = realpathSync(root)
  const items: CleanupItem[] = []
  const report: CleanupResult = { status: apply ? 'passed' : 'preview', items }
  try {
    const base = join(root, '.tmp/environment-tests'); safeConfigPath(root, base)
    if (existsSync(base)) for (const name of readdirSync(base).filter(value => /^run-[\w-]+$/.test(value)).sort()) {
      const run = join(base, name)
      let state: CleanupState
      try { state = readState(root, run) }
      catch { items.push({ path: run, action: 'skip', reason: 'legacy or invalid record; verify separately' }); continue }
      const age = state.ended === null ? -1 : now - Date.parse(state.ended)
      const reason = state.keep ? 'keep' : !state.complete || age < 0 || Date.parse(state.ended!) < Date.parse(state.started)
        ? 'unfinished or exit unconfirmed' : state.status === 'failed' && age < FAILURE_RETENTION_MS ? 'failure retained for seven days' : ''
      if (reason) { items.push({ path: run, action: 'retain', reason }); continue }
      for (const candidate of state.paths) {
        const path = join(run, candidate)
        // Ancestors must stay ordinary directories. The leaf may be an owned link.
        safeConfigPath(root, dirname(path))
        let exists = true
        try { lstatSync(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') exists = false; else throw error }
        if (!exists) { items.push({ path, action: 'skip', reason: 'already absent' }); continue }
        if (hasEvidence(path, candidate.endsWith('/node_modules'))) { items.push({ path, action: 'retain', reason: 'contains diagnostic or artifact evidence' }); continue }
        const item: CleanupItem = { path, action: 'remove', reason: state.status === 'passed' ? 'completed success data' : 'failure ended at least seven days ago' }
        items.push(item)
        if (apply) { rmSync(path, { recursive: true, force: true }); item.removed = true }
      }
    }
  } catch (error) { report.status = 'failed'; report.error = errorMessage(error) }
  if (apply) {
    const path = join(root, '.tmp/environment-tests/last-cleanup.json'); safeConfigPath(root, path)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ ...report, ended: new Date().toISOString() }, null, 2))
  }
  return report
}
