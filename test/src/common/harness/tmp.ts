import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from '../../../../scripts/.build/shared/root.js'
import { safeConfigPath } from '../../../../scripts/.build/shared/fs-safety.js'

export { repoRoot }

/**
 * Create a temporary directory inside the workspace.
 *
 * `.tmp/` is gitignored and writable under DSH's workspace-write sandbox; the
 * system temp directory is not guaranteed to be writable there.
 */
export function makeTempDir(prefix: string): string {
  const base = join(process.env.DSH_TEST_WORK ?? join(repoRoot, '.tmp'), 'test')
  safeConfigPath(join(repoRoot, '.tmp'), base)
  if (/[\\/]/.test(prefix)) throw new Error('expected a temporary directory name, not a path')
  mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, `${prefix}-`))
}

export function removeDir(path: string): void {
  safeConfigPath(join(repoRoot, '.tmp'), path)
  rmSync(path, { recursive: true, force: true })
}
