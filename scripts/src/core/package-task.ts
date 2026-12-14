import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { isolatedTestEnv, commandEnv, type CommandContext } from './command-context.js'
import { safeConfigPath } from './fs-safety.js'
import type { Plugin } from './plugins.js'
import { repoRoot } from './repo.js'

/** The caller owns the work lock. Wireit owns the package graph and its outputs. */
export async function runPackageTask(plugin: Plugin, task: 'build' | 'check' | 'test:fast' | 'pack:stage', context: CommandContext, request?: string): Promise<number> {
  safeConfigPath(repoRoot, join(plugin.dir, 'lib'))
  const { assertWorkspaceEdges } = await import('./workspace-edges.js')
  assertWorkspaceEdges(plugin.dir)
  const env = isolatedTestEnv(commandEnv(context))
  env.WIREIT_CACHE = 'local'
  delete env.WIREIT_CACHE_WORKTREES
  delete env.PLUGIN_TEST_REQUEST
  delete env.PLUGIN_PACK_CONFIG
  if (task === 'test:fast' && request) env.PLUGIN_TEST_REQUEST = request
  if (task === 'pack:stage') {
    if (!request || !env.DSH_PNPM) throw new Error('pack:stage requires resolved pnpm and configuration')
    env.PLUGIN_PACK_CONFIG = request
  }
  // --rebuild supplies a fresh Wireit CLI argument (part of its documented task key).
  const args = task === 'build' && request ? ['--', '--', request] : []
  const result = spawnSync(process.execPath, ['--run', task, ...args], { cwd: plugin.dir, env, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}
