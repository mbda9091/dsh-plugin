import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit, type YAMLMap } from 'yaml'
import { digest } from '../../../tool/.build/shared/fs-safety.js'
import { errorMessage, isRecord, readJson, readText } from '../../../tool/.build/shared/json.js'
import type { PresetContext } from '../../../tool/.build/build/preset.js'

const expression = 'tag:yaml.org,2002:js'
const engine = '@deepseek-ai/dsh-compaction-basic'

/** Keep Cordis expressions as tagged source text; never evaluate the upstream YAML. */
function document(text: string, label: string, allowExpressions = true) {
  const doc = parseDocument(text, { customTags: [{ tag: expression, resolve: (value: string) => value }] })
  const issue = doc.errors[0] ?? doc.warnings[0]
  if (issue) throw new Error(`${label}: ${issue.message}`)
  visit(doc, {
    Node(key, node) {
      if (isAlias(node) || node.anchor) throw new Error(`${label}: YAML anchors and aliases are not supported`)
      if (node.tag && (!allowExpressions || !isScalar(node) || node.tag !== expression || key === 'key')) {
        throw new Error(`${label}: unsupported tag ${node.tag}`)
      }
      if (key === 'key' && (!isScalar(node) || typeof node.value !== 'string' || node.value === '<<')) {
        throw new Error(`${label}: expected literal string keys`)
      }
      if (isScalar(node) && typeof node.value === 'string' && /^(?:\.{1,2}[\\/]|file:|[\\/]|[a-z]:[\\/])/i.test(node.value)) {
        throw new Error(`${label}: non-portable path ${node.value}`)
      }
    },
  })
  return doc
}

function exactId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f*?]/.test(value)
}

function policy(dir: string) {
  const config: unknown = document(readText(join(dir, 'policy.yml')), 'policy.yml', false).toJS()
  if (!isRecord(config) || Object.keys(config).length !== 1 || !Array.isArray(config.modelPolicies) || !config.modelPolicies.length) {
    throw new Error('policy.yml: expected only a non-empty modelPolicies list')
  }
  const seen = new Set<string>()
  for (const [index, rule] of config.modelPolicies.entries()) {
    const path = `policy.yml: modelPolicies[${index}]`
    if (!isRecord(rule) || !exactId(rule.provider) || !exactId(rule.model)) throw new Error(`${path}: expected exact provider and model`)
    const key = JSON.stringify([rule.provider, rule.model])
    if (seen.has(key)) throw new Error(`${path}: duplicate provider/model`)
    seen.add(key)
    // Validate against the pinned engine's defaults without writing them into the patch.
    const { thresholdRatio = 0.9, headroomTokens, maxTokens, retainTail = false, retainRatio = 0.16 } = rule
    const fields = Object.keys(rule).filter(k => k !== 'provider' && k !== 'model')
    if (!fields.length || fields.some(k => !['thresholdRatio', 'headroomTokens', 'maxTokens', 'retainTail', 'retainRatio'].includes(k))) {
      throw new Error(`${path}: expected one or more of thresholdRatio, headroomTokens, maxTokens, retainTail, retainRatio`)
    }
    if (!(typeof thresholdRatio === 'number' && thresholdRatio > 0 && thresholdRatio < 1)) {
      throw new Error(`${path}.thresholdRatio: expected a number strictly between 0 and 1`)
    }
    if (headroomTokens !== undefined && !(typeof headroomTokens === 'number' && Number.isSafeInteger(headroomTokens) && headroomTokens >= 0)) {
      throw new Error(`${path}.headroomTokens: expected a non-negative safe integer`)
    }
    if (maxTokens !== undefined && !(typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0)) {
      throw new Error(`${path}.maxTokens: expected a positive safe integer`)
    }
    if (headroomTokens === 0 && maxTokens === undefined) throw new Error(`${path}: zero headroomTokens requires explicit maxTokens`)
    if (typeof retainTail !== 'boolean' || (!retainTail && rule.retainRatio !== undefined)) {
      throw new Error(`${path}: retainTail must be boolean; retainRatio requires retainTail: true`)
    }
    if (retainTail && !(typeof retainRatio === 'number' && retainRatio > 0 && retainRatio < thresholdRatio)) {
      throw new Error(`${path}.retainRatio: expected a positive number below the effective thresholdRatio`)
    }
  }
  return config
}

function identity(dir: string, version: string) {
  const pkg = readJson(join(dir, 'package.json'))
  if (!isRecord(pkg) || !isRecord(pkg.engines) || pkg.engines.dsh !== version) throw new Error(`package.json: engines.dsh must equal ${version}`)
  if (!isRecord(pkg.dsh) || 'client' in pkg.dsh || !isRecord(pkg.exports)
    || !isDeepStrictEqual(pkg.exports, { './icon': './icon.svg', './locale/*.json': './locale/*.json' })) {
    throw new Error('package.json: no dsh.client or Host exports allowed; only ./icon and ./locale/*.json')
  }
  const row = typeof pkg.name === 'string' && /^@mbda9091\/([a-z0-9-]+)$/.exec(pkg.name)?.[1]
  const preset = isRecord(pkg.dshPlugin) && pkg.dshPlugin.preset
  if (!row || row === 'preset-standard' || !isRecord(preset) || typeof preset.id !== 'string' || !/^[a-z0-9-]+$/.test(preset.id)
    || ['standard', 'chat', 'ptc', 'cordis', 'minimal'].includes(preset.id) || typeof preset.name !== 'string' || !preset.name.trim()) {
    throw new Error('package.json: invalid package name or dshPlugin.preset identity')
  }
  return { row, id: preset.id, name: preset.name }
}

