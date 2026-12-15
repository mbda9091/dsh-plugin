import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selectL4Plugins } from "../../../../test/.runtime/common/l4/plugins.js"
import { isTargetCompatible } from "../../../../scripts/.build/core/targets.js"
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

function manifest(root: string, id: string, platforms: string[], surfaces = ['web']): void {
  const dir = join(root, 'plugins', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: `@fixture/${id}`, version: '1.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' }, targets: { platforms, surfaces } },
  }))
}

describe('L1 L4 non-manifest plugin selection', () => {
  it('selects compatible link and tarball smoke coverage on macOS, Windows and Linux', () => {
    const mac = selectL4Plugins(repoRoot, { surface: 'web', platform: 'mac' })
    assert.deepEqual(mac.links.map(plugin => plugin.dirName), ['notify-web', 'role-agent', 'codex-login'])
    assert.equal(mac.tarball.packageName, '@mbda9091/notify-web')
    const windows = selectL4Plugins(repoRoot, { surface: 'web', platform: 'windows' })
    assert.deepEqual(windows.links.map(plugin => plugin.dirName), ['notify-web', 'role-agent'])
    assert.equal(windows.tarball.packageName, '@mbda9091/notify-web')
    const linux = selectL4Plugins(repoRoot, { surface: 'web', platform: 'linux' })
    assert.deepEqual(linux.links.map(plugin => plugin.dirName), ['notify-web', 'role-agent', 'codex-login'])
    for (const platform of ['mac', 'windows', 'linux'] as const) {
      const target = { surface: 'web' as const, platform }
      const selection = selectL4Plugins(repoRoot, target)
      assert.ok(selection.links.every(plugin => isTargetCompatible(plugin, target)))
      assert.ok(isTargetCompatible(selection.tarball, target))
    }
  })

  it('follows discovered targets and package identity', () => {
    const root = makeTempDir('l4-target-selection')
    try {
      manifest(root, 'notify-web', ['mac', 'windows'])
      const windows = selectL4Plugins(root, { surface: 'web', platform: 'windows' })
      assert.equal(windows.tarball.packageName, '@fixture/notify-web')
      assert.equal(windows.tarball.dir, join(root, 'plugins', 'notify-web'))
      assert.equal(selectL4Plugins(root, { surface: 'web', platform: 'mac' }).tarball.packageName, '@fixture/notify-web')
      manifest(root, 'notify-web', ['windows'], ['desktop'])
      assert.throws(() => selectL4Plugins(root, { surface: 'web', platform: 'windows' }), /requires notify-web support/)
    } finally { removeDir(root) }
  })

  it('fails explicitly when the notify-web SSE smoke target is unsupported', () => {
    const root = makeTempDir('l4-notify-target')
    try {
      manifest(root, 'notify-web', ['mac'])
      assert.throws(() => selectL4Plugins(root, { surface: 'web', platform: 'windows' }), /requires notify-web support for web\/windows/)
    } finally { removeDir(root) }
  })
})
