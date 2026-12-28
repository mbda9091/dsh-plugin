import assert from 'node:assert/strict'

export const target = { provider: 'openai-codex', model: 'gpt-6.3-astra' }

// Exercise the mounted backend's real pricing and summarizer code with a private
// receiver. Never override a shared provider, meter or engine in the Web host.
export async function checkPressure(standard, gpt, signal) {
  // The reply cap no longer reduces the trigger. Standard binds on headroom,
  // whereas the exact Astra route binds on 90% of the same window.
  for (const engine of [standard, gpt]) for (const maxTokens of [32000, 8000]) {
    let route, tokens, request
    const session = {
      seq: 2, requestHeader: () => ({ config: { ...route, maxTokens } }),
      toolHistory: () => [], surface: { nodes: [0, 1] },
      eventAt: seq => ({ seq, type: seq === 0 ? 'user/message' : 'assistant/message', data: { message: { content: [] } } }),
      deriveEventMessage: event => event.data.message,
    }
    const agent = { session }
    const ctx = {
      tokenMeter: { measure: () => ({ totalTokens: tokens, nodes: [{ seq: 0, tokens: 1 }, { seq: 1, tokens: tokens - 1 }] }) },
      llm: {
        resolveModelInfo: async () => ({ context: { contextWindow: 272000 } }),
        async *stream(options) {
          request = options
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'Summary' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Summary' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    }
    const receiver = Object.create(Object.getPrototypeOf(engine), {
      config: { value: engine.config }, ctx: { value: ctx },
      pressureFailures: { value: new WeakMap() },
      answeredRoute: { value: Promise.resolve({ stateOf: () => route }) },
      // Only the transaction is stubbed here; /compact exercises real persistence separately.
      compactRange: { value: async function (start, end, owner, options, abort) {
        assert.deepEqual([start, end], [0, 1])
        assert.equal(options.quoteTokens, 32768)
        await this.summarize({ messages: [], inputTokens: tokens }, owner, abort)
        tokens = 1
        return { start, end }
      } },
    })
    for (route of [target, { ...target, provider: 'other' }, { ...target, model: 'other' }, target]) {
      const customized = engine === gpt && route === target
      const threshold = customized ? 244800 : 239232
      tokens = threshold - 1
      request = undefined
      assert.equal(await receiver.compactIfNeeded(agent, 'pressure', signal), null)
      assert.equal(request, undefined)
      tokens = threshold
      assert.deepEqual(await receiver.compactIfNeeded(agent, 'pressure', signal), { start: 0, end: 1 })
      assert.equal(request.purpose, 'compaction')
      assert.equal(request.provider, route.provider)
      assert.equal(request.model, route.model)
      // The instruction consumes part of the remaining space before the 25% margin.
      assert.ok(request.maxTokens >= 16384 && request.maxTokens <= (272000 - threshold) * 0.75)
      await receiver.summarize({ messages: [], inputTokens: 1000 }, agent, signal)
      assert.equal(request.maxTokens, customized ? 32768 : 65536)
    }
  }
}
