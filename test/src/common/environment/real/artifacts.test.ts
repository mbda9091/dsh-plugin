import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { environmentCase, environmentTest as it, sourceRoot } from '../../harness/environment.js'
import { workspaceDshVersion } from '../../harness/dsh-version.js'
import { artifactLock, assertConsumed, copyArtifact, loadArtifacts } from '../../../../../scripts/.build/core/artifacts.js'
import { assertChecks, plannedChecks, type Report } from '../../../../../scripts/.build/core/verification.js'
import { readVerifiedPackage, registerVerification } from '../../../../../scripts/.build/core/verification-store.js'
import { isTargetCompatible, resolveTarget } from '../../../../../scripts/.build/core/targets.js'

// The enclosing run owns the only real installation. Reopen its published bytes,
// never the current pointer or a previous successful report.
function batch(copyRoot?: string) {
  const input = process.env.DSH_VERIFICATION_INPUT
  assert.ok(input, 'expected this run’s verification input')
  const report: Report = JSON.parse(readFileSync(input, 'utf8'))
  const { artifact } = report
  assert.ok(artifact && /^[a-f0-9-]{36}$/.test(artifact.batch))
  const dir = join('dist/batches', artifact.batch)
  const set = loadArtifacts(sourceRoot, join(dir, 'manifest.json'), false)
  assert.equal(set.hash, artifact.manifestSha256)
  if (!copyRoot) return { report, artifact, set }
  cpSync(dirname(set.path), join(copyRoot, dir), { recursive: true })
  return { report, artifact, set: loadArtifacts(copyRoot, join(dir, 'manifest.json'), false) }
}

it('ART-01 installed packages match the published batch without repacking', () => environmentCase('ART-01', () => {
  const { report, artifact, set } = batch()
  const target = resolveTarget({ surface: 'web' })
  assert.equal(report.platform, target.platform)
  assert.equal(report.dsh, workspaceDshVersion)
  assert.equal(set.manifest.tools.dsh, report.dsh)
  const compatible = set.manifest.packages.filter(p => isTargetCompatible(p, target))
  assert.deepEqual(artifact.packages, compatible.map(({ name, version, sha256 }) => ({ name, version, sha256 })))
  assert.deepEqual(artifact.packages.map(p => p.name), report.scope.real.map(id => `@mbda9091/${id}`))
  assert.ok(report.checks.some(c => c.owner === 'repo' && c.id === 'real-install' && c.status === 'passed'))
}, false))

it('ART-02-real replaced same-version bytes fail before any profile creation', () => environmentCase('ART-02-real', f => {
  const { set } = batch(f.root)
  writeFileSync(join(dirname(set.path), set.manifest.packages[0]!.path), 'replacement')
  assert.throws(() => loadArtifacts(f.root, set.path, false), /hash changed/)
  assert.ok(!existsSync(join(f.root, 'home')))
}, false))

it('ART-04-real Web acceptance is bound to the actual platform and exact host', () => environmentCase('ART-04-real', f => {
  const { report, artifact, set } = batch(f.root)
  const { scope, platform, dsh } = report
  assert.ok(dsh)
  assert.deepEqual(registerVerification(set, scope, platform, dsh, 'copy'), artifact)
  const target = artifact.packages[0]!
  assert.throws(() => readVerifiedPackage(f.root, target, platform, dsh), /report\.json/)
  assert.throws(() => readVerifiedPackage(f.root, target, platform === 'mac' ? 'linux' : 'mac', dsh), /latest/)
  assert.throws(() => readVerifiedPackage(f.root, target, platform, '0.0.0'), /latest/)
}, false))

it('ART-05-real competing writers are blocked and changed consumer bytes are rejected', () => environmentCase('ART-05-real', f => {
  const { set } = batch(f.root)
  const release = artifactLock(f.root)
  try {
    assert.throws(() => artifactLock(f.root), /locked/)
    const item = set.manifest.packages[0]!
    const input = copyArtifact(set, item, join(f.root, 'inputs', item.path))
    assertConsumed(set, item, input)
    writeFileSync(input, 'changed during consumption')
    assert.throws(() => assertConsumed(set, item, input), /changed during consumption/)
  } finally { release() }
}, false))

it('ART-06 all selected packages passed their host and applicable browser checks in this run', () => environmentCase('ART-06', () => {
  const { report } = batch()
  const selected = (c: Report['checks'][number]) => report.scope.real.includes(c.owner)
  assertChecks(plannedChecks(report.scope).filter(selected), report.checks.filter(selected))
}, false))
