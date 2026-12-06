/**
 * Notification wire types, canonical identities, and boundary decoders.
 *
 * The live Host and Client still speak {@link PROTOCOL_VERSION} (3). The flat
 * v4 frame decoder and legacy-question identities below are prepared for D2;
 * nothing selects them yet. Keeping the decoder on one version avoids a
 * dual-generation runtime compatibility layer.
 *
 * @module @mbda9091/notify-web/protocol
 */
import type { ApprovalShowUpdate, NotificationUpdate } from '@mbda9091/notify-host'

/** Wire version currently served by the running Host and Client. D2 raises it to 4. */
export const PROTOCOL_VERSION = 3

/** Prepared v4 wire version used by the decoders below; not requested by the running Client. */
export const V4_PROTOCOL_VERSION = 4

/** A serializable question notification with a durable source sequence. */
export interface QuestionShowUpdate {
  readonly type: 'show'
  readonly kind: 'question'
  readonly id: string
  readonly sessionId: string
  readonly seq: number
  readonly at: number
  readonly question: string
}

/** Withdraw one durable question notification. */
export interface QuestionWithdrawUpdate {
  readonly type: 'withdraw'
  readonly kind: 'question'
  readonly id: string
  readonly sessionId: string
  readonly seq: number
  readonly at: number
}

/**
 * A legacy question notification.
 *
 * The blocking Host waterfall has no persisted session event, so this update
 * carries its shared identity instead of faking a `seq` or a `callId`.
 */
export interface LegacyQuestionShowUpdate {
  readonly type: 'show'
  readonly kind: 'question'
  readonly id: string
  readonly sessionId: string
  readonly at: number
  readonly question: string
  readonly hostEpoch: string
  readonly requestId: string
}

/** Withdraw one legacy question notification after its waterfall actually ends. */
export interface LegacyQuestionWithdrawUpdate {
  readonly type: 'withdraw'
  readonly kind: 'question'
  readonly id: string
  readonly sessionId: string
  readonly at: number
  readonly hostEpoch: string
  readonly requestId: string
}

/** A notification still visible and answerable after a fresh connection. */
export type PendingUpdate = ApprovalShowUpdate | QuestionShowUpdate | LegacyQuestionShowUpdate

/** Every update an SSE frame may carry. */
export type WebNotificationUpdate =
  | NotificationUpdate
  | QuestionShowUpdate
  | QuestionWithdrawUpdate
  | LegacyQuestionShowUpdate
  | LegacyQuestionWithdrawUpdate

/** The maximum completed source event confirmed for one Session. */
export interface CompletionAck {
  readonly sessionId: string
  readonly sourceSeq: number
}

/** A question or approval notification clicked by the user. */
export interface DismissedRequest {
  readonly id: string
  readonly sessionId: string
  readonly kind: 'question' | 'approval'
}

/** A same-origin message shared by open pages. It never carries message text.
 * The same message may arrive through both BroadcastChannel and storage;
 * consumers must accept duplicates by full id or max. */
export type PeerMessage =
  | { readonly type: 'question-received'; readonly id: string }
  | ({ readonly type: 'completion-confirmed' } & CompletionAck)
  | ({ readonly type: 'request-dismissed' | 'request-withdrawn' } & DismissedRequest)

/** Plugin metadata attached to a native request by the blocking Host waterfall. */
export interface NotifyWebRequestMeta {
  readonly protocol: typeof V4_PROTOCOL_VERSION
  readonly hostEpoch: string
  readonly requestId: string
}

/** The optional plugin namespace on a native question request. */
export interface LegacyRequestExtension {
  readonly __notifyWeb?: NotifyWebRequestMeta
}

/** The prepared flat `sync` payload. `seq` is the outer delivery cursor. */
export interface SyncPayload {
  readonly version: typeof V4_PROTOCOL_VERSION
  readonly epoch: string
  readonly seq: number
  readonly reset: boolean
  readonly pending: readonly PendingUpdate[]
  readonly replay: readonly WebNotificationUpdate[]
}

/** The prepared flat `update` payload. The outer `seq` is the delivery cursor. */
export interface UpdatePayload {
  readonly version: typeof V4_PROTOCOL_VERSION
  readonly seq: number
  readonly update: WebNotificationUpdate
}

