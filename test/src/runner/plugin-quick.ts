import { globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolatedTestEnv } from '../../../scripts/.build/core/command-context.js'
import { digest, safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { runScopedTests } from './node-tests.js'

/** Stable repository-relative source paths, shared with the evidence check. */
export function pluginTestFiles(id: string): string[] {
  return globSync(`test/src/plugins/${id}/{l1,l3}/**/*.test.ts`, { cwd: repoRoot })
    .map(file => file.replaceAll('\\', '/')).sort()
}

/** Only this in-memory projection suite has been classified. New roots opt out. */
export function canReuseQuick(id: string): boolean {
  return !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.NODE_OPTIONS && !process.env.NODE_PATH &&
    id === 'compaction-count' && pluginTestFiles(id).join(',') === 'test/src/plugins/compaction-count/l1/projection.test.ts'
}

function evidence(id: string) {
  const directory = join(repoRoot, 'plugins', id, '.fast-result')
  const tap = join(directory, 'results.tap'), record = join(directory, 'source.json')
  safeConfigPath(repoRoot, tap); safeConfigPath(repoRoot, record)
  return { tap, record }
}

export function quickSource(id: string): string | undefined {
  const { record, tap } = evidence(id)
  try {
    const data = JSON.parse(readFileSync(record, 'utf8'))
    if (data.status === 'passed' && typeof data.request === 'string' && data.sha256 === digest(readFileSync(tap)) &&
      JSON.stringify(data.files) === JSON.stringify(pluginTestFiles(id))) return data.request
  } catch { /* Missing evidence requires a fresh run. */ }
  return undefined
}

/** The caller selects and builds one plugin. Compile only its L1/L3 roots and imports. */
export function runPluginQuick(id: string, evidencePath?: string): number {
  const tap = evidencePath === undefined ? undefined : resolve(repoRoot, evidencePath)
  if (tap) {
    safeConfigPath(repoRoot, tap)
    mkdirSync(dirname(tap), { recursive: true })
    // Even a discovery or compilation failure must invalidate stale evidence.
    writeFileSync(tap, '')
  }
  const roots = pluginTestFiles(id)
  if (!roots.length) throw new Error(`no L1/L3 tests for ${id}`)
  console.log(`test: ${id} (${roots.length} L1/L3 files)`)
  const status = runScopedTests(id, roots, isolatedTestEnv(process.env), tap)
  if (status === 0 && tap && !statSync(tap).size) throw new Error(`empty test report: ${tap}`)
  return status
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const id = basename(process.cwd()), request = process.env.PLUGIN_TEST_REQUEST
  if (!request || !canReuseQuick(id)) throw new Error('expected a classified local plugin test request')
  const { tap, record } = evidence(id)
  process.exitCode = runPluginQuick(id, tap)
  if (!process.exitCode) {
    const result = readFileSync(tap)
    if (!/^# pass [1-9]\d*$/m.test(result.toString()) || !['fail', 'cancelled', 'skipped', 'todo'].every(key =>
      result.includes(`# ${key} 0\n`))) throw new Error('incomplete quick test result')
    writeFileSync(record, JSON.stringify({ request, files: pluginTestFiles(id), status: 'passed', sha256: digest(result) }))
  }
}
