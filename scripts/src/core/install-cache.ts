import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { currentPointer, loadArtifacts, type Artifact, type ArtifactSet } from './artifacts.js'

/** Read published bytes, not a source cache. A broken current publication is fatal. */
export function publishedBatch(root: string, scope: string): ArtifactSet | undefined {
  const path = currentPointer(root, scope)
  if (!existsSync(path)) return undefined
  const pointer = JSON.parse(readFileSync(path, 'utf8'))
  if (pointer.version !== 1 || !/^[a-f\d-]{36}$/.test(pointer.batch) || pointer.manifest !== `batches/${pointer.batch}/manifest.json`) {
    throw new Error('invalid current artifact pointer')
  }
  const set = loadArtifacts(root, join(root, 'dist', pointer.manifest), false)
  if ((set.manifest.scope ?? 'all') !== scope) throw new Error('published batch has a different scope')
  return set
}

/** Compare the selected output, never the unrelated working tree or build generation. */
export function sameDelivery(previous: ArtifactSet | undefined, packages: readonly Artifact[]): boolean {
  if (!previous) return false
  const before = previous.manifest.packages
  let same = before.length === packages.length
  for (const item of packages) {
    const old = before.find(p => p.name === item.name)
    if (!old || old.version !== item.version) { same = false; continue }
    if (old.sha256 !== item.sha256) throw new Error(`delivery changed without a version bump: ${item.name}@${item.version}`)
  }
  return same
}
