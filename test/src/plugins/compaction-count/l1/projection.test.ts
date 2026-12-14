import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CompactionId } from '@deepseek-ai/dsh-compaction'
import { compactCheckpointSource } from '@deepseek-ai/dsh-compaction/checkpoint'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm/message'
import { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { MemorySessionData } from '../../../common/harness/session-data.js'
import type { SessionEvent, SessionHeader, SessionSeq as SessionSeqType } from '@deepseek-ai/dsh-session'
import {
  COMPACTION_COUNT_PROJECTION_KEY,
  compactionCountProjectionDefinition,
} from '@mbda9091/compaction-count'
import type { CompactionCountState } from '@mbda9091/compaction-count'

const HEADER: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: SessionId('session-compaction-count-test'),
  createdAt: 0,
  isSeeded: false,
}

function initialState(): CompactionCountState {
  return compactionCountProjectionDefinition.init(HEADER, SessionLogOffset(0))
}

function fold(events: readonly SessionEvent[], initial: CompactionCountState = initialState()): CompactionCountState {
  return events.reduce((state, event) => compactionCountProjectionDefinition.apply(state, event), initial)
}

function view(state: CompactionCountState): number {
  return compactionCountProjectionDefinition.wire.view(state)
}

interface TransactionSeqs {
  readonly start: SessionSeqType
  summary?: SessionSeqType
}

/**
 * Build a realistic, monotonically sequenced event log. Events use the exact
 * DSH `SessionEvent` union and message constructors; only the surface span is
 * fixed to an ordinary pair of earlier seqs because the fold does not need a
 * live Session to test stage correlation.
 */
class LogBuilder {
  readonly events: SessionEvent[] = []
  private seq = 0
  private time = 0
  private readonly transactions = new Map<string, TransactionSeqs>()

  private next(): SessionSeqType {
    const value = SessionSeq(this.seq++)
    this.time += 1
    return value
  }

  start(id: string): SessionEvent<'compaction/start'> {
    const seq = this.next()
    this.transactions.set(id, { start: seq })
    const event: SessionEvent<'compaction/start'> = {
      type: 'compaction/start',
      seq,
      time: this.time,
      data: { compactionId: CompactionId(id), turn: null },
    }
    this.events.push(event)
    return event
  }

  summary(id: string, shadowedSeqs: readonly SessionSeqType[] = [SessionSeq(0), SessionSeq(1)]): SessionEvent<'compaction/summary'> {
    const transaction = this.transactions.get(id)
    const seq = this.next()
    if (transaction !== undefined) transaction.summary = seq
    const event: SessionEvent<'compaction/summary'> = {
      type: 'compaction/summary',
      seq,
      time: this.time,
      data: {
        compactionId: CompactionId(id),
        summary: [{ type: 'text', text: `Summary for ${id}` }],
        shadowedRange: { start: SessionSeq(0), end: SessionSeq(1) },
        shadowedSeqs: [...shadowedSeqs],
        shadowedTokenCount: 12,
        provider: 'test-provider',
        model: 'test-model',
      },
    }
    this.events.push(event)
    return event
  }

  checkpoint(id: string): SessionEvent<'user/message'> {
    const transaction = this.transactions.get(id)
    const seq = this.next()
    const sources = transaction?.summary === undefined
      ? [SessionSeq(0), SessionSeq(1)]
      : [transaction.start, transaction.summary, SessionSeq(0), SessionSeq(1)]
    const event: SessionEvent<'user/message'> = {
      type: 'user/message',
      seq,
      time: this.time,
      data: createUserMessage({
        content: [{ type: 'text', text: `Checkpoint for ${id}` }],
        source: compactCheckpointSource(CompactionId(id)),
      }),
      surfaceOp: { op: 'replace', startSeq: SessionSeq(0), endSeq: SessionSeq(1) },
      sourceEventSeqs: sources,
    }
    this.events.push(event)
    return event
  }

  end(id: string, error?: string): SessionEvent<'compaction/end'> {
    const seq = this.next()
    const event: SessionEvent<'compaction/end'> = {
      type: 'compaction/end',
      seq,
      time: this.time,
      data: {
        compactionId: CompactionId(id),
        turn: null,
        ...(error === undefined ? {} : { error }),
      },
    }
    this.events.push(event)
    return event
  }

  seed(): SessionEvent<'session/end-seed'> {
    const seq = this.next()
    const event: SessionEvent<'session/end-seed'> = {
      type: 'session/end-seed',
      seq,
      time: this.time,
      data: {},
    }
    this.events.push(event)
    return event
  }

