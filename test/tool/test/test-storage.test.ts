import assert from 'node:assert/strict'
import { it, mock } from 'node:test'
import fs, { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import { finishWork, keepEnvironmentPaths, startWork, usesEnvironmentPaths, withTestWorkLock } from "../../../scripts/.build/test/test-storage.js"
import { cleanupEnvironmentTests } from '../../../scripts/.build/test/test-env-clean.js'
import { FAILURE_RETENTION_MS } from '../../../scripts/.build/test/cleanup.js'
import { resolveDsh } from "../../../scripts/.build/shared/dsh-cli.js"
import { runToFilesAsync, sleep } from "../../../scripts/.build/shared/exec.js"
import { makeTempDir, removeDir, repoRoot } from '../../../scripts/.build/test/harness/tmp.js'

function fixture() {
  const root = makeTempDir('test-storage'), run = join(root, '.tmp/tests/one')
  const home = startWork(root, 'one'), state = join(run, 'cleanup-state.json')
  assert.equal(home, join(run, 'work'))
  writeFileSync(join(home, 'trace.zip'), 'disposable')
  writeFileSync(join(run, 'report.json'), '{"historical":"unchanged"}')
  const finish = (status: 'passed' | 'failed' | 'interrupted' = 'failed') => finishWork(root, 'one', status)
  const ended = () => Date.parse(JSON.parse(readFileSync(state, 'utf8')).ended)
  return { root, run, home, state, finish, ended }
}

it('V3: successful cleanup is immediate and removes only this work, not linked targets or reports', () => {
  const f = fixture()
  try {
    const neighbor = startWork(f.root, 'other')
    symlinkSync(neighbor, join(f.home, 'linked'), 'dir')
    assert.throws(() => startWork(f.root, 'one'))
    for (const name of ['.', '../escape', '', 'x/y']) assert.throws(() => startWork(f.root, name))
    f.finish('passed')
    assert.equal(existsSync(f.home), false)
    assert.ok(existsSync(neighbor))
    assert.equal(readFileSync(join(f.run, 'report.json'), 'utf8'), '{"historical":"unchanged"}')
  } finally { removeDir(f.root) }
})

it('V3: only an ordinary failure older than seven days can be reclaimed; preview keeps all bytes', async () => {
  const f = fixture()
  try {
    const shared = join(f.root, '.local/environment-tests/host')
    mkdirSync(shared, { recursive: true })
    symlinkSync(shared, join(f.home, 'cache'), 'dir')
    f.finish()
    const expiry = f.ended() + FAILURE_RETENTION_MS
    assert.equal((await cleanupEnvironmentTests(f.root, true, expiry - 1)).items[0]!.action, 'retain')
    const preview = await cleanupEnvironmentTests(f.root, false, expiry)
    assert.equal(preview.status, 'preview'); assert.equal(preview.items[0]!.action, 'remove')
    assert.ok(existsSync(join(f.home, 'trace.zip')))
    const result = await cleanupEnvironmentTests(f.root, true, expiry)
    assert.equal(result.status, 'passed'); assert.equal(result.items.filter(item => item.removed).length, 1)
    assert.equal(existsSync(f.home), false); assert.ok(existsSync(shared))
    assert.equal(readFileSync(join(f.run, 'report.json'), 'utf8'), '{"historical":"unchanged"}')
    assert.ok((await cleanupEnvironmentTests(f.root, true, expiry)).items.every(item => !item.removed))
  } finally { removeDir(f.root) }
})

for (const state of ['unfinished', 'interrupted', 'invalid-owner', 'unregistered', 'future', 'replaced', 'linked'] as const) {
  it(`V3: ${state} stays protected after the deadline`, async () => {
    const f = fixture()
    try {
      if (state !== 'unfinished') f.finish(state === 'interrupted' ? state : 'failed')
      const record = JSON.parse(readFileSync(f.state, 'utf8'))
      if (state === 'invalid-owner') record.root = f.run
      if (state === 'future') record.ended = new Date(Date.now() + 200 * FAILURE_RETENTION_MS).toISOString()
      if (state === 'unregistered') rmSync(f.state); else writeFileSync(f.state, JSON.stringify(record))
      if (state === 'replaced' || state === 'linked') {
        fs.renameSync(f.home, join(f.run, 'old'))
        if (state === 'linked') symlinkSync(join(f.run, 'old'), f.home, 'dir'); else mkdirSync(f.home)
      }
      if (state !== 'unfinished') assert.throws(() => f.finish('passed'))
      const result = await cleanupEnvironmentTests(f.root, true, Date.now() + 100 * FAILURE_RETENTION_MS)
      assert.ok(!result.items.some(item => item.removed)); assert.ok(existsSync(f.home))
    } finally { removeDir(f.root) }
  })
}

it('V3: refusing linked roots and swapped work directories also applies during finalization', () => {
  const f = fixture()
  try {
    fs.renameSync(f.home, join(f.run, 'old')); symlinkSync(join(f.run, 'old'), f.home, 'dir')
    assert.throws(() => f.finish('passed'))
    assert.ok(existsSync(join(f.home, 'trace.zip')))
    const other = join(f.root, 'other'); mkdirSync(other); symlinkSync(f.run, join(other, '.tmp'), 'dir')
    assert.throws(() => startWork(other, 'bad'))
    assert.equal(existsSync(join(f.run, 'tests')), false)
  } finally { removeDir(f.root) }
})

it('test cleanup: unconfirmed worker exit keeps both work and the parent lock', async () => {
  const f = fixture()
  try {
    const result = await runToFilesAsync(process.execPath, ['--input-type=module', '-e', `
      import { noteUnconfirmedWorkerExit } from './scripts/.build/shared/exec.js'
      import { withTestWorkLock, finishWork } from './scripts/.build/test/test-storage.js'
      const root = process.argv[1]
      await withTestWorkLock(root, 'test', async () => {
        noteUnconfirmedWorkerExit()
        finishWork(root, 'one', 'passed')
      })
    `, f.root], { cwd: repoRoot, timeoutMs: 15000,
      stdoutPath: join(f.root, 'runner.out'), stderrPath: join(f.root, 'runner.err') })
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stderr, /exit unconfirmed; lock retained/)
    assert.ok(existsSync(f.home))
    assert.equal((await cleanupEnvironmentTests(f.root, true)).status, 'skipped')
  } finally { removeDir(f.root) }
})

