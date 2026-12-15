import { existsSync, globSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commandEnv, configuredPnpm, type CommandContext } from '../../../scripts/.build/core/command-context.js'
import { commonGroup, needsPluginOutputs } from '../../../scripts/.build/core/scope.js'
import { discoverPlugins, requirePlugin } from '../../../scripts/.build/core/plugins.js'
import { runPackageTask } from '../../../scripts/.build/core/package-task.js'
import { compileTestProject } from '../../../scripts/.build/core/test-entry.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import { browserSuites, publicRealGroups, type Check, type Scope } from '../../../scripts/.build/core/verification.js'
import { runCatalog } from '../../../scripts/.build/commands/catalog.js'
import { runCheckTargets } from '../../../scripts/.build/commands/check-targets.js'
import { runNodeTests } from './node-tests.js'

export function unitFiles(root: string, id: string): string[] {
  const files = globSync(`test/src/plugins/${id}/{unit,l1,l2,l3}/**/*.test.ts`, { cwd: root }).sort()
  if (!files.length) throw new Error(`no unit tests for ${id}`)
  return files
}

// These contracts import several built plugins, never run against stale unrelated lib/ trees.
export function publicFiles(root: string, group: string, builtAll: boolean): string[] {
  return globSync('test/src/common/{unit,l1,l2,l3,environment/fast}/**/*.test.ts', { cwd: root })
    .filter(path => commonGroup(path) === group && (builtAll || !needsPluginOutputs(path))).sort()
}

export async function runBeforeReal(checks: Check[], run: (owner: string, id: string) => Promise<void>) {
  for (const check of checks) {
    if (check.id === 'cleanup' || /^(real|environment)-/.test(check.id)) break
    try {
      await run(check.owner, check.id)
      check.status = 'passed'
    } catch (error) {
      check.status = 'failed'
      check.error = redactLaunchTokens(String(error))
      throw error
    }
  }
}

/** One compiler invocation for all requested test roots. The emitted tree mirrors
 * test/src so relative imports still resolve to the actual built workspace. */
function compileSelected(context: CommandContext, files: string[], env: NodeJS.ProcessEnv) {
  const { root, workDir } = context
  if (!workDir) throw new Error('missing verification work directory')
  const mirror = join(workDir, 'compiled'), out = join(mirror, 'test/src')
  mkdirSync(out, { recursive: true })
  for (const path of ['scripts', 'plugins', 'node_modules', 'test/.runtime']) {
    symlinkSync(join(root, path), join(mirror, path), 'dir')
  }
  const project = join(mirror, 'tsconfig.json')
  writeFileSync(project, JSON.stringify({ extends: join(root, 'test/tsconfig.json'), include: [], exclude: [],
    files: files.map(f => join(root, f)), compilerOptions: { outDir: out, lib: ['ES2023', 'DOM'], noEmitOnError: true } }))
  if (compileTestProject(project, env)) throw new Error('test type-check failed')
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
      if (selected.some(f => f.includes('/l2/contracts.'))) env.DSH_PNPM = configuredPnpm(context)
      const groups = publicRealGroups(scope)
      selected.push(...globSync('test/src/common/environment/real/**/*.test.ts', { cwd: root }).filter(f => groups.includes(commonGroup(f))))
      for (const suite of scope.real.flatMap(browserSuites)) if (suite.compileBrowser) selected.push(browserSource(suite.entry))
      emitted = compileSelected(context, selected, env)
      return
    }
    const key = owner === 'repo' ? `repo/${id}` : owner
    const selected = files.get(key)!
    console.log(`test ${key}: ${selected.length} files`)
    const tap = join(workDir, `${key.replace('/', '-')}.tap`)
    if (runNodeTests(selected.map(emitted), { ...env, DSH_ENV_TEST_RUN: workDir }, tap)) throw new Error(`${key} tests failed`)
    const text = readFileSync(tap, 'utf8')
    if (!/^# pass [1-9]\d*$/m.test(text) || (owner !== 'repo' && !['skipped', 'todo', 'cancelled'].every(k => text.includes(`# ${k} 0\n`)))) {
      throw new Error(`${key}: no complete unit test results`)
    }
  })
  return emitted
}

export const browserSource = (entry: string) => entry.replace('test/.runtime/', 'test/src/').replace(/\.js$/, '.ts')
