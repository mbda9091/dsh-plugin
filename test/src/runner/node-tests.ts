import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { compileTestProject } from '../../../scripts/.build/core/test-entry.js'

/** Compile just the selected repository-relative roots and their imports. */
export function runScopedTests(scope: string, roots: readonly string[], env: NodeJS.ProcessEnv, tap?: string): number {
  if (!roots.length) throw new Error(`no tests for ${scope}`)
  // Sibling of .build, not a subdirectory: tests resolve repository files by depth.
  const out = mkdtempSync(join(repoRoot, 'test', `.tmp-quick-${scope}-`))
  try {
    const project = join(out, 'tsconfig.json')
    writeFileSync(project, JSON.stringify({
      extends: '../tsconfig.json', include: [], files: roots.map(file => join(repoRoot, file)),
      compilerOptions: { outDir: out, noEmitOnError: true },
    }))
    const code = compileTestProject(project, env)
    if (code !== 0) return code

    const files = roots.map(file => join(out, file.slice('test/src/'.length).replace(/\.ts$/, '.js')))
    for (const file of files) if (!existsSync(file)) throw new Error(`missing compiled test: ${file}`)
    return runNodeTests(files, env, tap)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/** Only execute the caller's explicit list; an empty list would trigger Node discovery. */
export function runNodeTests(files: readonly string[], env: NodeJS.ProcessEnv, tap?: string): number {
  if (!files.length) throw new Error('no compiled tests selected')
  const github = env.GITHUB_ACTIONS === 'true'
  const result = spawnSync(process.execPath, [
    '--test',
    // Keep inherited stdio and execute serially, including under a restricted launcher.
    '--test-isolation=none', '--test-concurrency=1', '--test-reporter=spec',
    ...(github || tap ? ['--test-reporter-destination=stdout'] : []),
    ...(github ? [`--test-reporter=${new URL('../../../scripts/.build/core/github-reporter.js', import.meta.url).href}`,
      '--test-reporter-destination=stderr'] : []),
    ...(tap ? ['--test-reporter=tap', `--test-reporter-destination=${tap}`] : []),
    ...files.map(file => relative(repoRoot, file)),
  ], { cwd: repoRoot, stdio: 'inherit', env })
  if (result.error) throw new Error(`cannot run node --test: ${result.error.message}`)
  return result.status ?? 1
}
