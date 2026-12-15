import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { describeArtifact, loadArtifacts, newBatch, publishManifest, sourceState, type ArtifactSet } from '../../../../scripts/.build/core/artifacts.js'
import { digest } from '../../../../scripts/.build/core/fs-safety.js'
import { plannedChecks, type Report, type Scope } from '../../../../scripts/.build/core/verification.js'
import { currentPackage, readVerifiedPackage, registerVerification, writeReport } from '../../../../scripts/.build/core/verification-store.js'
import { packageFixture, tarball } from '../harness/artifacts.js'
import { makeTempDir, removeDir } from '../harness/tmp.js'

const dsh = '0.3.0-rc.2', id = 'codex-login', name = `@mbda9091/${id}`
const single: Scope = { all: false, repo: [], unit: [id], real: [id] }
const members = [id, 'compaction-count', 'notify-web', 'role-agent']
const all: Scope = { all: true, repo: ['init', 'build', 'install', 'test', 'shared'], unit: members, real: members }

function publish(root: string, scope: Scope, extra = ''): ArtifactSet {
  const { batch, directory } = newBatch(root)
  const packages = scope.real.map(plugin => {
    const { manifest, files } = packageFixture()
    if (plugin !== 'role-agent') {
      Object.assign(manifest.dsh, { client: { platform: 'web' } })
      Object.assign(manifest.exports, { './client': './lib/client.js' })
      files['lib/client.js'] = 'void 0'
    }
    files['package.json'] = JSON.stringify(manifest)
    for (const key in files) files[key] = files[key]!.replaceAll('alpha', plugin)
    files['README.md'] += extra
    const file = `${plugin}.tgz`
    writeFileSync(join(directory, file), tarball(files))
    return describeArtifact(join(directory, file), file)
  })
  const path = publishManifest(root, { version: 2, batch, packages, scope: scope.all ? 'all' : scope.real.join('+'),
    source: sourceState(root), createdAt: new Date().toISOString(), fingerprint: {}, tools: { node: process.version, pnpm: '11.28.5', dsh } })
  return loadArtifacts(root, path, false)
}

function pass(scope: Scope, artifact?: Report['artifact']): Report {
  const now = new Date().toISOString()
  return { version: 3, status: 'passed', startedAt: now, finishedAt: now, platform: 'linux', node: process.version, scope,
    ...(artifact ? { dsh, artifact } : {}), checks: plannedChecks(scope).map(check => ({ ...check, status: 'passed' })) }
}

it('V13: a failed all run supersedes a single pass across batches; revalidating A restores only its own package', () => {
  const root = makeTempDir('report history')
  try {
    const a = publish(root, single), target = currentPackage(root, name, '1.0.0')
    const read = () => readVerifiedPackage(root, target, 'linux', dsh)
    assert.throws(read)
    const first = pass(single, registerVerification(a, single, 'linux', dsh, 'first'))
    const previous = writeReport(root, 'first', first)
    assert.equal(read().run, 'first')
    assert.throws(() => writeReport(root, 'first', first))
    assert.throws(() => registerVerification(a, single, 'linux', dsh, 'first'))
    const b = publish(root, all)
    assert.deepEqual(currentPackage(root, name, '1.0.0'), target)
    const unit = writeReport(root, 'unit', pass({ ...single, real: [] }))
    assert.equal(unit, join(root, '.tmp/tests/unit/report.json'))
    assert.equal(read().set.hash, a.hash)
    assert.throws(() => registerVerification(b, single, 'linux', dsh, 'wrong-scope'))
    assert.equal(read().run, 'first')
    const failed = pass(all, registerVerification(b, all, 'linux', dsh, 'second'))
    assert.throws(read) // registered but interrupted before writing anything
    failed.status = 'failed'
    failed.checks[failed.checks.length - 1] = { ...failed.checks.at(-1)!, status: 'failed', error: 'cooperation failed' }
    const second = writeReport(root, 'second', failed)
    assert.throws(read)
    writeReport(root, 'third', pass(single, registerVerification(a, single, 'linux', dsh, 'third')))
    assert.equal(read().run, 'third')
    assert.equal(read().set.hash, a.hash)
    assert.deepEqual(JSON.parse(readFileSync(previous, 'utf8')), first)
    assert.deepEqual(JSON.parse(readFileSync(second, 'utf8')), failed)
    const other = currentPackage(root, '@mbda9091/role-agent', '1.0.0')
    assert.throws(() => readVerifiedPackage(root, other, 'linux', dsh))
  } finally { removeDir(root) }
})

