/**
 * Cross-page confirmation state for `notify-web` v4.
 *
 * This module owns only small durable records and their short write paths:
 * one completion maximum per Session, one click confirmation and one Remote
 * receipt per request id. It never shows, closes, or tracks notifications and
 * it never deletes a shared record when broadcasting a Host terminal event.
 *
 * Every page listens to both storage events and an available BroadcastChannel,
 * and publishing attempts both paths. Mixed-capability pages therefore deliver
 * the same PeerMessage more than once; consumers accept it by full id or max.
 *
 * @module @mbda9091/notify-web/client/notification-state
 */
import {
  PROTOCOL_VERSION,
  decodeDismissedRequest,
  decodePeerMessage,
  isSourceSeq,
  requestIdBelongsToSession,
  type CompletionAck,
  type DismissedRequest,
  type PeerMessage,
} from '../protocol.js'

/** One durable Remote receipt and its optional, validated owner. */
export interface ReceiptRecord {
  readonly id: string
  /**
   * Owning Session supplied by the real Remote owner. Absent for a v4 record
   * written before attribution was stored; that is a receipt fact, not a guess.
   */
  readonly sessionId?: string
}

/** One application request record recovered from storage, merged by full id. */
export interface RequestRecord {
  readonly id: string
  /** Known owner from a receipt or click record, never extracted from an opaque id. */
  readonly sessionId?: string
  readonly kind: 'question' | 'approval'
  readonly received: boolean
  readonly dismissed: boolean
}

/** The state face consumed by the delivery and UI-observer paths. */
export interface NotificationState {
  /** Read the confirmed completion max for one Session; absent stays undefined. */
  readCompletion(sessionId: string): number | undefined
  /** Merge and persist one completion confirmation; returns the merged max. */
  confirmCompletion(sessionId: string, sourceSeq: number): Promise<number>
  /** Read a notification-click confirmation for one request. */
  readDismissedRequest(id: string): DismissedRequest | undefined
  /** Persist and announce one notification-click confirmation. */
  confirmRequest(request: DismissedRequest): void
  /** Read whether the Remote request carrying this full id was received. */
  readReceipt(id: string): boolean
  /** Read the validated receipt owner, or undefined for legacy/unknown records. */
  readReceiptSession(id: string): string | undefined
  /** Persist and announce one Remote request receipt with its real owner. */
  writeReceipt(id: string, sessionId: string): void
  /** Enumerate this application's request records for authoritative recovery. */
  listRequestRecords(): RequestRecord[]
  /** Announce a Host business terminal without deleting the shared record. */
  publishRequestTerminal(request: DismissedRequest): void
  /** Delete this request's receipt/dismiss records after its physical close. */
  forgetRequest(id: string): void
  /** Subscribe to validated messages from other pages. */
  subscribePeer(listener: (message: PeerMessage) => void): () => void
  /** Close this page's channel, remove its listener, and drop subscribers. */
  dispose(): void
}

/**
 * Create this page's confirmation state.
 *
 * @param basePath - application base path, matching the notification lock and storage scope.
 * @returns the state component; call {@link NotificationState.dispose} on unload.
 */
