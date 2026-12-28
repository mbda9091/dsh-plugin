import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const dsh = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'))
const { LlmAdapter, createUserMessage } = await import(dsh.resolve('@deepseek-ai/dsh-llm'))
const route = { provider: 'gpt-lifecycle-local', model: 'synthetic' }
const hash = events => createHash('sha256').update(JSON.stringify(events)).digest('hex')

class Local extends LlmAdapter {
  replies = 0
  async resolveModel(provider, model) {
    return { provider, id: model, name: 'Synthetic', inputModalities: ['text'], context: { contextWindow: 272000 }, defaultMaxTokens: 32000 }
  }
  async *stream(options) {
    if (!options.purpose) this.replies++
    const text = 'Local response.'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function verify(ctx, { phase, archive }, local) {
  const api = ctx.get('sessionController'), presets = ctx.get('agentPresets'), manager = ctx.get('pluginManager')
  const state = join(process.cwd(), 'history.json')
  const open = async id => {
    const result = await api.agents.resolveAgent(id)
    if (result.error) throw result.error
    return result.agent
  }
  const create = async (agentPreset = 'gpt') => open((await api.create({ cwd: process.cwd(), agentPreset })).sessionId)
  const history = async id => {
    const observed = await ctx.get('sessionQuery').observeSession(id)
    try {
      assert.equal(observed.header.agentPreset, 'gpt')
      return [...observed.events]
    } finally { observed[Symbol.dispose]() }
  }
  const policy = (agent, ratio, id = 'gpt') => {
    assert.equal(presets.presetForSession(agent.session), id)
    assert.equal(presets.composedPreset(agent.ctx), id)
    const config = presets.serviceFor(agent, 'compaction').config
    const rule = config.modelPolicies.find(p => p.provider === 'openai-codex' && p.model === 'gpt-6.3-astra')
    assert.equal(rule?.thresholdRatio ?? config.thresholdRatio, ratio)
    const legacy = id === 'gpt' && ratio === 0.8
    assert.equal(rule?.headroomTokens ?? config.headroomTokens, id === 'standard' ? 32768 : legacy ? 16384 : 4096)
    assert.equal(rule?.maxTokens ?? config.maxTokens, id === 'standard' ? 65536 : legacy ? 16384 : 32768)
    assert.equal(rule?.retainTail ?? config.retainTail, false)
    assert.equal(rule?.quoteRatio ?? config.quoteRatio, 0.16)
  }
  const turn = async agent => {
    agent.model.select(route)
    const before = local.replies
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic history. '.repeat(600) }] }))
    await agent.whenIdle()
    await ctx.get('sessions').flush(agent.session)
    assert.equal(local.replies, before + 1)
    assert.equal((await history(agent.id)).at(-1).type, 'turn/end')
  }
  const install = async () => assert.equal((await manager.installBundle(archive)).application, 'applied')
  const prefix = async (id, saved) => assert.equal(hash((await history(id)).slice(0, saved.count)), saved.hash)
  const fork = async saved => {
    const { sessionId } = await api.fork({ sessionId: saved.id, atSeq: saved.at })
    assert.notEqual(sessionId, saved.id)
    const child = await open(sessionId)
    policy(child, 0.9)
    await turn(child)
    await prefix(sessionId, saved)
  }

  if (phase === 'upgrade') {
    // GPT-LC-01: old live Agent vs newly composed Agent.
    const a = await create()
    policy(a, 0.8)
    await turn(a); await turn(a)
    const { result } = await ctx.get('commands').execute(a, '/compact', [], AbortSignal.timeout(15000))
    assert.equal(result.kind, 'success')
    await turn(a)
    const events = await history(a.id)
    assert.equal(events[result.sourceEventSeq].type, 'compaction/summary')
    const saved = { id: a.id, count: events.length, at: events.at(-1).seq, hash: hash(events) }
    writeFileSync(state, JSON.stringify(saved), { flag: 'wx' })
    await install()
    await turn(a)
    policy(a, 0.8)
    policy(await create(), 0.9)
    // GPT-LC-02: fork an exact pre-upgrade prefix without specifying a preset.
    await fork(saved)
    policy(a, 0.8)
    await prefix(a.id, saved)
    return
  }

  const saved = JSON.parse(readFileSync(state, 'utf8'))
  await prefix(saved.id, saved)
  if (phase === 'resume') {
    // GPT-LC-03: cold recovery and fork recompose with the new policy.
    const a = await open(saved.id)
    policy(a, 0.9)
    await turn(a)
    await fork(saved)
    policy(await create('standard'), 0.9, 'standard')
    // GPT-LC-04: removing the preset does not tear down the live Agent.
    assert.equal((await manager.removeBundle('@mbda9091/gpt-preset')).application, 'applied')
    assert.ok(!(await presets.list()).some(p => p.id === 'gpt'))
    await turn(a)
    policy(a, 0.9)
  } else {
    if (phase === 'missing') {
      const before = hash(await history(saved.id))
      const unknown = error => /Unknown agent preset: gpt/.test(error.message)
      await assert.rejects(open(saved.id), unknown)
      await assert.rejects(api.fork({ sessionId: saved.id }), unknown)
      assert.equal(hash(await history(saved.id)), before)
      // GPT-LC-05: recover both immediately after reinstall and on the next boot.
      await install()
    } else assert.equal(phase, 'restored')
    const a = await open(saved.id)
    policy(a, 0.9)
    await turn(a)
  }
  await prefix(saved.id, saved)
}

export function apply(ctx, config) {
  assert.equal(config.home, join(process.cwd(), 'home'))
  assert.equal(process.env.DSH_HOME, config.home)
  assert.equal(process.env.DSH_PROFILE, 'web')
  let used = false
  ctx.effect(() => ctx.get('connection').fetch.register({
    path: '/api/gpt-lifecycle', methods: ['POST'], requestBody: 'buffered',
    async fetch() {
      if (used) return new Response('already run', { status: 409 })
      used = true
      const local = new Local(), off = ctx.get('llm').registerAdapter([route.provider], local)
      try {
        await verify(ctx, config, local)
        return new Response(config.phase)
      } catch (error) {
        return new Response(String(error.stack ?? error).slice(0, 600), { status: 500 })
      } finally { off() }
    },
  }))
}
