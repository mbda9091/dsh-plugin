import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { workspaceDsh } from '../repo/toolchain.js'
import { safeConfigPath } from '../shared/fs-safety.js'
import { isRecord } from '../shared/json.js'
import { repoRoot } from '../shared/root.js'

export interface PresetContext {
  dir: string
  dsh: ReturnType<typeof workspaceDsh>
}

// Trusted workspace build code only. Never resolve an entry supplied by a tarball.
const load = createRequire(import.meta.url)
export function generatePreset(dir: string, root = repoRoot): string {
  const entry = resolve(dir, 'build/preset.ts')
  safeConfigPath(dir, entry)
  if (!statSync(entry, { throwIfNoEntry: false })?.isFile()) throw new Error(`missing preset generator: ${entry}`)
  const plugin: unknown = load(entry)
  if (!isRecord(plugin) || typeof plugin.generate !== 'function') throw new Error(`${entry}: expected generate(context)`)
  const context: PresetContext = { dir, dsh: workspaceDsh(root) }
  const patch: unknown = plugin.generate(context)
  if (typeof patch !== 'string' || !patch.trim()) throw new Error(`${entry}: expected non-empty patch text`)
  return patch
}
