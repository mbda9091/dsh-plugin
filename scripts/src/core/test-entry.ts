import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { repoRoot } from './repo.js'
import { safeConfigPath } from './fs-safety.js'
import { isolatedTestEnv, type CommandContext } from './command-context.js'
import type { ArtifactSet } from './artifacts.js'
import { isTargetCompatible, resolveTarget } from './targets.js'
import type { BuildTask, CiOptions, CiTasks, HostCapabilityCheck, L4Options, L5Options, L5Report, L6Report, L6Options, TestOptions, TestReport, VerifyArtifactsOptions } from './test-contract.js'

type ReportCallback = (report: TestReport) => void
interface TestEntries {
  'repo-quick': { runRepoQuick(settings: CommandContext): number }
  'plugin-quick': {
    runPluginQuick(id: string, evidencePath?: string): number
    canReuseQuick(id: string): boolean
    quickSource(id: string): string | undefined
  }
  cleanup: { cleanRuns(root: string, apply: boolean, now: number): import('./test-storage.js').CleanupResult }
  environment: { runTestEnv: CiTasks['runTestEnv'] }
  quick: { runTest(input: TestOptions, settings: CommandContext, build: BuildTask): Promise<number> }
  l4: { runL4(input: L4Options, settings: CommandContext, onReport?: ReportCallback): Promise<number> }
  l5: { runL5(input: L5Options, settings: CommandContext, onReport?: (report: L5Report) => void, build?: BuildTask): Promise<number> }
  l6: { runL6(input: L6Options, settings: CommandContext, onReport?: (report: L6Report) => void, build?: BuildTask): Promise<number> }
  ci: { runCi(input: CiOptions, settings: CommandContext, tasks: CiTasks): Promise<number> }
  'verify-artifacts': { runVerifyArtifacts(input: VerifyArtifactsOptions, settings: CommandContext, check?: HostCapabilityCheck, selected?: ArtifactSet): Promise<number> }
}
let prepared = false

/** Scripts compile first. Only test commands prepare the separate test runtime. */
export function prepareTestRuntime(project: 'runtime' | 'quick' = 'runtime'): void {
  if (prepared && project === 'runtime') return
  compileRuntime(join(repoRoot, `test/tsconfig.${project}.json`))
  if (project === 'runtime') prepared = true
}

export function compileTestProject(project: string, env: NodeJS.ProcessEnv): number {
  const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
  if (!existsSync(tsc)) throw new Error('typescript is not installed; run pnpm install --frozen-lockfile first')
  const result = spawnSync(process.execPath, [tsc, '-p', project], { cwd: repoRoot, stdio: 'inherit', env })
  if (result.error) throw new Error(`cannot run tsc: ${result.error.message}`)
  return result.status ?? 1
}

function compileRuntime(project: string): void {
  if (compileTestProject(project, isolatedTestEnv(process.env))) throw new Error('test runtime compilation failed; prepare workspace dependencies with pnpm install --frozen-lockfile')
}

/** Keep output at the depth of test/src for imports of scripts/.build and plugins. */
export function createScopedTestProject(kind: 'quick' | 'accept' | 'browser', files: readonly string[]) {
  const base = join(repoRoot, '.tmp')
  safeConfigPath(repoRoot, base)
  mkdirSync(base, { recursive: true })
  const out = mkdtempSync(join(base, `${kind}-`))
  const project = join(out, 'tsconfig.json')
  const config = { quick: 'tsconfig.json', accept: 'tsconfig.runtime.json', browser: 'tsconfig.browser.json' }[kind]
  try {
    writeFileSync(project, JSON.stringify({
      extends: join(repoRoot, 'test', config), include: [], files,
      compilerOptions: { outDir: out, noEmitOnError: true },
    }))
    return { out, project }
  } catch (error) {
    rmSync(out, { recursive: true, force: true })
    throw error
  }
}

/** Compile a fresh selection without exposing stale probes. */
export async function withAcceptanceEntry<K extends 'l4' | 'l5' | 'verify-artifacts'>(
  name: K, probes: ArtifactSet | undefined, run: (entry: TestEntries[K]) => Promise<number>,
): Promise<number> {
  const src = join(repoRoot, 'test/src')
  const files = [join(src, 'runner', `${name}.ts`)]
  if (probes) {
    const target = resolveTarget({ surface: 'web' })
    for (const pkg of probes.manifest.packages.filter(p => isTargetCompatible(p, target))) {
      const id = pkg.name.split('/').at(-1)!
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`invalid plugin probe id: ${id}`)
      for (const file of globSync(`plugins/${id}/l4/**/*.ts`, { cwd: src })) {
        if (!file.endsWith('.test.ts')) files.push(join(src, file))
      }
    }
  }
  const { out, project } = createScopedTestProject('accept', files)
  try {
    compileRuntime(project)
    return await run(await import(pathToFileURL(join(out, 'runner', `${name}.js`)).href))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

export async function loadTestEntry<K extends keyof TestEntries>(name: K): Promise<TestEntries[K]> {
  if (!existsSync(join(repoRoot, 'test/src/runner', `${name}.ts`))) {
    throw new Error(`test source entry is missing: ${name}`)
  }
  prepareTestRuntime(name === 'plugin-quick' ? 'quick' : 'runtime')
  return loadPreparedTestEntry(name)
}

export function loadPreparedTestEntry<K extends keyof TestEntries>(name: K): Promise<TestEntries[K]> {
  return import(pathToFileURL(join(repoRoot, 'test/.runtime/runner', `${name}.js`)).href) as Promise<TestEntries[K]>
}
