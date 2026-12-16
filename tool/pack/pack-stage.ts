import { spawnSync } from 'node:child_process'
import { existsSync, globSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { checkPackedSource, readPackage, type PackageContent } from './artifact-package.js'
import { artifactMetadata } from './artifacts.js'
import { commandEnv, commandScratch, isolatedTestEnv, type CommandContext } from '../command-context.js'
import { digest, safeConfigPath } from '../shared/fs-safety.js'
import { isRecord, readJson } from '../shared/json.js'
import { runPackageTask } from '../build/package-task.js'
import { requirePlugin, type Plugin } from '../repo/plugins.js'
import { pnpmInstallConfig } from '../shared/pnpm-install-config.js'
import { repoRoot } from '../shared/root.js'
import { checkPnpm, expectedPnpm } from '../repo/toolchain.js'

/** The files field is a positive allowlist here. pnpm also includes package.json
 * and inherits the workspace LICENSE when a package has no local one. */
export function assertStageContent(plugin: Plugin, pkg: PackageContent): void {
  const { dir, manifest } = plugin
  if (pkg.name !== plugin.packageName || pkg.version !== plugin.version ||
    !isDeepStrictEqual(manifest, JSON.parse(pkg.files.get('package.json')!.toString())) ||
    !isDeepStrictEqual(manifest, readJson(join(dir, 'package.json')))) throw new Error('packed manifest differs from source')
  const expected = new Set(['package.json'])
  const compare = (file: string, path = join(dir, file)) => {
    safeConfigPath(resolve(dir, '../..'), path)
    if (!lstatSync(path).isFile() || !pkg.files.get(file)?.equals(readFileSync(path))) throw new Error(`missing or changed packed resource: ${file}`)
    expected.add(file)
  }
  const license = existsSync(join(dir, 'LICENSE')) ? join(dir, 'LICENSE') : resolve(dir, '../../LICENSE')
  if (existsSync(license)) compare('LICENSE', license)
  for (const pattern of packFiles(plugin)) {
    const files = globSync(pattern, { cwd: dir })
    if (!files.length && !pattern.includes('*')) throw new Error(`missing declared resource: ${pattern}`)
    for (const file of files) compare(file.replaceAll('\\', '/'))
  }
  for (const file of pkg.files.keys()) if (!expected.has(file)) throw new Error(`unexpected packed resource: ${file}`)
  checkPackedSource(dir, pkg)
}

function packFiles(plugin: Plugin): string[] {
  const { files, wireit } = plugin.manifest
  const stage = isRecord(wireit) && wireit['pack:stage']
  const inputs = isRecord(stage) && stage.files
  if (!Array.isArray(files) || !Array.isArray(inputs)) throw new Error('missing files or Wireit pack:stage inputs')
  for (const file of files) {
    if (typeof file !== 'string' || !/^[\w-][\w*/.-]*$/.test(file) || file.split('/').some(part => !part || part.startsWith('.') || part === 'node_modules') ||
      !inputs.some(input => input === file || (typeof input === 'string' && input.endsWith('/**') && file.startsWith(input.slice(0, -2))))) {
      throw new Error(`unsafe or untracked pack:stage input: ${file}`)
    }
  }
  return files
}

export function candidate(plugin: Plugin, directory = join(plugin.dir, '.pack-stage')) {
  const file = `${plugin.packageName.replace(/^@/, '').replaceAll('/', '-')}-${plugin.version}.tgz`
  const path = join(directory, file)
  safeConfigPath(directory, path)
  const bytes = readFileSync(path), pkg = readPackage(bytes)
  if (plugin.manifest.wireit) assertStageContent(plugin, pkg)
  else {
    if (pkg.name !== plugin.packageName || pkg.version !== plugin.version) throw new Error('packed identity differs from source')
    checkPackedSource(plugin.dir, pkg)
  }
  return { path, artifact: artifactMetadata(file, pkg, digest(bytes)) }
}

/** Wireit worker: never publish batches, update pointers or invoke the CLI. */
export function packCandidate(dir: string, env: NodeJS.ProcessEnv): void {
  const plugin = requirePlugin(repoRoot, basename(dir))
  if (plugin.dir !== dir || !env.DSH_PNPM || !env.PLUGIN_PACK_CONFIG) throw new Error('pack:stage requires a selected plugin and resolved pnpm')
  const dest = join(dir, '.pack-stage')
  safeConfigPath(repoRoot, dest)
  mkdirSync(dest, { recursive: true })
  const result = spawnSync(process.execPath, [checkPnpm(env.DSH_PNPM, repoRoot), 'pack', '--pack-destination', dest], { cwd: dir, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`pnpm pack failed: ${plugin.packageName}`)
  candidate(plugin) // Fail before Wireit records a successful execution.
}

/** Cache hits and restored files cross the same validation boundary as cold runs. */
export async function stagePackage(plugin: Plugin, context: CommandContext, pnpm: string) {
  const script = checkPnpm(pnpm, context.root)
  safeConfigPath(context.root, join(plugin.dir, '.pack-stage'))
  packFiles(plugin)
  const config = { ...context.config, tools: { ...context.config.tools, pnpmScript: script } }
  const resolved = { ...context, config }
  using probe = commandScratch(context, 'tool-probes')
  const settings = await pnpmInstallConfig(script, { cwd: plugin.dir,
    env: isolatedTestEnv({ ...commandEnv(resolved), ...probe.env }, probe.path), timeoutMs: 30_000,
    stdoutPath: join(probe.path, 'out'), stderrPath: join(probe.path, 'err') })
  const fingerprint = digest(JSON.stringify([expectedPnpm(context.root), script, settings]))
  if (await runPackageTask(plugin, 'pack:stage', resolved, fingerprint)) throw new Error(`pack:stage failed: ${plugin.packageName}`)
  return candidate(plugin)
}
