import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAlias, isNode, parseDocument, visit } from 'yaml'
import { isRecord } from '../shared/json.js'
import { repoRoot } from '../shared/root.js'
import { safeText } from './diagnostic.js'

/** Only report project frames. TAP location is a declaration, not an assertion. */
function position(value: unknown): string {
  if (typeof value !== 'string') return ''
  const match = /^(.*\.[cm]?[jt]s):(\d+:\d+)$/.exec(value)
  if (!match) return ''
  const file = match[1]!.startsWith('file:') ? fileURLToPath(match[1]!) : match[1]!
  if (!file.startsWith(repoRoot + '/') || file.split('/').some(part => part === '..' || part === 'node_modules')) return ''
  const path = relative(repoRoot, file)
  const compiled = path.includes('/compiled/')
  return `${path.replace(/^\.tmp\/tests\/[^/]+\/work\/compiled\//, '')}:${match[2]}${compiled ? ' (compiled)' : ''}`
}

function frame(stack: unknown): string {
  if (typeof stack !== 'string') return ''
  for (const line of stack.split('\n')) {
    const url = /(?:^|\()(file:\/\/\/[^\n]+:\d+:\d+)\)?$/.exec(line.trim())?.[1]
    const location = position(url)
    if (location) return location
  }
  return ''
}

function scalar(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  // Do not emit opaque strings (e.g. JWTs, generated keys or long identifiers).
  if (typeof value === 'string' && /^[\p{L}\d _.-]{0,12}$/u.test(value)) return JSON.stringify(value)
  return ''
}

function summarize(name: string, block: string) {
  const doc = parseDocument(block, { resolveKnownTags: false, stringKeys: true, prettyErrors: false })
  if (doc.errors.length || doc.warnings.length) return
  visit(doc, (_, node) => {
    if (isAlias(node) || (isNode(node) && node.tag)) throw new Error('unexpected YAML feature')
  })
  const data: unknown = doc.toJS({ maxAliasCount: 0 })
  if (!isRecord(data) || (data.type !== 'suite' && data.type !== 'test') || typeof data.failureType !== 'string') return
  if (data.failureType === 'subtestsFailed' || data.failureType === 'cancelledByParent') return null
  const declaration = position(data.location)
  if (!declaration) return
  const at = frame(data.stack)
  const kind = data.failureType === 'hookFailed' ? 'hook' : data.code === 'ERR_ASSERTION' ? 'AssertionError' : data.failureType
  const heading = `${safeText(kind, 32)}: ${safeText(name, 100)}`
  const source = safeText(at || declaration, 16_384)
  const location = (at ? '' : 'declared ') + (source.length > 110 ? `…${source.slice(-109)}` : source)
  const expected = scalar(data.expected), actual = scalar(data.actual)
  let reason = ''
  const sensitive = /token|secret|password|credential|cookie|authorization|api[_-]?key|bearer|private[_-]?key/i
  if (expected && actual && !sensitive.test(name) && !(typeof data.error === 'string' && sensitive.test(data.error))) {
    reason = `expected ${expected}, actual ${actual}`
  } else if (!('expected' in data || 'actual' in data) && typeof data.error === 'string') {
    reason = safeText(data.error, 120)
  }
  const text = [heading, location, reason].filter(Boolean).join(' · ')
  return { key: JSON.stringify([name, declaration, at, kind, reason]), text: text.slice(0, 400) }
}

/** Read Node's existing TAP only on failure. Never use this diagnostic parser to decide pass/fail. */
export function tapFailures(output: string): string {
  const lines = output.split(/\r?\n/)
  if (lines[0] !== 'TAP version 13') return ''
  const names = new Map<number, string>(), unique = new Map<string, string>()
  let parsed = 0, incomplete = false
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    const header = /^( *)# Subtest: (.+)$/.exec(line)
    if (header) { names.set(header[1]!.length, header[2]!); continue }
    const result = /^( *)(not ok|ok) \d+ - (.+)$/.exec(line)
    if (!result) continue
    const depth = result[1]!.length, name = result[3]!, declared = names.get(depth)
    names.delete(depth)
    const indent = result[1]! + '  '
    if (lines[i + 1] !== indent + '---') { incomplete = true; continue }
    // Skip the entire block even for TODO: an error string can itself contain TAP-looking lines.
    const start = i + 2
    i++
    while (lines[i + 1]?.startsWith(indent) && lines[i + 1] !== indent + '...') i++
    if (lines[i + 1] !== indent + '...') { incomplete = true; continue }
    if (result[2] === 'ok' || / # (?:TODO|SKIP)(?: |$)/.test(name)) continue
    if (name !== declared || depth % 4) { incomplete = true; continue }
    if (++parsed > 64) { incomplete = true; break }
    const block = lines.slice(start, i + 1).map(row => row.slice(indent.length)).join('\n')
    if (block.length > 16_384 || name.length > 1024) { incomplete = true; continue }
    try {
      const item = summarize(name, block)
      if (item) unique.set(item.key, item.text)
      else if (item === undefined) incomplete = true
    } catch { incomplete = true }
  }
  const details = [...unique.values()].slice(0, 3)
  if (incomplete || !/\n# fail \d+\r?\n# cancelled \d+\r?\n# skipped \d+\r?\n# todo \d+\r?\n# duration_ms [\d.]+\r?\n?$/.test(output)) details.push('incomplete diagnostics; see TAP')
  else if (unique.size > 3) details.push(`${unique.size - 3} more in TAP`)
  return details.join('\n')
}
