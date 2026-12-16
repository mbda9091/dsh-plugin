import assert from 'node:assert/strict'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { prepareHost } from '../../../scripts/.build/test/host.js'
import { check as checkRoleContract, roleChecks } from '../../plugins/role-agent/real/host.js'

it('V8: only real role checks require the contract; integration switches on in the same row', async () => {
  const unit = ['role-agent']
  const scope = { unit, real: [], all: false, repo: [] }
  assert.deepEqual(await prepareHost(scope, () => assert.fail('unit loaded a probe')), { fixtures: [], patch: [], probes: new Map() })
  for (const all of [false, true]) {
    const { fixtures, patch, probes } = await prepareHost({ ...scope, all, real: unit }, file => {
      assert.equal(file, 'test/plugins/role-agent/real/host.ts')
      return fileURLToPath(new URL('../../plugins/role-agent/real/host.js', import.meta.url))
    })
    assert.equal(probes.get('role-agent')?.check, checkRoleContract)
    assert.deepEqual(fixtures, ['test/plugins/role-agent/fixtures/contract'])
    assert.deepEqual(patch.filter(row => row.id === 'role-agent-contract'), [
      { id: 'role-agent-contract', config: { auditProof: true, m5Proof: true, integrationProof: all } },
    ])
  }
})

it('V8: a single authenticated POST must prove the entire role contract, including audit and native tools', async t => {
  let checks = [...roleChecks]
  const request = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.pathname, '/api/role-agent-contract')
    assert.equal(init.method, 'POST')
    assert.equal(new Headers(init.headers).get('cookie'), 'fixture=host')
    return Response.json({ status: 'passed', checks })
  })
  const run = () => checkRoleContract('http://localhost/', 'fixture=host', AbortSignal.timeout(1000))
  assert.deepEqual(await run(), roleChecks)
  assert.equal(request.mock.callCount(), 1)
  for (const id of ['standard-tool-parity', 'reflection-audit-exact-log', 'native-plan-isolation', 'source-feedback-correction']) {
    assert.ok(roleChecks.includes(id))
    checks = roleChecks.map(c => c === id ? 'dedicated-preset' : c)
    await assert.rejects(run, /contract failed/)
  }
})
