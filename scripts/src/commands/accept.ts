import { artifactLock, loadArtifacts } from '../core/artifacts.js'
import type { CommandContext } from '../core/command-context.js'
import { readL5Suites, selectedSuiteIds } from '../core/l5-contract.js'
import { discoverPlugins, type Plugin } from '../core/plugins.js'
import { isTargetCompatible, resolveTarget } from '../core/targets.js'
import { runL6 } from './l6.js'
import { runPack } from './pack.js'
import { runVerifyArtifacts } from './verify-artifacts.js'

function selectedTarget() { return resolveTarget({ surface: 'web' }) }

async function prepare(plugins: Plugin[], context: CommandContext): Promise<string> {
  let manifest: string | undefined
  const code = await runPack({ plugins, skipBuild: false }, context, path => { manifest = path })
  if (code || !manifest) throw new Error('package preparation failed')
  return manifest
}

export async function acceptPlugin(plugin: Plugin, requested: string[] | undefined, context: CommandContext, keep: boolean): Promise<number> {
  if (!isTargetCompatible(plugin, selectedTarget())) throw new Error(`incompatible Web plugin: ${plugin.dirName}`)
  const all = Object.entries(readL5Suites()).filter(([, suite]) => suite.owner === plugin.packageName).map(([id]) => id)
  const suites = requested ? selectedSuiteIds(requested) : all
  if (suites.some(id => !all.includes(id))) throw new Error(`--suite must belong to ${plugin.dirName}`)
  if (plugin.dsh.client && !all.length) throw new Error(`no registered browser acceptance for ${plugin.dirName}`)
  const manifest = await prepare([plugin], context)
  const code = await runVerifyArtifacts({ manifest, suites, keep }, context)
  if (!code) {
    const omitted = all.filter(id => !suites.includes(id))
    console.log(omitted.length ? `partial coverage: ${suites.join(', ')} passed; not run: ${omitted.join(', ')}` : `accepted ${plugin.dirName}`)
  }
  return code
}

export async function testIntegration(context: CommandContext, keep: boolean): Promise<number> {
  const target = selectedTarget()
  const plugins = discoverPlugins(context.root).filter(p => isTargetCompatible(p, target))
  const manifest = await prepare(plugins, context)
  const release = artifactLock(context.root)
  try {
    const artifacts = loadArtifacts(context.root, manifest, false)
    return await runL6({ artifacts, keep, timeoutMs: context.config.test.timeoutMs }, context)
  } finally { release() }
}
