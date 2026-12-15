import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { artifactFixture, packageFixture, tarball, verificationFixture } from '../harness/artifacts.js'
import { l5ReportFixture } from '../harness/l5-report.js'
import { runtimeFixture } from '../harness/runtime-fixture.js'
import { removeDir } from '../harness/tmp.js'
import { runVerifyArtifacts } from '../../../../test/.runtime/runner/verify-artifacts.js'
import { scopedPackageCoverage, scopedFeatureCoverage, validateVerification, verificationPath } from '../../../../scripts/.build/core/verification-contract.js'
import type { ScopedVerification } from '../../../../scripts/.build/core/verification-contract.js'
import { loadCommandContext } from '../../../../scripts/.build/core/command-context.js'
import { resolveTarget } from '../../../../scripts/.build/core/targets.js'

it('L3 fixed artifact check validates exactly the selected feature while installation still requires full package coverage', async () => {
  const f = runtimeFixture()
  try {
    const source = packageFixture(), owner = '@mbda9091/codex-login'
    const manifest = { ...source.manifest, name: owner, exports: { ...source.manifest.exports, './client': './client.js' }, dsh: { ...source.manifest.dsh, client: { platform: 'web' } } }
    source.files['package.json'] = JSON.stringify(manifest)
    source.files['client.js'] = '// controlled data fixture'
    source.files['cordis.patch.yml'] = `- insert:\n    - id: codex-login\n      name: '${owner}'\n`
    const set = artifactFixture(f.root, tarball(source.files)), pkg = set.manifest.packages[0]!
    const baseline = verificationFixture(set), feature = l5ReportFixture(f.root, ['codex-quota'])
    feature.manifestSha256 = set.hash
    const suite = feature.suites[0]!
    suite.ownerVersion = pkg.version; suite.ownerSha256 = pkg.sha256
    for (const step of suite.report.steps) {
      if (step.name === 'build') { step.name = 'package-contracts'; step.detail = set.hash }
      if (step.name === 'install-owner') step.detail = JSON.stringify([{ name: owner, sha256: pkg.sha256, actual: 'owned-copy' }])
    }
    const settings = loadCommandContext({}, f.root, f.env, 'test'), target = resolveTarget({ surface: 'web' })
    const host = JSON.parse(readFileSync(join(f.root, 'package.json'), 'utf8')).devDependencies['@deepseek-ai/dsh'] as string
    const record: ScopedVerification = { ...baseline, version: 2, requestedSuites: ['codex-quota'], functions: { l4: baseline.functions.l4, l5: feature },
      integration: { status: 'not-run', reason: 'individual feature only' }, tools: { ...baseline.tools, dsh: host }, finishedAt: new Date().toISOString(),
      environment: [baseline.functions.l4!, feature].map(r => ({ kind: r.kind, cleanup: r.cleanup, steps: ['context', 'profile-init', 'install-artifacts', 'cleanup'] })),
      coverage: scopedPackageCoverage(set, target, host, ['codex-quota']), featureCoverage: scopedFeatureCoverage(set,target,['codex-quota']) }
    assert.doesNotThrow(() => validateVerification(set, record, target, host, []))
    assert.throws(() => validateVerification(set, record, target, host, [owner]), /uncovered artifact package features/)
    const path = verificationPath(set, target.platform); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(record))
    assert.equal(await runVerifyArtifacts({ manifest: set.path, keep: false, check: true, suites: ['codex-quota'] }, settings), 0)
    await assert.rejects(runVerifyArtifacts({ manifest: set.path, keep: false, check: true, suites: ['codex-login'] }, settings), /scope does not match/)
    writeFileSync(path, JSON.stringify({ ...record, version: 1 }))
    await assert.rejects(runVerifyArtifacts({ manifest: set.path, keep: false, check: true, suites: ['codex-quota'] }, settings), /scope does not match/)
  } finally { removeDir(f.root) }
})
