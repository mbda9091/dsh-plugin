import assert from 'node:assert/strict'
import { it } from 'node:test'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
// The package root only exports the full persistent service. Exercise the shipped
// delivery runtime and decoder without binding a storage domain or a Web host.
import { ScheduleRuntime } from '../../../../node_modules/@deepseek-ai/dsh-schedule/lib/types/runtime.js'
import { scheduleTaskSchema } from '../../../../node_modules/@deepseek-ai/dsh-schedule/lib/types/storage.js'
import { PLUS } from './modules.js'
import { MODEL, success } from './plus-fixtures.js'
import { assertRoute, tree } from './tree-fixtures.js'

function history() {
  return createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'Synthetic material to summarize for the offline test. '.repeat(600) },
  ] })
}

for (const enabled of [false, true]) {
  it(`routes real manual and model-switch compaction through the previously answering model (Fast=${enabled})`, async t => {
    const { a, ctx, wire, toggle, follow } = await tree(t)
    await ctx.plugin(TokenMeter)
    const next = 'gpt-6.2-sol'
    const info = await ctx.llm.resolveModelInfo(PLUS, next)
    await ctx.plugin(BasicCompactionEngine, {
      auto: true, quoteTokens: 0,
      modelPolicies: [{ provider: PLUS, model: next, thresholdRatio: 2048 / info.context!.contextWindow }],
    })
    const summaries: string[] = []
    ctx.on('llm/stream', (options, next) => {
      if (options.purpose === 'compaction') summaries.push(`${options.sessionId}/${options.model}`)
      return next()
    })
    await toggle(enabled)
    a.followup(history())
    await a.whenIdle()
    assert.ok(await ctx.compaction.compactNow(a, t.signal))
    a.followup(history())
    await a.whenIdle()
    const before = a.session.surface.replaceGeneration
    a.model.select({ provider: PLUS, model: next })
    follow(a)
    await a.whenIdle()
    assert.ok(a.session.surface.replaceGeneration > before)
    assert.deepEqual(summaries, [`${a.id}/${MODEL}`, `${a.id}/${MODEL}`])
    assert.equal(wire.sent.length, 5)
    wire.sent.forEach((request, i) => assertRoute(request, enabled, i === 4 ? next : MODEL))
  })

  it(`keeps the live root for child pressure and idle compaction (Fast=${enabled})`, async t => {
    const { a, ctx, wire, toggle, start, hold } = await tree(t)
    await ctx.plugin(TokenMeter)
    const info = await ctx.llm.resolveModelInfo(PLUS, MODEL)
    await ctx.plugin(BasicCompactionEngine, {
      auto: true, quoteTokens: 0, thresholdRatio: 2048 / info.context!.contextWindow,
    })
    await toggle(enabled)
    const first = hold()
    try {
      const handle = await start(a)
      await first.sent
      const child = ctx.agents.get(handle.childId)!
      const summaries: string[] = []
      ctx.on('llm/stream', (options, next) => {
        if (options.purpose === 'compaction') summaries.push(String(options.sessionId))
        return next()
      })
      // Claim idle maintenance synchronously before natural activation teardown.
      let manual: ReturnType<typeof ctx.compaction.compactNow> | undefined
      child.ctx.on('agent/status', ({ status }) => {
        if (status === 'idle') manual = ctx.compaction.compactNow(child, t.signal)
      })
      child.followup(history())
      child.followup(history())
      first.release()
      await child.whenIdle()
      assert.ok(await manual)
      assert.equal((await handle.result).stopReason, 'completed')
      assert.deepEqual(summaries, [child.id, child.id])
      assert.equal(wire.sent.length, 5)
      wire.sent.forEach(request => assertRoute(request, enabled))
    } finally { first.release() }
  })

  it(`routes overflow recovery and its automatic retry through Plus (Fast=${enabled})`, async t => {
    const { a, ctx, wire, toggle, follow } = await tree(t)
    await ctx.plugin(TokenMeter)
    await ctx.plugin(BasicCompactionEngine, { auto: true, quoteTokens: 0 })
    await toggle(enabled)
    a.followup(history())
    await a.whenIdle()
    wire.respond = () => {
      wire.respond = success
      return Response.json({ error: { code: 'context_length_exceeded', message: 'Input exceeds the model context window' } }, { status: 400 })
    }
    const before = a.session.surface.replaceGeneration
    follow(a)
    await a.whenIdle()
    assert.ok(a.session.surface.replaceGeneration > before)
    assert.equal(wire.sent.length, 4)
    wire.sent.forEach(request => assertRoute(request, enabled))
  })

  it(`routes a due Schedule reminder and its local delegation through the live root (Fast=${enabled})`, async t => {
    const { a, ctx, wire, toggle, start } = await tree(t)
    await toggle(enabled)
    let task = scheduleTaskSchema.parse({
      record: { id: 'offline', kind: 'after', afterSeconds: 1, title: 'Offline', prompt: 'Run offline reminder',
        scheduledAt: new Date(Date.now() - 1000).toISOString() },
      target: { kind: 'session', sessionId: a.id },
    })
    let delivered: string | undefined
    a.ctx.on('agent/pre-step', async ({ messages }, next) => {
      const reminder = messages.find(m => m.source.kind === 'schedule')
      if (reminder) {
        delivered = reminder.id
        const child = await start(a)
        assert.equal((await child.result).stopReason, 'completed')
      }
      return next()
    })
    // Acknowledge the in-memory Session checkpoint. The runtime itself checks
    // the wall clock, enqueues the reminder, records the receipt and ends it.
    ctx.on('session/flush', async session => { await session.readEvents() }, { global: true })
    let scanned!: () => void
    const done = new Promise<void>(resolve => { scanned = resolve })
    const runtime = new ScheduleRuntime(ctx, () => [task], work => work().finally(scanned),
      async value => { task = value }, () => {},
      { retention: { days: 1, records: 1 }, newSessionIntervalMs: 60000 },
      async id => ctx.agents.get(id)!, () => undefined, async () => undefined)
    try {
      runtime.requestDrive()
      await done
      await a.whenIdle()
      assert.equal(task.status, 'ended')
      assert.ok(delivered)
      assert.equal(task.lastDelivery?.messageId, delivered)
      assert.equal(wire.sent.length, 2)
      wire.sent.forEach(request => assertRoute(request, enabled))
    } finally {
      await runtime.dispose()
    }
  })
}
