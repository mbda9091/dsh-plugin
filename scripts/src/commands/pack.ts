import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { artifactLock, describeArtifact, loadArtifacts, newBatch, publishManifest, sourceState, type ArtifactSet } from '../core/artifacts.js'
import { expectedPnpm, declaredDshVersion } from '../core/toolchain.js'
import { checkPackedSource, readPackage } from '../core/artifact-package.js'
import { commandEnv, configuredPnpm, loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import { discoverPlugins } from '../core/plugins.js'
import type { Plugin } from '../core/plugins.js'
import { runCheckTargets } from './check-targets.js'
import { runCatalog } from './catalog.js'
import { publishedBatch, sameDelivery } from '../core/install-cache.js'
import { runPackageTask } from '../core/package-task.js'
import { assertCurrentBuild, toolFingerprint } from '../core/build-record.js'

export function requireBuilt(plugins: readonly Plugin[]): void {
  const missing = plugins.filter(plugin => !existsSync(join(plugin.dir, 'lib/index.js')))
  if (missing.length) throw new Error(`no build output in: ${missing.map(plugin => plugin.dirName).join(', ')}; run build first`)
}

export function runInherited(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, verbatim = false): number {
  const result = spawnSync(command, [...args], { cwd, env, stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: verbatim })
  if (result.error) throw new Error(`cannot run ${command}: ${result.error.message}`)
  return result.status ?? 1
}

interface PackOptions { skipBuild: boolean; plugins?: readonly Plugin[]; bindSource?: boolean; rebuild?: boolean }

export async function runPack(options: PackOptions, context: CommandContext = loadCommandContext(), onManifest?: (path: string) => void): Promise<number> {
  const release = artifactLock(context.root)
  try { return await packUnlocked(options, context, onManifest) } finally { release() }
}

export async function prepareCiArtifacts(context: CommandContext): Promise<ArtifactSet> {
  let manifest: string | undefined
  const code = await runPack({ skipBuild: false, bindSource: true }, context, path => { manifest = path })
  if (code !== 0 || !manifest) throw new Error('CI package preparation failed')
  return loadArtifacts(context.root, manifest)
}

export async function packUnlocked(options: PackOptions, context: CommandContext, onManifest?: (path: string) => void): Promise<number> {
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
    let path: string
    if (direct) {
      if (options.rebuild && await runPackageTask(plugin, 'build', context, randomUUID())) return 1
      const code = runInherited(process.execPath, [pnpm, 'pack', '--pack-destination', direct.directory], plugin.dir, commandEnv(context))
      if (code !== 0) return code
      path = join(direct.directory, `${plugin.packageName.replace(/^@/, '').replaceAll('/', '-')}-${plugin.version}.tgz`)
    } else {
      const { stagePackage } = await import('../core/pack-stage.js')
      path = await stagePackage(plugin, context, pnpm)
    }
    const artifact = describeArtifact(path, basename(path))
    if (direct) {
      const content = readPackage(readFileSync(path))
      if (plugin.manifest.wireit) (await import('../core/pack-stage.js')).assertStageContent(plugin, content)
      else checkPackedSource(plugin.dir, content)
    }
    if (artifact.name !== plugin.packageName || artifact.version !== plugin.version) throw new Error('packed identity differs from source')
    candidates.push({ path, artifact })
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
  const result = loadArtifacts(root, manifest, false)
  if (!publish && result.hash !== previous!.hash) throw new Error('artifact changed during reuse')
  console.log(`${publish ? 'published' : 'reused'} artifact manifest: ${manifest}`); onManifest?.(manifest)
  for (const item of packages) console.log(join(root, 'dist/batches', result.manifest.batch, item.path))
  return 0
}
