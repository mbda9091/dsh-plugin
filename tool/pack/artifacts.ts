import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { digest, safeConfigPath } from '../shared/fs-safety.js'
import { runToFiles } from '../shared/exec.js'
import { readPackage } from './artifact-package.js'
import type { PackageContent } from './artifact-package.js'

export interface SourceState { commit: string | null; dirty: string; sha256: string; files: Record<string, string>; build: string | null }
export interface Artifact { path: string; name: string; version: string; sha256: string; surfaces: string[]; platforms: string[]; client: boolean; files: Record<string, string> }
export interface ArtifactManifest { version: 1 | 2; scope?: string; reusedFrom?: string; batch: string; createdAt: string; source: SourceState; fingerprint?: Record<string, string>; tools: { node: string; pnpm: string; dsh?: string }; packages: Artifact[] }
export interface ArtifactSet { root: string; path: string; hash: string; manifest: ArtifactManifest; packages: Map<string, PackageContent>; fixed?: boolean }
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

export function sourceState(root: string, scope = 'all'): SourceState {
  const base = join(root, '.tmp/artifact-source'); safeConfigPath(root, base); mkdirSync(base, { recursive: true })
  const scratch = mkdtempSync(join(base, 'read-'))
  const git = (args: string[]) => {
    const result = runToFiles('git', ['-C', root, ...args], { timeoutMs: 30_000, stdoutPath: join(scratch, 'out'), stderrPath: join(scratch, 'err') })
    if (result.status !== 0) throw new Error(`cannot capture source state: ${result.stderr}`)
    return result.stdout
  }
  try {
    let commit: string | null = null, dirty = 'no git metadata', paths: string[] = []
    if (existsSync(join(root, '.git'))) {
      commit = git(['rev-parse', 'HEAD']).trim(); dirty = git(['status', '--porcelain=v1', '--untracked-files=all'])
      paths = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean)
    } else {
      const walk = (dir: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || ['node_modules', 'lib', 'dist', 'simulated-user'].includes(entry.name) || entry.name === 'local.json') continue
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path); else paths.push(relative(root, path).replaceAll('\\', '/'))
      } }; walk(root)
    }
    const files: Record<string, string> = {}
    const selected = scope === 'all' ? undefined : new Set(scope.split('+'))
    for (const path of [...new Set(paths)].sort()) {
      if (selected && path.startsWith('plugins/') && !path.startsWith('plugins/common/') && !selected.has(path.split('/')[1]!)) continue
      const absolute = join(root, path)
      files[path] = !existsSync(absolute) ? 'deleted' : lstatSync(absolute).isSymbolicLink() ? `link:${readlinkSync(absolute)}` : digest(readFileSync(absolute))
    }
    const marker = join(root, 'dist/build-generation')
    return { commit, dirty, files, sha256: digest(JSON.stringify(files)), build: existsSync(marker) ? readFileSync(marker, 'utf8') : null }
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

export function artifactLock(root: string): () => void {
  const dist = join(root, 'dist'); safeConfigPath(root, dist); mkdirSync(dist, { recursive: true })
  const path = join(dist, '.artifact-lock'); safeConfigPath(root, path)
  try { writeFileSync(path, json({ pid: process.pid, createdAt: new Date().toISOString() }), { flag: 'wx' }) }
  catch { throw new Error(`artifact operation locked: ${path}; stop the owning process before removing a stale lock`) }
  return () => rmSync(path)
}

