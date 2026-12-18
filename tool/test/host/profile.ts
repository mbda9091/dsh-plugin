import { parseDocument } from 'yaml'
import { isRecord } from '../../shared/json.js'
import type { PackageContent } from '../../pack/artifact-package.js'

type Row = Record<string, unknown>

/** Parse the flat loader rows printed by `--dump-config`. */
export function parseRows(config: string): Row[] {
  const doc = parseDocument(config)
  if (doc.errors.length) throw new Error('cannot parse --dump-config')
  const rows: unknown = doc.toJS()
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error('invalid --dump-config rows')
  // Do not flatten preset internals: each preset owns a separate plugin namespace.
  return rows
}

export function assertRow(rows: Row[], id: string, name: string, preset?: PackageContent['preset']): void {
  const matches = rows.filter(row => row.id === id)
  const row = matches[0]
  if (row === undefined) throw new Error(`loader row '${id}' is missing from --dump-config`)
  if (matches.length !== 1) throw new Error(`duplicate loader row '${id}'`)
  const expected = preset ? '@deepseek-ai/dsh-agent-preset' : name
  if (row.name !== expected) {
    throw new Error(`loader row '${id}' has name ${JSON.stringify(row.name)}, expected ${JSON.stringify(expected)}`)
  }
  if (row.disabled !== undefined && row.disabled !== false) throw new Error(`loader row '${id}' is disabled`)
  if (preset && (!isRecord(row.config) || row.config.id !== preset.id || row.config.name !== preset.name
    || !Array.isArray(row.config.plugins) || !row.config.plugins.length
    || rows.some(other => other !== row && other.name === expected && isRecord(other.config) && other.config.id === preset.id))) {
    throw new Error(`missing, overridden or duplicate preset '${preset.id}'`)
  }
}
