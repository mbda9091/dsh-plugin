import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { isolatedTestEnv, commandEnv, type CommandContext } from '../command-context.js'
import { digest, safeConfigPath } from '../shared/fs-safety.js'
import { isPresetPackage, type Plugin } from '../repo/plugins.js'
import { generatePreset } from './preset.js'
import { repoRoot } from '../shared/root.js'

/** The caller owns the work lock. Wireit owns the package graph and its outputs. */
export async function runPackageTask(plugin: Plugin, task: 'build' | 'check' | 'pack:stage', context: CommandContext, request?: string): Promise<number> {
  safeConfigPath(repoRoot, join(plugin.dir, 'lib'))
  const { assertWorkspaceEdges } = await import('../repo/workspace-edges.js')
  assertWorkspaceEdges(plugin.dir)
  const env = isolatedTestEnv(commandEnv(context))
  env.WIREIT_CACHE = 'local'
  delete env.WIREIT_CACHE_WORKTREES
  delete env.PLUGIN_PACK_CONFIG
  // Resolve the installed Standard, not a guessed path through pnpm symlinks.
  if (isPresetPackage(plugin.manifest)) env.PRESET_INPUT_SHA256 = digest(Buffer.from(generatePreset(plugin.dir)))
  if (task === 'pack:stage') {
    if (!request || !env.DSH_PNPM) throw new Error('pack:stage requires resolved pnpm and configuration')
    env.PLUGIN_PACK_CONFIG = request
  }
  // --rebuild supplies a fresh Wireit CLI argument (part of its documented task key).
  const args = task === 'build' && request ? ['--', '--', request] : []
  const command = ['--run', task, ...args]
  if (context.purpose === 'test') {
    const { runVerificationTask } = await import('../test/test-entry.js')
    return runVerificationTask(`${plugin.dirName} ${task}`, command, plugin.dir, env)
  }
  const result = spawnSync(process.execPath, command, { cwd: plugin.dir, env, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}
