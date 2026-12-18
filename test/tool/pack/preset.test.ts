import assert from 'node:assert/strict'
import { it } from 'node:test'
import { dirname, join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readPackage, checkPackageImports } from '../../../tool/.build/pack/artifact-package.js'
import { requireBuilt } from '../../../tool/.build/pack/pack.js'
import { candidate } from '../../../tool/.build/pack/pack-stage.js'
import { generatePreset } from '../../../tool/.build/build/preset.js'
import { requirePlugin } from '../../../tool/.build/repo/plugins.js'
import { makeTempDir, removeDir } from '../../../tool/.build/test/harness/tmp.js'
import { fixtureDsh, packageFixture, tarball } from './artifacts.js'

const preset = { id: 'alpha-mode', name: '测试模式' }
const row = { id: 'alpha', name: '@deepseek-ai/dsh-agent-preset', config: { ...preset, plugins: [{ id: 'tool', name: 'native' }] } }
const patch = 'lib/cordis.patch.yml'
function fixture() {
  const { files, manifest } = packageFixture()
  delete files['lib/index.js']
  delete files['cordis.patch.yml']
  const metadata = { ...manifest, dsh: { ...manifest.dsh, bundle: { patch: `./${patch}` } },
    exports: { './icon': './icon.svg', './locale/*.json': './locale/*.json' }, engines: { dsh: fixtureDsh },
    dshPlugin: { preset, profileDefaults: './profile.defaults.patch.yml' } }
  files['package.json'] = JSON.stringify(metadata)
  files[patch] = JSON.stringify([{ insert: [row] }])
  files['profile.defaults.patch.yml'] = '[]'
  return { files, metadata }
}

it('requires a generated patch rather than a Host entry only for explicitly declared presets', t => {
  const root = makeTempDir('generated-preset')
  t.after(() => removeDir(root))
  const { files } = fixture()
  const content = readPackage(tarball(files))
  assert.deepEqual(content.preset, preset)
  assert.equal(content.entry, null)
  checkPackageImports(content, join(root, 'extracted'))
  const source = join(root, 'plugins/alpha')
  mkdirSync(join(source, 'lib'), { recursive: true })
  writeFileSync(join(source, 'package.json'), files['package.json']!)
  const check = () => requireBuilt([requirePlugin(root, 'alpha')])
  assert.throws(check, /no build output/)
  writeFileSync(join(source, patch), files[patch]!)
  check()
  writeFileSync(join(source, 'package.json'), JSON.stringify(packageFixture().manifest))
  assert.throws(check, /no build output/)
})

it('rejects malformed or mixed packages; missing Host exports never imply a preset', () => {
  const { files, metadata } = fixture()
  const reject = (changes: Record<string, string>) => assert.throws(() => readPackage(tarball({ ...files, ...changes })))
  for (const changes of [{ dshPlugin: undefined }, { dshPlugin: { preset: null } }, { engines: { dsh: '*' } },
    { dsh: { ...metadata.dsh, client: {} } }, { exports: { ...metadata.exports, '.': './lib/host.js' } }]) {
    reject({ 'package.json': JSON.stringify({ ...metadata, ...changes }) })
  }
  for (const insert of [[], [row, row], [{ ...row, id: 'other' }], [{ ...row, name: 'other' }], [{ ...row, disabled: true }],
    [{ ...row, config: { ...row.config, plugins: [] } }], [{ ...row, config: { ...row.config, id: 'other' } }]]) {
    reject({ [patch]: JSON.stringify([{ insert }]) })
  }
  reject({ [patch]: JSON.stringify([{ insert: [row] }, { id: 'preset-standard', disabled: true }]) })
  reject({ 'profile.defaults.patch.yml': '[{ id: preset-standard }]' })
  reject({ 'lib/hidden.mjs': 'export {}' })
  delete files[patch]
  assert.throws(() => readPackage(tarball(files)), /missing lib\/cordis.patch.yml/)
})

it('requires a local generator with a synchronous text result', t => {
  const dir = makeTempDir('invalid-generator')
  t.after(() => removeDir(dir))
  assert.throws(() => generatePreset(dir), /missing preset generator/)
  for (const [name, code, expected] of [
    ['missing', 'export const other = 1', /expected generate/],
    ['async', 'export async function generate() { return "[]" }', /non-empty patch text/],
    ['empty', 'export function generate() { return " " }', /non-empty patch text/],
  ] as const) {
    const source = join(dir, name)
    mkdirSync(join(source, 'build'), { recursive: true })
    writeFileSync(join(source, 'build/preset.ts'), code)
    assert.throws(() => generatePreset(source), expected)
  }
})

it('rejects direct and staged tarballs when generator inputs change but lib does not', t => {
  const root = makeTempDir('stale-preset')
  t.after(() => removeDir(root))
  const source = join(root, 'plugins/alpha'), stage = join(source, '.pack-stage')
  const { files, metadata } = fixture()
  files['package.json'] = JSON.stringify({ ...metadata, files: Object.keys(files), wireit: { 'pack:stage': { files: Object.keys(files) } } })
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(dirname(join(source, name)), { recursive: true })
    writeFileSync(join(source, name), value)
  }
  mkdirSync(join(source, 'build'))
  writeFileSync(join(source, 'build/preset.ts'), [
    "import { readFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "export function generate({ dir }) { return readFileSync(join(dir, 'input.yml'), 'utf8') }",
  ].join('\n'))
  writeFileSync(join(source, 'input.yml'), files[patch]!)
  files[patch] = generatePreset(source)
  writeFileSync(join(source, patch), files[patch])
  const plugin = requirePlugin(root, 'alpha')
  for (const path of [root, stage]) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'mbda9091-alpha-1.0.0.tgz'), tarball(files))
    candidate(plugin, path)
  }
  writeFileSync(join(source, 'input.yml'), `# changed\n${files[patch]}`)
  assert.throws(() => candidate(plugin), /packed preset differs/)
  assert.throws(() => candidate(plugin, root), /packed preset differs/)
})
