import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, type Agent } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { apply as nativeTools } from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { MemorySessionData } from '../../../fixtures/session-data.js'
import { FastController, LoginController, PLUS } from './modules.js'
import { fixture, MODEL, success } from './plus-fixtures.js'

/** Expected route comes from the scenario, not the captured request body. */
export function assertRoute(
  { body, headers }: { body: Record<string, unknown>; headers: Headers },
  fast: boolean, model: string = MODEL, provider: string = PLUS,
) {
  assert.equal(body.model, model)
  if (fast) assert.equal(body.service_tier, 'priority')
  else assert.ok(!('service_tier' in body))
  assert.equal(headers.get('x-codex-routing-hint'),
    provider === PLUS ? `model=${model}${fast ? ';tier=priority' : ''}` : null)
}

export async function tree(t: TestContext) {
  const { ctx, wire, owned } = await fixture(t, {}, undefined, (id): boolean => fast.useFast(id))
  const login = new LoginController(ctx, 600_000)
  const fast = new FastController(ctx, login, owned)
  t.after(() => login.dispose())
  new MemorySessionData(ctx)
  new SessionStore(ctx)
  new SessionProjectionRegistry(ctx)
  // The local child backend requests a working directory but never executes tools.
  ctx.provide('workingDirectory', {
    async ensure() { return process.cwd() }, async set() {},
  } as unknown as Context['workingDirectory'])
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt, { includeRuntimeContext: false })
  await ctx.plugin(ToolsService)
  nativeTools(ctx, { allow: [] })
  await ctx.plugin(AgentLoop)
  await ctx.plugin(SubagentRuntime, { maxDepth: 2 })
  await setImmediate() // SubagentRuntime installs the live manager through ctx.inject.
  ctx.subagents.registerProvider({
    name: 'offline', continuable: true, inheritsParentContext: false,
    capabilities: { agentOptions: true, agentPreset: false, depthLimit: true },
  })
  const route = { provider: PLUS, model: MODEL }
  const { agent: a } = await ctx.agents.create({ agentOptions: route })
  const { agent: b } = await ctx.agents.create({ agentOptions: route })
  const toggle = async (enabled: boolean) => {
    const { revision } = await fast.state(login.epoch, a.id)
    const state = await fast.state(login.epoch, a.id, { enabled, revision })
    assert.equal(state.enabled, enabled)
  }
  const start = (parent: Agent) => ctx.subagents.startActivation({
    parent, provider: 'offline', label: 'offline', maxDepth: 2, delivery: 'caller',
    signal: t.signal, prompt: [{ type: 'text', text: 'offline' }],
  })
  const follow = (agent: Agent) => agent.followup(createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text: 'another turn' }],
  }))

  // Hold only the next SSE response. Its body has already reached the fake remote;
  // a followup queued behind it must pass through the real loop's next prepareCall.
  const pending = new Set<() => void>()
  const releaseAll = () => { for (const release of pending) release() }
  t.signal.addEventListener('abort', releaseAll, { once: true })
  const hold = () => {
    let notify!: () => void, fail!: (error: unknown) => void, release!: () => void
    const sent = new Promise<void>((resolve, reject) => { notify = resolve; fail = reject })
    const gate = new Promise<void>(resolve => { release = resolve })
    pending.add(release)
    wire.respond = () => {
      wire.respond = success
      notify()
      const response = success()
      return new Response(response.body!.pipeThrough(new TransformStream({
        async transform(chunk, controller) { await gate; controller.enqueue(chunk) },
      })), { headers: response.headers })
    }
    const off = ctx.on('agent/error', ({ error }) => fail(error), { global: true })
    return {
      sent: sent.finally(off),
      release() { pending.delete(release); release() },
    }
  }
  return { ctx, wire, a, b, start, follow, hold, releaseAll, toggle }
}
