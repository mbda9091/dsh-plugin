/**
 * Test-only compaction fixture.
 *
 * Provides a deterministic offline model with a small context capacity, two
 * real DSH Agent presets that own the native compaction backend, and a narrow
 * authenticated driver/observer for the L5 and A4 tests. It never appends a
 * compaction event, computes a projection value, or renders plugin DOM: every
 * compaction below is produced by the real command/backend and read back from
 * the persisted Session log.
 */
import { randomUUID } from 'node:crypto'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'compaction-count-fixture'
export const inject = [
  'agents',
  'agentPresets',
  'commands',
  'connection',
  'llm',
  'sessionPersistence',
  'sessionProjections',
  'sessionController',
  'sessions',
  'workspaceRegistry',
]

const PROVIDER = 'compaction-count-fixture'
const MODEL = 'fixture-chat'
const SUMMARY_MODEL = 'fixture-summary'
const KEY = 'mbda9091.conversationCompactionCount'
const MANUAL_PRESET = 'compaction-count-manual'
const AUTO_PRESET = 'compaction-count-auto'
const ROUTE = { provider: PROVIDER, model: MODEL, maxTokens: 512 }

const USER_TEXT = 'Synthetic user prompt for the deterministic compaction fixture. '.repeat(6)
const ASSISTANT_TEXT = 'Synthetic assistant response for the deterministic compaction fixture. '.repeat(12)
const SUMMARY_TEXT = 'Fixture checkpoint for deterministic compaction-count acceptance.'

/** A complete real compaction must pass start, summary, replace checkpoint and end. */
function completeCompactionIds(events) {
  const transactions = new Map()
  for (const event of events) {
    if (event.type === 'compaction/start') {
      transactions.set(String(event.data.compactionId), { start: event })
      continue
    }
    if (event.type === 'compaction/summary') {
      const transaction = transactions.get(String(event.data.compactionId))
      if (transaction !== undefined) transaction.summary = event
      continue
    }
    if (event.type === 'user/message'
      && event.data?.source?.kind === 'compact-checkpoint'
      && event.surfaceOp?.op === 'replace') {
      const transaction = transactions.get(String(event.data.source.compactionId))
      if (transaction !== undefined) transaction.checkpoint = event
      continue
    }
    if (event.type === 'compaction/end') {
      const transaction = transactions.get(String(event.data.compactionId))
      if (transaction !== undefined) transaction.end = event
    }
  }
  return [...transactions.entries()]
    .filter(([, transaction]) => transaction.summary !== undefined
      && transaction.checkpoint !== undefined
      && transaction.end !== undefined
      && transaction.end.data.error === undefined)
    .map(([id]) => id)
}

class FixtureAdapter extends LlmAdapter {
  async listModels(provider) {
    return [MODEL, SUMMARY_MODEL].map(id => ({ provider, id, name: id, inputModalities: ['text'] }))
  }

  async resolveModel(provider, model) {
    return {
      provider,
      id: model,
      name: 'Compaction fixture model',
      inputModalities: ['text'],
      // Keep chat pressure reproducible while fitting the native summary instructions.
      context: { contextWindow: model === SUMMARY_MODEL ? 16384 : 800 },
      defaultMaxTokens: 512,
    }
  }

  async *stream(options) {
    const sessionId = options.sessionId === undefined ? '' : String(options.sessionId)
    calls.push({ provider: options.provider, model: options.model, purpose: options.purpose ?? 'conversation', sessionId, at: Date.now() })
    if (options.signal?.aborted) throw new Error('fixture stream aborted')
    if (options.purpose === 'compaction') {
      if (summaryFailures.has(sessionId)) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { message: 'deterministic summarization failure', code: 'FIXTURE_SUMMARY_FAILURE' },
          },
        }
        return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: SUMMARY_TEXT }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: SUMMARY_TEXT } }
      yield { type: 'usage', usage: { inputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 0, outputTokens: 32 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: ASSISTANT_TEXT }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: ASSISTANT_TEXT } }
    yield { type: 'usage', usage: { inputTokens: 60, cacheReadTokens: 40, cacheWriteTokens: 0, outputTokens: 48 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const calls = []
const handles = new Map()
const summaryFailures = new Set()

function presetPlugins(auto) {
  return [
    {
      id: 'persona',
      name: '@deepseek-ai/dsh-persona',
      config: {
        prefix: 'You are a deterministic test fixture assistant. Reply with synthetic text only.',
        complete: true,
        includeRuntimeContext: false,
      },
    },
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true },
      config: [
        {
          id: 'compaction-basic',
          name: '@deepseek-ai/dsh-compaction-basic',
          config: {
            auto,
            thresholdRatio: 0.35,
            headroomTokens: 0,
            retainTail: true,
            retainTokens: 120,
            maxTokens: 64,
            summarizationProvider: PROVIDER,
            summarizationModel: SUMMARY_MODEL,
          },
        },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
      ],
    },
  ]
}

