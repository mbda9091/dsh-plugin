import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { environmentTest as it } from '../../harness/environment.js'
import { environmentCase, snapshot, sourceRoot } from '../../harness/environment.js'
import { isolationWorker, prepareIsolation } from '../../harness/isolation.js'
import { freshTestHome } from "../../../../.runtime/common/harness/isolation-paths.js"
import { runToTemporaryFiles, stopChild } from "../../../../../scripts/.build/shared/exec.js"
import { assertComplete, plannedChecks, type Report } from '../../../../../scripts/.build/test/verification.js'
import { writeReport } from '../../../../../scripts/.build/test/verification-store.js'
import { digest } from "../../../../../scripts/.build/shared/fs-safety.js"

it('ISO-01 child DSH destinations are isolated while system package settings are shared', () => environmentCase('ISO-01', async f => {
  const prepared = prepareIsolation(f), before = snapshot(prepared.development), parent = { ...process.env }
  const worker = await isolationWorker(f.root, prepared, 'one')
  const report = await worker.finish(); assert.equal(report.ok, true)
  const env = JSON.parse(readFileSync(join(f.root, 'one.env.json'), 'utf8'))
  assert.equal(env.home, report.home); assert.equal(env.profile, join(report.home, 'profiles/web'))
  assert.equal(env.store, join(prepared.shared, 'pnpm-store')); assert.equal(env.userconfig, join(prepared.shared, 'npmrc'))
  assert.ok(existsSync(prepared.shared), 'test cleanup must preserve shared package data')
  assert.equal(env.patch, undefined); assert.equal(env.web, undefined)
  assert.equal(digest(JSON.stringify({ ...process.env })), digest(JSON.stringify(parent)), 'parent environment unchanged'); assert.deepEqual(snapshot(prepared.development), before)
  assert.equal(existsSync(report.home), false); assert.equal(existsSync(join(report.runDir, 'work')), false)
}))

it('ISO-02 unsafe homes rejected and independent processes own distinct homes stores and ports', () => environmentCase('ISO-02', async f => {
  const prepared = prepareIsolation(f), scratch = join(f.root, '.tmp'); mkdirSync(scratch)
  assert.equal(freshTestHome(f.root, scratch, '.tmp/new-home'), join(scratch, 'new-home'))
  for (const path of [scratch, f.personal, join(f.root, '.local/dsh-dev/new')]) assert.throws(() => freshTestHome(f.root, scratch, path), /new directory/)
  symlinkSync(f.personal, join(scratch, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => freshTestHome(f.root, scratch, join(scratch, 'escape/new')), /without links/)
  const workers = await Promise.all(['a', 'b'].map(id => isolationWorker(f.root, prepared, id, 'hold')))
  try {
    const ready = await Promise.all(workers.map(w => w.ready()))
    assert.notEqual(ready[0].home, ready[1].home); assert.notEqual(ready[0].url, ready[1].url)
    workers.forEach(w => w.release())
    const reports = await Promise.all(workers.map(w => w.finish())); assert.ok(reports.every(r => r.ok))
    const next = await (await isolationWorker(f.root, prepared, 'c')).finish()
    assert.equal(next.ok, true); assert.ok(reports.every(r => r.runDir !== next.runDir))
  } finally { await Promise.all(workers.map(w => stopChild(w.started.child))) }
}))

it('ISO-04 CI plan works with broken disk config no plugin lib browser or real host', () => environmentCase('ISO-04', f => {
  for (const path of ['scripts/src', 'scripts/dev.mjs', 'scripts/launch.mjs', 'scripts/tsconfig.json', 'test/contracts', 'tsconfig.base.json', 'package.json', '.gitignore']) {
    cpSync(join(sourceRoot, path), join(f.root, path), { recursive: true })
  }
  mkdirSync(join(f.root, 'node_modules/@types'), { recursive: true })
  for (const name of ['typescript', '@types/node', 'undici-types', 'yaml']) symlinkSync(join(sourceRoot, 'node_modules', name), join(f.root, 'node_modules', name), 'dir')
  const git = (...args: string[]) => {
    const result = runToTemporaryFiles(f.root, 'git', args, { cwd: f.root, timeoutMs: 10000 })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  git('init', '-q'); git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  const sha = git('rev-parse', 'HEAD')
  writeFileSync(f.paths.local, '{broken'); const before = readFileSync(f.paths.local)
  const result = runToTemporaryFiles(f.root, process.execPath, [join(f.root, 'scripts/dev.mjs'), 'ci', '--base', sha, '--plan'], {
    cwd: f.personal, env: { ...process.env, DSH_CLI: 'missing', DSH_PNPM: '', CHROME_PATH: 'missing' }, timeoutMs: 60_000,
  })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readFileSync(f.paths.local), before)
  assert.equal(existsSync(join(f.root, 'plugins')), false)
  assert.equal(existsSync(join(f.root, 'dist')), false)
  assert.equal(existsSync(join(f.root, '.tmp/tests')), false)
}))

it('ISO-06 missing checks, unwritable reports and cleanup failures never pass; tokens redacted', () => environmentCase('ISO-06', async f => {
  const scope = { all: false, repo: ['test'], unit: [], real: [] }
  const now = new Date().toISOString()
  const good: Report = { version: 3, status: 'passed', startedAt: now, finishedAt: now, platform: 'linux', node: process.version,
    scope, checks: plannedChecks(scope).map(c => ({ ...c, status: 'passed' })) }
  assertComplete(good)
  assert.throws(() => assertComplete({ ...good, checks: good.checks.filter(c => c.id !== 'environment-test') }))
  for (const status of ['failed', 'not-run'] as const) {
    assert.throws(() => assertComplete({ ...good, checks: good.checks.map(c => c.id === 'cleanup' ? { ...c, status } : c) }))
  }
  mkdirSync(join(f.root, '.tmp/tests/blocked/report.json'), { recursive: true })
  assert.throws(() => writeReport(f.root, 'blocked', good))
  const prepared = prepareIsolation(f)
  const failed = await (await isolationWorker(f.root, prepared, 'redaction', 'check-fail')).finish()
  assert.equal(failed.ok, false); assert.ok(existsSync(failed.home))
  assert.doesNotMatch(JSON.stringify(failed), /FAKE_TOKEN|FAKE_BEARER/)
  const interrupted = await (await isolationWorker(f.root, prepared, 'cancelled', 'interrupt')).finish()
  assert.equal(interrupted.cleanup, 'interrupted')
  assert.equal(JSON.parse(readFileSync(join(interrupted.runDir, 'cleanup-state.json'), 'utf8')).status, 'interrupted')
}))
