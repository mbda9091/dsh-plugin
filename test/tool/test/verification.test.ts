import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertComplete, browserPlan, browserSuites, plannedChecks, repoChecks, type Check, type Scope, type Report } from '../../../tool/.build/test/verification.js'
import { BrowserFailure, recordFailure, runBrowserChecks } from '../../../tool/.build/test/run.js'
import { withWebShutdown } from '../../../tool/.build/test/harness/web.js'
import { UnconfirmedTestExit } from '../../../tool/.build/test/harness/failure.js'
import { diagnostic, safeText, withEvidence } from '../../../tool/.build/test/diagnostic.js'
import { readyHost, checkHost, checkLoad, type HostContext } from '../../../tool/.build/test/host.js'
import { repoRoot } from '../../../tool/.build/shared/root.js'
import { browserSummary } from '../../../tool/.build/test/harness/browser-timing.js'
import { pass } from '../pack/artifacts.js'
import { makeTempDir, removeDir } from '../../../tool/.build/test/harness/tmp.js'

const owner = 'codex-login'
const scope: Scope = { all: false, repo: [], unit: [owner], real: [owner] }

it('V4/V8: preserve safe activation, loading and capability evidence, never copy page data', async t => {
  const root = makeTempDir('host-errors'), logDir = join(root, 'logs')
  t.after(() => removeDir(root))
  mkdirSync(logDir)
  const path = join(logDir, 'verification.web.err.log')
  writeFileSync(path, 'private')
  const ctx = { runDir: root, logDir, page: { pageUrl: 'https://invalid', cookie: 'private' }, options: { timeoutMs: 5000 } } as HostContext
  await assert.rejects(readyHost(ctx, '', 'did not activate @mbda9091/example Cookie: private'), error => {
    assert.equal(diagnostic(error), 'artifact activation failed: @mbda9091/example\nevidence: logs/verification.web.err.log')
    return true
  })
  await assert.rejects(checkLoad(ctx, { manifest: { packages: [] } } as unknown as Parameters<typeof checkLoad>[1], owner), /missing or incompatible Host target: codex-login/)
  await assert.rejects(checkHost(ctx, { async check() {
    const error = new Error('SSE probe failed: {"content":"private"}')
    error.stack = `${error}\n    at check (file://${repoRoot}/.tmp/tests/demo/work/compiled/test/plugins/demo/real/host.js:2:3)`
    throw error
  } }), error => {
    assert.match(diagnostic(error), /SSE probe failed.*test\/plugins\/demo\/real\/host.js:2:3 \(compiled\)/)
    assert.doesNotMatch(diagnostic(error), /private/)
    return true
  })
  symlinkSync(logDir, join(root, 'alias'))
  const output = withEvidence('x'.repeat(2000), root, [join(root, 'alias', 'verification.web.err.log'), join(root, '../outside'), logDir, path])
  assert.equal(output.length, 1500)
  assert.ok(output.endsWith('evidence: logs/verification.web.err.log'))
  for (const value of ['cookie: private', 'Authorization: Basic private', 'password="private"', 'GET https://example.test/?token=private', '<body>private', 'err\n::warning::private']) {
    assert.doesNotMatch(safeText(value), /private/)
  }
})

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
  assert.deepEqual(await abort(), checks())
  const partial = await abort(JSON.stringify(passed.slice(0, 2)))
  assert.deepEqual(partial.map(c => c.status), ['passed', 'passed', 'not-run', 'not-run'])
  for (const bad of ['[', 'null', JSON.stringify([passed[0], passed[0]]), JSON.stringify([passed[1]]),
    JSON.stringify([{ ...passed[0], owner: 'other' }]), JSON.stringify(checks())]) {
    assert.deepEqual(await abort(bad), checks())
  }
  // Even an abort after the very last result must reject the run.
  assert.deepEqual(await abort(JSON.stringify(passed)), passed)
  const success = checks()
  await runBrowserChecks(success, root, root, async () => {})
  assert.deepEqual(success, passed)
  writeFileSync(path, JSON.stringify(passed.slice(0, 2)))
  await assert.rejects(runBrowserChecks(checks(), root, root, async () => {}), /incomplete verification/)
})

it('diagnostics: require explicit browser attribution consistent with validated progress', async t => {
  const root = makeTempDir('browser-failure')
  t.after(() => removeDir(root))
  const unverified: Check[] = [{ owner, id: 'a', status: 'not-run' }]
  await assert.rejects(runBrowserChecks(unverified, root, root, async () => { throw new BrowserFailure('assertion', 'a') }), /no verified progress/)
  assert.equal(unverified[0]!.status, 'not-run')
  writeFileSync(join(root, 'results.json'), '[{"owner":"private","id":"secret","status":"passed"}]')
  await assert.rejects(runBrowserChecks(unverified, root, root, async () => {}), error => {
    assert.match(diagnostic(error), /browser\/results.*invalid checks\nevidence: results.json/)
    assert.doesNotMatch(diagnostic(error), /private|secret/)
    return true
  })
  for (const [id, progress, expected] of [
    ['b', ['a'], ['passed', 'failed', 'not-run']],
    ['c', ['a'], ['passed', 'not-run', 'not-run']],
    ['b', ['b', 'a'], ['not-run', 'not-run', 'not-run']],
    ['a', ['a'], ['passed', 'not-run', 'not-run']],
    ['unknown', [], ['not-run', 'not-run', 'not-run']],
    [undefined, ['a', 'b', 'c'], ['passed', 'passed', 'passed']],
  ] as const) {
    const checks: Check[] = ['a', 'b', 'c'].map(id => ({ owner, id, status: 'not-run' }))
    writeFileSync(join(root, 'results.json'), JSON.stringify(progress.map(id => ({ owner, id, status: 'passed' }))))
    const error = new BrowserFailure(id ? 'assertion' : 'browser/close', id)
    await assert.rejects(runBrowserChecks(checks, root, root, async () => { throw error }), e => e === error)
    assert.deepEqual(checks.map(c => c.status), expected)
    const report: Report = { ...pass(scope), checks }
    recordFailure(report, error)
    assert.equal(report.status, 'failed')
    assert.equal(report.runErrors?.length ?? 0, checks.some(c => c.status === 'failed') ? 0 : 1)
  }
})

it('diagnostics: preserve primary, independent shutdown error and untouched subsequent checks', async () => {
  const report = pass(scope)
  const later = report.checks.find(c => c.id === 'verify-artifacts')!
  later.status = 'not-run'
  const stop = async () => { throw new Error('stop timeout') }
  await assert.rejects(withWebShutdown(async () => { throw new BrowserFailure('launch failed') }, stop), error => {
    assert.ok(error instanceof UnconfirmedTestExit)
    recordFailure(report, error)
    return true
  })
  assert.equal(report.runErrors?.length, 2)
  assert.match(report.runErrors![0]!, /^primary .*launch failed/)
  assert.match(report.runErrors![1]!, /^teardown .*web\/close.*stop timeout/)
  assert.equal(later.status, 'not-run')
  const closed = pass(scope)
  await assert.rejects(withWebShutdown(async () => 'verified', stop), error => {
    recordFailure(closed, error)
    return true
  })
  assert.equal(closed.runErrors?.length, 1)
  assert.match(closed.runErrors![0]!, /^primary .*web\/close/)
  assert.ok(closed.checks.every(c => c.status === 'passed'))
  assert.throws(() => assertComplete({ ...closed, status: 'passed' }), /run errors/)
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
  assert.deepEqual(browserSuites(owner).map(s => s.entry.split('/').at(-1)), ['login.mjs', 'quota-entry.mjs', 'fast.mjs'])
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
