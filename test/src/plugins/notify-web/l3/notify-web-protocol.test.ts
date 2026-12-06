import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { bundleNotifyWebSource } from './notify-web-bundle.js'
import type { BundledNotifyWebModule } from './notify-web-bundle.js'

/**
 * L3: notify-web canonical identities and the prepared flat v4 decoders.
 *
 * The bundle is the real `protocol.ts`; the production Host/Client still speak
 * protocol 3, so these tests also assert that the live constant has not moved.
 */

interface NotificationUpdateLike {
  readonly type: 'show' | 'withdraw'
  readonly kind: 'approval' | 'question' | 'turn-end'
  readonly id: string
  readonly sessionId: string
  readonly at: number
  readonly seq?: number
  readonly question?: string
  readonly hostEpoch?: string
  readonly requestId?: string
  readonly toolName?: string
  readonly reason?: string
  readonly reasonKind?: string
  readonly errorMessage?: string
}

interface SyncPayloadLike {
  readonly version: number
  readonly epoch: string
  readonly seq: number
  readonly reset: boolean
  readonly pending: NotificationUpdateLike[]
  readonly replay: NotificationUpdateLike[]
}

interface UpdatePayloadLike {
  readonly version: number
  readonly seq: number
  readonly update: NotificationUpdateLike
}

interface OptionsPayloadLike {
  readonly version: number
  readonly notifyOnQuestion: boolean
  readonly replayWindowMs?: number
}

interface RequestMetaLike {
  readonly protocol: number
  readonly hostEpoch: string
  readonly requestId: string
}

interface CompletionAckLike {
  readonly sessionId: string
  readonly sourceSeq: number
}

interface DismissedRequestLike {
  readonly id: string
  readonly sessionId: string
  readonly kind: 'question' | 'approval'
}

interface PeerMessageLike {
  readonly type: string
  readonly id?: string
  readonly sessionId?: string
  readonly sourceSeq?: number
  readonly kind?: string
}

interface ProtocolModule {
  readonly PROTOCOL_VERSION: number
  readonly V4_PROTOCOL_VERSION: number
  turnEndId(sessionId: string, sourceSeq: number): string
  approvalId(sessionId: string, approvalId: string): string
  questionId(sessionId: string, callId: string): string
  legacyQuestionId(sessionId: string, hostEpoch: string, requestId: string): string
  notificationIdKind(id: string): string | undefined
  parseCompletionId(id: string): CompletionAckLike | undefined
  requestIdBelongsToSession(id: string, sessionId: string, kind: 'question' | 'approval'): boolean
  isSourceSeq(value: unknown): boolean
  decodeNotifyWebRequestMeta(value: unknown): RequestMetaLike | undefined
  decodeWebNotificationUpdate(value: unknown): NotificationUpdateLike | undefined
  decodePendingUpdate(value: unknown): NotificationUpdateLike | undefined
  decodeSyncPayload(value: unknown): SyncPayloadLike | undefined
  decodeUpdatePayload(value: unknown): UpdatePayloadLike | undefined
  decodeOptionsPayload(value: unknown): OptionsPayloadLike | undefined
  decodeDismissedRequest(value: unknown): DismissedRequestLike | undefined
  decodePeerMessage(value: unknown): PeerMessageLike | undefined
}

const SESSION = 'session-1'
const EPOCH = 'epoch-1'
const REQUEST = 'request-1'

function approvalShow(): Record<string, unknown> {
  return { type: 'show', kind: 'approval', id: `${SESSION}:approval:approval-1`, sessionId: SESSION,
    seq: 3, at: 1_700_000_000_000, toolName: 'ask_user_question', reason: 'permission' }
}

function questionShow(): Record<string, unknown> {
  return { type: 'show', kind: 'question', id: `${SESSION}:question:call:with:colons`, sessionId: SESSION,
    seq: 4, at: 1_700_000_000_001, question: 'Which option?' }
}

function legacyShow(): Record<string, unknown> {
  return { type: 'show', kind: 'question', id: `${SESSION}:question-request:${EPOCH}:${REQUEST}`,
    sessionId: SESSION, at: 1_700_000_000_002, question: 'Blocking question?', hostEpoch: EPOCH, requestId: REQUEST }
}

function turnEndShow(sourceSeq = 0): Record<string, unknown> {
  return { type: 'show', kind: 'turn-end', id: `${SESSION}:turn-end:${sourceSeq}`, sessionId: SESSION,
    seq: sourceSeq, at: 1_700_000_000_003, reasonKind: 'completed' }
}

function questionWithdraw(): Record<string, unknown> {
  return { type: 'withdraw', kind: 'question', id: `${SESSION}:question:call:with:colons`,
    sessionId: SESSION, seq: 4, at: 1_700_000_000_004 }
}