function presetSetup(ctx, presetId) {
  return async scope => { await ctx.agentPresets.mount(scope, presetId) }
}

async function readPersisted(ctx, sessionId) {
  const reader = await ctx.sessionPersistence.open(sessionId, 'read')
  try {
    const read = await reader.read()
    return { header: reader.header, inheritedEventCount: reader.inheritedEventCount, events: read.events }
  } finally {
    await reader.close()
  }
}

async function flushSession(ctx, agent) {
  if (!await ctx.sessions.flush(agent.session)) throw new Error('fixture Session did not become durable')
}

async function persistedPreset(ctx, sessionId) {
  const { header } = await readPersisted(ctx, sessionId)
  return header.agentPreset
}

async function ensureAgent(ctx, sessionId) {
  const live = ctx.agents.get(sessionId)
  if (live !== undefined) return live
  const preset = await persistedPreset(ctx, sessionId)
  if (preset === undefined) throw new Error(`fixture Session ${sessionId} has no Agent preset`)
  const handle = await ctx.agents.resume({
    resumeSessionId: sessionId,
    agentOptions: ROUTE,
    setup: presetSetup(ctx, preset),
  })
  handles.set(sessionId, handle)
  return handle.agent
}

async function inspect(ctx, sessionId) {
  const session = ctx.sessions.get(sessionId)
  if (session !== undefined && !await ctx.sessions.flush(session)) throw new Error('fixture Session did not become durable')
  const persisted = await readPersisted(ctx, sessionId)
  const snapshot = session === undefined ? undefined : ctx.sessionProjections.getProjections(session, [KEY])
  const meta = snapshot?.meta[KEY]
  // RC.2 can serve an accepted prefix even after a transition threw. A stale
  // number is not evidence of success, even if the next event was unrelated.
  if (snapshot && (Object.hasOwn(snapshot, 'error') || meta?.error)) throw new Error('compaction projection stopped')
  if (meta && (!meta.registered || meta.stateVersion !== 1 || meta.seq !== snapshot.asOfSeq)) {
    throw new Error('compaction projection registration or watermark mismatch')
  }
  return {
    sessionId,
    preset: session === undefined ? (persisted.header.agentPreset ?? null) : (ctx.agentPresets.presetForSession(session) ?? null),
    live: session !== undefined,
    seeded: persisted.header.isSeeded,
    inheritedEventCount: Number(persisted.inheritedEventCount),
    events: persisted.events,
    ...(meta === undefined ? {} : { projection: snapshot.values[KEY], asOfSeq: snapshot.asOfSeq, projectionSeq: meta.seq }),
    calls: calls.filter(call => call.sessionId === String(sessionId)),
  }
}

async function runTurn(ctx, sessionId, text) {
  const agent = await ensureAgent(ctx, sessionId)
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await agent.whenIdle()
  await flushSession(ctx, agent)
}

async function autoUntilCompact(ctx, sessionId, maxTurns) {
  for (let index = 0; index < maxTurns; index += 1) {
    await runTurn(ctx, sessionId, `${USER_TEXT} Auto pressure turn ${index + 1}.`)
    const persisted = await readPersisted(ctx, sessionId)
    if (completeCompactionIds(persisted.events).length > 0) return
  }
  throw new Error(`automatic compaction did not complete within ${String(maxTurns)} turns`)
}

