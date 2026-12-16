import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runPackageTask } from './package-task.js'
export { resolveEsbuild } from './build-package.js'
import { discoverPlugins } from '../repo/plugins.js'
import { repoRoot } from '../shared/root.js'
import { runCatalog } from '../repo/catalog.js'
import { runCheckTargets } from '../repo/check-targets.js'
import { loadCommandContext } from '../command-context.js'
import type { CommandContext } from '../command-context.js'
import { beginBuild, completeBuild } from './build-record.js'

export interface BuildOptions {
  readonly check: boolean
}

/** Repository-only gates stay outside the single-package task graph. */
export async function runBuild(options: BuildOptions, context: CommandContext = loadCommandContext()): Promise<number> {
  const source = options.check ? undefined : beginBuild(repoRoot)
  if (runCheckTargets() !== 0 || runCatalog({ check: true }) !== 0) return 1
  const projects = discoverPlugins(repoRoot).filter(plugin => existsSync(join(plugin.dir, 'tsconfig.json')))
  if (!projects.length) throw new Error('No plugin tsconfig.json found.')
  for (const project of projects) {
    const code = await runPackageTask(project, options.check ? 'check' : 'build', context)
    if (code !== 0) return code
  }
  if (source) completeBuild(repoRoot, source)
  return 0
}