it('V13: reject stale or malformed evidence, missing and repeated checks, wrong identity and changed tarballs', () => {
  const root = makeTempDir('report integrity')
  try {
    const set = publish(root, single), target = currentPackage(root, name, '1.0.0')
    const artifact = registerVerification(set, single, 'linux', dsh, 'verified')
    const report = pass(single, artifact), path = writeReport(root, 'verified', report)
    const read = () => readVerifiedPackage(root, target, 'linux', dsh)
    assert.equal(read().set.path, set.path)
    assert.throws(() => readVerifiedPackage(root, target, 'mac', dsh))
    assert.throws(() => readVerifiedPackage(root, target, 'linux', '0.3.1'))
    assert.throws(() => readVerifiedPackage(root, { ...target, version: '1.0.1' }, 'linux', dsh))
    assert.throws(() => readVerifiedPackage(root, { ...target, name: '@mbda9091/role-agent' }, 'linux', dsh))
    assert.throws(() => currentPackage(root, name, '1.0.1'))
    const browser = report.checks.find(check => check.owner === id && !['type-check', 'build', 'unit', 'load', 'host'].includes(check.id))!
    assert.ok(browser)
    for (const change of [
      { version: 2 }, { finishedAt: 'not a date' }, { platform: 'mac' }, { dsh: '0.3.1' }, { node: null },
      { checks: report.checks.filter(c => c !== browser) }, { checks: report.checks.concat(browser) },
      { checks: report.checks.map(check => ({ ...check, status: 'not-run' })) },
      { scope: { ...single, real: [] } }, { scope: { ...single, unit: [] } }, { scope: { ...single, real: id } },
      { artifact: { ...artifact, batch: '../outside' } }, { artifact: { ...artifact, manifestSha256: 'a'.repeat(64) } },
      { artifact: { ...artifact, packages: [target, target] } }, { artifact: { ...artifact, packages: [{ ...target, sha256: 'b'.repeat(64) }] } },
    ]) {
      writeFileSync(path, JSON.stringify({ ...report, ...change }))
      assert.throws(read, JSON.stringify(change))
    }
    writeFileSync(path, JSON.stringify(report))
    assert.equal(read().set.hash, set.hash)
    writeFileSync(join(dirname(set.path), `${id}.tgz`), 'different bytes')
    assert.throws(read, /hash changed/)
    assert.throws(() => currentPackage(root, name, '1.0.0'))
  } finally { removeDir(root) }
})

it('V13: conflicting publications, unknown capabilities and a stale batch are not evidence', () => {
  const root = makeTempDir('report publication')
  try {
    const a = publish(root, single), b = publish(root, all)
    const unknown = { ...single, unit: ['unregistered'], real: ['unregistered'] }
    assert.throws(() => registerVerification(publish(root, unknown), unknown, 'linux', dsh, 'unknown'), /unsupported/)
    assert.throws(() => registerVerification(a, single, 'linux', '0.3.1', 'wrong-host'))
    // Simulate importing an old independent publication without sharing the version guard.
    unlinkSync(join(root, 'dist/versions', digest(`${name}@1.0.0`)))
    publish(root, single, 'changed without version bump')
    assert.throws(() => currentPackage(root, name, '1.0.0'), /conflicting/)
    writeFileSync(b.path, '{}')
    assert.throws(() => registerVerification(b, all, 'linux', dsh, 'stale'))
  } finally { removeDir(root) }
})

it('V13: registration and report errors never restore earlier success; links and non-run paths are refused', () => {
  const root = makeTempDir('report paths')
  try {
    const a = publish(root, single), target = currentPackage(root, name, '1.0.0')
    const read = () => readVerifiedPackage(root, target, 'linux', dsh)
    const start = (run: string) => registerVerification(a, single, 'linux', dsh, run)
    assert.throws(() => start('../escape'))
    writeReport(root, 'original', pass(single, start('original')))
    const interrupted = start('interrupted')
    const base = join(root, 'dist/verification'), path = join(base, 'interrupted/report.json')
    mkdirSync(path)
    assert.throws(() => writeReport(root, 'interrupted', pass(single, interrupted)))
    assert.throws(read)
    const b = publish(root, all), dir = join(base, 'latest/linux', dsh)
    mkdirSync(join(dir, b.manifest.packages[1]!.sha256))
    assert.throws(() => registerVerification(b, all, 'linux', dsh, 'partial'))
    const latest = join(dir, target.sha256)
    assert.equal(readFileSync(latest, 'utf8').trim(), 'partial')
    assert.throws(read)
    writeFileSync(latest, '../original')
    assert.throws(read)
    unlinkSync(latest)
    const sentinel = join(root, 'sentinel')
    symlinkSync(sentinel, latest)
    assert.throws(() => start('linked'))
    assert.equal(existsSync(sentinel), false)
  } finally { removeDir(root) }
})