export function createNotificationState(basePath: string): NotificationState {
  const namespace = `notify-web:v${PROTOCOL_VERSION}:${basePath}`
  const completionKey = (sessionId: string): string => `${namespace}:completion:${sessionId}`
  const dismissKey = (id: string): string => `${namespace}:dismiss:${id}`
  const receiptKey = (id: string): string => `${namespace}:receipt:${id}`
  const dismissPrefix = `${namespace}:dismiss:`
  const receiptPrefix = `${namespace}:receipt:`
  /** One transient message key is enough when BroadcastChannel is unavailable. */
  const eventKey = `${namespace}:event`
  const channelName = `${namespace}:events`
  const confirmLockName = `${namespace}:confirm`

  const completions = new Map<string, number>()
  const dismissals = new Map<string, DismissedRequest>()
  /** Full id to a validated owner; `undefined` is a legacy receipt fact. */
  const receipts = new Map<string, string | undefined>()
  const listeners = new Set<(message: PeerMessage) => void>()
  let disposed = false
  let storageReported = false
  let recordReported = false

  const reportStorage = (error: unknown): void => {
    if (storageReported) return
    storageReported = true
    console.warn('[notify-web] notification confirmation storage is unavailable; this page stays usable:', error)
  }

  /** A malformed historical record stays in place; recovery must not guess-clear it. */
  const warnRecord = (kind: 'receipt' | 'dismiss'): void => {
    if (recordReported) return
    recordReported = true
    console.warn(`[notify-web] ignoring a malformed ${kind} record; it is retained for diagnosis`)
  }

  const readRaw = (key: string): string | null | undefined => {
    try {
      return localStorage.getItem(key)
    } catch (error) {
      reportStorage(error)
      return undefined
    }
  }

  const writeRaw = (key: string, value: string): void => {
    try {
      localStorage.setItem(key, value)
    } catch (error) {
      reportStorage(error)
    }
  }

  const removeRaw = (key: string): void => {
    try {
      localStorage.removeItem(key)
    } catch (error) {
      reportStorage(error)
    }
  }

  const parseStoredCompletion = (raw: string | null | undefined): number | undefined => {
    if (typeof raw !== 'string' || !/^(?:0|[1-9]\d*)$/u.test(raw)) return undefined
    const value = Number(raw)
    return Number.isSafeInteger(value) ? value : undefined
  }

  /**
   * Read one stored receipt value for a known full id. D2 pages wrote the bare
   * string `'1'`; that remains a receipt fact with an unknown owner rather than
   * a guessed Session. An explicit owner must be exactly attributable to the
   * id; an invalid value is diagnosed, retained in storage, and is not a fact.
   */
  const parseStoredReceipt = (id: string, raw: string): ReceiptRecord | undefined => {
    if (raw === '1') return { id }
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      warnRecord('receipt')
      return undefined
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      warnRecord('receipt')
      return undefined
    }
    const sessionId = (value as { sessionId?: unknown }).sessionId
    if (typeof sessionId !== 'string' || !requestIdBelongsToSession(id, sessionId, 'question')) {
      warnRecord('receipt')
      return undefined
    }
    return { id, sessionId }
  }

  const applyPeer = (message: PeerMessage): void => {
    if (message.type === 'completion-confirmed') {
      const current = completions.get(message.sessionId)
      if (current === undefined || message.sourceSeq > current) {
        completions.set(message.sessionId, message.sourceSeq)
      }
    } else if (message.type === 'question-received') {
      if (!receipts.has(message.id)) receipts.set(message.id, undefined)
    } else if (message.type === 'request-dismissed') {
      dismissals.set(message.id, { id: message.id, sessionId: message.sessionId, kind: message.kind })
    }
    for (const listener of [...listeners]) {
      try {
        listener(message)
      } catch (error) {
        console.warn('[notify-web] peer notification listener failed:', error)
      }
    }
  }

  const handlePeer = (value: unknown): void => {
    if (disposed) return
    const message = decodePeerMessage(value)
    if (message !== undefined) applyPeer(message)
  }

  let channel: BroadcastChannel | undefined
  try {
    if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(channelName)
  } catch (error) {
    console.warn('[notify-web] broadcast channel is unavailable; falling back to storage events:', error)
  }

  const onStorage = (event: StorageEvent): void => {
    if (disposed || event.key !== eventKey || event.newValue === null) return
    let value: unknown
    try {
      value = JSON.parse(event.newValue)
    } catch {
      return
    }
    handlePeer(value)
  }

  // Storage is the fallback path for pages without BroadcastChannel, and the
  // companion path that reaches a mixed-capability peer even when this page's
  // channel is available. Both paths may be active; consumers are idempotent.
  window.addEventListener('storage', onStorage)
  if (channel !== undefined) {
    channel.onmessage = (event: MessageEvent): void => { handlePeer(event.data) }
  }

  const publish = (message: PeerMessage): void => {
    if (disposed) return
    if (channel !== undefined) {
      try {
        channel.postMessage(message)
      } catch (error) {
        console.warn('[notify-web] broadcast channel send failed; falling back to storage:', error)
      }
    }
    writeRaw(eventKey, JSON.stringify(message))
  }

  const mergeCompletion = (sessionId: string, sourceSeq: number): number => {
    const cached = completions.get(sessionId)
    const stored = parseStoredCompletion(readRaw(completionKey(sessionId)))
    let merged = sourceSeq
    if (stored !== undefined && stored > merged) merged = stored
    if (cached !== undefined && cached > merged) merged = cached
    completions.set(sessionId, merged)
    if (stored !== merged) writeRaw(completionKey(sessionId), String(merged))
    return merged
  }

  const readDismissed = (id: string): DismissedRequest | undefined => {
    const cached = dismissals.get(id)
    if (cached !== undefined) return cached
    const raw = readRaw(dismissKey(id))
    if (typeof raw !== 'string') return undefined
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      return undefined
    }
    const request = decodeDismissedRequest(value)
    if (request === undefined || request.id !== id) return undefined
    dismissals.set(id, request)
    return request
  }

  const readReceiptRecord = (id: string): ReceiptRecord | undefined => {
    if (receipts.has(id)) {
      const sessionId = receipts.get(id)
      return sessionId === undefined ? { id } : { id, sessionId }
    }
    const raw = readRaw(receiptKey(id))
    if (raw === null || raw === undefined) return undefined
    const parsed = parseStoredReceipt(id, raw)
    if (parsed === undefined) return undefined
    receipts.set(id, parsed.sessionId)
    return parsed
  }

  const storedKeys = (prefix: string): string[] => {
    const keys: string[] = []
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index)
        if (key !== null && key.startsWith(prefix)) keys.push(key)
      }
    } catch (error) {
      reportStorage(error)
    }
    return keys
  }

  const listRequestRecords = (): RequestRecord[] => {
    interface Draft {
      id: string
      sessionId?: string
      kind?: 'question' | 'approval'
      received: boolean
      dismissed: boolean
    }
    const records = new Map<string, Draft>()
    const ensure = (id: string): Draft => {
      let record = records.get(id)
      if (record === undefined) {
        record = { id, received: false, dismissed: false }
        records.set(id, record)
      }
      return record
    }
    for (const [id, sessionId] of receipts) {
      const record = ensure(id)
      record.received = true
      if (sessionId !== undefined && record.sessionId === undefined) record.sessionId = sessionId
    }
    for (const request of dismissals.values()) {
      const record = ensure(request.id)
      record.dismissed = true
      record.sessionId = request.sessionId
      record.kind = request.kind
    }
    for (const key of storedKeys(receiptPrefix)) {
      const id = key.slice(receiptPrefix.length)
      if (id === '') continue
      const raw = readRaw(key)
      if (raw === null || raw === undefined) continue
      const parsed = parseStoredReceipt(id, raw)
      if (parsed === undefined) continue
      const record = ensure(id)
      record.received = true
      if (parsed.sessionId !== undefined && record.sessionId === undefined) record.sessionId = parsed.sessionId
      if (!receipts.has(id)) receipts.set(id, parsed.sessionId)
    }
    for (const key of storedKeys(dismissPrefix)) {
      const id = key.slice(dismissPrefix.length)
      if (id === '') continue
      const raw = readRaw(key)
      if (raw === null || raw === undefined) continue
      let value: unknown
      try {
        value = JSON.parse(raw)
      } catch {
        warnRecord('dismiss')
        continue
      }
      const request = decodeDismissedRequest(value)
      if (request === undefined || request.id !== id) {
        warnRecord('dismiss')
        continue
      }
      const record = ensure(id)
      record.dismissed = true
      record.sessionId = request.sessionId
      record.kind = request.kind
      if (!dismissals.has(id)) dismissals.set(id, request)
    }
    return [...records.values()]
      .map(record => ({
        id: record.id,
        ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
        kind: record.kind ?? 'question',
        received: record.received,
        dismissed: record.dismissed,
      }))
      .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  }

  return {
    readCompletion(sessionId) {
      const cached = completions.get(sessionId)
      const stored = parseStoredCompletion(readRaw(completionKey(sessionId)))
      if (stored === undefined) return cached
      if (cached === undefined || stored > cached) {
        completions.set(sessionId, stored)
        return stored
      }
      return cached
    },

    async confirmCompletion(sessionId, sourceSeq) {
      // Publish the local decision synchronously: the delivery guard can run
      // before the short lock settles, and a lower stored/peer max must still
      // win inside mergeCompletion below.
      const cached = completions.get(sessionId)
      if (cached === undefined || sourceSeq > cached) completions.set(sessionId, sourceSeq)
      const settle = (): number => {
        const merged = mergeCompletion(sessionId, sourceSeq)
        publish({ type: 'completion-confirmed', sessionId, sourceSeq: merged })
        return merged
      }
      const locks: LockManager | undefined = navigator.locks
      if (locks === undefined) return settle()
      try {
        return await locks.request(confirmLockName, { mode: 'exclusive' }, async () => settle())
      } catch (error) {
        console.warn('[notify-web] confirmation lock failed; continuing without it:', error)
        return settle()
      }
    },

    readDismissedRequest(id) {
      return readDismissed(id)
    },

    confirmRequest(request) {
      if (disposed) return
      if (dismissals.has(request.id) || readDismissed(request.id) !== undefined) return
      dismissals.set(request.id, { id: request.id, sessionId: request.sessionId, kind: request.kind })
      writeRaw(dismissKey(request.id), JSON.stringify(request))
      publish({ type: 'request-dismissed', id: request.id, sessionId: request.sessionId, kind: request.kind })
    },

    readReceipt(id) {
      return readReceiptRecord(id) !== undefined
    },

    readReceiptSession(id) {
      // The shared parser already validated any explicit owner.
      return readReceiptRecord(id)?.sessionId
    },

    writeReceipt(id, sessionId) {
      if (disposed) return
      if (!requestIdBelongsToSession(id, sessionId, 'question')) {
        // The identity was built from the real Remote owner, so a mismatch is a
        // programming or transport error: keep the fact unrecorded, never guess.
        console.warn('[notify-web] refusing a receipt whose id does not belong to the reporting Session')
        return
      }
      const existing = readReceiptRecord(id)
      if (existing !== undefined && existing.sessionId !== undefined) return
      receipts.set(id, sessionId)
      writeRaw(receiptKey(id), JSON.stringify({ sessionId }))
      // A legacy `'1'` fact is already shared; upgrading its attribution is not
      // a new receipt and needs no extra broadcast.
      if (existing === undefined) publish({ type: 'question-received', id })
    },

    listRequestRecords() {
      return listRequestRecords()
    },

    publishRequestTerminal(request) {
      if (disposed) return
      publish({ type: 'request-withdrawn', id: request.id, sessionId: request.sessionId, kind: request.kind })
    },

    forgetRequest(id) {
      dismissals.delete(id)
      receipts.delete(id)
      removeRaw(dismissKey(id))
      removeRaw(receiptKey(id))
    },

    subscribePeer(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    dispose() {
      if (disposed) return
      disposed = true
      window.removeEventListener('storage', onStorage)
      if (channel !== undefined) {
        try {
          channel.close()
        } catch {
          // The channel may already be gone.
        }
        channel = undefined
      }
      listeners.clear()
      completions.clear()
      dismissals.clear()
      receipts.clear()
    },
  }
}

/** Re-export the shared confirmation records for callers of this module. */
export type { CompletionAck, DismissedRequest, PeerMessage }
