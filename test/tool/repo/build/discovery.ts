import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from '../../../../tool/.build/test/harness/tmp.js'

// Independent consumer: do not use the build pipeline's plugin discovery.
interface PackageUnderTest {
  readonly dirName: string
  readonly dir: string
  readonly manifest: Record<string, unknown>
  readonly dsh: Record<string, unknown>
  readonly name: string
  readonly surfaces: string[]
  readonly platforms: string[]
  readonly patchPath: string
  readonly preset?: Record<string, unknown>
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'common'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

export function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function record(value: unknown, label: string): Record<string, unknown> {
  assert.ok(isRecord(value), `${label} must be an object`)
  return value
}

export function discover(): PackageUnderTest[] {
  const plugins: PackageUnderTest[] = []
  for (const entry of readdirSync(join(repoRoot, 'plugins'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue
    const dir = join(repoRoot, 'plugins', entry.name)
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) continue

    const manifest = record(readJson(manifestPath), manifestPath)
    const dsh = manifest['dsh']
    if (!isRecord(dsh) || dsh['bundle'] === undefined || dsh['bundle'] === null) continue

    const bundle = record(dsh['bundle'], `${entry.name}.dsh.bundle`)
    assert.equal(typeof bundle['patch'], 'string', `${entry.name}: dsh.bundle.patch must be a string`)
    const targets = record(dsh['targets'], `${entry.name}.dsh.targets`)
    const metadata = manifest['dshPlugin']
    const preset = isRecord(metadata) && metadata['preset'] !== undefined ? record(metadata['preset'], `${entry.name}.dshPlugin.preset`) : undefined

    plugins.push({
      dirName: entry.name,
      dir,
      manifest,
      dsh,
      name: typeof manifest['name'] === 'string' ? manifest['name'] : '',
      surfaces: stringArray(targets['surfaces']),
      platforms: stringArray(targets['platforms']),
      patchPath: join(dir, bundle['patch'] as string),
      preset,
    })
  }
  return plugins.sort((left, right) => (left.dirName < right.dirName ? -1 : left.dirName > right.dirName ? 1 : 0))
}
