import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { generatePreset } from '../../../../tool/.build/build/preset.js'
import { repoRoot } from '../../../../tool/.build/shared/root.js'

test('built preset is current, deterministic, portable and configuration-only', () => {
  const dir = join(repoRoot, 'plugins/gpt-preset')
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  assert.equal(pkg.dsh.bundle.patch, './lib/cordis.patch.yml')
  assert.deepEqual(pkg.dshPlugin.preset, { id: 'gpt', name: 'gpt-标准模式' })
  assert.equal(pkg.exports['.'], undefined)
  const patch = readFileSync(join(dir, pkg.dsh.bundle.patch), 'utf8')
  assert.equal(patch, generatePreset(dir))
  assert.ok(!patch.includes(repoRoot))
  assert.match(patch, /SHA-256: [a-f0-9]{64}/)
})
