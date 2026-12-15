import assert from 'node:assert/strict'
import { it, mock } from 'node:test'
import fs, { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import { finishWork, keepEnvironmentPaths, startWork, usesEnvironmentPaths, withTestWorkLock } from "../../../../scripts/.build/core/test-storage.js"
import { cleanupEnvironmentTests } from '../../../../scripts/.build/commands/test-env-clean.js'
import { FAILURE_RETENTION_MS } from '../../../../test/.runtime/runner/cleanup.js'
import { resolveDsh } from "../../../../scripts/.build/core/dsh-cli.js"
import { runToFilesAsync, sleep } from "../../../../scripts/.build/core/exec.js"
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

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

it('test cleanup: a handled in-process L4 interruption cannot publish a normal environment finish', async () => {
  const f = fixture()
  const write = (path: string, value: string) => { mkdirSync(dirname(join(f.root, path)), { recursive: true }); writeFileSync(join(f.root, path), value) }
  try {
    cpSync(join(repoRoot, 'scripts/.build'), join(f.root, 'scripts/.build'), { recursive: true })
    cpSync(join(repoRoot, 'test/.runtime'), join(f.root, 'test/.runtime'), { recursive: true })
    cpSync(join(repoRoot, 'test/contracts'), join(f.root, 'test/contracts'), { recursive: true })
    cpSync(join(repoRoot, 'scripts/src'), join(f.root, 'scripts/src'), { recursive: true })
    for (const path of ['scripts/dev.mjs', 'scripts/install.mjs', 'scripts/launch.mjs', 'scripts/bootstrap.mjs', 'scripts/tsconfig.json', 'test/tsconfig.json', 'test/tsconfig.runtime.json', 'test/tsconfig.browser.json', 'test/tsconfig.environment.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
      'test/src/runner/environment.ts', 'test/src/runner/environment-worker.ts',
      'test/src/common/harness/environment.ts', 'test/src/common/harness/development.ts', 'test/src/common/harness/isolation.ts', 'profiles/web/cordis.dev.patch.yml']) {
      write(path, readFileSync(join(repoRoot, path), 'utf8'))
    }
    write('package.json', readFileSync(join(repoRoot, 'package.json'), 'utf8'))
    write('node_modules/typescript/package.json', '{"version":"fixture"}'); write('node_modules/typescript/bin/tsc', '')
    mkdirSync(join(f.root, 'node_modules/@deepseek-ai'), { recursive: true })
    symlinkSync(join(repoRoot, 'node_modules/@deepseek-ai/dsh'), join(f.root, 'node_modules/@deepseek-ai/dsh'), process.platform === 'win32' ? 'junction' : 'dir')
    write('test/.build-env/common/environment/fast/interrupt.test.js', `
      import {it} from 'node:test';import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
      import {runIsolatedTest} from '../../../../.runtime/common/harness/test-run.js';
      import {loadCommandContext} from '../../../../../scripts/.build/core/command-context.js';
      it('CFG-01 handled interruption',async()=>{
        const run=process.env.DSH_ENV_TEST_RUN;
        assert.equal(process.ppid,Number(process.env.FIXTURE_PARENT));
        assert.equal(process.env.DSH_HOME,path.join(run,'worker-home'));
        assert.equal(process.env.DSH_PROFILE,'web');
        assert.equal(process.env.DSH_PROFILE_DIR,path.join(run,'worker-home','profiles','web'));
        assert.equal(process.env.DSH_WEB_URL,undefined);
        assert.equal(process.env.DSH_ENV_TEST_BROWSER_PATH,undefined);
        assert.equal(process.env.DSH_ENV_TEST_KEEP,'0');
        assert.equal(process.env.DSH_ENV_TEST_ONLY,'CFG-01');
        assert.equal(process.env.DSH_ENV_TEST_PNPM,undefined);
        assert.equal(process.env.FIXTURE_SETTING,'shared');
        assert.ok(fs.existsSync(path.join(process.cwd(),'.tmp/test-work.lock')));
        const home=path.join(run,'repo 中文 space-signal/.formal-home');fs.mkdirSync(home,{recursive:true});
        await runIsolatedTest('l4',loadCommandContext({},process.cwd(),process.env,'test'),{keep:false,timeoutMs:5000},async c=>{process.emit('SIGINT');c.signal.throwIfAborted()});
        fs.writeFileSync(path.join(run,'CFG-01.json'),JSON.stringify({id:'CFG-01',passed:false,cleanup:'retained failure'}));
        throw new Error('handled interruption fixture');
      });`)
    write('entry.mjs', `import {runTestEnv} from './scripts/.build/commands/test-env.js';import assert from 'node:assert/strict';
      Object.assign(process.env,{FIXTURE_PARENT:String(process.pid),FIXTURE_SETTING:'shared',DSH_HOME:'fake-home',DSH_WEB_URL:'fake-url',
        DSH_PROFILE:'personal',DSH_ENV_TEST_RUN:'stale',DSH_ENV_TEST_KEEP:'1',DSH_ENV_TEST_BROWSER_PATH:'stale',DSH_ENV_TEST_PNPM:'stale'});
      const before={...process.env};
      const monitor=setInterval(()=>assert.deepEqual({...process.env},before),5);
      try {process.exitCode=await runTestEnv('fast',false,undefined,'CFG-01');assert.deepEqual({...process.env},before)}
      finally {clearInterval(monitor)}`)
    const result = await runToFilesAsync(process.execPath, [join(f.root, 'entry.mjs')], { cwd: f.root, timeoutMs: 15000,
      stdoutPath: join(f.root, 'runner.out'), stderrPath: join(f.root, 'runner.err') })
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stderr, /handled interruption fixture/)
    assert.equal(existsSync(join(f.root, '.tmp/test-work.lock')), false)
    const base = join(f.root, '.tmp/environment-tests'), name = readdirSync(base).find(name => name !== 'run-one')!
    const record = JSON.parse(readFileSync(join(base, name, 'cleanup-state.json'), 'utf8'))
    assert.equal(record.complete, false); assert.equal(record.status, 'failed')
    const retained = await cleanupEnvironmentTests(f.root, true, Date.now() + 100 * FAILURE_RETENTION_MS)
    assert.ok(!retained.items.some(item => item.path.startsWith(base)))
    assert.ok(existsSync(join(base, name, 'repo 中文 space-signal/.formal-home')))

    // Unlike a handled cancellation, a worker disappearing before its exit proof
    // must not release the lock on behalf of possibly detached descendants.
    write('test/.runtime/runner/environment-worker.js', 'process.exit(2)')
    const crashed = await runToFilesAsync(process.execPath, [join(f.root, 'entry.mjs')], { cwd: f.root, timeoutMs: 15000,
      stdoutPath: join(f.root, 'crash.out'), stderrPath: join(f.root, 'crash.err') })
    assert.equal(crashed.status, 1, crashed.stdout + crashed.stderr)
    assert.match(crashed.stderr, /exit unconfirmed; lock retained/)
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
