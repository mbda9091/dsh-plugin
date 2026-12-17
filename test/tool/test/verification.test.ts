import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertComplete, browserPlan, browserSuites, plannedChecks, repoChecks, type Check, type Scope, type Report } from '../../../tool/.build/test/verification.js'
import { runBrowserChecks } from '../../../tool/.build/test/run.js'
import { browserSummary } from '../../../tool/.build/test/harness/browser-timing.js'
import { pass } from '../pack/artifacts.js'
import { makeTempDir, removeDir } from '../../../tool/.build/test/harness/tmp.js'

const owner = 'codex-login'
const scope: Scope = { all: false, repo: [], unit: [owner], real: [owner] }

it('reports browser phases and deadline order without forwarding arbitrary worker output', () => {
  const output = ['browser-time 1 100 launch -', 'browser-time 2 200 context a', 'browser-time 3 215 body -',
    'browser-time 4 220 setup -', 'browser-time 5 235 body -', 'browser-time 6 240 deadline -',
    'browser-time 7 240 shutdown -', 'browser-time 8 241 error -', 'browser-time 9 260 end -'].join('\n')
  assert.deepEqual(browserSummary(output, ['a']), [
    'group 120ms launch=100 shutdown=20', 'a 40ms context=15 body=10 setup=15',
    '140ms a/body deadline', '141ms -/shutdown error',
  ])
  assert.deepEqual(browserSummary('PASS a', ['a']), [])
  for (const bad of ['2 103 context secret', '2 110 secret -', '2 Infinity body -', '2 10 close -', '3 101 end -', '2 109']) {
    assert.deepEqual(browserSummary(`browser-time 1 100 launch -\nsecret\nbrowser-time ${bad}`, ['a']),
      ['incomplete timing', 'interrupted at -/launch'])
  }
})

it('V10: interruption preserves only validated browser progress flushed during shutdown', async t => {
  const root = makeTempDir('browser-interrupt')
  t.after(() => removeDir(root))
  const checks = (): Check[] => ['a', 'b', 'c', 'd'].map(id => ({ owner, id, status: 'not-run' }))
  const passed = checks().map(c => ({ ...c, status: 'passed' }))
  const interrupted = new Error('verification interrupted')
  const path = join(root, 'results.json')
  async function abort(output?: string) {
    const items = checks()
    await assert.rejects(runBrowserChecks(items, root, root, async () => {
      try { throw interrupted } finally {
        if (output !== undefined) writeFileSync(path, output)
      }
    }), error => error === interrupted)
    return items
  }
  assert.equal((await abort())[0]!.status, 'failed')
  const partial = await abort(JSON.stringify(passed.slice(0, 2)))
  assert.deepEqual(partial.map(c => c.status), ['passed', 'passed', 'failed', 'not-run'])
  assert.match(partial[2]!.error!, /verification interrupted/)
  for (const bad of ['[', 'null', JSON.stringify([passed[0], passed[0]]), JSON.stringify([passed[1]]),
    JSON.stringify([{ ...passed[0], owner: 'other' }]), JSON.stringify(checks())]) {
    assert.deepEqual((await abort(bad)).map(c => c.status), ['failed', 'not-run', 'not-run', 'not-run'])
  }
  // Even an abort after the very last result must reject the run.
  assert.deepEqual(await abort(JSON.stringify(passed)), passed)
  const success = checks()
  await runBrowserChecks(success, root, root, async () => {})
  assert.deepEqual(success, passed)
  writeFileSync(path, JSON.stringify(passed.slice(0, 2)))
  await assert.rejects(runBrowserChecks(checks(), root, root, async () => {}), /incomplete verification/)
})

