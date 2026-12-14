import type { Context } from '@deepseek-ai/cordis'
import type { GrantRecord } from '@deepseek-ai/dsh-credentials'
import { environment, KEY } from './environment.js'
import { isRecord, parseQuota } from './quota-protocol.js'
import type { QuotaView } from './quota-protocol.js'

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'

/** RC.2 stores the pi-ai Codex OAuth grant verbatim (expires = Unix ms).
 * Only consume the fields needed for usage. Refresh stays with the adapter.
 */
function accessGrant(payload: GrantRecord['payload']): { access: string; accountId: string; expires: number } | undefined {
  if (!isRecord(payload) || payload.type !== 'oauth' || typeof payload.access !== 'string'
    || !/^[!-~]+$/u.test(payload.access) || typeof payload.accountId !== 'string'
    || !/^[!-~]+$/u.test(payload.accountId)
    || typeof payload.expires !== 'number' || !Number.isSafeInteger(payload.expires)
    || payload.expires < 0 || payload.expires > 8_640_000_000_000_000) return undefined
  return { access: payload.access, accountId: payload.accountId, expires: payload.expires }
}

/** Bound provider bodies and discard their text on errors: it may contain private data. */
async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('empty-quota')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      size += result.value.byteLength
      if (size > 262_144) throw new Error('oversized-quota')
      chunks.push(result.value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

export interface QuotaOptions {
  cacheMs: number
  timeoutMs: number
}

/** One on-demand cache for every session/tab using this Host instance. */
export class QuotaController {
  private generation = 0
  private view: QuotaView
  private pending?: Promise<QuotaView>
  private abort?: AbortController
  private identity?: string
  private expires = 0
  private nextRead = 0
  /** The usage endpoint is fixed; retries belong to an account, not a view generation. */
  private readonly retries = new Map<string, { until: number; failures: number }>()
  private disposed = false

  constructor(private readonly ctx: Context, private readonly epoch: string, private readonly options: QuotaOptions,
    private readonly fetchUsage: typeof fetch = fetch) {
    this.view = this.empty('loading')
  }

  private empty(state: QuotaView['state']): QuotaView {
    return { epoch: this.epoch, generation: this.generation, state, stale: false }
  }

  /** Discard old views/requests while retaining upstream cooldowns for each account. */
  invalidate(): void {
    this.generation++
    this.abort?.abort()
    this.pending = undefined
    this.identity = undefined
    this.expires = 0
    this.nextRead = 0
    this.view = this.empty('loading')
  }

  dispose(): void { this.disposed = true; this.invalidate(); this.retries.clear() }

  get(): Promise<QuotaView> {
    if (this.disposed) return Promise.resolve(this.empty('unavailable'))
    if (this.pending) return this.pending
    const generation = this.generation
    const pending = this.read(generation).finally(() => { if (this.pending === pending) this.pending = undefined })
    this.pending = pending
    return pending
  }

  private async read(generation: number): Promise<QuotaView> {
    const current = (): boolean => !this.disposed && generation === this.generation
    let retryKey: string | undefined
    let retryScheduled: number | undefined
    try {
      if (environment(this.ctx) !== 'ready') return this.view = this.empty('unsupported')
      const record = await this.ctx.get('credentials')!.readRecord(KEY)
      if (!current()) return this.view
      if (!record) return this.view = this.empty('signed-out')
      const grant = record.kind === 'grant' ? accessGrant(record.payload) : undefined
      if (!grant) return this.view = this.empty('unsupported')
      // Compare in memory only; do not send the account id or bearer to the Client.
      const identity = `${grant.accountId}\n${grant.access}`
      if (this.identity !== undefined && identity !== this.identity) {
        this.invalidate()
        return this.get()
      }
      this.identity = identity
      this.expires = grant.expires
      const now = Date.now()
      if (this.expires <= now + this.options.timeoutMs) return this.view = this.empty('auth-required')
      retryKey = grant.accountId
      for (const [account, retry] of this.retries) {
        if (account !== retryKey && retry.until <= now) this.retries.delete(account)
      }
      const retry = this.retries.get(retryKey)
      if (retry && now < retry.until) return this.view = { ...this.view,
        state: 'unavailable', stale: this.view.fetchedAt !== undefined, retryAt: retry.until }
      if (now < this.nextRead) return this.snapshot(now)
      const abort = this.abort = new AbortController()
      const timer = setTimeout(() => abort.abort(), this.options.timeoutMs)
      timer.unref()
      try {
        const response = await this.fetchUsage(USAGE_URL, { method: 'GET', redirect: 'error', signal: abort.signal,
          headers: { authorization: `Bearer ${grant.access}`, 'ChatGPT-Account-Id': grant.accountId, accept: 'application/json' } })
        if (!current()) { await response.body?.cancel(); return this.view }
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel()
          if (!current()) return this.view
          this.nextRead = Date.now() + this.options.cacheMs
          return this.view = this.empty('auth-required')
        }
        if (!response.ok) {
          let retryAfter = 0
          if (response.status === 429) {
            const retry = response.headers.get('retry-after')
            const delay = retry !== null && /^\d+$/u.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now()
            if (Number.isFinite(delay) && delay > 0) retryAfter = Date.now() + Math.min(delay, 86_400_000)
          }
          // Commit the account's known limit before cleanup can yield to a
          // configuration/auth update that invalidates this view generation.
          retryScheduled = this.scheduleRetry(retryKey, retryAfter)
          await response.body?.cancel()
          if (!current()) return this.view
          return this.unavailable(retryScheduled)
        }
        const parsed = parseQuota(await readJson(response))
        if (!current()) return this.view
        const fetchedAt = Date.now()
        this.retries.delete(retryKey)
        this.nextRead = Math.min(fetchedAt + this.options.cacheMs, grant.expires,
          parsed.weekly && parsed.weekly.resetsAt > fetchedAt ? parsed.weekly.resetsAt : Infinity)
        return this.view = { ...this.empty(parsed.state), ...parsed, fetchedAt,
          stale: parsed.weekly !== undefined && parsed.weekly.resetsAt <= fetchedAt }
      } finally { clearTimeout(timer) }
    } catch {
      if (!current()) return this.view
      return this.unavailable(retryScheduled ?? this.scheduleRetry(retryKey))
    }
  }

  private scheduleRetry(account: string | undefined, retryAfter = 0): number {
    const failures = (account === undefined ? 0 : this.retries.get(account)?.failures ?? 0) + 1
    const until = Math.max(retryAfter, Date.now() + Math.min(30_000 * 2 ** Math.min(failures - 1, 4), 300_000))
    if (account !== undefined) this.retries.set(account, { until, failures })
    return until
  }

  private unavailable(until: number): QuotaView {
    this.view = { ...this.view, state: 'unavailable', stale: this.view.fetchedAt !== undefined, retryAt: until }
    return this.snapshot(Date.now())
  }

  private snapshot(now: number): QuotaView {
    return { ...this.view, stale: this.view.stale || (this.view.fetchedAt !== undefined
      && (now >= this.view.fetchedAt + this.options.cacheMs || (this.view.weekly !== undefined && now >= this.view.weekly.resetsAt))) }
  }
}
