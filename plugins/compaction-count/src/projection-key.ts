/**
 * Shared identity of the compaction-count session projection.
 *
 * The key and its `SessionProjectionMap` entry live in a dependency-free
 * module so the Host projection definition and the Client status-bar entry
 * name exactly the same value. Only the Host owns the fold; the Client reads
 * the finished number through the standard `useProjection` seat.
 *
 * @module @mbda9091/compaction-count/projection-key
 */
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'

/** Projection key carrying the completed-compaction count for one Session. */
export const COMPACTION_COUNT_PROJECTION_KEY = 'mbda9091.conversationCompactionCount' as const

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /**
     * Number of compaction transactions this Session's complete log shows
     * ending successfully after a summary replaced history. Excluded from
     * Session summary payloads: only the open conversation renders it.
     */
    'mbda9091.conversationCompactionCount': SessionProjectionSummaryExcluded<number>
  }
}