it('plans new Host and Client probes from files without evaluating them, and rejects invalid declarations', t => {
  const root = makeTempDir('suite-discovery')
  t.after(() => removeDir(root))
  function plugin(id: string, client: boolean) {
    const pkg = join(root, 'plugins', id), dir = join(root, 'test/plugins', id, 'real')
    mkdirSync(pkg, { recursive: true }); mkdirSync(dir, { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ dsh: client ? { client: {} } : {} }))
    writeFileSync(join(dir, 'host.ts'), 'throw Error("probe must not run")')
    writeFileSync(join(dir, 'browser.mjs'), 'throw Error("browser must not run")')
    return (groups: unknown[]) => writeFileSync(join(dir, 'cases.json'), JSON.stringify(groups))
  }
  const ids = ['worker', 'client'], plan = () => browserPlan(ids, root)
  assert.throws(plan, /missing Host/)
  plugin('worker', false)
  const declare = plugin('client', true)
  assert.throws(plan, /coverage mismatch/)
  const group = { entry: 'browser.mjs', checks: ['first'] }
  for (const bad of [{ checks: [] }, { checks: ['x', 'x'] }, { entry: '../browser.mjs' },
    { entry: 'missing.ts' }, { fixtures: ['test/plugins/worker/fixtures/shared'] }, { plugin: 'worker' }]) {
    declare([{ ...group, ...bad }]); assert.throws(plan)
  }
  declare([group])
  assert.deepEqual(plan().map(s => s.plugin), ['client'])
  const early = plugin('early', true)
  ids.push('early')
  early([{ ...group, requiresEmptySession: true, checks: ['blank'] }])
  assert.deepEqual(plan().map(s => s.plugin), ['early', 'client'])
  declare([{ ...group, requiresEmptySession: true }])
  assert.throws(plan, /multiple groups/)
})

it('keeps public environment checks distinct from the plugin verification session', () => {
  const selected = { all: false, repo: repoChecks, unit: [], real: [] }
  const ids = (input: Scope) => plannedChecks(input).map(c => c.id)
  const publicOnly = ids(selected)
  assert.deepEqual(publicOnly.filter(id => id.startsWith('environment-')),
    ['environment-init', 'environment-install', 'environment-test'])
  assert.ok(!publicOnly.includes('real-start'))
  const combined = ids({ ...scope, repo: repoChecks })
  assert.equal(combined.filter(id => id === 'real-start').length, 1)
  assert.deepEqual(combined.slice(-6), ['verify-artifacts', 'environment-init', 'environment-build',
    'environment-install', 'environment-test', 'cleanup'])
  assert.ok(!combined.includes('I1'))
})

it('V9: only the full run needs same-host integration; neither individual probes nor duplicate outcomes suffice', () => {
  assert.deepEqual(browserSuites(owner).map(s => s.entry.split('/').at(-1)), ['login.mjs', 'quota-entry.mjs'])
  assert.deepEqual(browserSuites('role-agent'), [])
  const ids = [owner, 'compaction-count', 'notify-web', 'role-agent']
  const selected = { all: false, unit: ids, real: ids, repo: repoChecks }
  const report = pass({ ...selected, all: true })
  const separate = pass(selected)
  assertComplete(report)
  assertComplete(separate)
  assert.throws(() => assertComplete({ ...report, checks: separate.checks }))
  for (const id of ['I1', 'I2', 'I3', 'I4', 'host', 'load', 'cleanup']) {
    assert.throws(() => assertComplete({ ...report, checks: report.checks.filter(c => c.id !== id) }))
  }
})

it('V13: each planned check, including every browser assertion, must pass exactly once', () => {
  const checks = plannedChecks(scope)
  assert.ok(checks.every(c => c.status === 'not-run'))
  assert.ok(checks.some(c => c.id === 'composer-model-badge-tones-light-dark'))
  assert.ok(checks.some(c => c.id === 'native-flow-status-and-authentication'))
  const report: Report = { version: 3, platform: 'linux', node: process.version, startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(), status: 'passed', scope, checks: checks.map(c => ({ ...c, status: 'passed' })) }
  assertComplete(report)
  const index = checks.findIndex(c => c.id === 'composer-model-badge-tones-light-dark')
  for (const changed of [checks, report.checks.toSpliced(index, 1), [...report.checks, report.checks[index]!],
    report.checks.with(index, { ...report.checks[index]!, owner: 'repo' })]) {
    assert.throws(() => assertComplete({ ...report, checks: changed }))
  }
  for (const change of [{ unit: [] }, { unit: [owner, owner] }, { all: true }, { repo: ['unknown'] }]) {
    assert.throws(() => assertComplete({ ...report, scope: { ...scope, ...change } }))
  }
})
