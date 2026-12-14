import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { isolatedTestEnv, commandEnv, type CommandContext } from './command-context.js'
import { safeConfigPath } from './fs-safety.js'
import type { Plugin } from './plugins.js'
import { repoRoot } from './repo.js'

/** The caller owns the work lock. Wireit owns the package graph and its outputs. */
export async function runPackageTask(plugin: Plugin, task: 'build' | 'check' | 'test:fast', context: CommandContext, request?: string): Promise<number> {
  safeConfigPath(repoRoot, join(plugin.dir, 'lib'))
  const { assertWorkspaceEdges } = await import('./workspace-edges.js')
  assertWorkspaceEdges(plugin.dir)
  const env = isolatedTestEnv(commandEnv(context))
  env.WIREIT_CACHE = 'local'
  delete env.WIREIT_CACHE_WORKTREES
  if (request) env.PLUGIN_TEST_REQUEST = request
  const result = spawnSync(process.execPath, ['--run', task], { cwd: plugin.dir, env, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}
