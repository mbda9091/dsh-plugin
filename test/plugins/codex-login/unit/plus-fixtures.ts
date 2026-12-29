import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { zstdDecompressSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { AuthorizationService } from '@deepseek-ai/dsh-authorization'
import type { CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { apply as native, Config } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-settings'
import { installPlus, KEY, PLUS } from './modules.js'

export const NATIVE = 'openai-codex'
export const MODEL = 'gpt-6.3-astra'
export const A = 'session-a' as NonNullable<GenerateOptions['sessionId']>
export const B = 'session-b' as NonNullable<GenerateOptions['sessionId']>
const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'offline' } })).toString('base64url')
export const grant = (expires = Date.now() + 3_600_000): CredentialRecord => ({ kind: 'grant', payload: {
  type: 'oauth', accountId: 'offline', access: `fake.${claims}.old`, refresh: 'offline', expires,
} })

const item = { type: 'message', id: 'msg_offline', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok' }] }
const events = [
  { type: 'response.output_item.done', output_index: 0, item },
  { type: 'response.completed', response: { id: 'resp_offline', status: 'completed', output: [item] } },
].map(event => JSON.stringify(event))
export function success() {
  return new Response(events.map(data => `data: ${data}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

/** Replace both possible transports before mounting either adapter. No live store or network. */
function remote(t: TestContext) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = []
  const wire = { sent, refreshes: 0, rejectRefresh: 0, respond: success, keepSocket: false, closed: 0,
    failSocket: undefined as (() => void) | undefined, pauseSocket: undefined as (() => Promise<void>) | undefined }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (String(url) === 'https://auth.openai.com/oauth/token') {
      wire.refreshes++
      if (wire.rejectRefresh) return Response.json({ error: 'invalid_grant', message: 'PRIVATE_MARKER' }, { status: wire.rejectRefresh })
      return Response.json({ access_token: `fake.${claims}.new`, refresh_token: 'renewed', expires_in: 3600 })
    }
    const text = typeof init.body === 'string' ? init.body : zstdDecompressSync(init.body as Uint8Array).toString()
    sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(text) })
    return wire.respond()
  })
  const original = globalThis.WebSocket
  t.after(() => { globalThis.WebSocket = original })
  globalThis.WebSocket = class extends EventTarget {
    readyState = 1
    readonly url: string
    readonly headers: Headers
    constructor(url: string, options: { headers: HeadersInit }) {
      super()
      this.url = String(url)
      this.headers = new Headers(options.headers)
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    send(data: string) {
      sent.push({ url: this.url, headers: this.headers, body: JSON.parse(data) })
      queueMicrotask(async () => {
        if (wire.pauseSocket) await wire.pauseSocket()
        if (wire.failSocket) {
          wire.failSocket()
          this.dispatchEvent(new Event('error'))
          return
        }
        for (const data of events) this.dispatchEvent(new MessageEvent('message', { data }))
        if (!wire.keepSocket) this.close() // pi-ai drops closed sockets instead of arming its idle timer
      })
    }
    close() { this.readyState = 3; wire.closed++ }
  } as unknown as typeof WebSocket
  return wire
}

export async function fixture(
  t: TestContext, profile: PiAiProviderProfile = {}, before?: (ctx: Context) => void, useFast?: (id: string) => boolean,
) {
  const wire = remote(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new LlmRuntime(ctx)
  const db = { record: grant() as CredentialRecord | undefined, writes: 0, readOnly: false, logoutBeforeLock: false }
  let tail = Promise.resolve()
  ctx.provide('credentials', {
    async describeRecord(key: string) {
      assert.equal(key, KEY)
      return { configured: !!db.record, kind: db.record?.kind, writable: !db.readOnly }
    },
    async readRecord(key: string) { assert.equal(key, KEY); return db.record },
    async modifyRecord(key: string, mutate: (record?: CredentialRecord) => Promise<CredentialRecord | undefined>) {
      assert.equal(key, KEY)
      if (db.readOnly) throw new Error('read only')
      const commit = tail.then(async () => {
        if (db.logoutBeforeLock) db.record = undefined
        const next = await mutate(db.record)
        if (next !== undefined) {
          db.record = next
          db.writes++
        }
        return db.record
      })
      tail = commit.then(() => {}, () => {})
      return commit
    },
  } as unknown as CredentialProvider)
  new AuthorizationService(ctx)
  const providers = { [NATIVE]: { transport: 'sse' as const, ...profile } }
  ctx.provide('settings', {
    configure: () => () => {},
    describe: () => [{ ns: 'llm-pi-ai', value: { providers } }],
  } as unknown as Context['settings'])
  native(ctx, Config({ providers }))
  await setImmediate()
  before?.(ctx)
  const enabled = new Set<string>()
  const owned = installPlus(ctx, useFast ?? (id => enabled.has(id)), () => {}, () => enabled.clear())
  await setImmediate()
  return { ctx, wire, db, enabled, owned, profile: providers[NATIVE] }
}

export function request(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  return { provider: PLUS, model: MODEL, sessionId: A,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'offline' }] }], ...overrides }
}

export async function finish(stream: AsyncIterable<StreamChunk>, expected = 'stop') {
  let last: StreamChunk | undefined
  for await (const chunk of stream) last = chunk
  assert.ok(last?.type === 'finish')
  assert.equal(last.reason.kind, expected, JSON.stringify(last.reason))
  return last
}
