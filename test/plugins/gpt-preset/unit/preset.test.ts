import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { it, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { generatePreset } from '../../../../tool/.build/build/preset.js'
import { makeTempDir, removeDir, repoRoot } from '../../../../tool/.build/test/harness/tmp.js'
import { workspaceDshVersion } from '../../../../tool/.build/test/harness/dsh-version.js'

const dir = join(repoRoot, 'plugins/gpt-preset')
const read = (path: string) => readFileSync(path, 'utf8')
const expected = { modelPolicies: [{ provider: 'openai-codex', model: 'gpt-6.3-astra', thresholdRatio: 0.9, headroomTokens: 4096, maxTokens: 32768 }] }

interface Row {
  id: string
  name: string
  config: { id: string; name?: string; plugins: Array<{ id: string; config?: unknown }> }
}

// Use object-valued expressions as an independent oracle: dropping !!js must break deep equality.
function decode(text: string): Row {
  const patch: { insert: Row[] }[] = parse(text, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (expression: string) => ({ expression }) }],
  })
  assert.equal(patch.length, 1)
  assert.deepEqual(Object.keys(patch[0]!), ['insert'])
  assert.equal(patch[0]!.insert.length, 1)
  return patch[0]!.insert[0]!
}

it('derives only the declared identity and route from the pinned Standard, including every tagged expression', () => {
  const dsh = createRequire(join(repoRoot, 'package.json')).resolve('@deepseek-ai/dsh/package.json')
  const web = createRequire(dsh).resolve('@deepseek-ai/dsh-web-app/package.json')
  const source = join(dirname(web), 'presets/standard.patch.yml')
  const original = read(source)
  const generated = generatePreset(dir)
  assert.equal(generated, generatePreset(dir))
  assert.equal(read(source), original)
  assert.ok(generated.includes(workspaceDshVersion))
  assert.ok(generated.includes(createHash('sha256').update(original).digest('hex')))
  assert.ok(!generated.includes(repoRoot))
  const standard = decode(original)
  assert.equal(standard.id, 'preset-standard')
  assert.equal(standard.config.id, 'standard')
  assert.ok(JSON.stringify(standard).includes('"expression":'))
  const children = standard.config.plugins.find(row => row.id === 'compaction')?.config
  assert.ok(Array.isArray(children))
  const basic = children.find(child => child.id === 'compaction-basic')
  assert.ok(basic && !('config' in basic))
  basic.config = expected
  standard.id = 'gpt-preset'
  standard.config.id = 'gpt'
  standard.config.name = 'gpt-标准模式'
  assert.deepEqual(decode(generated), standard)
})

const base = `- insert:
    - id: irrelevant
      name: other
    - id: preset-standard
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: standard
        name: Original
        order: 1
        plugins:
          - id: old-tool
            name: old-tool
          - id: compaction
            name: cordis:group
            group: true
            isolate: {compaction: true, toolResultPruner: true}
            config:
              - id: compaction-basic
                name: '@deepseek-ai/dsh-compaction-basic'
`

/** Exercise normal module resolution without touching the actual workspace dependency tree. */
function fixture(t: TestContext) {
  const root = makeTempDir('derived-preset')
  t.after(() => removeDir(root))
  const plugin = join(root, 'plugins/gpt-preset')
  const runtime = join(root, 'node_modules/@deepseek-ai/dsh')
  const web = join(runtime, 'node_modules/@deepseek-ai/dsh-web-app')
  const source = join(web, 'presets/standard.patch.yml')
  const pkg = JSON.parse(read(join(dir, 'package.json')))
  const version = '0.4.0-rc.1'
  const save = (directory: string, value: object) => writeFileSync(join(directory, 'package.json'), JSON.stringify(value))
  mkdirSync(join(plugin, 'build'), { recursive: true })
  const entry = pathToFileURL(join(dir, 'build/preset.ts')).href
  writeFileSync(join(plugin, 'build/preset.ts'), `export { generate } from ${JSON.stringify(entry)}`)
  mkdirSync(dirname(source), { recursive: true })
  save(root, { devDependencies: { '@deepseek-ai/dsh': version } })
  save(runtime, { name: '@deepseek-ai/dsh', version, bin: 'cli.js' })
  writeFileSync(join(runtime, 'cli.js'), 'throw Error("fixture CLI must not run")')
  save(web, { name: '@deepseek-ai/dsh-web-app', version })
  pkg.engines.dsh = version
  save(plugin, pkg)
  writeFileSync(source, base)
  const policy = join(plugin, 'policy.yml')
  writeFileSync(policy, JSON.stringify(expected))
  return { pkg, source, policy, generate: () => generatePreset(plugin, root),
    update: (fields: object) => save(plugin, { ...pkg, ...fields }),
    drift: () => save(web, { name: '@deepseek-ai/dsh-web-app', version: '0.3.0' }) }
}

it('inherits tool, order and prompt changes on upgrade without executing expressions or copying unrelated inserts', t => {
  const f = fixture(t)
  const before = f.generate()
  const updated = base.replace('        order: 1', '        order: 4').replace('          - id: old-tool\n            name: old-tool\n', '')
    + '          - id: next-tool\n            name: next-tool\n            disabled: !!js "unknownMethod()"\n            config:\n              prompt: |\n                first\n                second\n'
  writeFileSync(f.source, updated)
  const after = f.generate()
  assert.notEqual(after, before)
  assert.ok(after.includes('0.4.0-rc.1'))
  assert.ok(!after.includes('old-tool'))
  const row = decode(after)
  assert.equal(row.config.name, 'gpt-标准模式')
  assert.deepEqual(row.config.plugins.map(plugin => plugin.id), ['compaction', 'next-tool'])
  assert.deepEqual(row.config.plugins[1], { id: 'next-tool', name: 'next-tool', disabled: { expression: 'unknownMethod()' }, config: { prompt: 'first\nsecond\n' } })
  assert.match(after, /order: 4/)
  writeFileSync(f.source, base)
  assert.equal(f.generate(), before)
})

