import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { generatePreset } from '../../../../tool/.build/build/preset.js'
import { repoRoot } from '../../../../tool/.build/test/harness/tmp.js'
import { discover, readJson, record, stringArray } from './discovery.js'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const plugins = discover()

describe('L2 package contracts: discovery', () => {
  it('lists exactly the active bundle packages in the committed catalog', () => {
    const catalog = readFileSync(join(repoRoot, 'CATALOG.md'), 'utf8')
    const names = Array.from(catalog.matchAll(/^\| .*? \| `(@mbda9091\/[^`]+)` \|/gm), match => match[1]!)
    assert.ok(plugins.length > 0)
    assert.deepEqual(names.sort(), plugins.map(plugin => plugin.name).sort(), 'run node tool/dev.mjs catalog')
  })

  it('keeps directory name, package suffix and loader row id aligned', () => {
    for (const plugin of plugins) {
      assert.equal(plugin.name, `@mbda9091/${plugin.dirName}`)
      if (plugin.preset) {
        // This discovery group may run before any plugin outputs exist.
        const doc = parseDocument(generatePreset(plugin.dir))
        assert.deepEqual(doc.errors, [])
        const patches = doc.toJS()
        assert.equal(patches.length, 1)
        assert.deepEqual(Object.keys(patches[0]), ['insert'])
        assert.equal(patches[0].insert.length, 1)
        const [row] = patches[0].insert
        assert.equal(row.id, plugin.dirName)
        assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
        assert.equal(row.config.id, plugin.preset['id'])
        assert.equal(row.config.name, plugin.preset['name'])
        assert.ok(Array.isArray(row.config.plugins) && row.config.plugins.length > 0)
        continue
      }
      assert.match(readFileSync(plugin.patchPath, 'utf8'), new RegExp(`^\\s*- id: ${escapeRegExp(plugin.dirName)}$`, 'm'))
      assert.match(
        readFileSync(plugin.patchPath, 'utf8'),
        new RegExp(`^\\s+name: '${escapeRegExp(plugin.name)}'$`, 'm'),
        `${plugin.dirName}: bundle patch must insert this package`,
      )
    }
  })
})

describe('L2 package contracts: test fixtures', () => {
  const fixtures = join(repoRoot, 'test', 'fixtures')

  it('web-hello is a client-only Web fixture with a slot marker', () => {
    const manifest = record(readJson(join(fixtures, 'web-hello', 'package.json')), 'web-hello package.json')
    const dsh = record(manifest['dsh'], 'web-hello dsh')
    const targets = record(dsh['targets'], 'web-hello targets')
    assert.deepEqual(stringArray(targets['surfaces']), ['web'])
    assert.deepEqual(stringArray(targets['platforms']), ['windows', 'mac', 'linux'])
    const client = record(dsh['client'], 'web-hello dsh.client')
    assert.equal(client['platform'], 'web')
    assert.equal(client['immediately'], true)

    const clientSource = readFileSync(join(fixtures, 'web-hello', 'client.js'), 'utf8')
    assert.ok(clientSource.includes('window.__ModuleLoader__.load'))
    assert.ok(clientSource.includes('conversation.composer.dock'))
    assert.ok(clientSource.includes('@mbda9091/web-hello'))
    assert.ok(!/require\(['"]@deepseek-ai\/dsh-client-/.test(clientSource))
  })

  it('target-mismatch declares a surface that can never match a real Host', () => {
    const manifest = record(readJson(join(fixtures, 'target-mismatch', 'package.json')), 'target-mismatch package.json')
    const dsh = record(manifest['dsh'], 'target-mismatch dsh')
    const targets = record(dsh['targets'], 'target-mismatch targets')
    assert.deepEqual(stringArray(targets['surfaces']), ['headless'])
    assert.deepEqual(stringArray(targets['platforms']), ['windows', 'mac', 'linux'])

    const patch = readFileSync(join(fixtures, 'target-mismatch', 'cordis.patch.yml'), 'utf8')
    assert.match(patch, /^\s*- id: target-mismatch$/m)
    assert.match(patch, /^\s+name: '@mbda9091\/target-mismatch'$/m)

    const source = readFileSync(join(fixtures, 'target-mismatch', 'index.js'), 'utf8')
    assert.ok(source.includes('target mismatch'))
  })
})
