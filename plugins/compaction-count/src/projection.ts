/**
 * Pure fold for the completed-compaction count.
 *
 * A native compaction transaction becomes countable only after the committed
 * log shows all four stages in order: `compaction/start`, a matching
 * `compaction/summary`, the checkpoint `user/message` carrying the
 * `replace` surface operation, and an error-free `compaction/end`. The fold
 * keeps only the in-flight transaction identity and stage; the published
 * number changes when a transaction ends successfully, so status-bar updates
 * stay limited to real completions.
 *
 * @module @mbda9091/compaction-count/projection
 */
import { z } from 'zod'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'
import type { SessionEvent, SessionHeader, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { COMPACTION_COUNT_PROJECTION_KEY } from './projection-key.js'

/** Stages a transaction must pass through before its end may count. */
export type CompactionStage = 'started' | 'summarized' | 'applied'

/** The one in-flight native compaction transaction, when one is present. */
export interface PendingCompaction {
  /** Existing DSH identity shared by every event of this transaction. */
  readonly compactionId: CompactionId
  /** Last ordered stage observed for this transaction. */
  readonly stage: CompactionStage
}

/**
 * Projection state: the completed count plus at most one in-flight
 * transaction. Plain JSON, as required by the persisted projection cache.
 */
export interface CompactionCountState {
  /** Non-negative safe integer; completed transactions only. */
  readonly count: number
  /** Current transaction, or `null` between or after transactions. */
  readonly pending: PendingCompaction | null
}

/** Largest count representable as a non-negative safe integer. */
const MAX_COUNT = Number.MAX_SAFE_INTEGER

const compactionIdSchema = z.string().min(1).transform((value): CompactionId => value as CompactionId)

const pendingCompactionSchema = z.object({
  compactionId: compactionIdSchema,
  stage: z.enum(['started', 'summarized', 'applied']),
}).strict()

/** Validates persisted fold state before it seeds a checkpoint. */
const compactionCountStateSchema = z.object({
  count: z.number().int().nonnegative().max(MAX_COUNT),
  pending: pendingCompactionSchema.nullable(),
}).strict()

/** Validates the client-visible number before it leaves the Host. */
const compactionCountViewSchema = z.number().int().nonnegative().max(MAX_COUNT)

/** The empty projection state for a new or replaying Session. */
const EMPTY_STATE: CompactionCountState = { count: 0, pending: null }

/**
 * Increment without leaving the safe-integer domain. A theoretical saturated
 * count stays published while the completed transaction still clears.
 */
function incremented(count: number): number {
  return count >= MAX_COUNT ? count : count + 1
}

/**
 * Advance one committed event. Every event outside the count transaction
 * returns the same state reference, so the projection drive publishes nothing.
 */
function applyEvent(state: CompactionCountState, event: SessionEvent): CompactionCountState {
  switch (event.type) {
    case 'compaction/start': {
      const pending = state.pending
      // A duplicate start keeps the stage already reached. A different id
      // while something is pending means the earlier transaction never
      // completed; track the new one rather than suppressing a later success.
      if (pending !== null && pending.compactionId === event.data.compactionId) return state
      return { count: state.count, pending: { compactionId: event.data.compactionId, stage: 'started' } }
    }
    case 'compaction/summary': {
      const pending = state.pending
      if (pending === null
        || pending.compactionId !== event.data.compactionId
        || pending.stage !== 'started') return state
      return { count: state.count, pending: { ...pending, stage: 'summarized' } }
    }
    case 'user/message': {
      const pending = state.pending
      if (pending === null || pending.stage !== 'summarized') return state
      if (event.data.source.kind !== 'compact-checkpoint') return state
      if (event.data.source.compactionId !== pending.compactionId) return state
      // Only the checkpoint's actual history replacement counts as the third
      // stage. A checkpoint-shaped message carrying another surface operation
      // is not a completed replacement.
      const surfaceOp = event.surfaceOp
      if (surfaceOp === 'append' || surfaceOp.op !== 'replace') return state
      return { count: state.count, pending: { ...pending, stage: 'applied' } }
    }
    case 'compaction/end': {
      const pending = state.pending
      if (pending === null || pending.compactionId !== event.data.compactionId) return state
      const counted = event.data.error === undefined && pending.stage === 'applied'
      return {
        count: counted ? incremented(state.count) : state.count,
        pending: null,
      }
    }
    case 'session/end-seed':
      // A Seed boundary may cut through an inherited transaction. Completed
      // counts before the boundary stay; the unfinished one cannot complete
      // after the boundary and must not leak into live work.
      return state.pending === null ? state : { count: state.count, pending: null }
    default:
      return state
  }
}

/** The `compactionCount` unit registered on `ctx.sessionProjections`. */
export const compactionCountProjectionDefinition = {
  key: COMPACTION_COUNT_PROJECTION_KEY,
  stateVersion: 1,
  stateSchema: compactionCountStateSchema,
  init: (_header: SessionHeader, _inheritedEventCount: SessionLogOffset) => EMPTY_STATE,
  apply: applyEvent,
  wire: {
    viewSchema: compactionCountViewSchema,
    view: state => state.count,
    // The Session list never renders this number; do not grow its payload.
    summary: false,
  },
} satisfies ProjectionDefinition<typeof COMPACTION_COUNT_PROJECTION_KEY, CompactionCountState>
