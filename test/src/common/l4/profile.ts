import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { configuredPnpm } from '../../../../scripts/.build/core/command-context.js'
import { runToFilesAsync } from '../../../../scripts/.build/core/exec.js'
import { isRecord, readJson, stringArray } from '../../../../scripts/.build/core/json.js'
import { repoRoot } from '../../../../scripts/.build/core/repo.js'
import type { L4Options, WebHarness } from '../../../../scripts/.build/core/test-contract.js'
import { ensurePnpmShim, initProfile, runDsh, childEnv } from '../harness/web.js'
import { selectL4Plugins } from './plugins.js'

interface Row { name: string; disabled: boolean }
const WEB_PROFILE = 'web'

export interface L4Context extends WebHarness {
  readonly artifactDir: string
  readonly options: L4Options & { readonly timeoutMs: number }
  tarballHome?: string | undefined
}

export async function checkPrerequisites(context: L4Context): Promise<string> {
  const required = [
    ...selectL4Plugins().links.map(plugin => join(plugin.dir, 'lib', 'index.js')),
    join(repoRoot, 'plugins', 'notify-web', 'lib', 'client.js'),
    join(repoRoot, 'test', 'fixtures', 'common', 'web-hello', 'client.js'),
    join(repoRoot, 'test', 'fixtures', 'common', 'target-mismatch', 'index.js'),
  ]
  for (const path of required) {
    if (!existsSync(path)) throw new Error(`missing ${path}; run node scripts/dev.mjs build first`)
  }
  ensurePnpmShim(context)
  return 'built plugin and fixtures are present; pnpm shim ready'
}

/** Install through the manager, then check both manifest and composed rows. */
export async function installLinks(context: L4Context): Promise<string> {
  const plugins = selectL4Plugins().links
  const targets = [
    join(repoRoot, 'test', 'fixtures', 'common', 'web-hello'),
    ...plugins.map(plugin => plugin.dir),
  ]
  for (const target of targets) {
    await runDsh(
      context,
      `install-link-${lastSegment(target)}`,
      ['plugin', '--profile', WEB_PROFILE, 'add', target],
      context.home,
      context.options.timeoutMs,
    )
  }

  const profile = readProfile(context.home)
  const dependencies = isRecord(profile['dependencies']) ? profile['dependencies'] : {}
  const bundles = readBundles(profile)
  for (const name of ['@mbda9091/web-hello', ...plugins.map(plugin => plugin.packageName)]) {
    const spec = dependencies[name]
    if (typeof spec !== 'string' || !spec.toLowerCase().startsWith('link:')) {
      throw new Error(`${name} is not a link: dependency (got ${JSON.stringify(spec)})`)
    }
    if (!bundles.includes(name)) throw new Error(`${name} is missing from dsh.profile.bundles`)
  }

  const rows = parseRows(await dumpConfig(context, 'dump-link', context.home))
  assertRow(rows, 'web-hello', '@mbda9091/web-hello')
  for (const plugin of plugins) assertRow(rows, plugin.dirName, plugin.packageName)
  return 'link install + rows enabled'
}

export async function installMismatch(context: L4Context): Promise<string> {
  await runDsh(
    context,
    'install-mismatch',
    ['plugin', '--profile', WEB_PROFILE, 'add', join(repoRoot, 'test', 'fixtures', 'common', 'target-mismatch')],
    context.home,
    context.options.timeoutMs,
  )
  const rows = parseRows(await dumpConfig(context, 'dump-mismatch', context.home))
  assertRow(rows, 'target-mismatch', '@mbda9091/target-mismatch')
  return 'mismatched fixture installed; failure asserted at runtime'
}

