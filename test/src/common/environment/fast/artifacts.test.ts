import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { environmentCase, environmentTest as it } from '../../harness/environment.js'
import { artifactFixture, packageFixture, tarball, fixtureDsh as dsh, pass, publish } from '../../harness/artifacts.js'
import { readPackage, checkPackedSource } from "../../../../../scripts/.build/core/artifact-package.js"
import { artifactLock, assertConsumed, copyArtifact, loadArtifacts } from "../../../../../scripts/.build/core/artifacts.js"
import { readVerifiedPackage, registerVerification, writeReport } from '../../../../../scripts/.build/core/verification-store.js'

function evidence(root: string) {
  const scope = { all: false, repo: [], unit: ['role-agent'], real: ['role-agent'] }
  const set = publish(root, scope), artifact = registerVerification(set, scope, 'linux', dsh, 'check')
  const good = pass(scope, artifact), path = writeReport(root, 'check', good)
  const read = (platform: 'linux' | 'mac' = 'linux', version = dsh) => readVerifiedPackage(root, artifact.packages[0]!, platform, version)
  assert.equal(read().set.hash, set.hash)
  return { set, good, path, read }
}

it('ART-02 malformed archives metadata missing files contamination and same-version replacement fail preflight', () => environmentCase('ART-02', f => {
  for (const mutate of [
    (files: Record<string, string>) => { delete files['lib/index.js'] },
    (files: Record<string, string>) => { files['scripts/config/local.json'] = '{}' },
    (files: Record<string, string>) => { files['node_modules/@deepseek-ai/dsh/package.json'] = '{}' },
    (files: Record<string, string>) => { const m = JSON.parse(files['package.json']!); m.dsh.targets.surfaces = ['linux']; files['package.json'] = JSON.stringify(m) },
    (files: Record<string, string>) => { const m = JSON.parse(files['package.json']!); m.dependencies = { '@deepseek-ai/dsh': '*' }; files['package.json'] = JSON.stringify(m) },
    (files: Record<string, string>) => { files['../escape'] = 'bad' },
  ]) { const { files } = packageFixture(); mutate(files); assert.throws(() => readPackage(tarball(files))) }
  const complete = packageFixture(), source = join(f.root, 'alpha')
  for (const [path, text] of Object.entries(complete.files)) { mkdirSync(dirname(join(source, path)), { recursive: true }); writeFileSync(join(source, path), text) }
  const content = readPackage(tarball(complete.files)); checkPackedSource(source, content)
  writeFileSync(join(source, 'lib/required-at-runtime.json'), '{}')
  assert.throws(() => checkPackedSource(source, content), /missing or changed runtime resource/)
  const set = artifactFixture(f.root), { files } = packageFixture()
  files['lib/index.js'] += '\n// same name/version, different bytes'
  writeFileSync(join(dirname(set.path), set.manifest.packages[0]!.path), tarball(files))
  assert.throws(() => loadArtifacts(f.root, set.path), /hash changed/)
  assert.equal(existsSync(join(f.root, '.local')), false)
}))

it('ART-03 missing, corrupt, future, exit-only and incomplete Host evidence are rejected', () => environmentCase('ART-03', f => {
  const { good, path, read } = evidence(f.root)
  for (const invalid of [null, { exitCode: 0 }, { ...good, version: 999 }, { ...good, status: 'failed' },
    { ...good, checks: good.checks.filter(c => c.id !== 'host') }]) {
    writeFileSync(path, JSON.stringify(invalid))
    assert.throws(() => read())
  }
  writeFileSync(path, '{broken')
  assert.throws(() => read())
  rmSync(path)
  assert.throws(() => read(), /ENOENT/)
}))

it('ART-04 Web evidence cannot cover another platform or host version', () => environmentCase('ART-04', f => {
  const { read } = evidence(f.root)
  assert.throws(() => read('mac'))
  assert.throws(() => read('linux', '0.3.1'))
}))

it('ART-05 durable records survive tmp cleanup and consumption detects replacement; pack lock excludes competitors', () => environmentCase('ART-05', f => {
  const { set, read } = evidence(f.root)
  rmSync(join(f.root, '.tmp'), { recursive: true, force: true })
  assert.equal(read().set.hash, set.hash)
  const release = artifactLock(f.root)
  try { assert.throws(() => artifactLock(f.root), /locked/) } finally { release() }
  const p = set.manifest.packages[0]!, input = copyArtifact(set, p, join(f.root, '.tmp/input.tgz'))
  assertConsumed(set, p, input); writeFileSync(input, 'replaced')
  assert.throws(() => assertConsumed(set, p, input), /changed during consumption/)
  const archive = join(dirname(set.path), p.path), original = readFileSync(archive)
  writeFileSync(input, original); writeFileSync(archive, 'replaced')
  assert.throws(() => assertConsumed(set, p, input), /hash changed/)
}))