/** The prepared flat `options` payload. */
export interface OptionsPayload {
  readonly version: typeof V4_PROTOCOL_VERSION
  readonly notifyOnQuestion: boolean
  readonly replayWindowMs?: number
}

const APPROVAL_MARKER = ':approval:'
const QUESTION_MARKER = ':question:'
const TURN_END_MARKER = ':turn-end:'
const LEGACY_QUESTION_MARKER = ':question-request:'

/**
 * Build the stable identity of one completed turn.
 *
 * @param sessionId - owning root Session.
 * @param sourceSeq - persisted source event sequence; 0 is valid.
 * @returns the canonical notification id.
 */
export function turnEndId(sessionId: string, sourceSeq: number): string {
  return `${sessionId}${TURN_END_MARKER}${sourceSeq}`
}

/**
 * Build the stable identity of one approval.
 *
 * @param sessionId - owning root Session.
 * @param approvalId - DSH approval id; opaque and left untouched.
 * @returns the canonical notification id.
 */
export function approvalId(sessionId: string, approvalId: string): string {
  return `${sessionId}${APPROVAL_MARKER}${approvalId}`
}

/**
 * Build the stable identity of one identified question.
 *
 * @param sessionId - owning root Session.
 * @param callId - DSH call id; opaque, including any colons.
 * @returns the canonical notification id.
 */
export function questionId(sessionId: string, callId: string): string {
  return `${sessionId}${QUESTION_MARKER}${callId}`
}

/**
 * Build the stable identity of one blocking legacy request.
 *
 * @param sessionId - owning root Session.
 * @param hostEpoch - Host activation epoch shared by every page.
 * @param requestId - per-invocation id generated before the waterfall continues.
 * @returns the canonical notification id.
 */
export function legacyQuestionId(sessionId: string, hostEpoch: string, requestId: string): string {
  return `${sessionId}${LEGACY_QUESTION_MARKER}${hostEpoch}:${requestId}`
}

/**
 * Classify a notification id without needing its owning Session.
 *
 * Question ids are checked before legacy ids so an opaque `callId` containing
 * the legacy marker stays a question. This is only a best-effort classifier;
 * decoders below validate the supplied `kind` and `sessionId` directly.
 *
 * @param id - canonical notification id.
 * @returns the family, or `undefined` for an unknown id.
 */
export function notificationIdKind(id: string): 'approval' | 'question' | 'turn-end' | 'legacy-question' | undefined {
  if (id.includes(QUESTION_MARKER)) return 'question'
  if (id.includes(APPROVAL_MARKER)) return 'approval'
  if (id.includes(TURN_END_MARKER)) return 'turn-end'
  if (id.includes(LEGACY_QUESTION_MARKER)) return 'legacy-question'
  return undefined
}

/**
 * Extract the owning Session and source sequence from a turn-end id.
 *
 * @param id - canonical turn-end id.
 * @returns the extracted identity, or `undefined` when malformed.
 */
export function parseCompletionId(id: string): { readonly sessionId: string; readonly sourceSeq: number } | undefined {
  const marker = id.lastIndexOf(TURN_END_MARKER)
  if (marker < 0) return undefined
  const sessionId = id.slice(0, marker)
  const text = id.slice(marker + TURN_END_MARKER.length)
  if (!/^(?:0|[1-9]\d*)$/u.test(text)) return undefined
  const sourceSeq = Number(text)
  return Number.isSafeInteger(sourceSeq) ? { sessionId, sourceSeq } : undefined
}

/**
 * Verify that a request notification id belongs to the supplied Session.
 *
 * The suffix after the marker is opaque: call ids are never split or guessed.
 * Legacy request ids are accepted only for `kind: 'question'`.
 *
 * @param id - request notification id.
 * @param sessionId - expected owning Session.
 * @param kind - expected notification family.
 * @returns whether the id is attributed to that Session and family.
 */
