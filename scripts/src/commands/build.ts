import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runPackageTask } from '../core/package-task.js'
export { resolveEsbuild } from '../core/build-package.js'
import { discoverPlugins } from '../core/plugins.js'
import { repoRoot } from '../core/repo.js'
import { runCatalog } from './catalog.js'
import { runCheckTargets } from './check-targets.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import { beginBuild, completeBuild } from '../core/build-record.js'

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
