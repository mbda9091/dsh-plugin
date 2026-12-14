import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolatedTestEnv } from '../../../scripts/.build/core/command-context.js'
import { digest, safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { runNodeTests } from './node-tests.js'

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
  const test = join(repoRoot, 'test')
  const roots = pluginTestFiles(id)
  if (!roots.length) throw new Error(`no L1/L3 tests for ${id}`)

  const env = isolatedTestEnv(process.env)
  // Sibling of .build, not a subdirectory: tests resolve repository files by depth.
  const out = mkdtempSync(join(test, `.tmp-quick-${id}-`))
  try {
    const project = join(out, 'tsconfig.json')
    writeFileSync(project, JSON.stringify({
      extends: '../tsconfig.json', include: [], files: roots.map(file => join(repoRoot, file)),
      compilerOptions: { outDir: out, noEmitOnError: true },
    }))
    const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
    const compiled = spawnSync(process.execPath, [tsc, '-p', project], { cwd: repoRoot, env, stdio: 'inherit' })
    if (compiled.error) throw new Error(`cannot run tsc: ${compiled.error.message}`)
    if (compiled.status !== 0) return compiled.status ?? 1

    const files = roots.map(file => join(out, file.slice('test/src/'.length).replace(/\.ts$/, '.js')))
    for (const file of files) if (!existsSync(file)) throw new Error(`missing compiled test: ${file}`)
    console.log(`test: ${id} (${files.length} L1/L3 files)`)
    const status = runNodeTests(files, env, tap)
    if (status === 0 && tap && !statSync(tap).size) throw new Error(`empty test report: ${tap}`)
    return status
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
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