function legacyWithdraw(): Record<string, unknown> {
  return { type: 'withdraw', kind: 'question', id: `${SESSION}:question-request:${EPOCH}:${REQUEST}`,
    sessionId: SESSION, at: 1_700_000_000_005, hostEpoch: EPOCH, requestId: REQUEST }
}

function syncPayload(): Record<string, unknown> {
  return { version: 4, epoch: EPOCH, seq: 0, reset: true,
    pending: [approvalShow(), questionShow(), legacyShow()],
    replay: [turnEndShow(), questionWithdraw(), legacyWithdraw()],
  }
}

let bundle: BundledNotifyWebModule
let protocol: ProtocolModule

before(async () => {
  bundle = bundleNotifyWebSource('protocol.ts', 'esm')
  protocol = await import(pathToFileURL(bundle.path).href) as ProtocolModule
})

after(() => { bundle?.dispose() })

describe('L3 notify-web protocol: versions and identities', () => {
  it('leaves the live wire at 3 and keeps the prepared decoder on 4', () => {
    assert.equal(protocol.PROTOCOL_VERSION, 3)
    assert.equal(protocol.V4_PROTOCOL_VERSION, 4)
  })

  it('builds each canonical family and extracts only the turn-end source seq', () => {
    assert.equal(protocol.turnEndId(SESSION, 0), 'session-1:turn-end:0')
    assert.equal(protocol.approvalId(SESSION, 'approval:opaque'), 'session-1:approval:approval:opaque')
    assert.equal(protocol.questionId(SESSION, 'call:with:colons'), 'session-1:question:call:with:colons')
    assert.equal(protocol.legacyQuestionId(SESSION, EPOCH, REQUEST), 'session-1:question-request:epoch-1:request-1')

    assert.deepEqual(protocol.parseCompletionId('session:part:turn-end:0'), { sessionId: 'session:part', sourceSeq: 0 })
    assert.deepEqual(protocol.parseCompletionId('session-1:turn-end:42'), { sessionId: SESSION, sourceSeq: 42 })
    for (const id of ['session-1', 'session-1:turn-end:', 'session-1:turn-end:-1', 'session-1:turn-end:01',
      'session-1:turn-end:1.5', 'session-1:turn-end:9007199254740992']) {
      assert.equal(protocol.parseCompletionId(id), undefined, id)
    }
  })

  it('classifies ids without truncating an opaque call id', () => {
    const opaque = protocol.questionId(SESSION, 'call:approval:turn-end:question-request:tail')
    assert.equal(protocol.notificationIdKind(opaque), 'question')
    assert.equal(protocol.notificationIdKind(protocol.approvalId(SESSION, 'approval-1')), 'approval')
    assert.equal(protocol.notificationIdKind(protocol.turnEndId(SESSION, 2)), 'turn-end')
    assert.equal(protocol.notificationIdKind(protocol.legacyQuestionId(SESSION, EPOCH, REQUEST)), 'legacy-question')
    assert.equal(protocol.notificationIdKind('unrelated-id'), undefined)
  })

  it('attributes request ids by the given Session and family only', () => {
    const question = protocol.questionId(SESSION, 'call:with:colons')
    const approval = protocol.approvalId(SESSION, 'approval-1')
    const legacy = protocol.legacyQuestionId(SESSION, EPOCH, REQUEST)
    assert.equal(protocol.requestIdBelongsToSession(question, SESSION, 'question'), true)
    assert.equal(protocol.requestIdBelongsToSession(approval, SESSION, 'approval'), true)
    assert.equal(protocol.requestIdBelongsToSession(legacy, SESSION, 'question'), true)
    assert.equal(protocol.requestIdBelongsToSession(question, 'session-2', 'question'), false)
    assert.equal(protocol.requestIdBelongsToSession(approval, SESSION, 'question'), false)
    assert.equal(protocol.requestIdBelongsToSession(question, SESSION, 'approval'), false)
    assert.equal(protocol.requestIdBelongsToSession(legacy, SESSION, 'approval'), false)
    assert.equal(protocol.requestIdBelongsToSession(`${SESSION}:question:`, SESSION, 'question'), false)
  })

  it('treats 0 as a source sequence but never as a missing value', () => {
    assert.equal(protocol.isSourceSeq(0), true)
    assert.equal(protocol.isSourceSeq(-1), false)
    assert.equal(protocol.isSourceSeq(1.5), false)
    assert.equal(protocol.isSourceSeq('0'), false)
    assert.equal(protocol.isSourceSeq(undefined), false)
    assert.equal(protocol.isSourceSeq(Number.MAX_SAFE_INTEGER + 1), false)
  })
})

