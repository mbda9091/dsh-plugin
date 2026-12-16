import assert from 'node:assert/strict'
import { it } from 'node:test'
import { dirname, join, resolve } from 'node:path'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { makeTempDir, removeDir } from '../../../scripts/.build/test/harness/tmp.js'
import { fixture, snapshot } from '../../../scripts/.build/test/harness/environment.js'
import { fakeAcceptance, installOptions, prepareDelivery, targetPackages } from './targets.js'
import { checkDeliveryLock, runProfileInstall } from '../../../scripts/.build/install/profile-install.js'
import { runStatus } from '../../../scripts/.build/install/status.js'
import { digest } from '../../../scripts/.build/shared/fs-safety.js'
import { writeReport } from '../../../scripts/.build/test/verification-store.js'
import { plannedChecks } from '../../../scripts/.build/test/verification.js'

it('V14: latest acceptance, not publication date, authorizes the exact external archive', async () => {
  const base = makeTempDir('install-delivery'), t = prepareDelivery(fixture(base)), context = t.context()
  const name = '@mbda9091/role-agent', options = { ...installOptions(t.root), only: name }
  const install = (dryRun = false) => runProfileInstall({ ...options, dryRun }, context)
  const before = snapshot(t.home)
  const reject = async () => {
    for (const dry of [true, false]) await assert.rejects(install(dry), /test real role-agent/)
    assert.deepEqual(snapshot(t.home), before)
    assert.equal(existsSync(options.archiveRoot), false)
    assert.equal(existsSync(t.trace), false)
  }
  try {
    const a = targetPackages(t.root, ['role-agent'])
    await reject()
    const now = new Date().toISOString(), scope = { all: false, repo: [], unit: ['role-agent'], real: [] }
    writeReport(t.root, 'unit', { version: 3, platform: process.platform === 'darwin' ? 'mac' : 'linux', scope, node: process.version,
      startedAt: now, finishedAt: now, status: 'passed', checks: plannedChecks(scope).map(c => ({ ...c, status: 'passed' })) })
    await reject()
    const old = fakeAcceptance(a); writeFileSync(old, '{"version":2,"status":"passed"}')
    await reject()
    fakeAcceptance(a)
    assert.equal(await install(true), 0)
    const b = targetPackages(t.root)
    fakeAcceptance(b, 'failed')
    await reject()
    fakeAcceptance(a)
    await assert.rejects(runProfileInstall(installOptions(t.root), context), /test real/)
    assert.deepEqual(snapshot(t.home), before); assert.equal(existsSync(options.archiveRoot), false)
    assert.equal(await install(), 0)
    const spec = () => JSON.parse(readFileSync(join(t.directory, 'package.json'), 'utf8')).dependencies[name] as string
    const archive = resolve(t.directory, spec().slice(5)), stats = statSync(archive)
    assert.equal(dirname(archive), join(options.archiveRoot, a.manifest.batch))
    assert.equal(digest(readFileSync(archive)), a.manifest.packages[0]!.sha256)
    const patch = join(t.directory, 'mbda9091/cordis.patch.yml')
    const user = '- id: role-agent\n  disabled: true\n  config: { custom: 7 }\n'
    writeFileSync(patch, user)
    assert.equal(await install(), 0)
    assert.equal(stats.mtimeMs, statSync(archive).mtimeMs)
    assert.equal(readFileSync(patch, 'utf8'), user)
    const contents = readFileSync(archive); writeFileSync(archive, 'tampered')
    const installed = snapshot(t.home)
    for (const dry of [true, false]) await assert.rejects(install(dry), /archive collision/)
    assert.equal(readFileSync(archive, 'utf8'), 'tampered'); assert.deepEqual(snapshot(t.home), installed)
    writeFileSync(archive, contents)
    const updated = targetPackages(t.root, ['role-agent'], '1.0.1'); fakeAcceptance(updated)
    assert.equal(await install(), 0)
    assert.equal(readFileSync(patch, 'utf8'), user)
    const path = resolve(t.directory, spec().slice(5))
    const stable = snapshot(t.home), stableArchive = snapshot(options.archiveRoot)
    assert.equal(runStatus({ manifest: updated.path }, context), 0)
    assert.deepEqual(snapshot(t.home), stable); assert.deepEqual(snapshot(options.archiveRoot), stableArchive)
    assert.deepEqual(readFileSync(t.trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)[0]), ['plugin', 'update', 'plugin', 'update', 'plugin', 'update'])
    assert.equal(dirname(t.root), dirname(t.home)); renameSync(t.root, join(dirname(t.root), 'moved-repo'))
    checkDeliveryLock(t.directory, name, path)
    assert.equal(digest(readFileSync(path)), updated.manifest.packages[0]!.sha256)
  } finally { removeDir(base) }
})