export async function installTarball(context: L4Context): Promise<string> {
  const plugin = selectL4Plugins().tarball
  const home = join(context.runDir, 'dsh-home-tarball')
  context.tarballHome = home
  await initProfile(context, 'profile-init-tarball', home)

  const pnpm = configuredPnpm(context.settings)
  const packDir = join(context.artifactDir, 'tarball')
  mkdirSync(packDir, { recursive: true })
  const pack = await runToFilesAsync(process.execPath, [pnpm, 'pack', '--pack-destination', packDir], {
    cwd: plugin.dir,
    signal: context.signal,
    env: childEnv(context, home),
    timeoutMs: context.options.timeoutMs,
    stdoutPath: join(context.logDir, 'pack.out.log'),
    stderrPath: join(context.logDir, 'pack.err.log'),
  })
  if (pack.status !== 0) {
    throw new Error(`pnpm pack exited with ${pack.status}\nstdout:\n${pack.stdout.trim()}\nstderr:\n${pack.stderr.trim()}`)
  }

  const tarballs = readdirSync(packDir)
    .filter((name) => name.endsWith('.tgz'))
    .map((name) => join(packDir, name))
  if (tarballs.length !== 1) throw new Error(`expected exactly one packed tarball in ${packDir}, found ${tarballs.length}`)
  const tarball = tarballs[0]
  if (tarball === undefined) throw new Error('packed tarball path is missing')

  await runDsh(context, 'install-tarball', ['plugin', '--profile', WEB_PROFILE, 'add', tarball], home, context.options.timeoutMs)

  const profile = readProfile(home)
  const dependencies = isRecord(profile['dependencies']) ? profile['dependencies'] : {}
  const spec = dependencies[plugin.packageName]
  if (typeof spec !== 'string' || !/\.tgz$/i.test(spec)) {
    throw new Error(`${plugin.packageName} is not installed from a tarball (got ${JSON.stringify(spec)})`)
  }
  if (!readBundles(profile).includes(plugin.packageName)) {
    throw new Error(`${plugin.packageName} is missing from dsh.profile.bundles`)
  }

  const installed = join(home, 'profiles', WEB_PROFILE, 'node_modules', ...plugin.packageName.split('/'))
  if (!existsSync(installed)) throw new Error(`tarball install did not create ${installed}`)
  if (lstatSync(installed).isSymbolicLink()) {
    throw new Error(`${installed} is still a link; the stable install did not copy files`)
  }

  assertRow(parseRows(await dumpConfig(context, 'dump-tarball', home)), plugin.dirName, plugin.packageName)
  return `${plugin.packageName} tarball install is a real copy (${lastSegment(tarball)})`
}

/** Start `dsh web`, run the assertions, then stop it and prove the port closed. */
export async function dumpConfig(context: L4Context, label: string, home: string): Promise<string> {
  return (await runDsh(context, label, ['--profile', WEB_PROFILE, '--dump-config'], home)).stdout
}

function readProfile(home: string): Record<string, unknown> {
  const path = join(home, 'profiles', WEB_PROFILE, 'package.json')
  if (!existsSync(path)) throw new Error(`profile manifest not found: ${path}`)
  const manifest = readJson(path)
  if (!isRecord(manifest)) throw new Error(`profile manifest is not an object: ${path}`)
  return manifest
}

function readBundles(profile: Record<string, unknown>): string[] {
  const dsh = isRecord(profile['dsh']) ? profile['dsh'] : undefined
  const section = isRecord(dsh?.['profile']) ? dsh['profile'] : undefined
  return stringArray(section?.['bundles'])
}

/** Parse the flat loader rows printed by `--dump-config`. */
export function parseRows(config: string): Map<string, Row> {
  const lines = config.split(/\r?\n/)
  const rows = new Map<string, Row>()
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*- id:\s*(\S+)\s*$/.exec(lines[index] ?? '')
    if (match === null) continue
    const id = match[1]
    if (id === undefined) continue

    let name = ''
    let disabled = false
    for (let inner = index + 1; inner < lines.length; inner += 1) {
      const line = lines[inner] ?? ''
      if (/^\s*- id:/.test(line) || /^#/.test(line)) break
      const nameMatch = /^\s+name:\s*'([^']*)'/.exec(line)
      if (nameMatch !== null) name = nameMatch[1] ?? ''
      if (/^\s+disabled:\s*true\s*$/.test(line)) disabled = true
    }
    rows.set(id, { name, disabled })
  }
  return rows
}

export function assertRow(rows: Map<string, Row>, id: string, name: string): void {
  const row = rows.get(id)
  if (row === undefined) throw new Error(`loader row '${id}' is missing from --dump-config`)
  if (row.name !== name) {
    throw new Error(`loader row '${id}' has name ${JSON.stringify(row.name)}, expected ${JSON.stringify(name)}`)
  }
  if (row.disabled) throw new Error(`loader row '${id}' is disabled`)
}

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] ?? path
}
