import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { registerIntegration } from './integration.js'
// Test-only authenticated route. Uses actual DSH Agents, scopes and tool admission.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import { checkM5, registerM5Providers } from './m5.js'
import { registerLive } from './live.js'
export const name = 'role-agent-contract'
export const inject = ['roleAgent', 'agents', 'agentPresets', 'systemPrompt', 'tools', 'connection', 'llm', 'sessionPersistence', 'sessionData', 'sessions', 'commands', 'web', 'permissionPresets', 'jobs', 'schedule', 'goals']

const proposal = JSON.stringify({ updates: [] })

async function execute(ctx, agent, toolStep, signal, name, args) {
  const calls = [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }]
  const { results } = await ctx.tools.execute({ calls, signal, agent, toolStep })
  const { isError, content } = results[0].result
  return { failed: !!isError, text: content.filter(b => b.type === 'text').map(b => b.text).join('') }
}

async function checkRoleWrites(ctx, agent, signal, events) {
  const step = ToolStep.capture(ctx.tools, agent)
  const run = (name, args) => execute(ctx, agent, step, signal, name, args)
  const first = events.find(e => e.type === 'user/message' && e.data.source.kind === 'user')
  const sourceIds = [`${createHash('sha256').update(agent.session.id).digest('hex').slice(0, 16)}:${first.seq}`]
  const read = await run('role_read_sources', { sourceIds })
  assert.equal(read.failed, false, read.text)
  assert.match(read.text, /第一轮合成消息/)
  const feedback = { kind: 'method-outcome', polarity: 'positive', quote: '第二轮答复有帮助' }
  const correction = { sourceIds, reason: '更正第一轮合成消息' }
  for (const [name, args] of [['role_note_feedback', feedback], ['role_correct', correction]]) {
    const rejected = await run(name, args)
    assert.ok(rejected.failed); assert.match(rejected.text, /current open turn/)
  }
  // Supply an explicit open turn without asking a model to decide what to invoke.
  const before = ctx.roleAgent.inspect()
  agent.session.append('turn/start', { turn: 3 })
  try {
    const content = [{ type: 'text', text: `${feedback.quote}，请${correction.reason}` }]
    agent.session.append('user/message', createUserMessage({ content, source: { kind: 'user' } }), { surfaceOp: 'append' })
    const noted = await run('role_note_feedback', feedback)
    assert.equal(noted.failed, false, noted.text); assert.equal(JSON.parse(noted.text).queued, true)
    assert.equal(ctx.roleAgent.inspect().evidenceRevision, before.evidenceRevision + 1, 'feedback revision')
    const corrected = await run('role_correct', correction)
    assert.equal(corrected.failed, false, corrected.text); assert.deepEqual(JSON.parse(corrected.text).invalidated, sourceIds)
    assert.equal(ctx.roleAgent.inspect().evidenceRevision, before.evidenceRevision + 2, 'correction revision')
    const denied = await run('role_read_sources', { sourceIds })
    assert.ok(denied.failed); assert.match(denied.text, /invalid source range/)
  } finally { agent.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } }) }
}