it('test cleanup: one work lock skips cleanup during tests and lets tests wait for cleanup', async () => {
  const f = fixture()
  try {
    await withTestWorkLock(f.root, 'test', async () => {
      assert.equal((await cleanupEnvironmentTests(f.root, true)).status, 'skipped')
      await assert.rejects(withTestWorkLock(f.root, 'test', async () => {}), /locked/)
    })
    const order: string[] = []
    let waiting: Promise<unknown> | undefined
    await withTestWorkLock(f.root, 'cleanup', async () => {
      waiting = withTestWorkLock(f.root, 'test', async () => { order.push('test') })
      await sleep(150); assert.equal(order.length, 0); order.push('cleanup')
    })
    await waiting; assert.deepEqual(order, ['cleanup', 'test'])
    assert.equal(existsSync(join(f.root, '.tmp/test-work.lock')), false)
  } finally { removeDir(f.root) }
})

it('test cleanup: cancelled waiting does not remove another command lock', async () => {
  const f = fixture(), controller = new AbortController()
  try {
    await withTestWorkLock(f.root, 'cleanup', async () => {
      const pending = withTestWorkLock(f.root, 'test', async () => assert.fail('must not run'), controller.signal)
      controller.abort(new Error('cancelled fixture'))
      await assert.rejects(pending, /cancelled fixture/)
      assert.ok(existsSync(join(f.root, '.tmp/test-work.lock')))
    })
  } finally { removeDir(f.root) }
})

it('test cleanup: explicit historical home is kept before it is created', async () => {
  const f = fixture()
  try {
    f.finish()
    keepEnvironmentPaths(f.root, [join(f.run, 'new-explicit-home')])
    assert.equal(JSON.parse(readFileSync(join(f.run, 'cleanup-state.json'), 'utf8')).keep, true)
    assert.equal((await cleanupEnvironmentTests(f.root, true, Date.now() + 100 * FAILURE_RETENTION_MS)).items[0]!.reason, 'keep')
    assert.ok(existsSync(f.home)); assert.equal(existsSync(join(f.run, 'new-explicit-home')), false)
  } finally { removeDir(f.root) }
})

