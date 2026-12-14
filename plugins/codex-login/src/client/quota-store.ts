import type { QuotaView } from '../quota-protocol.js'
import { isRecord } from '../quota-protocol.js'

/** The browser receives only a checked, credential-free usage snapshot. */
export function decodeQuota(value: unknown): QuotaView {
  if (!isRecord(value) || typeof value.epoch !== 'string' || !value.epoch
    || typeof value.generation !== 'number' || !Number.isSafeInteger(value.generation) || value.generation < 0
    || !['loading', 'ready', 'no-weekly-window', 'signed-out', 'auth-required', 'unsupported', 'unavailable'].includes(String(value.state))
    || typeof value.stale !== 'boolean') throw new Error('invalid-quota-view')
  for (const key of ['fetchedAt', 'retryAt'] as const) {
    if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < 0)) throw new Error('invalid-quota-view')
  }
  if (value.allowed !== undefined && typeof value.allowed !== 'boolean') throw new Error('invalid-quota-view')
  if (value.weekly !== undefined) {
    const week = value.weekly
    if (!isRecord(week) || typeof week.usedPercent !== 'number' || !Number.isFinite(week.usedPercent)
      || week.usedPercent < 0 || week.usedPercent > 100 || week.windowSeconds !== 604_800
      || typeof week.remainingPercent !== 'number' || !Number.isFinite(week.remainingPercent)
      || Math.abs(week.remainingPercent - (100 - week.usedPercent)) > 0.00001
      || typeof week.resetsAt !== 'number' || !Number.isFinite(week.resetsAt) || week.resetsAt <= 0) throw new Error('invalid-quota-view')
  }
  if (value.state === 'ready' && value.weekly === undefined) throw new Error('invalid-quota-view')
  return value as unknown as QuotaView
}

export interface QuotaTransport {
  read(signal: AbortSignal): Promise<QuotaView>
  visible(): boolean
  /** Notify on focus or a visibility transition. */
  listen(notify: () => void): () => void
  /** Credential/config changes trigger a replacement read, including across tabs. */
  watch(epoch: string, notify: () => void): () => void
}

/** One store per loaded plugin; callers subscribe only while a Codex label is mounted. */
export class QuotaStore {
  private value?: QuotaView
  private readonly listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>
  private request?: AbortController
  private stopListening?: () => void
  private stopWatching?: () => void
  private watchedEpoch?: string
  private latest?: Pick<QuotaView, 'epoch' | 'generation'>
  private sequence = 0

  constructor(private readonly transport: QuotaTransport) {}

  snapshot = (): QuotaView | undefined => this.value

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.stopListening = this.transport.listen(() => { void this.refresh() })
      void this.refresh()
    }
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.stop()
    }
  }

  private publish(value?: QuotaView): void {
    this.value = value
    for (const listener of this.listeners) listener()
  }

  invalidate = (): void => {
    this.sequence++
    this.request?.abort()
    this.request = undefined
    // Keep the last completed state visible until the replacement read settles.
    void this.refresh()
  }

  async refresh(): Promise<void> {
    clearTimeout(this.timer)
    if (!this.listeners.size) return
    if (!this.transport.visible()) {
      this.sequence++
      this.request?.abort()
      this.request = undefined
      this.stopWatching?.()
      this.stopWatching = undefined
      this.watchedEpoch = undefined
      // Recheck on return; retain the last completed state while the page is hidden.
      return
    }
    if (this.request) return
    const sequence = ++this.sequence
    const controller = this.request = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    try {
      const value = await this.transport.read(controller.signal)
      if (sequence !== this.sequence || !this.listeners.size) return
      // A newer local request may still receive an older Host generation.
      // A loading response advances the fence without replacing the same-Host label.
      if (this.latest?.epoch === value.epoch && value.generation < this.latest.generation) return
      this.latest = { epoch: value.epoch, generation: value.generation }
      if (value.state !== 'loading') this.publish(value)
      else if (this.value && this.value.epoch !== value.epoch) this.publish()
      if (value.epoch !== this.watchedEpoch) {
        this.stopWatching?.()
        this.watchedEpoch = value.epoch
        this.stopWatching = this.transport.watch(value.epoch, this.invalidate)
      }
    } catch {
      if (sequence !== this.sequence || !this.listeners.size) return
      const previous = this.value
      this.publish(previous ? { ...previous, state: 'unavailable', stale: previous.fetchedAt !== undefined }
        : { epoch: '', generation: 0, state: 'unavailable', stale: false })
    } finally {
      clearTimeout(timeout)
      if (sequence === this.sequence) {
        this.request = undefined
        const reset = this.value?.weekly?.resetsAt
        const delay = reset !== undefined && reset > Date.now() ? Math.min(60_000, Math.max(1000, reset - Date.now())) : 60_000
        if (this.listeners.size) this.timer = setTimeout(() => { void this.refresh() }, delay)
      }
    }
  }

  stop(): void {
    this.sequence++
    clearTimeout(this.timer)
    this.request?.abort()
    this.request = undefined
    this.stopListening?.()
    this.stopWatching?.()
    this.stopListening = undefined
    this.stopWatching = undefined
    this.watchedEpoch = undefined
    // Retain the safe display snapshot across model switches; resubscribe rechecks it.
  }
}
