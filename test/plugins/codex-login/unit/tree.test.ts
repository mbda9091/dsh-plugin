import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { PLUS } from './modules.js'
import { finish, MODEL, NATIVE, request } from './plus-fixtures.js'
import { assertRoute, tree } from './tree-fixtures.js'

it('rechecks a prepared AgentLoop retry and clears intent on a recorded switch away from Plus', async t => {
  const { a, wire, follow, toggle } = await tree(t)
  let retry = true
  a.ctx.on('agent/request-finish', async (_, next) => {
    if (!retry) return next()
    retry = false
    return { kind: 'retry', beforeResend: () => toggle(true) }
  })
  follow(a)
  await a.whenIdle()
  assert.equal(wire.sent.length, 2)
  assertRoute(wire.sent[0]!, false)
  assertRoute(wire.sent[1]!, true)
  a.model.select({ provider: NATIVE, model: MODEL })
  a.model.select({ provider: PLUS, model: MODEL })
  follow(a)
  await a.whenIdle()
  assert.equal(wire.sent.length, 3)
  assertRoute(wire.sent[2]!, false)
})

it('dispatches live DSH child and grandchild turns by the latest root switch, isolated from a second root',
  { timeout: 20_000 }, async t => {
    const { ctx, wire, a, b, start, follow, hold, releaseAll, toggle } = await tree(t)
    let checked = 0
    function check(fast: boolean, provider = PLUS) {
      assert.equal(wire.sent.length, ++checked)
      assertRoute(wire.sent.at(-1)!, fast, MODEL, provider)
    }
    async function spawn(parent: Agent, fast: boolean) {
      const response = hold()
      const handle = await start(parent)
      await response.sent
      check(fast)
      const agent = ctx.agents.get(handle.childId)!
      assert.equal(ctx.subagents.rootOf(agent), a)
      return { agent, handle, response }
    }
    async function advance(child: Awaited<ReturnType<typeof spawn>>, fast: boolean) {
      const next = hold()
      follow(child.agent)
      child.response.release()
      child.response = next
      await next.sent
      check(fast)
    }
    async function auxiliary(agent: Agent, purpose: string, fast: boolean, provider = PLUS) {
      await finish(ctx.llm.stream(request({ sessionId: agent.id, provider,
        purpose: purpose as NonNullable<GenerateOptions['purpose']> })))
      check(fast, provider)
    }
    try {
      const child = await spawn(a, false)
      const grandchild = await spawn(child.agent, false)
      await auxiliary(child.agent, 'compaction', false)
      const prepared = await ctx.llm.prepareCall({ provider: PLUS, model: MODEL })
      await toggle(true)
      await finish(prepared.stream(request({ ...prepared.config, sessionId: grandchild.agent.id })))
      check(true)
      follow(b)
      await b.whenIdle()
      check(false)
      follow(a)
      await a.whenIdle()
      check(true)
      await advance(child, true)
      await advance(grandchild, true)
      await auxiliary(a, 'compaction', true)
      await auxiliary(grandchild.agent, 'compaction', true)
      await auxiliary(grandchild.agent, 'session-title', false)
      await auxiliary(child.agent, 'timeline-report', false)
      await auxiliary(child.agent, 'compaction', false, NATIVE)
      const late = await spawn(a, true)
      late.response.release()
      assert.equal((await late.handle.result).stopReason, 'completed')
      assert.equal(ctx.agents.get(late.agent.id), undefined)
      await auxiliary(late.agent, 'compaction', false)
      await toggle(false)
      await advance(child, false)
      await advance(grandchild, false)
      grandchild.response.release()
      assert.equal((await grandchild.handle.result).stopReason, 'completed')
      child.response.release()
      assert.equal((await child.handle.result).stopReason, 'completed')
      assert.equal(wire.sent.length, checked)
    } finally {
      releaseAll()
    }
  })
