import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { loadArtifacts, type ArtifactSet } from '../pack/artifacts.js'
import { safeConfigPath } from '../shared/fs-safety.js'
import { publishedBatch } from '../pack/install-cache.js'
import { isRecord, readJson, readText } from '../shared/json.js'
import { isTargetCompatible } from '../repo/targets.js'
import { assertComplete, plannedChecks, supportsReal, type Report, type Scope } from './verification.js'

type Binding = NonNullable<Report['artifact']>
type Identity = Binding['packages'][number]
type Platform = Report['platform']

/** Current publications identify the bytes. Only the latest verification chooses the delivery batch. */
export function currentPackage(root: string, name: string, version: string): Identity {
  const directory = join(root, 'dist/current')
  safeConfigPath(root, directory)
  const scopes = existsSync(directory) ? readdirSync(directory).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)) : []
  let found: Identity | undefined
  for (const scope of ['all', ...scopes]) {
    if (scope !== 'all' && !scope.split('+').some(id => `@mbda9091/${id}` === name)) continue
    const set = publishedBatch(root, scope)
    if (set?.manifest.version !== 2) continue
    const pkg = set.manifest.packages.find(item => item.name === name && item.version === version)
    if (!pkg) continue
    if (found && found.sha256 !== pkg.sha256) throw new Error(`conflicting published bytes for ${name}@${version}`)
    found = { name, version, sha256: pkg.sha256 }
  }
  if (!found) throw new Error(`no current published package for ${name}@${version}`)
  return found
}

function runDirectory(root: string, run: string, registered: boolean): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(run) || run === 'latest') throw new Error('invalid verification run ID')
  const dir = join(root, registered ? 'dist/verification' : '.tmp/tests', run)
  safeConfigPath(root, dir)
  return dir
}

function latest(root: string, platform: Platform, dsh: string, sha256: string): string {
  if (!['linux', 'mac'].includes(platform) || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(dsh) || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('invalid verification platform, host or SHA-256')
  }
  const path = join(root, 'dist/verification/latest', platform, dsh, sha256)
  safeConfigPath(root, path)
  return path
}

/** Same-directory rename replaces a pointer; link publishes a complete report only if absent. */
function publish(path: string, content: string, replace: boolean): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}`
  try {
    writeFileSync(temp, content, { flag: 'wx' })
    if (replace) renameSync(temp, path)
    else linkSync(temp, path)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

function binding(set: ArtifactSet, scope: Scope, platform: Platform, dsh: string): Binding {
  const { manifest } = set
  if (manifest.version !== 2 || manifest.tools.dsh !== dsh) throw new Error('verification requires a published batch for the selected DSH')
  const compatible = manifest.packages.filter(item => isTargetCompatible(item, { surface: 'web', platform }))
  if (!scope.real.length || compatible.length !== scope.real.length) throw new Error('verification scope differs from published targets')
  const packages = scope.real.map(id => {
    const item = compatible.find(pkg => pkg.name === `@mbda9091/${id}`)
    if (!item || !supportsReal(id, item.client)) {
      throw new Error(`missing or unsupported verification target: ${id}`)
    }
    return { name: item.name, version: item.version, sha256: item.sha256 }
  })
  return { batch: manifest.batch, manifestSha256: set.hash, packages }
}

/** Caller holds work then artifact locks. Never roll back already advanced pointers on partial failure. */
export function registerVerification(set: ArtifactSet, scope: Scope, platform: Platform, dsh: string, run: string): Binding {
  plannedChecks(scope) // validate the requested scope before advancing any pointers
  const dir = runDirectory(set.root, run, true)
  const current = loadArtifacts(set.root, set.path, false)
  if (current.hash !== set.hash) throw new Error('artifact manifest changed before verification')
  const artifact = binding(current, scope, platform, dsh)
  mkdirSync(dirname(dir), { recursive: true })
  mkdirSync(dir)
  for (const pkg of artifact.packages) publish(latest(set.root, platform, dsh, pkg.sha256), run, true)
  return artifact
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}

/** Decode on-disk data before using any of its values in paths or scope expansion. */
function assertPassed(value: unknown): asserts value is Report & { artifact: Binding; dsh: string } {
  if (!isRecord(value) || value.version !== 3 || value.status !== 'passed' || !timestamp(value.startedAt) ||
      !timestamp(value.finishedAt) || value.startedAt > value.finishedAt || (value.platform !== 'linux' && value.platform !== 'mac') ||
      typeof value.node !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(value.node) || typeof value.dsh !== 'string' ||
      !isRecord(value.scope) || !Array.isArray(value.checks) || !value.checks.every(isRecord) ||
      !isRecord(value.artifact) || typeof value.artifact.batch !== 'string' || !/^[a-f0-9-]{36}$/.test(value.artifact.batch) ||
      typeof value.artifact.manifestSha256 !== 'string' || !Array.isArray(value.artifact.packages) || value.diagnostics !== undefined) {
    throw new Error('expected a complete, passed v3 verification report')
  }
  assertComplete(value as Report)
}

function verifiedBatch(root: string, report: Report & { artifact: Binding; dsh: string }): ArtifactSet {
  const path = join(root, 'dist/batches', report.artifact.batch, 'manifest.json')
  const set = loadArtifacts(root, path, false)
  if (!isDeepStrictEqual(report.artifact, binding(set, report.scope, report.platform, report.dsh))) {
    throw new Error('verification report does not match the published manifest and package bytes')
  }
  return set
}

/** Failed work before registration and unit-only runs never modify delivery evidence. */
export function writeReport(root: string, run: string, report: Report): string {
  const path = join(runDirectory(root, run, !!report.artifact), 'report.json')
  safeConfigPath(root, path)
  if (report.status !== 'failed' && (report.scope.real.length || report.artifact)) {
    assertPassed(report)
    verifiedBatch(root, report)
    for (const pkg of report.artifact.packages) {
      if (readText(latest(root, report.platform, report.dsh, pkg.sha256)) !== run) throw new Error('verification run not registered')
    }
  } else if (report.status !== 'failed') assertComplete(report)
  publish(path, JSON.stringify(report, null, 2) + '\n', false)
  return path
}

/** Re-read under both locks for installation. A preview does not grant permission to reuse a result. */
export function readVerifiedPackage(root: string, target: Identity, platform: Platform, dsh: string) {
  const pointer = latest(root, platform, dsh, target.sha256)
  if (!lstatSync(pointer).isFile()) throw new Error('invalid verification pointer')
  const run = readText(pointer)
  const path = join(runDirectory(root, run, true), 'report.json')
  safeConfigPath(root, path)
  if (!lstatSync(path).isFile()) throw new Error('invalid verification report path')
  const report = readJson(path)
  assertPassed(report)
  if (report.platform !== platform || report.dsh !== dsh) throw new Error('verification environment mismatch')
  const set = verifiedBatch(root, report)
  if (!report.artifact.packages.some(pkg => pkg.name === target.name && pkg.version === target.version && pkg.sha256 === target.sha256)) {
    throw new Error(`verification does not cover ${target.name}@${target.version}`)
  }
  return { run, report, set }
}