it('test cleanup: symlink consumer aliases and new children of aliases select the same protected run', () => {
  const f = fixture()
  try {
    f.finish()
    const cli = join(f.home, 'dsh.cjs'), alias = join(f.root, 'outside-dsh.cjs'), directory = join(f.root, 'outside-home')
    writeFileSync(cli, 'console.log("fixture")'); symlinkSync(cli, alias)
    symlinkSync(f.run, directory, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(usesEnvironmentPaths(f.root, [alias]), true)
    assert.equal(usesEnvironmentPaths(f.root, [join(directory, 'work/not-created-yet')]), true)
    assert.equal(usesEnvironmentPaths(f.root, [join(f.root, 'ordinary-user-home')]), false)
    keepEnvironmentPaths(f.root, [alias])
    assert.equal(JSON.parse(readFileSync(join(f.run, 'cleanup-state.json'), 'utf8')).keep, true)
  } finally { removeDir(f.root) }
})

it('test cleanup: a recognized Windows shim protects its resolved Node entry, not just the wrapper', () => {
  const f = fixture()
  try {
    f.finish()
    const entry = join(f.home, 'dsh.cjs'), shim = join(f.root, 'external-dsh.cmd')
    writeFileSync(entry, 'console.log("fixture")')
    writeFileSync(shim, `@echo off\n"%_prog%" "${entry}" %*\n`)
    const runner = resolveDsh({ env: { ...process.env, DSH_CLI: shim }, platform: 'win32' })
    assert.equal(usesEnvironmentPaths(f.root, [shim]), false)
    assert.equal(usesEnvironmentPaths(f.root, [shim, ...runner.build([])]), true)
    keepEnvironmentPaths(f.root, [shim, ...runner.build([])])
    assert.equal(JSON.parse(readFileSync(join(f.run, 'cleanup-state.json'), 'utf8')).keep, true)
  } finally { removeDir(f.root) }
})

it('test cleanup: the common lock is atomically published with a complete ownership record', async () => {
  const f = fixture(), original = fs.linkSync
  let published = false
  const mocked = mock.method(fs, 'linkSync', (...args: Parameters<typeof fs.linkSync>) => {
    assert.equal(JSON.parse(readFileSync(args[0], 'utf8')).kind, 'test')
    assert.equal(existsSync(args[1]), false); published = true
    return original(...args)
  })
  syncBuiltinESMExports()
  try {
    await withTestWorkLock(f.root, 'test', async () => assert.equal(JSON.parse(readFileSync(join(f.root, '.tmp/test-work.lock'), 'utf8')).kind, 'test'))
    assert.equal(published, true)
  } finally { mocked.mock.restore(); syncBuiltinESMExports(); removeDir(f.root) }
})

it('V3: a failed success cleanup cannot pass; failed historical removals can be retried', async () => {
  const f = fixture(), original = fs.rmSync
  try {
    const expiry = Date.now() + 2 * FAILURE_RETENTION_MS
    const mocked = mock.method(fs, 'rmSync', (...args: Parameters<typeof fs.rmSync>) => {
      if (args[0] === f.home) throw new Error('fixture permission denied')
      return original(...args)
    })
    syncBuiltinESMExports()
    try {
      assert.throws(() => f.finish('passed'), /permission denied/)
      assert.ok(existsSync(f.home))
      f.finish('failed')
      const result = await cleanupEnvironmentTests(f.root, true, expiry)
      assert.equal(result.status, 'failed'); assert.match(result.error!, /permission denied/)
      assert.ok(existsSync(f.home))
      assert.equal(JSON.parse(readFileSync(join(f.root, '.tmp/tests/last-cleanup.json'), 'utf8')).status, 'failed')
    } finally { mocked.mock.restore(); syncBuiltinESMExports() }
    assert.equal((await cleanupEnvironmentTests(f.root, true, expiry)).status, 'passed')
    assert.equal(existsSync(f.home), false)
  } finally { removeDir(f.root) }
})
