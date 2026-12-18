import assert from 'node:assert/strict'

export const target = { provider: 'openai-codex', model: 'gpt-6.3-astra' }

// Exercise the mounted backend's real pricing and summarizer code with a private
// receiver. Never override a shared provider, meter or engine in the Web host.
export async function checkPressure(standard, gpt, signal) {
  for (const [engine, maxTokens, baseline, customizedThreshold] of [
    [standard, 32000, 174464], [gpt, 32000, 174464, 235904],
    // With a smaller output reserve, 90% of the window binds instead of the budget.
    [gpt, 8000, 198464, 244800],
  ]) {
    let route, tokens, prunes, request, afterPrune
    const session = {
      seq: 0, requestHeader: () => ({ config: { ...route, maxTokens } }),
      toolHistory: () => [], surface: { nodes: [0, 1] }, eventAt: seq => ({ seq, type: 'user/message' }),
    }
    const agent = { session }
    const pruner = { pruneSession() { prunes++; tokens = afterPrune } }
    const ctx = {
      tokenMeter: { measure: () => ({ totalTokens: tokens, nodes: [{ seq: 0, tokens: 1 }, { seq: 1, tokens: tokens - 1 }] }) },
      get: key => key === 'toolResultPruner' ? pruner : undefined,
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
      answeredRoute: { value: Promise.resolve({ stateOf: () => route }) },
      // Only the transaction is stubbed here; /compact exercises real persistence separately.
      compactRegion: { value: async function (start, end, owner, abort) {
        assert.equal(prunes, 1)
        assert.deepEqual([start, end], [0, 0])
        await this.summarize({ messages: [] }, owner, abort)
        tokens = 1
        return { start, end }
      } },
    })
    for (route of [target, { ...target, provider: 'other' }, { ...target, model: 'other' }, target]) {
      const customized = engine === gpt && route === target
      const threshold = customized ? customizedThreshold : baseline
      for (const count of [190000, 217600, 223616, threshold - 1, threshold]) {
        tokens = count
        afterPrune = threshold - 1
        prunes = 0
        request = undefined
        assert.equal(await receiver.compactIfNeeded(agent, 'pressure', signal), null)
        assert.equal(prunes, Number(count >= threshold), `pressure at ${count}; expected threshold ${threshold}`)
        assert.equal(request, undefined, 'no summary when pruning suffices')
      }
      tokens = threshold + 1
      afterPrune = threshold
      prunes = 0
      assert.deepEqual(await receiver.compactIfNeeded(agent, 'pressure', signal), { start: 0, end: 0 })
      assert.equal(request.purpose, 'compaction')
      assert.equal(request.provider, route.provider)
      assert.equal(request.model, route.model)
      assert.equal(request.maxTokens, customized ? 32768 : 65536)
    }
  }
}