export function requestIdBelongsToSession(id: string, sessionId: string, kind: 'question' | 'approval'): boolean {
  const prefix = kind === 'approval' ? `${sessionId}${APPROVAL_MARKER}` : `${sessionId}${QUESTION_MARKER}`
  if (id.length > prefix.length && id.startsWith(prefix)) return true
  if (kind !== 'question') return false
  const legacyPrefix = `${sessionId}${LEGACY_QUESTION_MARKER}`
  return id.length > legacyPrefix.length && id.startsWith(legacyPrefix)
}

/**
 * Whether a value is a safe, non-negative integer suitable for a source seq.
 *
 * 0 is a valid source event sequence; a missing confirmation is different and
 * must stay `undefined`.
 *
 * @param value - unknown boundary value.
 * @returns whether the value is a source sequence.
 */
export function isSourceSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Decode the plugin metadata attached to a native request.
 *
 * @param value - unknown `request.__notifyWeb`.
 * @returns validated metadata, or `undefined`.
 */
export function decodeNotifyWebRequestMeta(value: unknown): NotifyWebRequestMeta | undefined {
  if (!isRecord(value)) return undefined
  if (value.protocol !== V4_PROTOCOL_VERSION) return undefined
  if (typeof value.hostEpoch !== 'string' || typeof value.requestId !== 'string') return undefined
  return { protocol: V4_PROTOCOL_VERSION, hostEpoch: value.hostEpoch, requestId: value.requestId }
}

/**
 * Decode one notification update.
 *
 * @param value - unknown update payload.
 * @returns the validated update, or `undefined`.
 */
export function decodeWebNotificationUpdate(value: unknown): WebNotificationUpdate | undefined {
  if (!isRecord(value)) return undefined
  const { type, kind, id, sessionId, at } = value
  if (type !== 'show' && type !== 'withdraw') return undefined
  if (typeof id !== 'string' || typeof sessionId !== 'string') return undefined
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined

  if (kind === 'approval') {
    const seq = value.seq
    if (!isSourceSeq(seq) || !requestIdBelongsToSession(id, sessionId, 'approval')) return undefined
    if (type === 'withdraw') return { type, kind, id, sessionId, seq, at }
    if (typeof value.toolName !== 'string') return undefined
    const reason = value.reason
    if (reason !== undefined && typeof reason !== 'string') return undefined
    return { type, kind, id, sessionId, seq, at, toolName: value.toolName,
      ...(reason === undefined ? {} : { reason }) }
  }

  if (kind === 'question') {
    const seq = value.seq
    const hostEpoch = value.hostEpoch
    const requestId = value.requestId
    if (typeof hostEpoch === 'string' || typeof requestId === 'string') {
      if (typeof hostEpoch !== 'string' || typeof requestId !== 'string') return undefined
      if (id !== legacyQuestionId(sessionId, hostEpoch, requestId)) return undefined
      if (type === 'withdraw') return { type, kind, id, sessionId, at, hostEpoch, requestId }
      if (typeof value.question !== 'string') return undefined
      return { type, kind, id, sessionId, at, question: value.question, hostEpoch, requestId }
    }
    const prefix = `${sessionId}${QUESTION_MARKER}`
    if (!isSourceSeq(seq) || id.length <= prefix.length || !id.startsWith(prefix)) return undefined
    if (type === 'withdraw') return { type, kind, id, sessionId, seq, at }
    if (typeof value.question !== 'string') return undefined
    return { type, kind, id, sessionId, seq, at, question: value.question }
  }

  if (kind !== 'turn-end' || type !== 'show') return undefined
  const seq = value.seq
  if (!isSourceSeq(seq) || typeof value.reasonKind !== 'string') return undefined
  const completion = parseCompletionId(id)
  if (completion === undefined || completion.sessionId !== sessionId || completion.sourceSeq !== seq) return undefined
  const errorMessage = value.errorMessage
  if (errorMessage !== undefined && typeof errorMessage !== 'string') return undefined
  return { type, kind, id, sessionId, seq, at, reasonKind: value.reasonKind,
    ...(errorMessage === undefined ? {} : { errorMessage }) }
}

/**
 * Decode one still-pending notification. Withdrawals are not pending.
 *
 * @param value - unknown pending item.
 * @returns the validated show update, or `undefined`.
 */
