import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it, type TestContext } from 'node:test'
import type { PackageContent } from '../../../scripts/.build/pack/artifact-package.js'
import { digest } from '../../../scripts/.build/shared/fs-safety.js'
import { assertStageContent } from '../../../scripts/.build/pack/pack-stage.js'
import { requirePlugin } from '../../../scripts/.build/repo/plugins.js'
import { makeTempDir, removeDir } from '../../../scripts/.build/test/harness/tmp.js'

function fixture(t: TestContext) {
  const root = makeTempDir('pack-stage')
  t.after(() => removeDir(root))
  const dir = join(root, 'plugins', 'sample')
  const manifest = { name: '@mbda9091/sample', version: '1.0.0', dsh: { bundle: {} },
    files: ['lib/**/*.js', 'README.md', 'deploy/*.yaml'],
    wireit: { 'pack:stage': { files: ['package.json', 'lib/**', 'README.md', 'deploy/*.yaml', '../../LICENSE'] } } }
  const files = new Map<string, Buffer>()
  for (const [name, text] of Object.entries({ 'package.json': JSON.stringify(manifest), 'lib/index.js': 'export {}',
    'README.md': 'readme', 'deploy/compose.yaml': 'services: {}', LICENSE: 'notice' })) {
    const path = join(name === 'LICENSE' ? root : dir, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
    files.set(name, Buffer.from(text))
  }
  const pkg: PackageContent = { name: manifest.name, version: manifest.version, files, hashes: Object.fromEntries([...files].map(([name, data]) => [name, digest(data)])),
    surfaces: ['web'], platforms: ['linux'], client: false, entry: './lib/index.js' }
  return { root, dir, manifest, pkg, check: () => assertStageContent(requirePlugin(root, 'sample'), pkg) }
}

it('checks all packed resources against current source, including new glob matches and inherited license', t => {
  const { root, dir, check } = fixture(t)
  check()
  writeFileSync(join(root, 'LICENSE'), 'changed')
  assert.throws(check, /changed packed resource: LICENSE/)
  writeFileSync(join(root, 'LICENSE'), 'notice')
  writeFileSync(join(dir, 'deploy/other.yaml'), 'new')
  assert.throws(check, /changed packed resource: deploy\/other.yaml/)
})

it('rejects stale members, altered package metadata and files not tracked by Wireit', t => {
  const { dir, manifest, pkg, check } = fixture(t)
  pkg.files.set('obsolete.js', Buffer.from(''))
  assert.throws(check, /unexpected packed resource/)
  pkg.files.delete('obsolete.js')
  pkg.files.set('package.json', Buffer.from(JSON.stringify({ ...manifest, description: 'wrong' })))
  assert.throws(check, /packed manifest differs/)
  manifest.files.push('new.txt')
  const data = Buffer.from(JSON.stringify(manifest))
  writeFileSync(join(dir, 'package.json'), data)
  pkg.files.set('package.json', data)
  assert.throws(check, /untracked pack:stage input/)
})
