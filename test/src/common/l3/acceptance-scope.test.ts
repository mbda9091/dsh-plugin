import assert from 'node:assert/strict'
import { cpSync, globSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { artifactFixture } from '../harness/artifacts.js'
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

it('L3 fixed acceptance compiles only selected probes and never falls back to stale output', async () => {
  const root = makeTempDir('acceptance scope')
  try {
    const batch = artifactFixture(root)
    for (const path of ['scripts/.build', 'package.json', 'tsconfig.base.json', 'test/tsconfig.runtime.json', 'test/contracts', 'test/src/runner', 'test/src/common']) {
      cpSync(join(repoRoot, path), join(root, path), { recursive: true })
    }
    symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    const test = join(root, 'test'), selected = join(test, 'src/plugins/alpha/l4')
    mkdirSync(selected, { recursive: true })
    writeFileSync(join(selected, 'probe.ts'), 'export const probe = true')
    const invalid = 'export const invalid: never = 1'
    for (const dir of ['notify-web/l4', 'alpha/l5']) {
      const path = join(test, 'src/plugins', dir)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'broken.ts'), invalid)
    }
    const { withAcceptanceEntry }: typeof import('../../../../scripts/.build/core/test-entry.js') =
      await import(pathToFileURL(join(root, 'scripts/.build/core/test-entry.js')).href)
    const emitted = () => globSync('.tmp-accept-*/plugins/**/*.js', { cwd: test })
    await withAcceptanceEntry('verify-artifacts', batch, async entry => {
      assert.equal(typeof entry.runVerifyArtifacts, 'function')
      assert.deepEqual(emitted().map(file => file.split(/[\\/]/).slice(1).join('/')), ['plugins/alpha/l4/probe.js'])
      return 0
    })
    assert.deepEqual(emitted(), [])
    mkdirSync(join(test, '.runtime/runner'), { recursive: true })
    writeFileSync(join(test, '.runtime/runner/verify-artifacts.js'), 'export function runVerifyArtifacts() {}')
    writeFileSync(join(selected, 'probe.ts'), invalid)
    await assert.rejects(withAcceptanceEntry('verify-artifacts', batch, async () => 0), /test runtime compilation failed/)
    assert.deepEqual(emitted(), [])
  } finally { removeDir(root) }
})
