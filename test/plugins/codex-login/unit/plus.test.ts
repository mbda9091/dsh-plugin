import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import { attributionHeaders, createAssistantMessage, LlmAdapter, markAgentLoopRequest, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { apply as checkpoint } from '@deepseek-ai/dsh-session-checkpoint-policy'
import { normalizeContext } from '@earendil-works/pi-ai'
import type { Provider, SimpleStreamOptions } from '@earendil-works/pi-ai'
import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import { fastTier, PLUS, streamSimple } from './modules.js'
import { A, B, finish, fixture, grant, MODEL, NATIVE, request } from './plus-fixtures.js'

const routing = 'x-codex-routing-hint'
const standard = `model=${MODEL}`
const priority = `${standard};tier=priority`

function checkRoute({ headers, body }: { headers: Headers; body: Record<string, unknown> }, hint: string) {
  assert.equal(headers.get(routing), hint)
  assert.equal(headers.get('session-id'), body.prompt_cache_key)
  const fast = hint.endsWith(';tier=priority')
  assert.equal(body.service_tier, fast ? 'priority' : undefined)
  const keys = Object.keys(body).filter(key => key !== 'type')
  assert.deepEqual(keys.slice(0, fast ? 3 : 2), fast ? ['model', 'stream', 'service_tier'] : ['model', 'stream'])
  assert.ok(keys.indexOf('input') >= (fast ? 3 : 2))
}

describe('Codex Plus alongside native pi-ai (offline)', () => {
  it('uses the exact supported IDs and does not widen the configured catalog', async t => {
    const { ctx, owned, wire, profile } = await fixture(t, { models: [{ id: MODEL }] })
    assert.equal(owned(), true)
    assert.equal(owned(MODEL), true)
    assert.equal(owned('gpt-6-astra'), false)
    await finish(ctx.llm.stream(request({ model: 'unknown' })), 'error')
    assert.equal(fastTier(MODEL), 'priority')
    for (const id of [MODEL + '-custom', MODEL.toUpperCase(), 'gpt-6', 'unknown']) assert.equal(fastTier(id), undefined)
    for (const provider of [NATIVE, PLUS]) {
      assert.deepEqual((await ctx.llm.listModels(provider)).map(m => [m.provider, m.id]), [[provider, MODEL]])
    }
    const call = await ctx.llm.prepareCall({ provider: PLUS, model: MODEL })
    profile.baseURL = 'https://invalid.example'
    ctx.emit('llm/adapters-updated')
    assert.equal(owned(), false)
    await finish(call.stream(request(call.config)), 'error')
    assert.equal(wire.sent.length, 0)
    assert.deepEqual(ctx.llm.listProviders().map(p => p.id), [NATIVE])
  })

  it('leaves an existing route untouched until its owner releases it', async t => {
    let release!: () => void
    const { ctx, owned } = await fixture(t, {}, ctx => {
      release = ctx.llm.registerAdapter([PLUS], new class extends LlmAdapter {
        override async *stream() { throw new Error('foreign route') }
      }())
    })
    assert.equal(owned(), false)
    assert.equal(ctx.llm.listProviders().find(p => p.id === PLUS)?.name, PLUS)
    release()
    assert.equal(owned(), true)
    assert.equal(ctx.llm.listProviders().find(p => p.id === PLUS)?.name, 'Codex Plus')
  })

  for (const early of [true, false]) {
    it(`never bypasses the checkpoint registered ${early ? 'before' : 'after'} Plus`, async t => {
      const events: string[] = []
      let reject = true
      const { ctx, enabled, wire } = await fixture(t, {}, ctx => {
        ctx.provide('sessions', {
          get: (id: string) => ({ id }),
          async flush() { events.push('save'); if (reject) throw new Error('save failed') },
        } as unknown as Context['sessions'])
        ctx.on('llm/stream', (_, next) => { events.push('before'); return next() })
        if (early) checkpoint(ctx)
      })
      if (!early) checkpoint(ctx)
      ctx.on('llm/stream', (_, next) => { events.push('after'); return next() })
      ctx.on('llm-pi-ai/request-headers', (meta, headers, next) => {
        events.push(`headers:${meta.provider}`)
        headers.set('x-offline', 'middleware')
        headers.set('user-agent', 'cannot replace attribution')
        return next()
      })
      const prepare = (provider = PLUS as string) => ctx.llm.prepareCall({ provider, model: MODEL, reasoningEffort: ReasoningEffortId('high') })
      const send = (call: Awaited<ReturnType<typeof prepare>>) => finish(call.stream(markAgentLoopRequest(request({
        ...call.config, tools: [{ name: 'example', description: 'offline', parameters: { type: 'object' } }],
      }))))
      for (const fast of [false, true]) {
        if (fast) enabled.add(A)
        await assert.rejects(send(await prepare()), /save failed/)
        assert.deepEqual(events.splice(0), ['before', 'save'])
      }
      assert.equal(wire.sent.length, 0)
      reject = false
      for (const fast of [false, true]) {
        const call = await prepare()
        if (fast) enabled.add(A); else enabled.delete(A)
        await send(call)
        assert.deepEqual(events.splice(0), ['before', 'save', 'after', `headers:${PLUS}`])
      }
      await send(await prepare(NATIVE))
      assert.equal(wire.sent.length, 3)
      for (const { url, headers } of wire.sent) {
        assert.equal(url, 'https://chatgpt.com/backend-api/codex/responses')
        assert.equal(headers.get('x-offline'), 'middleware')
        assert.equal(headers.get('user-agent'), attributionHeaders()['user-agent'])
      }
      const normal = wire.sent[0]!.body
      checkRoute(wire.sent[0]!, standard)
      checkRoute(wire.sent[1]!, priority)
      assert.equal(wire.sent[2]!.headers.has(routing), false)
      assert.equal('service_tier' in normal, false)
      assert.equal(normal.model, MODEL)
      // Astra declares tools in an additional_tools item, not at the top level.
      assert.match(JSON.stringify(normal.input), /"name":"example"/)
      assert.match(JSON.stringify(normal.reasoning), /high/)
      assert.deepEqual(wire.sent[1]!.body, { ...normal, service_tier: 'priority' })
      assert.deepEqual(wire.sent[2]!.body, normal)
    })
  }

  it('rejects conflicting routing hints from header middleware without sending', async t => {
    const { ctx, enabled, wire } = await fixture(t)
    let hint = priority
    ctx.on('llm-pi-ai/request-headers', (_, headers, next) => {
      headers.set('X-Codex-Routing-Hint', hint)
      return next()
    })
    await finish(ctx.llm.stream(request()), 'error')
    enabled.add(A)
    hint = standard
    await finish(ctx.llm.stream(request()), 'error')
    assert.equal(wire.sent.length, 0)
    hint = priority
    await finish(ctx.llm.stream(request()))
    checkRoute(wire.sent[0]!, priority)
  })

  it('excludes exactly title and Timeline, not compression or new purposes, and leaves native alone', async t => {
    const { ctx, enabled, wire } = await fixture(t)
    enabled.add(A)
    for (const purpose of ['session-title', 'timeline-report', 'compaction', 'new-purpose']) {
      await finish(ctx.llm.stream(request({ purpose: purpose as NonNullable<GenerateOptions['purpose']> })))
    }
    for (const opts of [{ sessionId: undefined }, { sessionId: B }, { provider: NATIVE }, {}]) {
      await finish(ctx.llm.stream(request(opts)))
    }
    assert.deepEqual(wire.sent.map(r => r.body.service_tier), [undefined, undefined, 'priority', 'priority', undefined, undefined, undefined, 'priority'])
    assert.deepEqual(wire.sent.map(r => r.headers.get(routing)), [standard, standard, priority, priority, standard, standard, null, priority])
  })

  for (const transport of ['websocket', 'auto', 'websocket-cached'] as const) {
    it(`preserves the effective context across tier changes over ${transport}`, async t => {
      const { ctx, enabled, wire } = await fixture(t, { transport })
      let messages = request().messages
      for (const fast of [false, true, true, false]) {
        wire.keepSocket = wire.sent.length < 3
        if (fast) enabled.add(A); else enabled.delete(A)
        const { replayState } = await finish(ctx.llm.stream(request({ messages })))
        messages = [...messages, createAssistantMessage({ content: [{ type: 'text', text: 'ok' }],
          source: { provider: PLUS, model: MODEL, replayState } }), ...request().messages]
      }
      assert.deepEqual(wire.sent.map(r => r.body.service_tier), [undefined, 'priority', 'priority', undefined])
      // The mock keeps each socket's original handshake Headers for every frame.
      assert.notEqual(wire.sent[0]!.headers, wire.sent[1]!.headers)
      assert.equal(wire.sent[1]!.headers, wire.sent[2]!.headers)
      assert.notEqual(wire.sent[2]!.headers, wire.sent[3]!.headers)
      for (const [i, { url, body }] of wire.sent.entries()) {
        assert.match(url, /^wss:/)
        assert.equal(body.type, 'response.create')
        checkRoute(wire.sent[i]!, i === 1 || i === 2 ? priority : standard)
        assert.equal(body.prompt_cache_key, A)
        if (i === 2 && transport !== 'websocket') {
          assert.equal(body.previous_response_id, 'resp_offline')
          assert.deepEqual(body.input, wire.sent[0]!.body.input)
        } else {
          assert.equal(body.previous_response_id, undefined)
          assert.equal(JSON.stringify(body.input).match(/"offline"/g)?.length, i + 1)
        }
      }
    })
  }

  it('keeps the in-flight WebSocket alive, sends a conflicting route over SSE, then reconnects', { timeout: 5000 }, async t => {
    const { ctx, enabled, wire } = await fixture(t, { transport: 'auto' })
    let start!: () => void, release!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    wire.keepSocket = true
    wire.pauseSocket = () => { start(); return held }
    const first = finish(ctx.llm.stream(request()))
    try {
      await started
      wire.pauseSocket = undefined
      // Finishing a second same-route stream must not release the first lease.
      await finish(ctx.llm.stream(request()))
      const closed = wire.closed
      enabled.add(A)
      await finish(ctx.llm.stream(request()))
      assert.equal(wire.closed, closed)
    } finally {
      release()
      await first
    }
    wire.keepSocket = false
    await finish(ctx.llm.stream(request()))
    assert.deepEqual(wire.sent.map(r => new URL(r.url).protocol), ['wss:', 'wss:', 'https:', 'wss:'])
    checkRoute(wire.sent[0]!, standard)
    checkRoute(wire.sent[1]!, standard)
    checkRoute(wire.sent[2]!, priority)
    checkRoute(wire.sent[3]!, priority)
  })

  it('keeps a peer session’s idle connection reusable when the first one switches tier', async t => {
    const { ctx, enabled, wire } = await fixture(t, { transport: 'auto' })
    for (const sessionId of [A, B, A, B]) {
      wire.keepSocket = wire.sent.length < 2
      if (!wire.keepSocket) enabled.add(A)
      await finish(ctx.llm.stream(request({ sessionId })))
    }
    assert.equal(wire.sent[1]!.headers, wire.sent[3]!.headers)
    checkRoute(wire.sent[2]!, priority)
    checkRoute(wire.sent[3]!, standard)
  })

  it('never closes cached sessions for an anonymous WebSocket request', async t => {
    const { ctx, wire } = await fixture(t, { transport: 'auto' })
    wire.keepSocket = true
    await finish(ctx.llm.stream(request()))
    wire.keepSocket = false
    await finish(ctx.llm.stream(request({ sessionId: undefined })))
    await finish(ctx.llm.stream(request()))
    assert.deepEqual(wire.sent.map(r => r.body.prompt_cache_key), [A, undefined, A])
    assert.equal(wire.sent[0]!.headers, wire.sent[2]!.headers)
    assert.notEqual(wire.sent[0]!.headers, wire.sent[1]!.headers)
  })

  it('releases the route after synchronous failure and rejects mixed-case hint conflicts', () => {
    const provider = builtinModels().getProvider(NATIVE)!
    const model = provider.getModels().find(m => m.id === MODEL)!
    const context = normalizeContext({ messages: [] })
    const base: Provider = { ...provider, streamSimple(_model, _context, options) {
      assert.equal(options?.transport, 'auto')
      throw new Error('simulated setup failure')
    } }
    const options = { sessionId: 'sync-failure', transport: 'auto' } as const
    for (const fast of [false, true]) {
      assert.throws(() => streamSimple(base, fast)(model, context, options), /simulated setup failure/)
    }
    assert.throws(() => streamSimple(base, false)(model, context, {
      ...options, headers: { 'X-Codex-Routing-Hint': priority },
    }), /conflicting codex routing hint/i)
  })

  it('does not reuse a WebSocket with the wrong model even for long session IDs', async t => {
    const { ctx, enabled, wire } = await fixture(t, { transport: 'websocket-cached' })
    const sessionId = 'a'.repeat(80) as typeof A
    enabled.add(sessionId)
    const other = 'gpt-6.2-sol'
    for (const model of [MODEL, other, MODEL]) {
      wire.keepSocket = wire.sent.length === 0
      await finish(ctx.llm.stream(request({ model, sessionId })))
      const sent = wire.sent.at(-1)!
      assert.match(sent.url, /^wss:/)
      assert.equal(sent.body.model, model)
      checkRoute(sent, `model=${model};tier=priority`)
      assert.equal(sent.body.prompt_cache_key, sessionId.slice(0, 64))
    }
  })

  it('uses one native refresh transaction under concurrent dispatch', async t => {
    const { db, ctx, enabled, wire } = await fixture(t)
    enabled.add(A)
    db.record = grant(1)
    await Promise.all([PLUS, NATIVE, PLUS].map(provider => finish(ctx.llm.stream(request({ provider })))))
    assert.equal(db.writes, 1)
    assert.equal(wire.refreshes, 1)
    assert.equal(wire.sent.length, 3)
    for (const { headers } of wire.sent) assert.match(headers.get('authorization')!, /\.new$/)
  })

  it('blocks missing and non-subscription grants, failed refresh and read-only renewal', async t => {
    const { db, ctx, enabled, wire } = await fixture(t)
    enabled.add(A)
    db.record = undefined
    await finish(ctx.llm.stream(request()), 'error')
    db.record = { kind: 'api-key', key: 'offline' }
    await finish(ctx.llm.stream(request()), 'error')
    db.record = grant(1)
    for (const status of [503, 400, 401]) {
      enabled.add(A)
      wire.rejectRefresh = status
      const reason = await finish(ctx.llm.stream(request()), 'error')
      assert.doesNotMatch(JSON.stringify(reason), /PRIVATE_MARKER/)
      assert.equal(enabled.has(A), status === 503)
    }
    db.readOnly = true
    await finish(ctx.llm.stream(request()), 'error')
    db.readOnly = false
    db.logoutBeforeLock = true
    await finish(ctx.llm.stream(request()), 'error')
    assert.equal(db.record, undefined)
    assert.equal(wire.refreshes, 3)
    assert.equal(db.writes, 0)
    assert.equal(wire.sent.length, 0)
  })

  it('keeps Fast during SDK transport fallback but rechecks it on the next DSH dispatch', async t => {
    const { ctx, enabled, wire } = await fixture(t, { transport: 'auto' })
    const sessionId = 'sticky-fallback' as typeof A
    enabled.add(sessionId)
    wire.failSocket = () => enabled.clear()
    await finish(ctx.llm.stream(request({ sessionId })))
    await finish(ctx.llm.stream(request({ sessionId })))
    assert.deepEqual(wire.sent.map(r => [new URL(r.url).protocol, r.body.service_tier]), [
      ['wss:', 'priority'], ['https:', 'priority'], ['https:', undefined],
    ])
    checkRoute(wire.sent[0]!, priority)
    checkRoute(wire.sent[1]!, priority)
    checkRoute(wire.sent[2]!, standard)
  })

  it('propagates broken streams and idle timeouts without resending', { timeout: 5000 }, async t => {
    const { ctx, enabled, wire } = await fixture(t, { streamIdleTimeoutMs: 50 })
    enabled.add(A)
    wire.respond = () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('disconnected')) } }))
    await finish(ctx.llm.stream(request()), 'error')
    wire.respond = () => new Response(new ReadableStream())
    const failure = await finish(ctx.llm.stream(request()), 'error')
    assert.match(JSON.stringify(failure), /timeout|timed out/i)
    assert.equal(wire.sent.length, 2)
  })

  it('honors cancellation, header veto and rate limits without plugin retries', async t => {
    const { ctx, enabled, wire } = await fixture(t)
    enabled.add(A)
    await finish(ctx.llm.stream(request({ signal: AbortSignal.abort() })), 'aborted')
    const remove = ctx.on('llm-pi-ai/request-headers', () => { throw new Error('blocked') })
    await finish(ctx.llm.stream(request()), 'error')
    assert.equal(wire.sent.length, 0)
    remove()
    wire.respond = () => Response.json({ error: { message: 'offline' } }, { status: 429 })
    await finish(ctx.llm.stream(request()), 'error')
    assert.deepEqual(wire.sent.map(r => r.body.service_tier), ['priority'])
  })

  it('uses the mounted image store and read-only path mapping in both modes', async t => {
    const { ctx, wire, enabled } = await fixture(t)
    const data = Buffer.from('offline pixels')
    const attachment: ImageAttachmentRef = { attachmentId: 'fixture' as ImageAttachmentRef['attachmentId'],
      width: 1, height: 1, mediaType: 'image/png', bytes: data.length }
    let denied = false
    ctx.provide('attachments', {
      imageHostPath: () => '/private/image',
      async readImageRequest() {
        if (denied) throw new Error('access denied')
        return { ...attachment, attachment, data, variantId: 'variant' }
      },
    } as unknown as Context['attachments'])
    ctx.provide('fs', { processPathFromHostPath: (path: string) => path === '/private/image' ? '/readonly/image' : undefined } as unknown as Context['fs'])
    for (const fast of [false, true]) {
      if (fast) enabled.add(A)
      const send = () => ctx.llm.stream(request({ messages: [{ role: 'user', content: [{ type: 'image', attachment }] }] }))
      denied = false
      await finish(send())
      const input = JSON.stringify(wire.sent.at(-1)!.body.input)
      assert.ok(input.includes(data.toString('base64')) && input.includes('/readonly/image') && !input.includes('/private/image'))
      denied = true
      await finish(send(), 'error')
    }
    assert.deepEqual(wire.sent.map(r => r.body.service_tier), [undefined, 'priority'])
  })

  it('composes asynchronous payload hooks and rejects conflicting tiers before transport', async () => {
    const provider = builtinModels().getProvider(NATIVE)!
    const model = provider.getModels().find(m => m.id === MODEL)!
    function payload(fast: boolean, onPayload: SimpleStreamOptions['onPayload']) {
      let apply!: NonNullable<SimpleStreamOptions['onPayload']>
      const base: Provider = { ...provider, streamSimple(_model, _context, options) {
        apply = options!.onPayload!
        throw new Error('transport boundary')
      } }
      assert.throws(() => streamSimple(base, fast)(model, normalizeContext({ messages: [] }), { onPayload }), /transport boundary/)
      return Promise.resolve(apply({}, model))
    }
    assert.deepEqual(await payload(false, async body => { Object.assign(body as object, { item: 1 }) }), { item: 1 })
    assert.deepEqual(await payload(true, async () => ({ item: 2 })), { item: 2, service_tier: 'priority' })
    for (const fast of [false, true]) await assert.rejects(payload(fast, () => ({ service_tier: 'flex' })), /conflict/i)
    await assert.rejects(payload(true, () => ({ model: 'gpt-6.2-sol' })), /model/i)
  })
})
