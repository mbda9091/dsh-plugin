import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { commandEnv, configuredPnpm, isolatedTestEnv, type CommandContext } from '../../../scripts/.build/core/command-context.js'
import type { BuildTask, TestOptions } from '../../../scripts/.build/core/test-contract.js'
import { compileTestProject } from '../../../scripts/.build/core/test-entry.js'
import { runNodeTests } from './node-tests.js'

const layers = ['l1', 'l2', 'l3']

function parseKinds(values: readonly string[]): string[] {
  if (!values.length) return layers
  const kinds = new Set(values.join(',').toLowerCase().split(',').map(s => s.trim()).filter(Boolean))
  if (!kinds.size) throw new Error(`no test kind selected; use ${layers.join(', ')}`)
  for (const kind of kinds) {
    if (!layers.includes(kind)) throw new Error(`unknown test kind '${kind}'; use ${layers.join(', ')}`)
  }
  return [...kinds]
}

/** Select by owner and layer, not by an arbitrary matching subdirectory. */
export function collectTests(buildDir: string, kinds: readonly string[]): string[] {
  if (!existsSync(buildDir)) return []
  const found: string[] = []
  for (const entry of readdirSync(buildDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.test.js')) continue
    const parts = relative(buildDir, entry.parentPath).split(sep)
    const kind = parts[0] === 'common' ? parts[1] : parts[0] === 'plugins' ? parts[2] : undefined
    if (kind && kinds.includes(kind)) found.push(join(entry.parentPath, entry.name))
  }
  return found.sort()
}

/** Compile against the published plugin entry points that DSH loads. */
export async function runTest(options: TestOptions, context: CommandContext, runBuild: BuildTask): Promise<number> {
  const kinds = parseKinds(options.kinds)
  if (kinds.includes('l2')) configuredPnpm(context)
  const env = isolatedTestEnv(commandEnv(context))
  if (options.build) {
    const code = await runBuild({ check: false }, context)
    if (code !== 0) return code
  }
  const project = join(repoRoot, 'test/tsconfig.json')
  if (!existsSync(project)) throw new Error(`test project not found: ${project}`)
  const buildDir = join(repoRoot, 'test/.build')
  rmSync(buildDir, { recursive: true, force: true })
  console.log(`test: compiling ${project}`)
  const code = compileTestProject(project, env)
  if (code !== 0) return code
  const files = collectTests(buildDir, kinds)
  if (!files.length) throw new Error(`no compiled tests found for ${kinds.join(', ')} under ${buildDir}`)
  console.log(`test: ${files.length} file(s) for ${kinds.join(', ')}`)
  return runNodeTests(files, env)
}
