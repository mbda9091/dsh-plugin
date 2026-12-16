import { existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { commandScratch, configuredDsh, configuredPnpm, loadCommandContext, operationTarget } from '../command-context.js'
import type { CommandContext } from '../command-context.js'
import { discoverPlugins, requirePlugin } from '../repo/plugins.js'
import { runPackageTask } from '../build/package-task.js'
import { runCheckTargets } from '../repo/check-targets.js'
import { writePnpmShim } from '../shared/pnpm.js'
import { formatPluginTarget, isTargetCompatible, resolveTarget } from '../repo/targets.js'
import type { TargetOptions } from '../repo/targets.js'
import { requireBuilt, runInherited } from '../pack/pack.js'
import { runBuild } from '../build/build.js'
import { acquireDevelopmentLock, initializeDevelopment, recordDevelopmentLinks, verifyDevelopmentLinks, validateDevelopmentPaths, developmentEnvironment } from './development.js'

export interface InstallOptions extends TargetOptions {
  readonly developmentPlugin?: string
  readonly mode: 'link'
  readonly dryRun: boolean
  readonly skipBuild: boolean
  readonly all: boolean
}

/** Plan before side effects: a missing later archive must not leave a partially
 * switched profile. Only add-over/update are allowed; never remove link targets.
 */
export async function runInstall(options: InstallOptions, context: CommandContext = loadCommandContext()): Promise<number> {
  validateDevelopmentPaths(context)
  if (options.mode !== 'link' || context.purpose !== 'development') throw new Error('link installation is restricted to development context')
  const release = options.dryRun ? undefined : acquireDevelopmentLock(context)
  try { return await installLinks(options, context) } finally { release?.() }
}

async function installLinks(options: InstallOptions, context: CommandContext): Promise<number> {
  const selectedTarget = operationTarget(context)
  const profile = selectedTarget.profile
  const target = resolveTarget(selectedTarget)
  const directory = join(selectedTarget.home, 'profiles', profile)
  const plugins = options.developmentPlugin ? [requirePlugin(context.root, options.developmentPlugin)] : discoverPlugins(context.root)
  if (!plugins.length) throw new Error('No plugin packages found.')
  const selected = plugins.filter(plugin => options.all || isTargetCompatible(plugin, target))
  console.log(`target: ${target.surface}/${target.platform}; profile: ${profile} (${options.mode} mode)`)
  for (const plugin of plugins.filter(plugin => !selected.includes(plugin))) {
    console.log(`· skip ${plugin.packageName}: requires ${formatPluginTarget(plugin)}`)
  }
  if (!selected.length && options.developmentPlugin) throw new Error(`incompatible development plugin: ${options.developmentPlugin}`)
  if (!selected.length) { console.log('no compatible plugins; nothing changed'); return 0 }
  const runner = configuredDsh(context, target.surface === 'web')
  const pnpm = configuredPnpm(context)
  if (options.dryRun) {
    for (const plugin of selected) {
      console.log(`dsh plugin --profile ${profile} add ${JSON.stringify(plugin.dir)}`)
      console.log(`(${directory}) pnpm update ${plugin.packageName}`)
    }
    console.log('dry run: nothing changed (a link install builds first unless --skip-build)')
    return 0
  }
  if (!options.skipBuild) {
    const code = options.developmentPlugin
      ? runCheckTargets(selected) || await runPackageTask(selected[0]!, 'build', context)
      : await runBuild({ check: false }, context)
    if (code !== 0) return code
  }
  requireBuilt(selected)
  initializeDevelopment(context)
  recordDevelopmentLinks(context, selected)
  const manifest = join(directory, 'package.json')
  const bundles = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).dsh?.profile?.bundles : undefined
  const pending = selected.filter(plugin => {
    if (!Array.isArray(bundles) || !bundles.includes(plugin.packageName)) return true
    try { verifyDevelopmentLinks(context, [plugin]) }
    catch { return true } // Missing or stale link: repair through the normal add/update path.
    console.log(`· linked ${plugin.packageName}; no reinstall`)
    return false
  })
  if (!pending.length) return 0
  using scratch = commandScratch(context, 'install')
  const runDir = scratch.path
  writePnpmShim(runDir, pnpm)
  const env: NodeJS.ProcessEnv = { ...developmentEnvironment(context), ...runner.env, ...scratch.env }
  env.PATH = `${runDir}${delimiter}${env.PATH ?? ''}`
  for (const plugin of pending) {
    console.log(`· add ${plugin.packageName}`)
    const installed = runInherited(runner.command, runner.build(['plugin', '--profile', profile, 'add', plugin.dir]), context.root, env, runner.verbatim)
    if (installed !== 0) return installed
    // A spec change alone can leave a stale junction/lock resolution.
    const updated = runInherited(process.execPath, [pnpm, 'update', plugin.packageName], directory, env)
    if (updated !== 0) return updated
    verifyDevelopmentLinks(context, [plugin])
  }
  console.log(`installed ${pending.length} plugin(s); restart DSH if loaded Host code changed`)
  return 0
}