describe('L3 notify-web protocol: flat v4 frames', () => {
  it('decodes sync pending shows and replay withdrawals while preserving both seq layers', () => {
    const decoded = protocol.decodeSyncPayload(syncPayload())
    assert.ok(decoded !== undefined)
    assert.equal(decoded.version, 4)
    assert.equal(decoded.epoch, EPOCH)
    assert.equal(decoded.seq, 0)
    assert.equal(decoded.reset, true)
    assert.deepEqual(decoded.pending, [approvalShow(), questionShow(), legacyShow()])
    assert.equal('seq' in (decoded.pending[2] as Record<string, unknown>), false)
    assert.deepEqual(decoded.replay, [turnEndShow(), questionWithdraw(), legacyWithdraw()])
  })

  it('accepts unknown extra fields at the boundary', () => {
    const value = { ...turnEndShow(7), extra: { ignored: true } }
    const decoded = protocol.decodeWebNotificationUpdate(value)
    assert.ok(decoded !== undefined)
    assert.equal(decoded.reasonKind, 'completed')
    assert.equal('extra' in decoded, false)
  })

  it('rejects malformed sync versions, fields, seq values and items', () => {
    const valid = syncPayload()
    const malformed: Array<[string, unknown]> = [
      ['version 3', { ...valid, version: 3 }],
      ['missing version', { ...valid, version: undefined }],
      ['missing epoch', { ...valid, epoch: undefined }],
      ['negative outer seq', { ...valid, seq: -1 }],
      ['fractional outer seq', { ...valid, seq: 1.5 }],
      ['string outer seq', { ...valid, seq: '0' }],
      ['non-boolean reset', { ...valid, reset: 'true' }],
      ['missing pending', { ...valid, pending: undefined }],
      ['non-array pending', { ...valid, pending: {} }],
      ['non-array replay', { ...valid, replay: {} }],
      ['withdraw in pending', { ...valid, pending: [questionWithdraw()] }],
      ['malformed pending approval', { ...valid, pending: [{ ...approvalShow(), toolName: 7 }] }],
      ['missing pending question seq', { ...valid, pending: [{ ...questionShow(), seq: undefined }] }],
      ['malformed pending legacy request', { ...valid, pending: [{ ...legacyShow(), requestId: undefined }] }],
      ['mismatched session in replay', { ...valid, replay: [{ ...turnEndShow(), sessionId: 'session-2' }] }],
      ['mismatched turn-end seq in replay', { ...valid, replay: [{ ...turnEndShow(2), seq: 3 }] }],
      ['trailing malformed replay', { ...valid, replay: [turnEndShow(), { type: 'show' }] }],
    ]
    for (const [name, value] of malformed) {
      assert.equal(protocol.decodeSyncPayload(value), undefined, name)
    }
  })

  it('decodes update payloads with independent delivery and source sequences', () => {
    const decoded = protocol.decodeUpdatePayload({ version: 4, seq: 9, update: turnEndShow(0) })
    assert.ok(decoded !== undefined)
    assert.equal(decoded.seq, 9)
    assert.equal(decoded.update.seq, 0)
    assert.equal(protocol.decodeUpdatePayload({ version: 4, seq: 0, update: legacyShow() })?.update.seq, undefined)
  })

  it('rejects malformed update frames without inventing a source seq', () => {
    const malformed: Array<[string, unknown]> = [
      ['version 3', { version: 3, seq: 1, update: turnEndShow() }],
      ['negative delivery seq', { version: 4, seq: -1, update: turnEndShow() }],
      ['fractional delivery seq', { version: 4, seq: 1.5, update: turnEndShow() }],
      ['missing update', { version: 4, seq: 1 }],
      ['missing turn-end source seq', { version: 4, seq: 1, update: { ...turnEndShow(), seq: undefined } }],
      ['negative source seq', { version: 4, seq: 1, update: { ...turnEndShow(), seq: -1 } }],
      ['turn-end id/session mismatch', { version: 4, seq: 1, update: { ...turnEndShow(), id: 'session-2:turn-end:0' } }],
      ['turn-end id/seq mismatch', { version: 4, seq: 1, update: { ...turnEndShow(2), seq: 3 } }],
      ['approval session mismatch', { version: 4, seq: 1, update: { ...approvalShow(), id: 'session-2:approval:a' } }],
      ['question session mismatch', { version: 4, seq: 1, update: { ...questionShow(), id: 'session-2:question:c' } }],
      ['legacy epoch mismatch', { version: 4, seq: 1, update: { ...legacyShow(), hostEpoch: 'epoch-2' } }],
      ['legacy request mismatch', { version: 4, seq: 1, update: { ...legacyShow(), requestId: 'request-2' } }],
      ['legacy partial identity', { version: 4, seq: 1, update: { ...legacyShow(), requestId: undefined } }],
      ['question missing seq', { version: 4, seq: 1, update: { ...questionShow(), seq: undefined } }],
      ['withdraw missing seq', { version: 4, seq: 1, update: { type: 'withdraw', kind: 'question',
        id: `${SESSION}:question:call`, sessionId: SESSION, at: 1 } }],
      ['non-finite at', { version: 4, seq: 1, update: { ...questionShow(), at: Number.NaN } }],
      ['reason not a string', { version: 4, seq: 1, update: { ...approvalShow(), reason: 1 } }],
    ]
    for (const [name, value] of malformed) {
      assert.equal(protocol.decodeUpdatePayload(value), undefined, name)
    }
  })

  it('decodes v4 options and the request metadata envelope', () => {
    assert.deepEqual(protocol.decodeOptionsPayload({ version: 4, notifyOnQuestion: true }),
      { version: 4, notifyOnQuestion: true })
    assert.deepEqual(protocol.decodeOptionsPayload({ version: 4, notifyOnQuestion: false, replayWindowMs: 120000 }),
      { version: 4, notifyOnQuestion: false, replayWindowMs: 120000 })
    for (const value of [
      { version: 3, notifyOnQuestion: true },
      { version: 4, notifyOnQuestion: 'true' },
      { version: 4, notifyOnQuestion: true, replayWindowMs: -1 },
      { version: 4, notifyOnQuestion: true, replayWindowMs: '120000' },
    ]) assert.equal(protocol.decodeOptionsPayload(value), undefined)

    assert.deepEqual(protocol.decodeNotifyWebRequestMeta({ protocol: 4, hostEpoch: EPOCH, requestId: REQUEST }),
      { protocol: 4, hostEpoch: EPOCH, requestId: REQUEST })
    for (const value of [
      { protocol: 3, hostEpoch: EPOCH, requestId: REQUEST },
      { protocol: 4, hostEpoch: EPOCH },
      { protocol: 4, requestId: REQUEST },
      null,
    ]) assert.equal(protocol.decodeNotifyWebRequestMeta(value), undefined)
  })
})

