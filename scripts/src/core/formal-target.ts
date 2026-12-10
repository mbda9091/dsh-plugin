import { platformFromNode } from './targets.js'
import { realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { CommandContext } from './command-context.js'
import { commandEnv, operationTarget } from './command-context.js'
import { assertExternalDsh, requireFile, webDsh } from './config-tools.js'
import { resolveDsh } from './dsh-cli.js'
import { assertSeparatePaths, physicalPath } from './development.js'
import { safeConfigPath } from './fs-safety.js'
import { discoverPlugins } from './plugins.js'

export interface TargetIdentity { cli: string; engine: string; entry: string; home: string; profile: string }

/** Read-only validation, repeated immediately before every target mutation. */
export function inspectTarget(context: CommandContext) {
  if (context.purpose !== 'target') throw new Error('explicit formal target required')
  const target = operationTarget(context)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(target.profile) || !['desktop', 'web'].includes(target.surface)) throw new Error('invalid target profile/surface')
  const platform = platformFromNode()
  if (target.platform !== platform) throw new Error('target platform must match the current machine')
  if (target.profile === 'desktop' && target.surface !== 'desktop') throw new Error('desktop profile requires desktop surface')
  if (target.profile === 'web' && target.surface !== 'web') throw new Error('web profile requires web surface')
  if (!isAbsolute(target.home) || !isAbsolute(target.dshCli)) throw new Error('target paths must be absolute')
  const env = commandEnv(context)
  requireFile(target.dshCli, 'target.dshCli'); assertExternalDsh(target.dshCli, context.root, env)
  const runner = target.surface === 'web' ? webDsh(target.dshCli, env) : resolveDsh({ env: { ...env, DSH_CLI: target.dshCli } })
  if (runner.verbatim) throw new Error('opaque target wrapper is not supported; select a recognized Node/Electron entry')
  const directory = join(target.home, 'profiles', target.profile)
  // A redirected profile, manifest or node_modules container can write outside the selected home.
  for (const path of [directory, join(directory, 'package.json'), join(directory, 'pnpm-lock.yaml'), join(directory, 'pnpm-workspace.yaml'), join(directory, 'node_modules'), join(directory, 'node_modules/.modules.yaml')]) safeConfigPath(target.home, path)
  for (const protectedPath of ['.local', '.tmp', 'dist', 'node_modules', 'scripts', 'plugins', 'archive-plugins', 'profiles', 'test', 'docs']) assertSeparatePaths(target.home, join(context.root, protectedPath))
  for (const plugin of discoverPlugins(context.root)) assertSeparatePaths(target.home, plugin.dir)
  const entry = runner.build([]).find(arg => isAbsolute(arg)) ?? runner.command
  const identity: TargetIdentity = { cli: realpathSync(target.dshCli), engine: physicalPath(runner.command), entry: physicalPath(entry), home: physicalPath(target.home), profile: physicalPath(directory) }
  assertSeparatePaths(target.home, identity.cli)
  assertSeparatePaths(target.home, identity.entry)
  return { target, runner, directory, identity }
}
