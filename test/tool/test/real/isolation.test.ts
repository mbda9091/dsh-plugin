import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { environmentTest as it } from '../../../../scripts/.build/test/harness/environment.js'
import { environmentCase, snapshot, sourceRoot } from '../../../../scripts/.build/test/harness/environment.js'
import { isolationWorker, prepareIsolation } from '../isolation.js'
import { stopChild } from "../../../../scripts/.build/shared/exec.js"

it('ISO-01-real locked host isolates DSH data and pnpm inherits shared system settings', { timeout: 180_000 }, () => environmentCase('ISO-01-real', async f => {
  const prepared = prepareIsolation(f, true), before = snapshot(prepared.development)
  const report = await (await isolationWorker(f.root, prepared, 'real', 'probe')).finish()
  assert.equal(report.ok, true)
  assert.equal(report.pnpmChecked, true)
  assert.deepEqual(snapshot(prepared.development), before)
  assert.equal(existsSync(report.home), false)
}))

it('ISO-02-real repeated and concurrent hosts have distinct data and ports', { timeout: 240_000 }, () => environmentCase('ISO-02-real', async f => {
  const prepared = prepareIsolation(f, true)
  const first = await (await isolationWorker(f.root, prepared, 'first')).finish(); assert.equal(first.ok, true)
  const workers = await Promise.all(['a', 'b'].map(id => isolationWorker(f.root, prepared, id, 'hold')))
  try {
    const ready = await Promise.all(workers.map(w => w.ready()))
    assert.notEqual(ready[0].url, ready[1].url); assert.notEqual(ready[0].home, ready[1].home)
    assert.ok(ready.every(r => r.home !== first.home))
    const envs = ['a', 'b'].map(id => JSON.parse(readFileSync(join(f.root, `${id}.env.json`), 'utf8')))
    assert.equal(envs[0].store, envs[1].store)
    assert.equal(envs[0].store, join(prepared.shared, 'pnpm-store'))
    workers.forEach(w => w.release())
    assert.ok((await Promise.all(workers.map(w => w.finish()))).every(r => r.ok))
  } finally { workers.forEach(w => w.release()); await Promise.all(workers.map(w => stopChild(w.started.child))) }
}))

it('ISO-03 real lifecycle success startup install timeout and handled interrupt retain truthful diagnostics', { timeout: 300_000 }, () => environmentCase('ISO-03', async f => {
  const prepared = prepareIsolation(f, true)
  const other = createServer((_req, res) => res.end('unrelated'))
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
  const address = other.address(); assert.ok(address && typeof address !== 'string')
  const runs = new Set<string>()
  try {
    for (const mode of ['success', 'start-fail', 'install-fail', 'timeout', 'interrupt', 'retry']) {
      const expectedSuccess = ['success', 'retry'].includes(mode)
      const report = await (await isolationWorker(f.root, prepared, mode, mode === 'retry' ? 'success' : mode)).finish()
      assert.equal(report.ok, expectedSuccess, JSON.stringify(report))
      if (mode === 'timeout') assert.match(report.error, /within 1ms/)
      if (report.home) assert.equal(existsSync(report.home), !expectedSuccess)
      assert.ok(!runs.has(report.runDir))
      runs.add(report.runDir)
      assert.equal(await (await fetch(`http://127.0.0.1:${address.port}`)).text(), 'unrelated')
    }
  } finally { await new Promise<void>((resolve, reject) => other.close(error => error ? reject(error) : resolve())) }
}))

it('ISO-05 CI matrix plans the checked-out change and uses a locked real host', { timeout: 180_000 }, () => environmentCase('ISO-05', async f => {
  const workflow = readFileSync(join(sourceRoot, '.github/workflows/tests.yml'), 'utf8')
  const { parse } = await import('yaml')
  const { jobs, on } = parse(workflow)
  assert.deepEqual(on.push.branches, ['main'])
  assert.ok('pull_request' in on)
  assert.equal(on.workflow_dispatch.inputs.all.default, false)
  const main = jobs.test
  assert.deepEqual(main.strategy.matrix.os, ['macos-latest', 'ubuntu-latest'])
  assert.equal(main['runs-on'], '${{ matrix.os }}')
  assert.equal(main.env.DSH_E2E_BROWSER, 'chromium')
  assert.equal(main['timeout-minutes'], 45)
  const steps: { id?: string; if?: string; uses?: string; run?: string; with?: Record<string, string | number>; env?: Record<string, string> }[] = main.steps
  assert.equal(steps.find(s => s.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'], 0)
  assert.equal(steps.find(s => s.uses?.startsWith('actions/setup-node@'))?.with?.['node-version'], process.versions.node)
  const prerequisites = steps.findIndex(s => s.uses === './.github/actions/security-prerequisites')
  const pnpm = steps.findIndex(s => s.run === 'npm install --global pnpm@11.28.5')
  const initIndex = steps.findIndex(s => s.run === 'sh scripts/init.sh')
  assert.ok(prerequisites >= 0 && pnpm >= 0 && initIndex > prerequisites && initIndex > pnpm)
  assert.ok(!steps.some(s => s.run === 'pnpm install --frozen-lockfile'))
  const plan = steps.findIndex(s => s.id === 'plan')
  const browser = steps.findIndex(s => s.run?.includes('install --with-deps chromium'))
  const run = steps.findIndex(s => s.run === 'node scripts/dev.mjs ci --base "$BASE"')
  const all = steps.findIndex(s => s.run === 'node scripts/dev.mjs test all')
  assert.ok(plan > initIndex && browser > plan && run > browser && all > browser)
  const diff = steps[plan]!
  assert.match(diff.env!.BASE!, /github\.event\.pull_request\.base\.sha .*github\.event\.before .*inputs\.base/)
  assert.match(diff.run!, /git fetch .*origin/)
  assert.match(diff.run!, /git merge-base .*HEAD/)
  assert.match(diff.run!, /node scripts\/dev\.mjs ci --base "\$BASE" --plan/)
  assert.match(diff.run!, /needsBrowser/)
  assert.equal(steps[browser]!.if, "inputs.all || steps.plan.outputs.browser == 'true'")
  assert.equal(diff.if, 'inputs.all != true')
  assert.equal(steps[run]!.if, diff.if)
  assert.equal(steps[all]!.if, 'inputs.all')
  assert.doesNotMatch(workflow, /(?:npm|pnpm) (?:install|add).*global.*(?:@deepseek-ai\/dsh| dsh)/)
  assert.doesNotMatch(workflow, /scripts\/dev\.mjs test-env|--suite|--integration/)
  for (const gate of [jobs['environment-fast'], jobs['environment-real']]) {
    assert.equal(gate.needs, 'test')
    assert.deepEqual(gate.strategy.matrix.os, main.strategy.matrix.os)
    assert.equal(gate.if, 'always()')
    assert.deepEqual(gate.steps.map((s: { run: string }) => s.run), ["test '${{ needs.test.result }}' = success"])
  }
  const prepared = prepareIsolation(f, true)
  const report = await (await isolationWorker(f.root, prepared, 'runner')).finish(); assert.equal(report.ok, true)
  // Missing locked entry fails the probe, never a PATH fallback.
  prepared.env.DSH_PNPM = 'missing'
  const failure = await (await isolationWorker(f.root, prepared, 'wrong-tool')).finish(); assert.equal(failure.ok, false)
}))
