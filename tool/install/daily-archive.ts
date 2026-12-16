import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Artifact, ArtifactSet } from '../pack/artifacts.js'
import { assertArtifactsUnchanged } from '../pack/artifacts.js'
import { digest } from '../shared/fs-safety.js'
import { plainPath, separateDaily } from './daily-contract.js'

export function archiveLocation(root: string, home: string, archive: string): void {
  separateDaily(home, [root])
  separateDaily(archive, [root, home])
  separateDaily(dirname(archive), [root, home])
  plainPath(join(dirname(archive), 'receipts'))
}
/** Preserve original evidence bytes. Existing batches can only gain identical inputs. */
export function archiveArtifacts(set: ArtifactSet, selected: readonly Artifact[], archive: string, home: string, dryRun = false): Map<string, string> {
  archiveLocation(set.root, home, archive); assertArtifactsUnchanged(set)
  const directory = join(archive, set.manifest.batch), receipts = join(dirname(archive), 'receipts')
  plainPath(directory)
  const inputs = [
    { name: 'manifest.json', bytes: readFileSync(set.path), hash: set.hash },
    ...selected.map(p => ({ name: p.path, bytes: readFileSync(join(dirname(set.path), p.path)), hash: p.sha256 })),
  ]
  for (const item of inputs) {
    const path = join(directory, item.name); plainPath(path)
    const hash = digest(item.bytes)
    if (item.hash && hash !== item.hash) throw new Error('archive input hash changed')
    if (existsSync(path) && digest(readFileSync(path)) !== hash) throw new Error('archive collision: existing batch has different bytes')
  }
  if (dryRun) return new Map()
  mkdirSync(directory, { recursive: true }); mkdirSync(receipts, { recursive: true })
  for (const item of inputs) {
    const path = join(directory, item.name); plainPath(path)
    if (!existsSync(path)) writeFileSync(path, item.bytes, { flag: 'wx' })
    if (digest(readFileSync(path)) !== digest(item.bytes)) throw new Error('external archive verification failed')
  }
  assertArtifactsUnchanged(set)
  return new Map(selected.map(p => [p.name, join(directory, p.path)]))
}
export function saveDailyReceipt(archive: string, run: string, report: unknown): string {
  if (!/^run-[a-zA-Z0-9_-]+$/.test(run)) throw new Error('invalid receipt run')
  const directory = join(dirname(archive), 'receipts', run), path = join(directory, 'report.json'), next = join(directory, 'report.next.json')
  for (const file of [directory, path, next]) plainPath(file)
  mkdirSync(directory, { recursive: true })
  writeFileSync(next, JSON.stringify(report, null, 2) + '\n'); renameSync(next, path)
  return path
}
