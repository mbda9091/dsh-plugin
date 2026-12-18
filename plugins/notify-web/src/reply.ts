import type {} from '@deepseek-ai/dsh-goal'
import type {} from '@deepseek-ai/dsh-subagent'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

const projectionName = 'mbda9091.notifyWebReply'
const stateSchema = z.object({
  inherited: z.number(),
  turn: z.enum(['other', 'user', 'goal']),
  replyEnd: z.number().nullable(),
})

/** Attribute a completed reply to a human input, never to a fork's seed or
 * a goal operation. A child result can continue the preceding human request. */
export const replyProjection: ProjectionDefinition<typeof projectionName, z.infer<typeof stateSchema>> = {
  key: projectionName,
  stateVersion: 1,
  stateSchema,
  init: (_, inherited) => ({ inherited, turn: 'other', replyEnd: null }),
  apply(state, event) {
    if (event.seq < state.inherited) return state
    switch (event.type) {
      case 'turn/start': return { ...state, turn: 'other' }
      case 'goal/change': return { ...state, turn: 'goal', replyEnd: null }
      case 'user/message': {
        if (state.turn === 'goal') return state
        const kind = event.data.source.kind
        if (kind === 'goal') return { ...state, turn: 'goal', replyEnd: null }
        if (kind === 'user' || (kind === 'subagent-settled' && state.replyEnd !== null)) {
          return { ...state, turn: 'user' }
        }
        return state
      }
      case 'turn/end': return { ...state, turn: 'other',
        replyEnd: state.turn === 'user' && event.data.reason.kind === 'completed' ? event.seq : null }
      default: return state
    }
  },
}