export async function apply(ctx) {
  ctx.effect(() => ctx.llm.registerAdapter([PROVIDER], new FixtureAdapter()))
  for (const [id, auto] of [[MANUAL_PRESET, false], [AUTO_PRESET, true]]) {
    const unregister = await ctx.agentPresets.register({
      id,
      name: id === MANUAL_PRESET ? 'Compaction count manual fixture' : 'Compaction count auto fixture',
      description: 'Isolated deterministic preset for native compaction acceptance.',
      order: 90,
      plugins: presetPlugins(auto),
    })
    ctx.effect(() => () => unregister())
  }

  ctx.effect(() => () => {
    for (const handle of handles.values()) void handle.dispose()
    handles.clear()
    summaryFailures.clear()
  })

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/compaction-count-fixture',
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      try {
        const body = await request.json()
        const action = body.action
        if (action === 'host-projection') {
          // No browser has opened a workspace yet. Do not select a UI session.
          const sessionId = randomUUID()
          const handle = await ctx.agents.create({ sessionId, meta: { cwd: process.cwd(), agentPreset: MANUAL_PRESET },
            agentOptions: ROUTE, setup: presetSetup(ctx, MANUAL_PRESET), signal: request.signal })
          try { return Response.json(await inspect(ctx, sessionId)) }
          finally { await handle.dispose() }
        }
        if (action === 'create') {
          const preset = body.preset === 'auto' ? AUTO_PRESET : MANUAL_PRESET
          const workspace = ctx.workspaceRegistry.list()[0]
          if (workspace === undefined) throw new Error('fixture workspace is unavailable')
          const sessionId = randomUUID()
          const created = await ctx.sessionController.create({ sessionId, workspaceId: workspace.id, agentPreset: preset })
          const agent = ctx.agents.get(created.sessionId)
          if (agent === undefined) throw new Error('created Session has no Agent')
          agent.model.select({ provider: PROVIDER, model: MODEL })
          await flushSession(ctx, agent)
          return Response.json(await inspect(ctx, created.sessionId))
        }
        if (typeof body.sessionId !== 'string' || body.sessionId.length === 0) {
          return Response.json({ error: 'sessionId is required' }, { status: 400 })
        }
        const sessionId = body.sessionId
        if (action === 'turn') {
          await runTurn(ctx, sessionId, typeof body.text === 'string' ? body.text : USER_TEXT)
          return Response.json(await inspect(ctx, sessionId))
        }
        if (action === 'auto') {
          const maxTurns = Number.isSafeInteger(body.maxTurns) ? Math.min(Math.max(body.maxTurns, 1), 8) : 6
          await autoUntilCompact(ctx, sessionId, maxTurns)
          return Response.json(await inspect(ctx, sessionId))
        }
        if (action === 'compact') {
          const agent = await ensureAgent(ctx, sessionId)
          const result = await ctx.commands.execute(agent, '/compact', [], AbortSignal.timeout(120_000))
          await flushSession(ctx, agent)
          const evidence = await inspect(ctx, sessionId)
          return Response.json({ ...evidence, command: result?.result ?? null })
        }
        if (action === 'select') {
          const agent = await ensureAgent(ctx, sessionId)
          agent.model.select({ provider: PROVIDER, model: MODEL })
          await flushSession(ctx, agent)
          return Response.json(await inspect(ctx, sessionId))
        }
        if (action === 'summary-failure') {
          if (body.fail === true) summaryFailures.add(String(sessionId))
          else summaryFailures.delete(String(sessionId))
          return Response.json({ ok: true, fail: summaryFailures.has(String(sessionId)) })
        }
        if (action === 'fork') {
          if (!Number.isSafeInteger(body.atSeq) || body.atSeq < 0) {
            return Response.json({ error: 'atSeq must be a non-negative safe integer' }, { status: 400 })
          }
          const value = await ctx.sessionController.fork({ sessionId, atSeq: body.atSeq })
          const child = ctx.agents.get(value.sessionId)
          if (child !== undefined) {
            child.model.select({ provider: PROVIDER, model: MODEL })
            await ctx.sessions.flush(child.session)
          }
          return Response.json({ childId: value.sessionId, ...await inspect(ctx, value.sessionId) })
        }
        if (action === 'inspect') return Response.json(await inspect(ctx, sessionId))
        return Response.json({ error: `unknown fixture action: ${String(action)}` }, { status: 400 })
      } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : 'fixture error' }, { status: 500 })
      }
    },
  }))
}
