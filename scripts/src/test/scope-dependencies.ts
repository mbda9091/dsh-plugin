import { isDeepStrictEqual } from 'node:util'
import { parse } from 'yaml'
import { isRecord } from '../shared/json.js'

const fields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
function record(value: unknown): Record<string, unknown> {
  if (value === undefined) return {}
  if (!isRecord(value)) throw new Error('invalid dependency map')
  return value
}

/** The repository uses exact, caret and tilde versions. Never order ranges or URLs lexically. */
function version(value: string): string[] {
  const match = /^[~^]?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(value.split('(')[0]!)
  if (!match) throw new Error(`cannot compare dependency ${value}; specify an explicit test scope`)
  return [...match.slice(1, 4), ...(match[4]?.split('.') ?? [])]
}
function increased(before: string, after: string): boolean {
  if (before === after || /^(workspace|link|file):/.test(before) && /^(workspace|link|file):/.test(after)) return false
  const a = version(before), b = version(after)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i]
    if (x === y) continue
    if (x === undefined || y === undefined) return i === 3 ? y === undefined : x === undefined
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y)
    if (xn !== yn) return xn
    return xn ? Number(y) > Number(x) : y > x
  }
  return false
}

function dependencies(pkg: unknown): Map<string, string> {
  const result = new Map<string, string>()
  for (const field of fields) {
    for (const [name, value] of Object.entries(record(record(pkg)[field]))) {
      const spec = isRecord(value) ? value.version : value
      if (typeof spec !== 'string') throw new Error(`missing dependency version for ${name}`)
      result.set(name, spec)
    }
  }
  return result
}

export function hasUpgrade(before: unknown, after: unknown): boolean {
  const previous = dependencies(before)
  for (const [name, next] of dependencies(after)) {
    const old = previous.get(name)
    if (old !== undefined && increased(old, next)) return true
  }
  return false
}

/** Walk actual importer -> snapshot edges, retaining peer variants. A checksum belongs
 * to the base package, which may be used by several different snapshot variants. */
function lock(text: string) {
  const { importers, snapshots, packages, lockfileVersion, ...settings } = record(parse(text))
  if (lockfileVersion === undefined || !isRecord(importers)) throw new Error('invalid pnpm-lock.yaml importers')
  const graph = record(snapshots), owners = new Map<string, Set<string>>()
  for (const [owner, importer] of Object.entries(importers)) {
    const seen = new Set<string>()
    function visit(pkg: unknown) {
      for (const [name, value] of dependencies(pkg)) {
        if (value.startsWith('link:')) continue
        const id = /^\d/.test(value) ? `${name}@${value}` : value
        if (seen.has(id)) continue
        seen.add(id)
        for (const key of [id, id.split('(')[0]!]) {
          if (!owners.has(key)) owners.set(key, new Set())
          owners.get(key)!.add(owner)
        }
        if (graph[id]) visit(graph[id])
      }
    }
    visit(importer)
  }
  return { importers, snapshots: graph, packages: record(packages), owners, settings }
}

export function lockImpact(before: string, after: string) {
  const a = lock(before), b = lock(after), affected = new Set<string>()
  if (!isDeepStrictEqual(a.settings, b.settings)) affected.add('.')
  for (const group of ['importers', 'snapshots', 'packages'] as const) {
    const old = a[group], next = b[group]
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (isDeepStrictEqual(old[key], next[key])) continue
      if (group !== 'packages' && hasUpgrade(old[key], next[key])) return { upgrade: true, affected }
      if (group === 'importers') affected.add(key)
      else {
        const owners = [...a.owners.get(key) ?? [], ...b.owners.get(key) ?? []]
        if (!owners.length) throw new Error(`pnpm-lock.yaml: cannot identify consumer of ${key}; specify an explicit test scope`)
        for (const owner of owners) affected.add(owner)
      }
    }
  }
  return { upgrade: false, affected }
}