describe('L3 notify-web protocol: peer messages', () => {
  const question = `${SESSION}:question:call:with:colons`
  const approval = `${SESSION}:approval:approval-1`

  it('accepts the four same-origin message shapes and sourceSeq 0', () => {
    assert.deepEqual(protocol.decodePeerMessage({ type: 'question-received', id: question }),
      { type: 'question-received', id: question })
    assert.deepEqual(protocol.decodePeerMessage({ type: 'completion-confirmed', sessionId: SESSION, sourceSeq: 0 }),
      { type: 'completion-confirmed', sessionId: SESSION, sourceSeq: 0 })
    assert.deepEqual(protocol.decodePeerMessage({ type: 'request-dismissed', id: question, sessionId: SESSION, kind: 'question' }),
      { type: 'request-dismissed', id: question, sessionId: SESSION, kind: 'question' })
    assert.deepEqual(protocol.decodePeerMessage({ type: 'request-withdrawn', id: approval, sessionId: SESSION, kind: 'approval' }),
      { type: 'request-withdrawn', id: approval, sessionId: SESSION, kind: 'approval' })
  })

  it('cannot infer a Session or create a request from a receipt message', () => {
    const decoded = protocol.decodePeerMessage({ type: 'question-received', id: question })
    assert.deepEqual(decoded, { type: 'question-received', id: question })
    const record = decoded as Record<string, unknown>
    assert.equal('sessionId' in record, false)
    assert.equal('kind' in record, false)
  })

  it('rejects malformed or cross-Session peer messages', () => {
    const malformed: unknown[] = [
      null,
      'completion-confirmed',
      { type: 'question-received' },
      { type: 'completion-confirmed', sessionId: SESSION },
      { type: 'completion-confirmed', sessionId: SESSION, sourceSeq: -1 },
      { type: 'completion-confirmed', sessionId: SESSION, sourceSeq: 1.5 },
      { type: 'request-dismissed', id: 'session-2:question:call', sessionId: SESSION, kind: 'question' },
      { type: 'request-dismissed', id: question, sessionId: SESSION, kind: 'turn-end' },
      { type: 'request-withdrawn', id: approval, sessionId: SESSION, kind: 'question' },
      { type: 'unknown', id: question },
    ]
    for (const value of malformed) assert.equal(protocol.decodePeerMessage(value), undefined, JSON.stringify(value))
  })
})