function rows(list: unknown, path: string): YAMLMap[] {
  if (!isSeq(list)) throw new Error(`${path}: expected a list`)
  return list.items.map((item, index) => {
    if (!isMap(item)) throw new Error(`${path}[${index}]: expected a mapping`)
    return item
  })
}

function unique(list: YAMLMap[], id: string, name: string, path: string) {
  const matches = list.filter(row => row.get('id') === id)
  const [row] = matches
  if (!row || matches.length !== 1 || row.get('name') !== name || row.get('id', true)?.tag || row.get('name', true)?.tag
    || (row.has('disabled') && row.get('disabled') !== false)) {
    throw new Error(`${path}.${id}: expected one enabled ${name} row`)
  }
  return row
}

/** Compare nodes, not toJS(): `!!js "false"` and the string "false" are different values in Cordis. */
function structure(row: YAMLMap) {
  const parts: unknown[] = []
  visit(row, { Node(_, node) {
    if (isScalar(node)) parts.push(['scalar', node.tag, node.value])
    else if (!isAlias(node)) parts.push([isSeq(node) ? 'seq' : 'map', node.items.length])
  } })
  return parts
}

function derive(source: string, target: ReturnType<typeof identity>, config: ReturnType<typeof policy>) {
  const upstream = document(source, 'presets/standard.patch.yml')
  const inserted = rows(upstream.contents, 'patch').flatMap(op => {
    if (op.items.length !== 1 || !op.has('insert')) throw new Error('patch: expected top-level insert only')
    return rows(op.get('insert'), 'insert')
  })
  const original = unique(inserted, 'preset-standard', '@deepseek-ai/dsh-agent-preset', 'insert')
  const row = original.clone()
  if (!isMap(row)) throw new Error('preset-standard: expected a mapping')
  const preset = row.get('config')
  if (!isMap(preset) || preset.get('id') !== 'standard' || preset.get('id', true)?.tag || preset.get('name', true)?.tag
    || inserted.filter(item => item.getIn(['config', 'id']) === 'standard').length !== 1) {
    throw new Error('preset-standard.config.id: expected unique literal standard identity')
  }
  const plugins = rows(preset.get('plugins'), 'config.plugins')
  const group = unique(plugins, 'compaction', 'cordis:group', 'config.plugins')
  const isolate = group.get('isolate')
  if (group.get('group') !== true || !isMap(isolate) || !isDeepStrictEqual(isolate.toJSON(), { compaction: true, toolResultPruner: true })) {
    throw new Error('config.plugins.compaction: group or isolate changed')
  }
  const children = rows(group.get('config'), 'compaction.config')
  const basic = unique(children, 'compaction-basic', engine, 'compaction.config')
  let engines = 0
  visit(preset, { Map(_, node) { if (node.get('name') === engine || node.get('id') === 'compaction-basic') engines++ } })
  if (basic.has('config') || basic.has('isolate') || engines !== 1) {
    throw new Error('compaction.compaction-basic: duplicate engine or explicit upstream config/isolate; review policy')
  }
  const output = document('- insert:\n    - {}', 'patch')
  row.set('id', target.row)
  preset.set('id', target.id)
  preset.set('name', target.name)
  basic.set('config', output.createNode(config))
  output.setIn([0, 'insert', 0], row)
  const yaml = output.toString({ lineWidth: 0 })
  const check = document(yaml, 'generated patch').getIn([0, 'insert', 0])
  const policyPath = ['config', 'plugins', plugins.indexOf(group), 'config', children.indexOf(basic), 'config']
  const written = isMap(check) && check.getIn(policyPath)
  if (!isMap(check) || check.get('id') !== target.row || check.getIn(['config', 'id']) !== target.id
    || check.getIn(['config', 'name']) !== target.name || !isMap(written) || !isDeepStrictEqual(written.toJSON(), config)) {
    throw new Error('generated patch: lost identity or compaction policy')
  }
  check.set('id', 'preset-standard')
  check.setIn(['config', 'id'], 'standard')
  if (original.hasIn(['config', 'name'])) check.setIn(['config', 'name'], original.getIn(['config', 'name']))
  else check.deleteIn(['config', 'name'])
  check.deleteIn(policyPath)
  if (!isDeepStrictEqual(structure(check), structure(original))) throw new Error('generated patch: unexpected changes outside identity and policy')
  return yaml
}

function standardSource({ source, version }: PresetContext['dsh']) {
  try {
    const manifest = createRequire(source).resolve('@deepseek-ai/dsh-web-app/package.json')
    const web = readJson(manifest)
    if (!isRecord(web) || web.name !== '@deepseek-ai/dsh-web-app' || web.version !== version) throw new Error('dsh-web-app version mismatch')
    const text = readText(join(dirname(manifest), 'presets/standard.patch.yml'))
    return { version, sha256: digest(text), text }
  } catch (error) {
    throw new Error(`DSH ${version} Standard: ${errorMessage(error)}`, { cause: error })
  }
}

/** Resolve only from the pinned workspace DSH; the caller owns lib/ and all writes. */
export function generate({ dir, dsh }: PresetContext): string {
  const { version, sha256, text } = standardSource(dsh)
  try {
    const target = identity(dir, version)
    return `# Generated from DSH ${version} Standard; SHA-256: ${sha256}\n${derive(text, target, policy(dir))}`
  } catch (error) {
    throw new Error(`DSH ${version} Standard: ${errorMessage(error)}`, { cause: error })
  }
}
