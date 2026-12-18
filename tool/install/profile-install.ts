import { checkInstallHost } from './install-host.js'
import { commitProfilePatch, planProfilePatch, packageDefaults } from './profile-patch.js'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { artifactLock, assertArtifactsUnchanged, assertConsumed, type ArtifactSet, type Artifact } from '../pack/artifacts.js'
import { checkInstalledPackage } from '../pack/artifact-package.js'
import { currentPackage, readVerifiedPackage } from '../test/verification-store.js'
import { configuredPnpm, commandEnv, commandScratch } from '../command-context.js'
import type { CommandContext } from '../command-context.js'
import { runToFilesAsync } from '../shared/exec.js'
import { writePnpmShim } from '../shared/pnpm.js'
import { isTargetCompatible } from '../repo/targets.js'
import { digest, safeConfigPath } from '../shared/fs-safety.js'
import { inspectTarget } from './formal-target.js'
import { redactLaunchTokens } from '../shared/redaction.js'
import { discoverPlugins, requirePlugin } from '../repo/plugins.js'
import { parseDocument } from 'yaml'
import { isRecord } from '../shared/json.js'
import { archiveArtifacts, archiveLocation, saveDailyReceipt } from './daily-archive.js'
import { plainPath, separateDaily } from './daily-contract.js'
import { homedir } from 'node:os'
import { validateDevelopmentPaths } from '../dev/development.js'
import { withTestSession } from '../test/test-storage.js'

export function checkDeliveryLock(directory: string, name: string, archive: string): void {
  const doc = parseDocument(readFileSync(join(directory, 'pnpm-lock.yaml'), 'utf8'))
  if (doc.errors.length) throw new Error('invalid delivered lockfile')
  const lock = doc.toJS()
  const dependency = lock?.importers?.['.']?.dependencies?.[name]
  const location = (spec: unknown) => typeof spec === 'string' && spec.startsWith('file:') && resolve(directory, spec.slice(5)) === archive
  if (!location(dependency?.specifier) || !location(dependency?.version)) throw new Error(`stale lockfile resolution: ${name}`)
  const record = lock.packages?.[`${name}@${dependency.version}`]
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64')
  if (!record?.resolution || !location(record.resolution.tarball) || record.resolution.integrity !== integrity || !lock.snapshots?.[`${name}@${dependency.version}`]) throw new Error(`lockfile does not resolve delivered archive: ${name}`)
}

export interface DeliveryPackage {
  name: string; sha256: string; selected: boolean; reason: string
  status: 'skipped' | 'not-attempted' | 'installing' | 'installed' | 'failed'
  stage: string; archive?: string; actual?: string; spec?: string
  bundle: 'unconfirmed' | 'registered'; loaded: 'unconfirmed' | 'restart-required' | 'failed'
  row: 'unconfirmed' | 'configured' | 'failed'
  capability: 'unverified'; warnings: string[]; error?: string
  before?: { spec: string | null; actual: string | null }
}
export interface DeliveryReport {
  version: 1; batch: string; manifestSha256: string; startedAt: string; finishedAt?: string
  status: 'installing' | 'installed' | 'needs-attention' | 'failed'; target: ReturnType<typeof inspectTarget>['target']
  identity: ReturnType<typeof inspectTarget>['identity']; host: string; packages: DeliveryPackage[]; error?: string
  packageConfiguration: 'system'
  configuration?: { status: string; path: string; added: string[]; preserved: string[]; backup?: string | null }
}

/** CLI output is diagnostics, never positive evidence of runtime activation. */
export function deliveryDiagnostics(output: string): { warnings: string[]; loaded: DeliveryPackage['loaded'] } {
  const text = redactLaunchTokens(output).replace(/\u001b\[[0-9;]*m/g, '')
  return { warnings: text.split(/\r?\n/).filter(line => /\bwarn(?:ing)?s?\b/i.test(line) && !/warnings\s*[:=]\s*\[\s*\]/i.test(line)),
    loaded: /(?:slot entry crashed|load(?:ing)?[- ]failed|application\s*[:=]\s*failed|status\s*[:=]\s*(?:failed|overridden))/i.test(text) ? 'failed'
      : /restart-required/i.test(text) ? 'restart-required' : 'unconfirmed' }
}

type Preset = { id: string; name: string }
const presetModule = '@deepseek-ai/dsh-agent-preset'

function targetRows(output: string, name: string, preset?: Preset) {
  const doc = parseDocument(output)
  if (doc.errors.length) throw new Error('cannot parse composed target rows')
  const rows: Record<string, unknown>[] = []
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit)
    else if (isRecord(value)) {
      if (value.id === name.split('/').at(-1) || (preset && value.name === presetModule && isRecord(value.config) && value.config.id === preset.id)) rows.push(value)
      if (Array.isArray(value.group)) visit(value.group)
      if (value.group === true && Array.isArray(value.config)) visit(value.config)
    }
  }
  visit(doc.toJS())
  return rows
}

