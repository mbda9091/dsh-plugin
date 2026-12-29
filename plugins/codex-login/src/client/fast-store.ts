import type { FastView } from '../protocol.js'
import { isRecord } from '../quota-protocol.js'

export interface FastTransport {
  request(operation: 'status' | 'fast-state' | 'fast-set', data?: object): Promise<unknown>
  watch(epoch: string, notify: (connected: boolean) => void): () => void
  listen(notify: () => void): () => void
}

/** One ownership check for all Plus controls and labels in this page. */
export class PlusStore {
  private readonly listeners = new Set<() => void>()
  private stopListening?: () => void
  private stopWatching?: () => void
  private sequence = 0
  private connected?: boolean // undefined while waiting for the first stream baseline
  private epoch?: string
  private value?: { epoch: string; ready: boolean; refreshing: boolean; failed: boolean }

  constructor(readonly transport: FastTransport) {}

  snapshot = () => this.value

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.stopListening = this.transport.listen(this.refresh)
      void this.refresh()
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size) return
      this.sequence++
      this.stopListening?.()
      this.stopWatching?.()
      this.epoch = this.value = undefined
    }
  }

  private publish(owned: boolean, ready: boolean, phase?: 'refreshing' | 'failed'): void {
    this.value = owned && this.epoch ? {
      epoch: this.epoch, ready, refreshing: phase === 'refreshing', failed: phase === 'failed' || this.connected === false,
    } : undefined
    for (const listener of this.listeners) listener()
  }

  refresh = async (): Promise<void> => {
    const sequence = ++this.sequence
    // Fence old replies immediately without unmounting the quota label on a live stream.
    if (this.value) this.publish(true, !!this.connected && this.value.ready, 'refreshing')
    try {
      const status = await this.transport.request('status')
      if (sequence !== this.sequence) return
      if (!isRecord(status) || typeof status.epoch !== 'string' || !status.epoch) throw new Error('invalid-status')
      if (this.epoch !== status.epoch) {
        this.stopWatching?.()
        this.epoch = status.epoch
        this.connected = undefined
        // The stream sends a baseline state on open, covering changes since GET status.
        this.stopWatching = this.transport.watch(status.epoch, connected => {
          this.connected = connected
          void this.refresh()
        })
      }
      this.publish(status.plusOwned === true, !!this.connected)
    } catch {
      if (sequence === this.sequence) this.publish(!!this.value, false, 'failed')
    }
  }
}

interface Snapshot {
  view?: FastView
  pending: boolean
  refreshing?: boolean
  missing?: boolean
  failed?: boolean
}

/** Scoped to one mounted root across Plus model changes. Never replay an ambiguous write. */
export class FastStore {
  private value: Snapshot = { pending: false }
  private sequence = 0
  private latest?: FastView
  private listener?: () => void

  constructor(private readonly plus: PlusStore, private readonly sessionId: string) {}

  snapshot = () => this.value

  /** Presentation only. Never expose the old revision to toggle or reuse it on another Host. */
  lastEnabled(epoch: string): boolean | undefined {
    return this.latest?.epoch === epoch ? this.latest.enabled : undefined
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listener = listener
    const stop = this.plus.subscribe(this.read)
    void this.read()
    return () => {
      this.sequence++
      this.listener = undefined
      this.value = { pending: false }
      stop()
    }
  }

  private publish(value: Snapshot): void {
    this.value = value
    this.listener?.()
  }

  private accept(data: unknown, epoch: string): void {
    if (!isRecord(data) || data.epoch !== epoch || data.sessionId !== this.sessionId
      || typeof data.enabled !== 'boolean' || typeof data.available !== 'boolean'
      || typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0
      || (data.reason !== undefined && !['unsupported', 'auth-required', 'unavailable'].includes(String(data.reason)))) {
      throw new Error('invalid-fast-view')
    }
    if (this.latest?.epoch === epoch && data.revision < this.latest.revision) throw new Error('stale-fast-view')
    this.latest = data as unknown as FastView
    this.publish({ view: this.latest, pending: this.value.pending })
  }

  recheck(): void {
    // subscribe already reads on mount. A model change fences earlier reads and writes.
    if (this.listener) void this.read()
  }

  private read = async (): Promise<void> => {
    const sequence = ++this.sequence
    const host = this.plus.snapshot()
    if (!host?.ready) {
      if (!host || this.latest?.epoch !== host.epoch) this.latest = undefined
      this.publish({ pending: this.value.pending })
      return
    }
    // A displayed revision is not writable until both status and fast-state settle.
    if (this.value.view && !this.value.refreshing) this.publish({ ...this.value, refreshing: true })
    if (host.refreshing) return
    try {
      const data = await this.plus.transport.request('fast-state', { epoch: host.epoch, sessionId: this.sessionId })
      if (sequence === this.sequence) this.accept(data, host.epoch)
    } catch (error) {
      if (sequence !== this.sequence) return
      if (error === 404) this.latest = undefined
      this.publish({ pending: this.value.pending, missing: error === 404, failed: true })
    }
  }

  toggle = async (): Promise<void> => {
    const { view, pending } = this.value
    if (!view?.available || pending || this.value.refreshing || !this.listener) return
    const sequence = ++this.sequence
    this.publish({ view, pending: true })
    try {
      const { epoch, sessionId, revision, enabled } = view
      const data = await this.plus.transport.request('fast-set', { epoch, sessionId, revision, enabled: !enabled })
      if (sequence === this.sequence) this.accept(data, epoch)
    } catch (error) {
      if (sequence !== this.sequence) return
      this.publish({ pending: true })
      if (error === 409) void this.plus.refresh()
    } finally {
      if (this.value.pending) {
        this.publish({ ...this.value, pending: false })
        // Invalidation can precede commit (another tab) or the response (our own write).
        if (sequence !== this.sequence) void this.read()
      }
    }
  }
}
