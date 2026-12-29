import assert from 'node:assert/strict'
import { it } from 'node:test'
import { apply as nativeTools } from '@deepseek-ai/dsh-tool-registry-native'
import { ApprovalService } from '@deepseek-ai/dsh-user-approval'
import { PLUS } from './modules.js'
import { MODEL, NATIVE, success } from './plus-fixtures.js'
import { tree } from './tree-fixtures.js'

// The real loop persists the assistant, requests approval, records the simulated
// user's rejection and prepares the continuation from the resulting history.
function toolResponse(tag: string) {
  const output = [
    { type: 'reasoning', id: `rs_${tag}`, encrypted_content: `sealed_${tag}`, summary: [{ type: 'summary_text', text: 'checking' }] },
    { type: 'function_call', id: `fc_${tag}`, call_id: `call_${tag}`, name: 'offline_check', arguments: '{}', status: 'completed' },
  ]
  const events = [
    ...output.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item })),
    { type: 'response.completed', response: { id: `resp_${tag}`, status: 'completed', output } },
  ]
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

it('keeps rejected tool calls paired and replays only same-provider state across native → Plus → native',
  { timeout: 15_000 }, async t => {
    const { ctx, a, wire, follow, toggle } = await tree(t)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    nativeTools(a.ctx, { allow: ['offline_check'] })
    let executions = 0
    a.ctx.tools.register({
      name: 'offline_check', description: 'offline only', parameters: { type: 'object' }, host: 'independent',
      output: { schema: { type: 'string' }, render: () => [] },
      async execute() { executions++; return 'unexpected' },
    })
    a.ctx.on('tools/pre-execute', async () => ({ kind: 'ask' as const }))
    a.ctx.on('approval/request', async () => 'rejected' as const)
    const audit: string[] = []
    ctx.on('session/event', (_, event) => {
      if (event.type === 'approval/asked') audit.push(event.data.toolName)
      if (event.type === 'approval/decided') audit.push(event.data.outcome)
    }, { global: true })

    async function turn(tool?: string) {
      if (tool) wire.respond = () => { wire.respond = success; return toolResponse(tool) }
      const start = wire.sent.length
      follow(a)
      await a.whenIdle()
      assert.equal(wire.sent.length - start, tool ? 2 : 1)
      assert.equal(executions, 0)
    }
    function check(index: number, expected: string[], count: number) {
      const input = wire.sent[index]!.body.input as Record<string, unknown>[]
      assert.deepEqual(input.filter(i => i.type === 'reasoning').map(i => i.encrypted_content), expected)
      const calls = input.filter(i => i.type === 'function_call')
      const results = input.filter(i => i.type === 'function_call_output')
      assert.equal(calls.length, count)
      assert.equal(new Set(calls.map(i => i.call_id)).size, count)
      assert.deepEqual(results.map(i => i.call_id), calls.map(i => i.call_id))
      for (const result of results) assert.match(JSON.stringify(result.output), /user rejected tool/)
      return calls
    }

    a.model.select({ provider: NATIVE, model: MODEL })
    await turn('native')
    check(1, ['sealed_native'], 1)
    a.model.select({ provider: PLUS, model: MODEL })
    await turn('plus')
    check(2, [], 1)
    const normal = check(3, ['sealed_plus'], 2)
    await toggle(true)
    await turn()
    assert.deepEqual(check(4, ['sealed_plus'], 2), normal)
    await toggle(false)
    await turn()
    assert.deepEqual(check(5, ['sealed_plus'], 2), normal)
    a.model.select({ provider: NATIVE, model: MODEL })
    await turn()
    check(6, ['sealed_native'], 2)
    assert.deepEqual(audit, ['offline_check', 'rejected', 'offline_check', 'rejected'])
    assert.deepEqual(wire.sent.map(r => r.body.service_tier), [undefined, undefined, undefined, undefined, 'priority', undefined, undefined])
  })