async function checkAudit(ctx, requests, sourceId, sourceEvents, before, signal) {
  // The two turn/end workers each exhaust one unavailable memory write. The
  // next serialized drain can reflect without any real Hindsight connection.
  await ctx.roleAgent.retry()
  const reflections = () => requests.filter(r => r.purpose === 'role-reflection')
  assert.equal(reflections().length, 1, 'expected one reflection for two turns')
  const { sessionId: id } = reflections()[0]
  assert.ok(id && id !== sourceId)
  assert.equal(ctx.sessions.get(id), undefined, 'audit still attached after reflection')

  // Read raw persistence first: SessionData.open can synthesize missing closers.
  const reader = await ctx.sessionPersistence.open(id, 'read', { signal })
  const types = ['turn/start', 'step/start', 'system/message', 'user/message', 'request/header', 'assistant/message', 'step/end', 'turn/end']
  try {
    const { events } = await reader.read()
    assert.deepEqual(events.map(e => [e.seq, e.type]), types.map((type, seq) => [seq, type]))
    assert.equal(events[3].data.source.kind, 'plugin:role-agent')
    const input = JSON.parse(events[3].data.content[0].text)
    const prefix = createHash('sha256').update(sourceId).digest('hex').slice(0, 16)
    const evidence = sourceEvents.filter(e => e.type === 'assistant/message' || (e.type === 'user/message' && e.data.source.kind === 'user'))
    assert.equal(evidence.length, 4)
    assert.deepEqual(input.evidenceSourceIds, evidence.map(e => `${prefix}:${e.seq}`))
    assert.equal(events[4].data.header.config.provider, 'role-contract')
    assert.equal(events[5].data.message.content[0].text, proposal)
    assert.equal(events[7].data.reason.kind, 'completed')
  } finally { await reader.close() }
  // Reacquire the writer to detect a persistence handle leaked by the owner.
  const reopened = await ctx.sessionData.open(id, { mode: 'write', signal })
  try { assert.equal(reopened.seq, types.length) } finally { await reopened.close() }
  await ctx.roleAgent.retry()
  assert.equal(reflections().length, 1, 'audit triggered another reflection')
  assert.deepEqual(ctx.roleAgent.inspect(), { ...before, pendingEpisodes: before.pendingEpisodes + 2 })
  return ['reflection-audit-exact-log', 'reflection-audit-closed-reopen', 'reflection-audit-no-reentry']
}