function matchesRow(row: Record<string, unknown>, name: string, preset?: Preset) {
  if (row.id !== name.split('/').at(-1)) return false
  if (!preset) return row.name === name
  return row.name === presetModule && isRecord(row.config) && row.config.id === preset.id && row.config.name === preset.name
    && Array.isArray(row.config.plugins) && row.config.plugins.length > 0
}

export function checkPresetAvailability(output: string, name: string, preset: Preset, upgrade: boolean): void {
  const rows = targetRows(output, name, preset)
  if (rows.length && !(upgrade && rows.length === 1 && matchesRow(rows[0]!, name, preset))) {
    throw new Error(`preset or loader id already occupied: ${preset.id} (${name})`)
  }
}

export function checkDeliveryRow(output: string, name: string, preset?: Preset): void {
  const rows = targetRows(output, name, preset)
  if (rows.length !== 1 || !matchesRow(rows[0]!, name, preset) || (rows[0]!.disabled !== undefined && rows[0]!.disabled !== false)) throw new Error(`target row missing, overridden or disabled: ${name}`)
}

export interface ProfileInstallOptions { only?: string | undefined; dryRun: boolean; archiveRoot?: string | undefined }
export async function runProfileInstall(options: ProfileInstallOptions, context: CommandContext, onReport?: (path: string) => void): Promise<number> {
  const run = () => install(options, context, onReport)
  return options.dryRun ? run() : withTestSession(context.root, run)
}