it('rejects structural drift, ambiguous targets and unsafe YAML rather than reusing earlier output', t => {
  const f = fixture(t)
  const before = f.generate()
  const conflicts: Array<[string, RegExp]> = [
    [base + base, /preset-standard/],
    [base.replace('id: standard', 'id: other'), /config.id/],
    [base.replace('cordis:group', 'wrong:group'), /compaction/],
    [base.replace('toolResultPruner: true', 'toolResultPruner: false'), /isolate/],
    [base.replace('id: compaction-basic', 'id: custom'), /compaction-basic/],
    [base.replace('dsh-compaction-basic', 'other'), /compaction-basic/],
    [base + '                disabled: true\n', /compaction-basic/],
    [base + '                config: {}\n', /compaction-basic/],
    [base + '              - id: other\n                name: "@deepseek-ai/dsh-compaction-basic"\n', /duplicate/],
    [base.replace('name: old-tool', 'name: ../local.js'), /path/],
    [base.replace('name: old-tool', 'name: !other custom'), /standard.patch.yml/],
    [base.replace('name: old-tool', 'name: &tool string\n            config: *tool'), /anchors/],
    [base + '                id: duplicate\n', /standard.patch.yml/],
    [base + '---\n[]', /standard.patch.yml/],
  ]
  for (const [source, error] of conflicts) {
    writeFileSync(f.source, source)
    assert.throws(f.generate, error)
  }
  writeFileSync(f.source, base)
  assert.equal(f.generate(), before)
})

it('keeps distinct exact routes in declaration order without filling omitted policy fields', t => {
  const f = fixture(t)
  const config = { modelPolicies: [
    { provider: 'local', model: 'sample/v1', thresholdRatio: 0.75 },
    { provider: 'other', model: 'sample/v1', headroomTokens: 4096 },
    { provider: 'local', model: 'sample/v2', maxTokens: 2048 },
    { provider: 'local', model: 'sample/v3', retainTail: true, retainRatio: 0.85 },
    { provider: 'local', model: 'sample/v4', thresholdRatio: 0.85, retainTail: true, retainRatio: 0.81, headroomTokens: 0, maxTokens: 512 },
    { provider: 'local', model: 'sample/v5', thresholdRatio: 0.16 },
  ] }
  writeFileSync(f.policy, JSON.stringify(config))
  const children = decode(f.generate()).config.plugins.find(p => p.id === 'compaction')?.config
  assert.ok(Array.isArray(children))
  assert.deepEqual(children.find(child => child.id === 'compaction-basic').config, config)
})

it('rejects empty, duplicate, ambiguous or malformed routes and unreviewed options', t => {
  const f = fixture(t)
  const rule = expected.modelPolicies[0]!
  for (const bad of [[], [rule, { ...rule, headroomTokens: 42 }], [{ provider: 'test', model: 'sample' }],
    [{ ...rule, retainTokens: 4 }], [rule, { ...rule, model: 'other', thresholdRatio: 1 }],
    [{ ...rule, headroomTokens: 0, maxTokens: undefined }],
    [{ ...rule, retainRatio: 0.25 }], [{ ...rule, retainTail: 'true' }], [{ ...rule, retainTail: false, retainRatio: 0.25 }],
    [{ ...rule, thresholdRatio: undefined, retainTail: true, retainRatio: 0.9 }], [{ ...rule, retainTail: true, thresholdRatio: 0.16 }],
    ...[0, -1, 1.5, '32768', null, 2 ** 53].map(maxTokens => [{ ...rule, maxTokens }]),
    ...[0, -1, 0.9, 1, '0.2', null].map(retainRatio => [{ ...rule, retainTail: true, retainRatio }]),
    ...[undefined, null, 1, '', ' ', '*', 'gpt-*', 'model?', ' name', 'foo\0bar'].flatMap(value =>
      [[{ ...rule, provider: value }], [{ ...rule, model: value }]]),
    ...[0, -1, 1, 1.1, '0.9'].map(thresholdRatio => [{ ...rule, thresholdRatio }]),
    ...[-1, 1.5, '16384', 2 ** 53].map(headroomTokens => [{ ...rule, headroomTokens }])]) {
    writeFileSync(f.policy, JSON.stringify({ modelPolicies: bad }))
    assert.throws(f.generate, /policy.yml/)
  }
  for (const bad of ['modelPolicies: []\nmodelPolicies: []', 'modelPolicies: !!js "load()"', JSON.stringify({ ...expected, extra: 1 })]) {
    writeFileSync(f.policy, bad)
    assert.throws(f.generate, /policy.yml/)
  }
  writeFileSync(f.policy, JSON.stringify({ modelPolicies: [{ ...rule, headroomTokens: 0 }] }))
  assert.match(f.generate(), /headroomTokens: 0/)
})

it('requires a configuration-only package and the exact matching engine and Web versions', t => {
  const f = fixture(t)
  f.update({ engines: { dsh: '^0.4.0' } })
  assert.throws(f.generate, /engines.dsh/)
  f.update({ dsh: { ...f.pkg.dsh, client: {} } })
  assert.throws(f.generate, /dsh.client/)
  f.update({ exports: { ...f.pkg.exports, '.': './lib/index.js' } })
  assert.throws(f.generate, /exports/)
  f.update({ dshPlugin: { preset: { id: 'standard', name: 'oops' } } })
  assert.throws(f.generate, /identity/)
  f.update({})
  f.drift()
  assert.throws(f.generate, /dsh-web-app version mismatch/)
})