export function apply(ctx, config = {}) {
  if (config.integrationProof === true) registerIntegration(ctx)
  if (config.m5Proof === true) registerM5Providers(ctx)
  if (config.live === true) registerLive(ctx, config)
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/role-agent-contract', methods: ['POST'], requestBody: 'buffered',
    async fetch() {
      const handles = []
      const requests = []
      class ContractAdapter extends LlmAdapter {
        async *stream(options) {
          requests.push(options)
          const text = options.purpose === 'role-reflection' ? proposal : '合成回应，仅用于验证宿主协议。'
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'block-end', index: 0, block: { type: 'text', text } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      const unregister = ctx.llm.registerAdapter(['role-contract'], new ContractAdapter())
      const signal = AbortSignal.timeout(90000)
      const create = async (preset, meta = {}, route = { provider: 'role-contract', model: 'synthetic' }) => {
        const handle = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd(), agentPreset: preset, ...meta }, agentOptions: route,
          setup: async scope => { await ctx.agentPresets.mount(scope, preset) }, signal })
        handles.push(handle); return handle.agent
      }
      const inspect = async agent => {
        const toolStep = ToolStep.capture(ctx.tools, agent)
        const names = toolStep.declarations.map(t => t.name)
        const assembly = await ctx.systemPrompt.assemble({ ...assembleContextFor(agent, signal), toolStep })
        return { names, schemas: Object.fromEntries(toolStep.declarations.map(t => [t.name, t.parameters])), sections: assembly.sections.map(s => s.text).join('\n'), context: assembly.contexts.map(c => c.text).join('\n') }
      }
      try {
        const before = ctx.roleAgent.inspect()
        const ordinary = await create('standard')
        const normalBefore = await inspect(ordinary)
        assert.equal(normalBefore.names.some(n => n.startsWith('role_')), false)
        await ctx.agentPresets.select(ordinary, 'role-lan')
        await ctx.roleAgent.retry() // wait for the selected preset's durable binding
        assert.ok((await inspect(ordinary)).names.includes('role_recall'))
        const captured = ToolStep.capture(ctx.tools, ordinary)
        await ctx.agentPresets.select(ordinary, 'standard')
        if (config.auditProof) {
          const probes = { role_recall: { query: 'test' }, role_read_sources: { sourceIds: ['test'] }, role_note_feedback: { kind: 'review-request' }, role_correct: { sourceIds: ['test'], reason: 'test' } }
          for (const [name, args] of Object.entries(probes)) {
            const stale = await execute(ctx, ordinary, captured, signal, name, args)
            // RC.2 can reject at lookup before reaching the plugin's own guard.
            assert.ok(stale.failed)
            assert.ok(stale.text.includes(`unknown tool "${name}"`) || stale.text.includes('outside bound role session'), stale.text)
          }
        }
        assert.deepEqual(await inspect(ordinary), normalBefore)
        await ctx.roleAgent.retry()
        const role = await create('role-lan')
        const state = await inspect(role)
        assert.ok(state.sections.includes('你是岚'))
        assert.ok(state.context.includes('characterId'))
        for (const tool of ['role_recall', 'role_read_sources', 'role_correct', 'role_note_feedback']) assert.ok(state.names.includes(tool), tool)
        const toolStep = ToolStep.capture(ctx.tools, role)
        const result = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: randomUUID(), name: 'role_recall', arguments: JSON.stringify({ query: '答应了却没来' }) }], signal, agent: role, toolStep })
        assert.equal(result.results[0].result.isError, true)
        assert.ok(result.results[0].result.content.some(b => b.type === 'text' && b.text.includes('not configured')))
        const sub = await create('role-lan', { origin: 'subagent' })
        const subState = await inspect(sub)
        assert.equal(subState.names.some(n => n.startsWith('role_')), false)
        assert.equal(subState.sections.includes('你是岚'), false)
        assert.equal(subState.context.includes('characterId'), false)
        const normalAfter = await inspect(ordinary)
        assert.deepEqual(normalAfter, normalBefore)
        const after = ctx.roleAgent.inspect()
        assert.equal(after.boundSessions, before.boundSessions + 1)
        assert.equal(after.memoryConfigured, false)
        assert.equal(role.session.deriveMessages().length, 0)
        for (const text of ['第一轮合成消息', '第二轮合成消息']) {
          role.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
          await role.whenIdle()
        }
        const conversationRequests = requests.filter(r => r.sessionId === role.session.id && !r.purpose)
        assert.equal(conversationRequests.length, 2, JSON.stringify(requests.map(r => ({ sessionId: r.sessionId, purpose: r.purpose }))))
        assert.ok(conversationRequests.every(r => r.messages.some(m => m.role === 'user' && m.source?.kind === 'runtime-context')))
        assert.ok(await ctx.sessions.flush(role.session))
        const extra = []
        const reader = await ctx.sessionPersistence.open(role.session.id, 'read')
        try {
          const { events } = await reader.read()
          assert.equal(events.filter(e => e.type === 'user/message' && e.data.source.kind === 'runtime-context').length, 1)
          assert.equal(events.filter(e => e.type === 'assistant/message').length, 2)
          if (config.auditProof) {
            extra.push(...await checkAudit(ctx, requests, role.session.id, events, after, signal))
            await checkRoleWrites(ctx, role, signal, events)
            extra.push('revoked-tool-step-denied', 'source-feedback-correction')
          }
        } finally { await reader.close() }
        if (config.m5Proof) extra.push(...await checkM5(ctx, create, inspect, signal))
        return Response.json({ checks: ['dedicated-preset', 'scoped-persona', 'scoped-context', 'four-role-tools', 'ordinary-mode-unchanged', 'subagent-excluded', 'durable-binding', 'synthetic-model-only', 'real-tool-execution-unavailable-not-empty', 'runtime-context-deduplicated', 'durable-conversation-log', 'blank-mode-switch-in-and-out', ...extra], status: 'passed' })
      } catch (error) {
        return Response.json({ status: 'failed', error: error instanceof Error ? error.message : 'contract error' }, { status: 500 })
      } finally { for (const handle of handles.reverse()) await handle.dispose(); unregister() }
    },
  }))
}
