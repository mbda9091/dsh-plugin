/**
 * Host source for blocking legacy `ask_user_question` requests.
 *
 * The default (legacy) Remote request carries no foreground `wait.callId`, so
 * the question projection has no call id to correlate with a persisted tool
 * call while the user is still being asked. This module attaches one shared
 * identity to the live request before the waterfall continues, keeps a pending
 * entry per full id, and emits a withdrawal only when that same waterfall
 * actually returns or throws. It does not answer, cancel, rewrite, or delay the
 * request; the original value and error pass through untouched.
 *
 * @module @mbda9091/notify-web/legacy-questions
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {
  AskUserQuestionAnswer,
  AskUserQuestionRequestEvent,
} from '@deepseek-ai/dsh-user-questions/types'
import type {} from '@deepseek-ai/dsh-user-questions'
import { rootAgents } from '@mbda9091/notify-host'
import { clip } from '@mbda9091/notify-core'
import {
  PROTOCOL_VERSION,
  legacyQuestionId,
  type LegacyQuestionShowUpdate,
  type LegacyQuestionWithdrawUpdate,
  type NotifyWebRequestMeta,
} from './protocol.js'

/** A live blocking request with the optional plugin namespace. */
type LegacyRequest = AskUserQuestionRequestEvent & {
  __notifyWeb?: NotifyWebRequestMeta
}

/** The legacy-question source consumed by the Web Host adapter. */
export interface LegacyQuestionSource {
  /** Subscribe to future legacy shows and true-terminal withdrawals. */
  subscribe(listener: (update: LegacyQuestionShowUpdate | LegacyQuestionWithdrawUpdate) => void): () => void
  /** Legacy requests whose Host waterfall has not settled yet, keyed by full id. */
  snapshot(): LegacyQuestionShowUpdate[]
  /** Remove the hook and pending entries. Safe to call twice. */
  dispose(): void
}

/**
 * Attach the enumerable shared namespace to one live request.
 *
 * A request owned by another producer is diagnosed and left untouched; this is
 * the only place that repairs the transport boundary, and the caller still
 * delegates the original `next()`.
 *
 * @param request - live request object passed to the waterfall.
 * @param metadata - shared identity for this invocation.
 * @returns whether the namespace was attached.
 */
function attachMetadata(request: LegacyRequest, metadata: NotifyWebRequestMeta): boolean {
  if (Object.hasOwn(request, '__notifyWeb')) {
    console.warn('[notify-web] legacy request already carries __notifyWeb; leaving it untouched')
    return false
  }
  try {
    if (!Object.isExtensible(request)) {
      console.warn('[notify-web] legacy request is not extensible; continuing without a notification')
      return false
    }
    request.__notifyWeb = metadata
    return true
  } catch (error) {
    console.warn('[notify-web] cannot attach the legacy request identity; continuing without a notification:', error)
    return false
  }
}

/**
 * Create the legacy-question source.
 *
 * @param ctx - Host context with `agents` available.
 * @param hostEpoch - activation epoch shared with the SSE source.
 * @returns the source; callers own its lifetime.
 */
export function createLegacyQuestionSource(ctx: Context, hostEpoch: string): LegacyQuestionSource {
  const listeners = new Set<(update: LegacyQuestionShowUpdate | LegacyQuestionWithdrawUpdate) => void>()
  /** Live blocking requests keyed by their complete canonical id. */
  const pending = new Map<string, LegacyQuestionShowUpdate>()
  let disposed = false

  const emit = (update: LegacyQuestionShowUpdate | LegacyQuestionWithdrawUpdate): void => {
    for (const listener of [...listeners]) {
      try {
        listener(update)
      } catch (error) {
        console.warn('[notify-web] legacy question listener failed:', error)
      }
    }
  }

  const onRequest = function (
    request: AskUserQuestionRequestEvent,
    next: () => Promise<AskUserQuestionAnswer>,
  ): Promise<AskUserQuestionAnswer> {
    if (disposed) return next()
    const agent = request.agent
    // No explicit owner means no guessed Session attribution.
    if (agent === undefined) return next()
    // The existing source only notifies a live root Agent; a delegated or
    // detached caller stays silent rather than producing a stray reminder.
    if (!rootAgents(ctx).includes(agent)) return next()
    // Approval cards own their notification through the approval channel.
    if (request.questions.some(question => question.intent?.kind === 'approval')) return next()
    // Identified (timed/PTC/foreground-wait) calls already have durable callId
    // candidates. Do not filter on the top-level tool schema or `timed` flag.
    if (request.wait?.callId !== undefined) return next()

    const requestId = randomUUID()
    const id = legacyQuestionId(agent.session.id, hostEpoch, requestId)
    const metadata: NotifyWebRequestMeta = {
      protocol: PROTOCOL_VERSION,
      hostEpoch,
      requestId,
    }
    if (!attachMetadata(request, metadata)) return next()

    const question = request.questions[0]?.question ?? ''
    const show: LegacyQuestionShowUpdate = {
      type: 'show',
      kind: 'question',
      id,
      sessionId: agent.session.id,
      at: Date.now(),
      question: clip(question, 180),
      hostEpoch,
      requestId,
    }
    pending.set(id, show)

    let result: Promise<AskUserQuestionAnswer>
    try {
      // Register and attach first, then continue the waterfall synchronously.
      // no-await: the notification must never delay permission, HTTP, or the answer.
      result = next()
    } catch (error) {
      pending.delete(id)
      throw error
    }

    // The candidate follows the delegated request; a page may receive the
    // request and this SSE candidate in either order and still join by full id.
    emit(show)

    const settle = (): void => {
      if (!pending.delete(id)) return
      emit({
        type: 'withdraw',
        kind: 'question',
        id,
        sessionId: agent.session.id,
        at: Date.now(),
        hostEpoch,
        requestId,
      })
    }
    return result.then(
      (answer) => {
        settle()
        return answer
      },
      (error: unknown) => {
        settle()
        throw error
      },
    )
  }

  const off = ctx.on('user-questions/request', onRequest, { global: true, prepend: true })

  return {
    subscribe(listener) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot() {
      return disposed ? [] : [...pending.values()]
    },
    dispose() {
      if (disposed) return
      disposed = true
      off()
      listeners.clear()
      pending.clear()
    },
  }
}