export function decodePendingUpdate(value: unknown): PendingUpdate | undefined {
  const update = decodeWebNotificationUpdate(value)
  if (update === undefined || update.type !== 'show' || update.kind === 'turn-end') return undefined
  return update
}

/**
 * Decode a flat v4 `sync` payload.
 *
 * @param value - unknown frame payload.
 * @returns the validated payload, or `undefined`.
 */
export function decodeSyncPayload(value: unknown): SyncPayload | undefined {
  if (!isRecord(value)) return undefined
  if (value.version !== V4_PROTOCOL_VERSION) return undefined
  const epoch = value.epoch
  const seq = value.seq
  const reset = value.reset
  if (typeof epoch !== 'string' || !isSourceSeq(seq) || typeof reset !== 'boolean') return undefined
  const pending = decodeList(value.pending, decodePendingUpdate)
  const replay = decodeList(value.replay, decodeWebNotificationUpdate)
  if (pending === undefined || replay === undefined) return undefined
  return { version: V4_PROTOCOL_VERSION, epoch, seq, reset, pending, replay }
}

/**
 * Decode a flat v4 `update` payload.
 *
 * @param value - unknown frame payload.
 * @returns the validated payload, or `undefined`.
 */
export function decodeUpdatePayload(value: unknown): UpdatePayload | undefined {
  if (!isRecord(value)) return undefined
  if (value.version !== V4_PROTOCOL_VERSION) return undefined
  const seq = value.seq
  const update = decodeWebNotificationUpdate(value.update)
  if (!isSourceSeq(seq) || update === undefined) return undefined
  return { version: V4_PROTOCOL_VERSION, seq, update }
}

/**
 * Decode a flat v4 `options` payload.
 *
 * @param value - unknown response body.
 * @returns the validated payload, or `undefined`.
 */
export function decodeOptionsPayload(value: unknown): OptionsPayload | undefined {
  if (!isRecord(value)) return undefined
  if (value.version !== V4_PROTOCOL_VERSION || typeof value.notifyOnQuestion !== 'boolean') return undefined
  const replayWindowMs = value.replayWindowMs
  if (replayWindowMs !== undefined && !isSourceSeq(replayWindowMs)) return undefined
  return { version: V4_PROTOCOL_VERSION, notifyOnQuestion: value.notifyOnQuestion,
    ...(replayWindowMs === undefined ? {} : { replayWindowMs }) }
}

/**
 * Decode a request confirmation record. The id must belong to the Session.
 *
 * @param value - unknown record.
 * @returns the validated record, or `undefined`.
 */
export function decodeDismissedRequest(value: unknown): DismissedRequest | undefined {
  if (!isRecord(value)) return undefined
  const { id, sessionId, kind } = value
  if (typeof id !== 'string' || typeof sessionId !== 'string') return undefined
  if (kind !== 'question' && kind !== 'approval') return undefined
  if (!requestIdBelongsToSession(id, sessionId, kind)) return undefined
  return { id, sessionId, kind }
}

/**
 * Decode a same-origin peer message. `question-received` intentionally carries
 * only a full id; it cannot infer a Session or create a candidate.
 *
 * @param value - unknown BroadcastChannel/storage payload.
 * @returns the validated message, or `undefined`.
 */
export function decodePeerMessage(value: unknown): PeerMessage | undefined {
  if (!isRecord(value)) return undefined
  const type = value.type
  if (type === 'question-received') {
    return typeof value.id === 'string' ? { type, id: value.id } : undefined
  }
  if (type === 'completion-confirmed') {
    if (typeof value.sessionId !== 'string' || !isSourceSeq(value.sourceSeq)) return undefined
    return { type, sessionId: value.sessionId, sourceSeq: value.sourceSeq }
  }
  if (type !== 'request-dismissed' && type !== 'request-withdrawn') return undefined
  const request = decodeDismissedRequest(value)
  return request === undefined ? undefined : { type, ...request }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeList<T>(value: unknown, decode: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result: T[] = []
  for (const item of value) {
    const decoded = decode(item)
    if (decoded === undefined) return undefined
    result.push(decoded)
  }
  return result
}
