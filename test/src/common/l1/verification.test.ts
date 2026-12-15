import assert from 'node:assert/strict'
import { it } from 'node:test'
import { assertComplete, plannedChecks, type Scope, type Report } from '../../../../scripts/.build/core/verification.js'

const owner = 'codex-login'
const scope: Scope = { all: false, repo: [], unit: [owner], real: [owner] }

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
