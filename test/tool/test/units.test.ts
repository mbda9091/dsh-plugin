import assert from 'node:assert/strict'
import { it } from 'node:test'
import { globSync } from 'node:fs'
import { plannedChecks, repoChecks } from '../../../scripts/.build/test/verification.js'
import { parseTestScope } from '../../../scripts/.build/test/test-request.js'
import { runBeforeReal, unitFiles, publicFiles, publicRealFiles } from '../../../scripts/.build/test/units.js'
import { repoRoot, makeTempDir, removeDir } from '../../../scripts/.build/test/harness/tmp.js'

it('V6: direct tests need exact arguments and a known plugin, never a fallback', () => {
  for (const args of [[], ['real'], ['unit', 'missing'], ['unit', 'role-agent', '--keep'], ['plugin', 'role-agent'],
    ['all', 'notify-web'], ['repo'], ['integration'], ['real', 'codex-login', '--suite', 'codex-quota']]) {
    assert.throws(() => parseTestScope(repoRoot, args), /test unit/)
  }
  const unit = parseTestScope(repoRoot, ['unit', 'role-agent'])
  assert.deepEqual(unit, { all: false, repo: [], unit: ['role-agent'], real: [] })
  assert.deepEqual(parseTestScope(repoRoot, ['real', 'role-agent']), { ...unit, real: unit.unit })
  const empty = makeTempDir('empty tests')
  try { assert.throws(() => unitFiles(empty, 'role-agent'), /no unit tests/) } finally { removeDir(empty) }
})

it('V6: discover every existing plugin and common test once', () => {
  const all = parseTestScope(repoRoot, ['all'])
  const known = globSync('test/plugins/**/*.test.ts', { cwd: repoRoot }).sort()
  assert.deepEqual(all.unit.flatMap(id => unitFiles(repoRoot, id)).sort(), known)
  const common = globSync('test/tool/**/*.test.ts', { cwd: repoRoot })
  assert.deepEqual(repoChecks.flatMap(id => publicFiles(repoRoot, id, true)).sort(), common.filter(f => !f.includes('/real/')).sort())
  assert.deepEqual(repoChecks.flatMap(id => publicRealFiles(repoRoot, id)).sort(), common.filter(f => f.includes('/real/')).sort())
})

it('V4/V7/V9: finish each phase for all owners; failed type or last unit stops all real work', async () => {
  const scope = { all: false, repo: ['shared'], unit: ['notify-web', 'role-agent'], real: ['notify-web', 'role-agent'] }
  for (const fail of ['role-agent/type-check', 'repo/type-check', 'role-agent/unit', '']) {
    const checks = plannedChecks(scope), calls: string[] = []
    const result = runBeforeReal(checks, async (owner, id) => {
      const key = `${owner}/${id}`
      calls.push(key)
      if (key === fail) throw new Error('injected')
    })
    if (fail) {
      await assert.rejects(result, /injected/)
      assert.equal(calls.at(-1), fail)
      assert.equal(checks.filter(c => c.status === 'failed').length, 1)
      if (fail.endsWith('type-check')) assert.ok(!calls.some(key => key.endsWith('/unit')))
    } else {
      await result
      assert.deepEqual(calls.slice(-3), ['repo/shared', 'notify-web/unit', 'role-agent/unit'])
    }
    assert.ok(checks.filter(c => c.id.startsWith('real-')).every(c => c.status === 'not-run'))
  }
})