async function install(options: ProfileInstallOptions, context: CommandContext, onReport?: (path: string) => void): Promise<number> {
  validateDevelopmentPaths(context)
  const initial = inspectTarget(context), { directory, target, runner } = initial
  if (target.surface !== 'web') throw new Error('install supports Web only; Windows Desktop is out of scope')
  const manifestPath = join(directory, 'package.json')
  if (!existsSync(manifestPath)) throw new Error('install requires an existing profile package.json; prepare the profile yourself')
  if (!isRecord(JSON.parse(readFileSync(manifestPath, 'utf8')))) throw new Error('invalid profile package.json')
  const names = options.only?.split(',')
  const plugins = names ? names.map(name => requirePlugin(context.root, name.replace(/^@mbda9091\//, ''))) : discoverPlugins(context.root)
  if (names && (!names.length || new Set(names).size !== names.length || names.some(n => !plugins.some(p => p.packageName === n)))) throw new Error('--only requires unique known plugin package names')
  const selected = plugins.filter(p => isTargetCompatible(p, target))
  if (!selected.length || names && selected.length !== names.length) throw new Error('no compatible plugins or incompatible --only selection')
  if (options.archiveRoot && !isAbsolute(options.archiveRoot)) throw new Error('--archive-root must be absolute')
  const archiveRoot = resolve(options.archiveRoot ?? join(homedir(), '.local/share/dsh-plugin/releases'))
  archiveLocation(context.root, target.home, archiveRoot)
  const lock = join(directory, '.mbda9091-install.lock'); plainPath(lock)
  const { root } = context, { platform } = target
  if (platform === 'windows') throw new Error('no verification for this platform; use Linux or macOS')
  const pnpm = configuredPnpm(context)
  const retry = (id: string) => `in the matching environment run node tool/dev.mjs test real ${id}`
  const host = await checkInstallHost(context).catch(error => { throw new Error(`${error}; ${retry(selected[0]!.dirName)}`) })
  const lookup = () => selected.map(p => {
    try {
      const identity = currentPackage(root, p.packageName, p.version)
      const { run, set } = readVerifiedPackage(root, identity, platform, host)
      return { ...identity, run, set }
    } catch (error) {
      throw new Error(`${error}; ${retry(p.dirName)}`)
    }
  })
  const accepted = lookup()
  // A bulk install can consume several independently verified batches.
  const batches = new Map(accepted.map(p => [p.set.path, p.set]))
  const groups = [...batches.values()].map(set => ({ set,
    items: set.manifest.packages.filter(a => accepted.some(p => p.set.path === set.path && p.name === a.name)) }))
  const recheck = () => {
    if (JSON.stringify(inspectTarget(context).identity) !== JSON.stringify(initial.identity)) throw new Error('target identity changed')
    for (const [i, p] of lookup().entries()) {
      if (p.run !== accepted[i]!.run || p.set.hash !== accepted[i]!.set.hash) throw new Error(`verification changed for ${p.name}`)
    }
  }
  const plan = planProfilePatch(directory, accepted.map(({ set, name }) => packageDefaults(set.packages.get(name)!)))
  for (const { set, items } of groups) archiveArtifacts(set, items, archiveRoot, target.home, true)
  console.log(JSON.stringify({ profile: directory, packages: accepted.map(({ set, ...p }) => ({ ...p, batch: set.manifest.batch, verification: 'passed' })),
    configuration: plan.path, added: plan.added, preserved: plan.preserved, archiveRoot, dryRun: options.dryRun }))
  if (options.dryRun) return 0
  const release = artifactLock(root)
  try {
    recheck()
    writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 })
    try {
      for (const { set, items } of groups) {
        const code = await deliver(set, items)
        if (code) return code
      }
      return 0
    } finally { unlinkSync(lock) }
  } finally { release() }

  async function deliver(set: ArtifactSet, selected: Artifact[]) {
    const patchPlan = planProfilePatch(directory, selected.map(p => packageDefaults(set.packages.get(p.name)!)))
    using work = commandScratch(context, 'install')
    const scratch = work.path
    writePnpmShim(scratch, pnpm)
    const env: NodeJS.ProcessEnv = { ...commandEnv(context), ...runner.env, ...work.env }
    for (const key of Object.keys(env)) if (/^DSH_/i.test(key)) delete env[key]
    env.DSH_HOME = initial.target.home; env.DSH_PROFILE = initial.target.profile; env.DSH_PROFILE_DIR = directory
    env.PATH = `${scratch}${delimiter}${env.PATH ?? ''}`
    const packages: DeliveryPackage[] = set.manifest.packages.map(p => ({ name: p.name, sha256: p.sha256, selected: selected.includes(p),
      reason: selected.includes(p) ? 'selected' : isTargetCompatible(p, target) ? 'not selected by --only' : 'incompatible surface/platform',
      status: selected.includes(p) ? 'not-attempted' : 'skipped', stage: 'preflight', bundle: 'unconfirmed', row: 'unconfirmed', loaded: 'unconfirmed', capability: 'unverified', warnings: [] }))
    const beforeManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const p of packages.filter(p => p.selected)) {
      let actual: string | null = null
      try { actual = realpathSync(join(directory, 'node_modules', p.name)) } catch { /* absent before install */ }
      p.before = { spec: typeof beforeManifest.dependencies?.[p.name] === 'string' ? redactLaunchTokens(beforeManifest.dependencies[p.name]) : null, actual }
    }
    const base = join(context.root, 'dist/consumption'); safeConfigPath(context.root, base); mkdirSync(base, { recursive: true })
    const receipt = mkdtempSync(join(base, 'run-'))
    const report: DeliveryReport = { version: 1, batch: set.manifest.batch, manifestSha256: set.hash, startedAt: new Date().toISOString(), status: 'installing', target: initial.target, identity: initial.identity, host, packageConfiguration: 'system', packages }
    report.configuration = { status: 'pending', path: patchPlan.path, added: patchPlan.added, preserved: patchPlan.preserved }
    const reportPath = join(receipt, 'report.json'), candidate = join(receipt, 'report.next.json')
    const save = () => {
      safeConfigPath(context.root, reportPath); writeFileSync(candidate, JSON.stringify(report, null, 2) + '\n'); renameSync(candidate, reportPath)
      archiveLocation(root, target.home, archiveRoot); saveDailyReceipt(archiveRoot, basename(receipt), report)
    }
    const verifyFiles = () => {
      if (JSON.stringify(inspectTarget(context).identity) !== JSON.stringify(initial.identity)) throw new Error('target real paths changed during delivery')
      assertArtifactsUnchanged(set)
      archiveLocation(root, target.home, archiveRoot)
      for (const p of packages) if (p.selected && p.archive) { plainPath(p.archive); if (digest(readFileSync(p.archive)) !== p.sha256) throw new Error('external archive changed during delivery') }
    }
    save(); onReport?.(reportPath)
    let active: DeliveryPackage | undefined
    try {
      recheck()
      const archived = archiveArtifacts(set, selected, archiveRoot, target.home)
      for (const p of selected) packages.find(r => r.name === p.name)!.archive = archived.get(p.name)!
      save()
      for (const [index, p] of selected.entries()) {
        active = packages.find(r => r.name === p.name)!
        active.status = 'installing'
        const execute = async (stage: string, command: string, args: string[], cwd: string) => {
          verifyFiles(); active!.stage = stage; save()
          const result = await runToFilesAsync(command, args, { cwd, env, timeoutMs: 120_000,
            stdoutPath: join(scratch, `${index}-${stage}.out`), stderrPath: join(scratch, `${index}-${stage}.err`) })
          const diagnostic = deliveryDiagnostics(result.stdout + '\n' + result.stderr)
          active!.warnings.push(...diagnostic.warnings)
          if (active!.loaded !== 'failed' && diagnostic.loaded !== 'unconfirmed') active!.loaded = diagnostic.loaded
          assertConsumed(set, p, active!.archive!)
          if (result.status !== 0 || result.timedOut) throw new Error(`${stage} failed (${result.status}); inspect ${reportPath}`)
          return result
        }
        const preset = set.packages.get(p.name)!.preset
        if (preset) {
          const before = await execute('preset-check', runner.command, runner.build(['--profile', initial.target.profile, '--dump-config']), scratch)
          const installed = join(directory, 'node_modules', p.name, 'package.json')
          const previous = beforeManifest.dependencies?.[p.name] && existsSync(installed) ? JSON.parse(readFileSync(installed, 'utf8')) : undefined
          const registered = beforeManifest.dsh?.profile?.bundles
          checkPresetAvailability(before.stdout, p.name, preset, Array.isArray(registered) && registered.includes(p.name)
            && previous?.name === p.name && previous.dshPlugin?.preset?.id === preset.id)
        }
        await execute('add', runner.command, runner.build(['plugin', '--profile', initial.target.profile, 'add', active.archive!]), scratch)
        await execute('update', process.execPath, [pnpm, 'update', p.name], directory)
        verifyFiles(); active.stage = 'verify-files'; save()
        active.actual = checkInstalledPackage(set.packages.get(p.name)!, directory, context.root)
        separateDaily(active.actual, [context.root])
        const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
        const spec: string = manifest.dependencies[p.name]
        active.spec = spec
        if (!spec.startsWith('file:') || resolve(directory, spec.slice(5)) !== active.archive) throw new Error(`dependency spec does not reference delivered snapshot: ${p.name}`)
        checkDeliveryLock(directory, p.name, active.archive!)
        active.bundle = 'registered'; active.status = 'installed'
        const composed = await execute('rows', runner.command, runner.build(['--profile', initial.target.profile, '--dump-config']), scratch)
        try { checkDeliveryRow(composed.stdout, p.name, preset); active.row = 'configured' }
        catch (error) { active.row = 'failed'; throw error }
        active.stage = 'complete'; save()
        if (active.loaded === 'failed') throw new Error(`host reported loading failure: ${p.name}`)
      }
      verifyFiles()
      report.configuration!.backup = commitProfilePatch(patchPlan)
      report.configuration!.status = 'generated; explicit user loading required'
      report.status = packages.some(p => p.warnings.length || p.loaded === 'failed') ? 'needs-attention' : 'installed'
    } catch (error) {
      const message = redactLaunchTokens(error instanceof Error ? error.message : 'delivery failed')
      if (active) { if (active.status !== 'installed') active.status = 'failed'; active.error = message }
      report.error = message; report.status = 'failed'
    } finally {
      report.finishedAt = new Date().toISOString(); save()
      console.log(`delivery report: ${reportPath}\n${report.status}; runtime rows/loading unconfirmed unless diagnostics report failure/restart; capability unverified. No automatic restart or rollback.`)
    }
    return report.status === 'installed' ? 0 : 1
  }
}
