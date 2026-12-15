import assert from 'node:assert/strict'
import { it } from 'node:test'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertL5Report, readL5Suites, selectedSuiteIds } from '../../../../scripts/.build/core/l5-contract.js'
import { resolveL5Suites } from '../../../../test/.runtime/runner/l5-suites.js'
import { l5ReportFixture } from '../harness/l5-report.js'
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

it('L3 L5 feature selection is explicit, deduplicated and independently targeted', () => {
  assert.throws(() => selectedSuiteIds([]), /--suite/)
  assert.throws(() => selectedSuiteIds(['all']), /unknown L5 suite/)
  assert.deepEqual(selectedSuiteIds(['codex-quota', 'codex-quota']), ['codex-quota'])
  const [quota] = resolveL5Suites(['codex-quota'], undefined, { surface: 'web', platform: 'linux' })
  assert.equal(quota?.definition.owner, '@mbda9091/codex-login')
  assert.deepEqual(quota?.definition.fixtures, ['test/fixtures/common/web-ui-support'])
  assert.ok(!quota?.definition.compileBrowser, 'quota must not compile the notification browser')
  const macSuites = resolveL5Suites(['codex-login', 'codex-quota'], undefined, { surface: 'web', platform: 'mac' })
  assert.deepEqual(macSuites.map(suite => suite.id), ['codex-login', 'codex-quota'])
  assert.throws(() => resolveL5Suites(['codex-quota'], undefined, { surface: 'web', platform: 'windows' }), /incompatible/)
  assert.equal(resolveL5Suites(['notify-web'], undefined, { surface: 'web', platform: 'windows' }).length, 1)
  const old = JSON.parse(readFileSync(join(repoRoot, 'test/contracts/verification-policy.v1.json'), 'utf8'))
  const next = readL5Suites()
  assert.deepEqual([...next['codex-login']!.fixture, ...next['codex-quota']!.fixture], old.codexBrowserChecks.fixture)
  assert.deepEqual(next['notify-web']!.fixture, old.browserChecks.fixture)
})

it('L3 L5 report rejects missing checks, borrowed state, wrong owners, skipped cleanup and inflated scope', () => {
  const root = makeTempDir('l5-feature-report')
  try {
    const good = l5ReportFixture(root, ['codex-login', 'codex-quota'])
    assert.doesNotThrow(() => assertL5Report(good, good.requestedSuites))
    const invalid = [
      { ...good, version: 1 }, { ...good, suites: good.suites.slice(1) }, { ...good, ok: false },
      { ...good, requestedSuites: ['notify-web'] }, { ...good, cleanup: 'failed' },
    ]
    for (const value of invalid) assert.throws(() => assertL5Report(value, good.requestedSuites))
    const mutate = (fn: (v: typeof good) => void) => { const v = structuredClone(good); fn(v); assert.throws(() => assertL5Report(v, good.requestedSuites)) }
    for (const node of ['v24.16.0', 'v26.15.1', process.versions.node]) {
      mutate(v => { v.node = node; for (const suite of v.suites) suite.report.node = node })
    }
    mutate(v => { v.suites[1]!.report.node = 'v26.15.1' })
    mutate(v => { v.suites[1]!.report.home = v.suites[0]!.report.home })
    mutate(v => { v.suites[1]!.owner = '@mbda9091/notify-web' })
    mutate(v => { v.suites[1]!.browser.fixture = { passed: true, mode: 'fixture', checks: [] } })
    mutate(v => { v.suites[1]!.report.steps.pop() })
    mutate(v => { v.suites[1]!.installed.push('@mbda9091/notify-web') })
    mutate(v => { v.suites[1]!.report.cleanup = 'failed' })
    mutate(v => { v.suites.reverse() })
  } finally { removeDir(root) }
})
