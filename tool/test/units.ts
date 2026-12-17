import { existsSync, globSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commandEnv, configuredPnpm, type CommandContext } from '../command-context.js'
import { commonGroup, needsPluginOutputs } from './scope.js'
import { discoverPlugins, requirePlugin } from '../repo/plugins.js'
import { runPackageTask } from '../build/package-task.js'
import { checkTestProject } from './test-entry.js'
import { diagnostic, DiagnosticError, withEvidence } from './diagnostic.js'
import { hostEntry, browserSuites, publicRealGroups, type Check, type Scope } from './verification.js'
import { runCatalog } from '../repo/catalog.js'
import { runCheckTargets } from '../repo/check-targets.js'
import { runNodeTests } from './node-tests.js'

export function unitFiles(root: string, id: string): string[] {
  const files = globSync(`test/plugins/${id}/unit/**/*.test.ts`, { cwd: root }).sort()
  if (!files.length) throw new Error(`no unit tests for ${id}`)
  return files
}

// These contracts import several built plugins, never run against stale unrelated lib/ trees.
export function publicFiles(root: string, group: string, builtAll: boolean): string[] {
  return globSync('test/tool/**/*.test.ts', { cwd: root })
    .filter(path => !path.includes('/real/') && commonGroup(path) === group && (builtAll || !needsPluginOutputs(path))).sort()
}

export function publicRealFiles(root: string, group: string): string[] {
  return globSync('test/tool/*/real/**/*.test.ts', { cwd: root }).filter(path => commonGroup(path) === group).sort()
}

export async function runBeforeReal(checks: Check[], run: (owner: string, id: string) => Promise<void>) {
  for (const check of checks) {
    if (check.id === 'cleanup' || /^(real|environment)-/.test(check.id)) break
    try {
      await run(check.owner, check.id)
      check.status = 'passed'
    } catch (error) {
      check.status = 'failed'
      check.error = diagnostic(error)
      throw error
    }
  }
}

/** One compiler invocation for all requested test roots. The emitted tree mirrors
 * test so relative imports still resolve to the actual built workspace. */
function compileSelected(context: CommandContext, files: string[], env: NodeJS.ProcessEnv) {
  const { root, workDir } = context
  if (!workDir) throw new Error('missing verification work directory')
  const mirror = join(workDir, 'compiled'), out = join(mirror, 'test')
  mkdirSync(out, { recursive: true })
  for (const path of ['tool', 'plugins', 'node_modules']) {
    symlinkSync(join(root, path), join(mirror, path), 'dir')
  }
  const project = join(mirror, 'tsconfig.json')
  writeFileSync(project, JSON.stringify({ extends: join(root, 'test/tsconfig.json'), include: [], exclude: [],
    files: files.map(f => join(root, f)), compilerOptions: { outDir: out, lib: ['ES2023', 'DOM'], noEmitOnError: true } }))
  checkTestProject(project, env)
  return (file: string) => {
    const js = join(mirror, file.replace(/\.ts$/, '.js'))
    if (!existsSync(js)) throw new Error(`missing compiled test: ${file}`)
    return js
  }
}

export async function runUnits(scope: Scope, checks: Check[], context: CommandContext) {
  const { root, workDir } = context
  if (!workDir) throw new Error('missing verification work directory')
  const env = commandEnv(context)
  env.DSH_TEST_WORK = workDir
  const files = new Map<string, string[]>()
  let emitted!: (file: string) => string
  await runBeforeReal(checks, async (owner, id) => {
    if (owner !== 'repo' && id !== 'unit') {
      const task = id === 'type-check' ? 'check' : 'build'
      if (await runPackageTask(requirePlugin(root, owner), task, context)) throw new Error(`${owner} ${id} failed`)
      return
    }
    if (owner === 'repo' && id === 'type-check') {
      const builtAll = scope.unit.length > 0 && discoverPlugins(root).every(p => scope.unit.includes(p.dirName))
      if ((scope.all || scope.repo.includes('build')) && (runCheckTargets() || runCatalog({ check: true }))) throw new Error('repository package checks failed')
      for (const plugin of scope.unit) files.set(plugin, unitFiles(root, plugin))
      for (const group of scope.repo) files.set(`repo/${group}`, publicFiles(root, group, builtAll))
      const selected = [...files.values()].flat()
      if (selected.some(f => f.endsWith('/contracts.test.ts'))) env.DSH_PNPM = configuredPnpm(context)
      for (const group of publicRealGroups(scope)) selected.push(...publicRealFiles(root, group))
      for (const id of scope.real) selected.push(hostEntry(id))
      for (const { entry } of scope.real.flatMap(browserSuites)) if (entry.endsWith('.ts')) selected.push(entry)
      emitted = compileSelected(context, selected, env)
      return
    }
    const key = owner === 'repo' ? `repo/${id}` : owner
    const selected = files.get(key)!
    console.log(`test ${key}: ${selected.length} files`)
    const tap = join(workDir, `${key.replace('/', '-')}.tap`)
    const text = runNodeTests(selected.map(emitted), { ...env, DSH_ENV_TEST_RUN: workDir }, tap, `${key} tests`)
    assertUnitResults(text, owner, workDir, tap)
  })
  return emitted
}

export function assertUnitResults(text: string, owner: string, root: string, tap: string) {
  const incomplete: string[] = []
  if (!/^# pass [1-9]\d*$/m.test(text)) incomplete.push('no confirmed passes')
  if (owner !== 'repo') for (const key of ['skipped', 'todo', 'cancelled']) {
    if (text.includes(`# ${key} 0\n`)) continue
    const count = new RegExp(`^# ${key} (\\d{1,10})$`, 'm').exec(text)?.[1]
    incomplete.push(`${key}: ${count ?? 'missing total'}`)
  }
  if (incomplete.length) throw new DiagnosticError(withEvidence(
    `incomplete unit results: ${incomplete.join(', ')}`, root, [tap]))
}
