// Authenticated, test-only Web route. All Agents use a dedicated local adapter.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { checkPressure, target } from './pressure.js'

export const name = 'gpt-preset-contract'
export const inject = ['connection', 'agents', 'agentPresets', 'commands', 'llm', 'sessions', 'sessionData', 'skills', 'systemPrompt', 'tools']
const agentOptions = { provider: 'gpt-preset-contract', model: 'synthetic' }

async function capabilities(ctx, agent, signal) {
  const toolStep = ToolStep.capture(ctx.tools, agent)
  const assembly = await ctx.systemPrompt.assemble({ ...assembleContextFor(agent, signal), toolStep })
  // Match the native skill tool: the Agent itself is the host's ScopeKey.
  const skills = await ctx.skills.list({ scope: agent, cwd: process.cwd(), signal })
  const [composition] = ctx.agentPresets.inspectCompositions(agent.ctx)
  return {
    modules: composition.modules.map(m => m.moduleName),
    schemas: Object.fromEntries(toolStep.declarations.map(t => [t.name, t.parameters])),
    sections: assembly.sections.map(s => s.text).join('\n'),
    skills: Object.fromEntries(skills.map(s => [s.name, s.path])),
  }
}

async function verify(ctx, checks, signal) {
  const presets = ctx.agentPresets
  const roster = await presets.list()
  assert.equal(presets.defaultId, 'standard')
  for (const id of ['standard', 'chat', 'ptc', 'minimal', 'cordis', 'gpt']) {
    assert.equal(roster.filter(p => p.id === id && !p.broken).length, 1, `unavailable preset: ${id}`)
  }
  assert.equal(roster.find(p => p.id === 'gpt').name, 'gpt-标准模式')
  checks.push('roster')

  const requests = []
  class LocalAdapter extends LlmAdapter {
    async resolveModel(provider, model) {
      return { provider, id: model, name: 'Synthetic', inputModalities: ['text'], context: { contextWindow: 272000 }, defaultMaxTokens: 32000 }
    }

    async *stream(options) {
      requests.push({ id: options.sessionId, purpose: options.purpose, maxTokens: options.maxTokens })
      const text = 'Local response.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const handles = new Set()
  const unregister = ctx.llm.registerAdapter([agentOptions.provider], new LocalAdapter())
  const open = async (id, resumeSessionId) => {
    const options = { agentOptions, signal, setup: async scope => { await presets.mount(scope, id) } }
    const handle = resumeSessionId
      ? await ctx.agents.resume({ ...options, resumeSessionId })
      : await ctx.agents.create({ ...options, sessionId: randomUUID(), meta: { cwd: process.cwd(), agentPreset: id } })
    handles.add(handle)
    assert.equal(presets.composedPreset(handle.agent.ctx), id)
    return handle
  }
  try {
    const { agent: standard } = await open('standard')
    const handle = await open('gpt')
    const gpt = handle.agent
    const normal = await capabilities(ctx, standard, signal)
    assert.match(normal.sections, /You are a coding agent powered/)
    assert.ok(normal.schemas.bash && normal.schemas.subagent && normal.schemas.subagent_fork)
    assert.ok(normal.skills['dsh-doc'], 'bundled skill directory did not resolve')
    assert.deepEqual(await capabilities(ctx, gpt, signal), normal, 'GPT capability drift')
    checks.push('standard-parity')

    await presets.select(gpt, 'standard')
    assert.equal(presets.composedPreset(gpt.ctx), 'standard')
    await presets.select(gpt, 'gpt')
    assert.equal(presets.composedPreset(gpt.ctx), 'gpt')
    checks.push('selection')
    assert.equal((await ctx.commands.execute(gpt, '/plan', [], signal)).result.kind, 'success')
    assert.match((await capabilities(ctx, gpt, signal)).sections, /You are in plan mode/)
    assert.deepEqual(await capabilities(ctx, standard, signal), normal, 'Standard affected by GPT plan mode')
    assert.equal((await ctx.commands.execute(gpt, '/plan off', [], signal)).result.kind, 'success')
    checks.push('plan-isolation')

    const base = presets.serviceFor(standard, 'compaction')
    const engine = presets.serviceFor(gpt, 'compaction')
    assert.equal(base.config.headroomTokens, 32768)
    assert.deepEqual(base.config.modelPolicies, [])
    assert.equal(base.config.thresholdRatio, 0.9)
    assert.equal(base.config.retainTail, false)
    assert.equal(base.config.quoteRatio, 0.16)
    assert.equal(base.config.quoteTokens, 32768)
    const { modelPolicies, ...defaults } = engine.config
    assert.deepEqual({ ...defaults, modelPolicies: [] }, base.config, 'GPT changed Standard defaults')
    assert.deepEqual(modelPolicies, [{
      ...target, thresholdRatio: 0.9, headroomTokens: 4096, maxTokens: 32768,
      minSummaryTokens: 16384, summaryToolResultLimits: {},
    }], 'Astra policy drift')
    checks.push('engine-config')
    await checkPressure(base, engine, signal)
    checks.push('pressure')

    const id = gpt.session.id
    gpt.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic history. '.repeat(1000) }] }))
    await gpt.whenIdle()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].id, id)
    assert.ok(!requests[0].purpose)
    checks.push('local-model')
    const { result } = await ctx.commands.execute(gpt, '/compact', [], signal)
    assert.equal(result.kind, 'success')
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[1], { id, purpose: 'compaction', maxTokens: 65536 })
    assert.ok(Number.isSafeInteger(result.sourceEventSeq))
    checks.push('manual-compaction')

    assert.ok(await ctx.sessions.flush(gpt.session))
    await handle.dispose()
    handles.delete(handle)
    const stored = await ctx.sessionData.open(id, { mode: 'read', signal })
    assert.equal(stored.header.agentPreset, 'gpt')
    const events = await stored.readEvents()
    assert.equal(events[result.sourceEventSeq]?.type, 'compaction/summary')
    const { agent: resumed } = await open(stored.header.agentPreset, id)
    assert.equal(presets.presetForSession(resumed.session), 'gpt')
    assert.deepEqual(presets.serviceFor(resumed, 'compaction').config, engine.config)
    checks.push('resume')

    const childId = randomUUID()
    const child = await stored.fork(childId, { at: events.length - 1, meta: { agentPreset: stored.header.agentPreset } })
    try { assert.equal(child.inheritedEventCount, events.length) } finally { await child.close() }
    const { agent: fork } = await open(stored.header.agentPreset, childId)
    assert.equal(presets.presetForSession(fork.session), 'gpt')
    assert.deepEqual(presets.serviceFor(fork, 'compaction').config, engine.config)
    checks.push('fork')
  } finally {
    try { await Promise.all([...handles].map(h => h.dispose())) } finally { unregister() }
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/gpt-preset-contract', methods: ['POST'], requestBody: 'buffered',
    async fetch() {
      const checks = []
      try {
        await verify(ctx, checks, AbortSignal.timeout(90000))
        return Response.json({ status: 'passed', checks })
      } catch (error) {
        return Response.json({ status: 'failed', checks, error: error.message.slice(0, 350) }, { status: 500 })
      }
    },
  }))
}
