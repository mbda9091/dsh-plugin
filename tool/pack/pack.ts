import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { artifactLock, loadArtifacts, newBatch, publishManifest, sourceState, type ArtifactSet } from './artifacts.js'
import { expectedPnpm, declaredDshVersion } from '../repo/toolchain.js'
import { candidate, stagePackage } from './pack-stage.js'
import { commandEnv, configuredPnpm, loadCommandContext } from '../command-context.js'
import type { CommandContext } from '../command-context.js'
import { discoverPlugins, isPresetPackage } from '../repo/plugins.js'
import type { Plugin } from '../repo/plugins.js'
import { runCheckTargets } from '../repo/check-targets.js'
import { runCatalog } from '../repo/catalog.js'
import { publishedBatch, sameDelivery } from './install-cache.js'
import { runPackageTask } from '../build/package-task.js'
import { assertCurrentBuild, toolFingerprint } from '../build/build-record.js'

export function requireBuilt(plugins: readonly Plugin[]): void {
  const missing = plugins.filter(({ dir, manifest }) => !existsSync(join(dir, isPresetPackage(manifest) ? 'lib/cordis.patch.yml' : 'lib/index.js')))
  if (missing.length) throw new Error(`no build output in: ${missing.map(plugin => plugin.dirName).join(', ')}; run build first`)
}

export function runInherited(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, verbatim = false): number {
  const result = spawnSync(command, [...args], { cwd, env, stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: verbatim })
  if (result.error) throw new Error(`cannot run ${command}: ${result.error.message}`)
  return result.status ?? 1
}

interface PackOptions { skipBuild: boolean; plugins?: readonly Plugin[]; bindSource?: boolean; rebuild?: boolean }

export async function runPack(options: PackOptions, context: CommandContext = loadCommandContext()): Promise<number> {
  const result = await prepareArtifacts(options, context)
  return typeof result === 'number' ? result : 0
}

/** Return the validated publication to consumers; propagate a failing tool's exit code unchanged. */
export async function prepareArtifacts(options: PackOptions, context: CommandContext): Promise<ArtifactSet | number> {
  const release = artifactLock(context.root)
  try { return await packUnlocked(options, context) } finally { release() }
}

export async function prepareCiArtifacts(context: CommandContext): Promise<ArtifactSet> {
  const result = await prepareArtifacts({ skipBuild: false, bindSource: true }, context)
  if (typeof result === 'number') throw new Error(`CI package preparation failed: exit ${result}`)
  return result
}

async function packUnlocked(options: PackOptions, context: CommandContext): Promise<ArtifactSet | number> {
  const root = context.root
  const pnpm = configuredPnpm(context)
  const plugins = options.plugins ?? discoverPlugins(root)
  if (!plugins.length) throw new Error('No plugin packages found.')
  const scope = options.plugins ? plugins.map(p => p.dirName).sort().join('+') : 'all'
  if (options.skipBuild) {
    requireBuilt(plugins)
    assertCurrentBuild(root)
  } else if (runCheckTargets([...plugins]) || (!options.plugins && runCatalog({ check: true }))) return 1
  const previous = publishedBatch(root, scope)
  const source = sourceState(root, scope), fingerprint = toolFingerprint(root)
  // --skip-build retains the old strict generation precondition and never invokes Wireit.
  const direct = options.skipBuild || options.rebuild ? newBatch(root) : undefined
  const candidates = []
  for (const plugin of plugins) {
    if (direct) {
      if (options.rebuild && await runPackageTask(plugin, 'build', context, randomUUID())) return 1
      const code = runInherited(process.execPath, [pnpm, 'pack', '--pack-destination', direct.directory], plugin.dir, commandEnv(context))
      if (code !== 0) return code
      candidates.push(candidate(plugin, direct.directory))
    } else {
      candidates.push(await stagePackage(plugin, context, pnpm))
    }
  }
  if (options.skipBuild) assertCurrentBuild(root)
  const packages = candidates.map(c => c.artifact)
  const same = sameDelivery(previous, packages)
  const reuse = same && previous && !options.rebuild && !direct && JSON.stringify(previous.manifest.fingerprint) === JSON.stringify(fingerprint)
    && (!options.bindSource || JSON.stringify(source) === JSON.stringify(previous.manifest.source))
  const publish = reuse ? undefined : direct ?? newBatch(root)
  if (publish && !direct) for (const { path, artifact } of candidates) {
    copyFileSync(path, join(publish.directory, artifact.path), constants.COPYFILE_EXCL)
  }
  if (JSON.stringify(sourceState(root, scope)) !== JSON.stringify(source)) throw new Error('source changed during pack')
  const manifest = publish ? publishManifest(root, { version: 2, scope, batch: publish.batch, createdAt: new Date().toISOString(), source, fingerprint,
    ...(same && previous ? { reusedFrom: previous.manifest.batch } : {}),
    tools: { node: process.version, pnpm: expectedPnpm(root), dsh: declaredDshVersion(root) }, packages }) : previous!.path
  const result = loadArtifacts(root, manifest, options.bindSource === true)
  if (!publish && result.hash !== previous!.hash) throw new Error('artifact changed during reuse')
  console.log(`${publish ? 'published' : 'reused'} artifact manifest: ${manifest}`)
  for (const item of packages) console.log(join(root, 'dist/batches', result.manifest.batch, item.path))
  return result
}
