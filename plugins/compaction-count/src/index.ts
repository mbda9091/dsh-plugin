/**
 * Host half of `@mbda9091/compaction-count`.
 *
 * The plugin owns one session-projection unit. The projection registry
 * replays the complete committed log for each Session (including fork-inherited
 * history), restores the host's persisted-cache checkpoint when valid, and
 * drives every later event into the same pure fold. The Client reads the
 * finished number through the standard session projection seat.
 *
 * @module @mbda9091/compaction-count
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session-projection'
import { compactionCountProjectionDefinition } from './projection.js'
import { assertTarget } from './targets.js'

export { COMPACTION_COUNT_PROJECTION_KEY } from './projection-key.js'
export { compactionCountProjectionDefinition } from './projection.js'
export type { CompactionCountState, CompactionStage, PendingCompaction } from './projection.js'
export { evaluateTarget } from './targets.js'

/** Loader row identity; independent from the package name. */
export const name = 'compaction-count'

/** Registration must finish before the Client can consume the projection. */
export const inject = ['sessionProjections']

/**
 * Register the count projection on this plugin's fiber.
 *
 * The target check runs before any registration side effect. Awaiting the
 * registration keeps the plugin activation pending until the key is ready;
 * Cordis disposes the registration with this plugin.
 *
 * @param ctx - Host context carrying the session-projection registry.
 */
export async function apply(ctx: Context): Promise<void> {
  assertTarget(ctx, name)
  await ctx.sessionProjections.register(compactionCountProjectionDefinition)
}