  userMessage(): SessionEvent<'user/message'> {
    const seq = this.next()
    const event: SessionEvent<'user/message'> = {
      type: 'user/message',
      seq,
      time: this.time,
      data: createUserMessage({
        content: [{ type: 'text', text: 'unrelated prompt' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    }
    this.events.push(event)
    return event
  }

  toolPrune(): { prune: SessionEvent<'compaction/prune'>; replacement: SessionEvent<'tool/result'> } {
    const shadowed = SessionSeq(0)
    const pruneSeq = this.next()
    const prune: SessionEvent<'compaction/prune'> = {
      type: 'compaction/prune',
      seq: pruneSeq,
      time: this.time,
      data: {
        shadowedRange: { start: shadowed, end: shadowed },
        shadowedSeqs: [shadowed],
        shadowedTokenCount: 8,
      },
    }
    this.events.push(prune)

    const replacementSeq = this.next()
    const replacement: SessionEvent<'tool/result'> = {
      type: 'tool/result',
      seq: replacementSeq,
      time: this.time,
      data: {
        turn: 0,
        step: 0,
        message: createToolResultMessage({
          callId: ToolCallId('call-1'),
          content: [{ type: 'text', text: 'trimmed tool output' }],
          isError: false,
        }),
      },
      surfaceOp: { op: 'replace', startSeq: shadowed, endSeq: shadowed },
      sourceEventSeqs: [shadowed],
    }
    this.events.push(replacement)
    return { prune, replacement }
  }
}

function completed(builder: LogBuilder, id: string): void {
  builder.start(id)
  builder.summary(id)
  builder.checkpoint(id)
  builder.end(id)
}

describe('L1 compaction-count session projection', () => {
  it('counts only a complete successful transaction and publishes only the number', () => {
    const log = new LogBuilder()
    log.start('one')
    log.summary('one')
    log.checkpoint('one')
    assert.equal(view(fold(log.events)), 0, 'a transaction that has not ended is not counted')

    log.end('one')
    assert.equal(view(fold(log.events)), 1)

    log.start('two')
    log.summary('two')
    log.checkpoint('two')
    log.end('two')
    const state = fold(log.events)
    assert.equal(view(state), 2)
    assert.equal(state.count, 2)
    assert.equal(state.pending, null)
    assert.equal(COMPACTION_COUNT_PROJECTION_KEY, 'mbda9091.conversationCompactionCount')
    assert.equal(compactionCountProjectionDefinition.stateVersion, 1)
    assert.equal(compactionCountProjectionDefinition.wire.summary, false)
  })

  it('keeps earlier counts when a later compaction replaces the previous summary', () => {
    const log = new LogBuilder()
    completed(log, 'first')
    const firstCheckpoint = log.events.at(-2)
    assert.ok(firstCheckpoint !== undefined)
    assert.equal(firstCheckpoint.type, 'user/message')

    log.start('second')
    log.summary('second', [firstCheckpoint.seq])
    log.checkpoint('second')
    log.end('second')

    const state = fold(log.events)
    assert.equal(state.count, 2)
    assert.equal(state.pending, null)
    assert.equal(view(state), 2)
  })

  it('ignores duplicate ends, partial stages, and mismatched transaction ids', () => {
    const log = new LogBuilder()
    completed(log, 'one')
    log.end('one') // duplicate end after the transaction completed
    assert.equal(fold(log.events).count, 1)

    // Events for another id must not advance or clear the real transaction.
    log.start('two')
    log.summary('other')
    log.checkpoint('other')
    log.end('other')
    let state = fold(log.events)
    assert.equal(state.count, 1)
    assert.equal(state.pending?.compactionId, CompactionId('two'))
    assert.equal(state.pending?.stage, 'started')

    // The real transaction can still complete normally.
    log.summary('two')
    log.checkpoint('two')
    log.end('two')
    state = fold(log.events)
    assert.equal(state.count, 2)
    assert.equal(state.pending, null)

    // start + end without summary and replacement is an incomplete transaction.
    log.start('three')
    log.end('three')
    state = fold(log.events)
    assert.equal(state.count, 2)
    assert.equal(state.pending, null)
  })

  it('does not count failed or incomplete transactions and clears them at the seed boundary', () => {
    const failed = new LogBuilder()
    failed.start('failed')
    failed.summary('failed')
    failed.checkpoint('failed')
    failed.end('failed', 'summary failed')
    let state = fold(failed.events)
    assert.equal(state.count, 0)
    assert.equal(state.pending, null)

    const open = new LogBuilder()
    open.start('open')
    open.summary('open')
    open.checkpoint('open')
    state = fold(open.events)
    assert.equal(state.count, 0)
    assert.equal(state.pending?.stage, 'applied')
    open.seed()
    state = fold(open.events)
    assert.equal(state.count, 0)
    assert.equal(state.pending, null)
    // A close event after the Seed boundary cannot revive the dropped transaction.
    open.end('open')
    assert.equal(fold(open.events).count, 0)
  })

  it('ignores tool-output pruning because it is not a compaction transaction', () => {
    const log = new LogBuilder()
    log.toolPrune()
    const pruned = fold(log.events)
    assert.equal(pruned.count, 0)
    assert.equal(pruned.pending, null)

    completed(log, 'one')
    assert.equal(fold(log.events).count, 1)
  })

  it('preserves completed counts across a seed boundary and counts only live transactions after it', () => {
    const log = new LogBuilder()
    completed(log, 'inherited')
    log.start('cut')
    log.summary('cut')
    log.checkpoint('cut')
    log.seed()
    log.end('cut')
    let state = fold(log.events)
    assert.equal(state.count, 1)
    assert.equal(state.pending, null)

    completed(log, 'live')
    state = fold(log.events)
    assert.equal(state.count, 2)
  })

  it('returns the same state for unrelated events', () => {
    const log = new LogBuilder()
    log.userMessage()
    const empty = initialState()
    assert.ok(Object.is(compactionCountProjectionDefinition.apply(empty, log.events[0]!), empty))

    completed(log, 'one')
    const state = fold(log.events)
    log.userMessage()
    assert.ok(Object.is(compactionCountProjectionDefinition.apply(state, log.events.at(-1)!), state))
  })

  it('full replay and restored-checkpoint continuation produce the same result', () => {
    const log = new LogBuilder()
    completed(log, 'one')
    completed(log, 'two')
    log.start('open')
    log.summary('open')
    log.checkpoint('open')
    const full = fold(log.events)
    assert.equal(full.count, 2)
    assert.equal(full.pending?.stage, 'applied')

    for (let cut = 0; cut <= log.events.length; cut += 1) {
      const prefix = fold(log.events.slice(0, cut))
      const restored = compactionCountProjectionDefinition.stateSchema.parse(
        JSON.parse(JSON.stringify(prefix)) as unknown,
      )
      const continued = fold(log.events.slice(cut), restored)
      assert.deepEqual(continued, full, `continuation after cut ${cut} differs from full replay`)
      assert.equal(view(continued), view(full))
    }
  })

  it('reads the final batch count and distinguishes a stopped prefix at the same log cut', async () => {
    const log = new LogBuilder()
    completed(log, 'one')
    completed(log, 'two')
    const key = COMPACTION_COUNT_PROJECTION_KEY
    for (const stop of [false, true]) {
      const ctx = new Context()
      const service = new MemorySessionData(ctx)
      const registry = new SessionProjectionRegistry(ctx)
      const data = new ArraySessionData(checkSessionLog(HEADER.id, HEADER, log.events, SessionLogOffset(0), 'snapshot'), service)
      const definition = compactionCountProjectionDefinition
      const failure = new Error('synthetic transition failure')
      const handle = await registry.register({ ...definition, apply(state, event) {
        if (stop && event.seq === 4) throw failure
        return definition.apply(state, event)
      } })
      try {
        const snapshot = registry.getProjections(data.readonlyView(), [key])
        assert.equal(snapshot.asOfSeq, 7)
        assert.equal(snapshot.values[key], stop ? 1 : 2)
        assert.equal(snapshot.meta[key]?.seq, stop ? 3 : 7)
        assert.equal(snapshot.meta[key]?.error, stop)
        assert.equal(snapshot.error, stop ? failure : undefined)
      } finally {
        await handle.dispose()
        await data.close()
      }
    }
  })

  it('validates persisted state and the client view at their boundaries', () => {
    const definition = compactionCountProjectionDefinition
    assert.equal(definition.stateSchema.safeParse({ count: -1, pending: null }).success, false)
    assert.equal(definition.stateSchema.safeParse({ count: 0, pending: { compactionId: '', stage: 'started' } }).success, false)
    assert.equal(definition.stateSchema.safeParse({ count: 0, pending: { compactionId: 'id', stage: 'unknown' } }).success, false)
    assert.equal(definition.wire.viewSchema.safeParse(-1).success, false)
    assert.equal(definition.wire.viewSchema.safeParse(1.5).success, false)
    const restored = definition.stateSchema.parse({ count: 3, pending: { compactionId: 'id', stage: 'summarized' } })
    assert.equal(restored.count, 3)
    assert.equal(restored.pending?.stage, 'summarized')
  })
})
