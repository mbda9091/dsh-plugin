import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, readJson, stringArray } from '../shared/json.js'

/** An active bundle package under plugins/, declaring dsh.bundle. */
export interface Plugin {
  readonly dirName: string
  readonly dir: string
  readonly packageName: string
  readonly version: string
  readonly manifest: Record<string, unknown>
  readonly dsh: Record<string, unknown>
  readonly surfaces: string[]
  readonly platforms: string[]
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'common'])

/** Explicit opt-in only; a missing Host entry is never a preset declaration. */
export function isPresetPackage(manifest: unknown): boolean {
  return isRecord(manifest) && isRecord(manifest.dshPlugin) && 'preset' in manifest.dshPlugin
}

/**
 * Only plugins/ participates. Archived packages and repository tools never do.
 */
export function discoverPlugins(repo: string, only?: string): Plugin[] {
  const plugins: Plugin[] = []
  const base = join(repo, 'plugins')
  if (!existsSync(base)) return plugins
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (only !== undefined && entry.name !== only) continue
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue

    const dir = join(base, entry.name)
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) continue

    const manifest = readJson(manifestPath)
    if (!isRecord(manifest)) continue

    const dsh = manifest['dsh']
    if (!isRecord(dsh) || dsh['bundle'] === undefined || dsh['bundle'] === null) continue
    // IDs become task selectors and scope filenames. Never alias a multi-package or repository pointer.
    if (entry.name === 'all' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) {
      throw new Error(`invalid or reserved plugin id: ${entry.name}`)
    }

    const targets = dsh['targets']
    plugins.push({
      dirName: entry.name,
      dir,
      packageName: typeof manifest['name'] === 'string' ? manifest['name'] : entry.name,
      version: typeof manifest['version'] === 'string' ? manifest['version'] : '',
      manifest,
      dsh,
      surfaces: isRecord(targets) ? stringArray(targets['surfaces']) : [],
      platforms: isRecord(targets) ? stringArray(targets['platforms']) : [],
    })
  }

  // Directory order is filesystem-dependent; catalog rows need stable ordering.
  return plugins.sort((left, right) => compare(left.dirName, right.dirName))
}

export function requirePlugin(repo: string, id: string): Plugin {
  const [plugin] = discoverPlugins(repo, id)
  if (!plugin || plugin.packageName !== `@mbda9091/${id}`) throw new Error(`unknown plugin: ${id}`)
  return plugin
}

/** Code-unit comparison, so results never depend on the host locale. */
export function compare(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}