export function newBatch(root: string): { batch: string; directory: string } {
  const batch = randomUUID(), directory = join(root, 'dist/batches', batch)
  safeConfigPath(root, directory); mkdirSync(directory, { recursive: true })
  return { batch, directory }
}
export function currentPointer(root: string, scope = 'all'): string {
  if (!/^[a-z0-9-]+(?:\+[a-z0-9-]+)*$/.test(scope)) throw new Error('invalid artifact scope')
  const path = join(root, 'dist', scope === 'all' ? 'current.json' : `current/${scope}.json`)
  safeConfigPath(root, path)
  return path
}
export function publishManifest(root: string, manifest: ArtifactManifest): string {
  const current = currentPointer(root, manifest.scope)
  mkdirSync(dirname(current), { recursive: true })
  if (!/^[a-f\d-]{36}$/.test(manifest.batch)) throw new Error('invalid artifact batch id')
  const path = join(root, 'dist/batches', manifest.batch, 'manifest.json')
  safeConfigPath(root, path); writeFileSync(path, json(manifest), { flag: 'wx' })
  const pointer = join(root, 'dist', `current-${manifest.batch}.json`)
  writeFileSync(pointer, json({ version: 1, batch: manifest.batch, manifest: relative(join(root, 'dist'), path).replaceAll('\\', '/') }), { flag: 'wx' })
  if (manifest.version === 2) {
    const hash = digest(json(manifest))
    readBatch(root, path, false, hash)
    // A version identifies one byte stream across all scopes, even after its pointer advances.
    // Reserve only the digest; this is never a cache or a source of installable files.
    for (const pkg of manifest.packages) {
      const guard = join(root, 'dist/versions', digest(`${pkg.name}@${pkg.version}`))
      safeConfigPath(root, guard); mkdirSync(dirname(guard), { recursive: true })
      if (!existsSync(guard)) writeFileSync(guard, pkg.sha256, { flag: 'wx' })
      else if (readFileSync(guard, 'utf8') !== pkg.sha256) throw new Error(`delivery changed without a version bump: ${pkg.name}@${pkg.version}`)
    }
    // Consumers require both a successful pointer switch and a sealed manifest.
    renameSync(pointer, current)
    writeFileSync(join(dirname(path), 'published.sha256'), hash, { flag: 'wx' })
  } else {
    renameSync(pointer, current)
  }
  return path
}
export function describeArtifact(path: string, relativePath: string): Artifact {
  const bytes = readFileSync(path)
  return artifactMetadata(relativePath, readPackage(bytes), digest(bytes))
}
export function artifactMetadata(path: string, pkg: PackageContent, sha256: string): Artifact {
  return { path, name: pkg.name, version: pkg.version, sha256, surfaces: pkg.surfaces, platforms: pkg.platforms, client: pkg.client, files: pkg.hashes }
}
export function loadArtifacts(root: string, input: string, current = true): ArtifactSet {
  return readBatch(root, input, current)
}
function readBatch(root: string, input: string, current: boolean, preparingHash?: string): ArtifactSet {
  safeConfigPath(root, join(root, 'dist/batches'))
  const path = resolve(root, input); safeConfigPath(join(root, 'dist/batches'), path)
  const bytes = readFileSync(path), manifest = JSON.parse(bytes.toString()) as ArtifactManifest
  if (![1, 2].includes(manifest.version) || !/^[a-f\d-]{36}$/.test(manifest.batch) || path !== join(root, 'dist/batches', manifest.batch, 'manifest.json')
    || !manifest.source || typeof manifest.source.sha256 !== 'string' || !Array.isArray(manifest.packages) || !manifest.packages.length) throw new Error('invalid/future artifact manifest')
  const seal = join(dirname(path), 'published.sha256')
  safeConfigPath(root, seal)
  if (manifest.version === 2) {
    if (!manifest.scope || (manifest.scope !== 'all' && manifest.scope !== manifest.packages.map(p => p.name.split('/').at(-1)).sort().join('+'))
      || !manifest.fingerprint || !manifest.tools?.dsh || !manifest.source.files || digest(JSON.stringify(manifest.source.files)) !== manifest.source.sha256
      || (preparingHash ?? readFileSync(seal, 'utf8')) !== digest(bytes)) throw new Error('invalid publication or artifact manifest changed')
  } else if (manifest.scope || existsSync(seal)) throw new Error('invalid legacy artifact manifest')
  if (current) {
    const pointer = JSON.parse(readFileSync(currentPointer(root, manifest.scope), 'utf8'))
    if (pointer.version !== 1 || pointer.batch !== manifest.batch || pointer.manifest !== `batches/${manifest.batch}/manifest.json`) throw new Error('artifact batch superseded by a new pack')
    const source = sourceState(root, manifest.scope)
    if (source.sha256 !== manifest.source.sha256 || source.commit !== manifest.source.commit || source.dirty !== manifest.source.dirty || source.build !== manifest.source.build) throw new Error('source state changed or rebuilt since pack; build and pack a new batch')
  }
  const packages = new Map<string, PackageContent>()
  for (const item of manifest.packages) {
    if (typeof item.path !== 'string' || !/^[a-z0-9._-]+\.tgz$/.test(item.path) || packages.has(item.name)) throw new Error('invalid/duplicate artifact path or name')
    const archive = join(dirname(path), item.path); safeConfigPath(root, archive)
    const bytes = readFileSync(archive)
    if (digest(bytes) !== item.sha256) throw new Error(`artifact hash changed: ${item.name}`)
    const pkg = readPackage(bytes)
    if (JSON.stringify(artifactMetadata(item.path, pkg, item.sha256)) !== JSON.stringify(item)) throw new Error(`artifact metadata/content mismatch: ${item.name}`)
    packages.set(pkg.name, pkg)
  }
  return { root, path, hash: digest(bytes), manifest, packages, fixed: !current }
}
export function assertArtifactsUnchanged(set: ArtifactSet): void {
  const next = loadArtifacts(set.root, set.path, !set.fixed)
  if (next.hash !== set.hash) throw new Error('artifact manifest changed during consumption')
}
/** Snapshot private inputs before invoking a consumer; check both sides afterwards. */
export function copyArtifact(set: ArtifactSet, item: Artifact, destination: string): string {
  assertArtifactsUnchanged(set); safeConfigPath(set.root, destination)
  mkdirSync(dirname(destination), { recursive: true })
  const bytes = readFileSync(join(dirname(set.path), item.path))
  if (digest(bytes) !== item.sha256) throw new Error('artifact changed before snapshot')
  writeFileSync(destination, bytes, { flag: 'wx' })
  return destination
}
export function assertConsumed(set: ArtifactSet, item: Artifact, path: string): void {
  if (digest(readFileSync(path)) !== item.sha256) throw new Error('artifact changed during consumption')
  assertArtifactsUnchanged(set)
}
