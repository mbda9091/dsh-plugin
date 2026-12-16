import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeFixture } from '../dev/runtime-fixture.js'
import { removeDir } from '../../../scripts/.build/test/harness/tmp.js'
import { packageFixture, tarball } from './artifacts.js'
import { beginBuild, completeBuild, toolFingerprint } from '../../../scripts/.build/build/build-record.js'
import { newBatch, describeArtifact, publishManifest, sourceState, loadArtifacts, assertArtifactsUnchanged, copyArtifact, assertConsumed } from '../../../scripts/.build/pack/artifacts.js'
import { publishedBatch, sameDelivery } from '../../../scripts/.build/pack/install-cache.js'

it('L3 delivery: fixed bytes survive source, generation and pointer changes, not corruption', () => {
  const { root } = runtimeFixture()
  try {
    const pkg = packageFixture(), dir = join(root, 'plugins/alpha')
    mkdirSync(join(dir, 'lib'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), pkg.files['package.json']!)
    writeFileSync(join(dir, 'lib/index.js'), pkg.files['lib/index.js']!)
    assert.equal(publishedBatch(root, 'alpha'), undefined)
    completeBuild(root, beginBuild(root))
    const publish = () => {
      const { batch, directory } = newBatch(root), file = 'mbda9091-alpha-1.0.0.tgz'
      writeFileSync(join(directory, file), tarball(pkg.files))
      return publishManifest(root, { version: 2, scope: 'alpha', batch, createdAt: new Date().toISOString(), source: sourceState(root, 'alpha'), fingerprint: toolFingerprint(root), tools: { node: process.version, pnpm: '11.28.5', dsh: '0.2.1-rc.2' }, packages: [describeArtifact(join(directory, file), file)] })
    }
    const path = publish(), current = loadArtifacts(root, path), fixed = publishedBatch(root, 'alpha')!
    assert.equal(publishedBatch(root, 'all'), undefined)
    const item = fixed.manifest.packages[0]!
    assert.equal(sameDelivery(fixed, [item]), true)
    assert.equal(sameDelivery(fixed, [{ ...item, version: '1.0.1' }]), false)
    assert.throws(() => sameDelivery(fixed, [{ ...item, sha256: 'other' }]), /version bump/)
    rmSync(join(dir, 'lib'), { recursive: true })
    writeFileSync(join(dir, 'source.ts'), 'new code')
    writeFileSync(join(root, 'node_modules/esbuild/package.json'), '{"version":"2.0.0"}')
    assert.notDeepEqual(toolFingerprint(root), fixed.manifest.fingerprint)
    assert.throws(() => assertArtifactsUnchanged(current), /source state changed/)
    const input = copyArtifact(fixed, item, join(root, '.tmp/input.tgz'))
    const next = publish()
    assert.throws(() => assertArtifactsUnchanged(current), /superseded/)
    assertConsumed(fixed, item, input)
    writeFileSync(join(root, 'dist/batches', fixed.manifest.batch, item.path), 'corrupt')
    assert.throws(() => assertConsumed(fixed, item, input), /hash changed/)
    writeFileSync(next, JSON.stringify({ ...publishedBatch(root, 'alpha')!.manifest, createdAt: 'forged' }))
    assert.throws(() => publishedBatch(root, 'alpha'), /manifest changed/)
  } finally { removeDir(root) }
})
