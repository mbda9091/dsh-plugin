/**
 * One serialized adapter for the origin's service-worker notifications.
 *
 * Every operation runs after worker registration is ready, so a Remote
 * receipt or Host withdrawal arriving during registration cannot let a late
 * show outlive its decision. The show path evaluates the delivery guard after
 * its own `getNotifications` await and immediately before the native show
 * call, then re-checks confirmation/terminal state before returning so the
 * leader can drain the complete action, including that post-check.
 *
 * @param base - application base URL used to resolve the worker script.
 * @returns the notification operations, or undefined without a service worker.
 */
import { parseCompletionId } from '../protocol.js'

/** Data identity of one existing notification; unknown fields stay untouched. */
export interface PersistentNotification {
  readonly id: string
  /** Session recorded by this plugin when it showed the notification. */
  readonly sessionId?: string
}

/** Result of one requested display. */
export type ShowOutcome = 'shown' | 'existing' | 'skipped' | 'shown-closed' | 'existing-closed'

/** Inventory evidence from one authoritative recovery pass. */
export interface ReconcileResult {
  /** Every notification observed during the pass, with its recorded owner. */
  readonly items: readonly PersistentNotification[]
  /** Every application notification id present during the pass. */
  readonly present: readonly string[]
  /** Ids physically closed during the pass. */
  readonly closed: readonly string[]
  /** Ids whose close threw; their durable records must be retained. */
  readonly failed: readonly string[]
}

/** One recovery decision for an existing notification. */
export interface ReconcileDecision {
  readonly close: boolean
}

/**
 * Create the service-worker notification adapter.
 *
 * @param base - application base URL.
 * @returns the adapter, or undefined when the browser has no service worker.
 */
export function persistentNotifications(base: URL) {
  if (navigator.serviceWorker === undefined) return undefined
  const script = new URL('api/notify-web/worker.js', base)
  let registration: Promise<ServiceWorkerRegistration> | undefined
  const ready = (): Promise<ServiceWorkerRegistration> => {
    registration ??= navigator.serviceWorker.register(script.href, { updateViaCache: 'none' }).then(async value => {
      if (!value.active) {
        const worker = value.installing ?? value.waiting
        if (!worker) throw new Error('notify-web worker missing')
        await new Promise<void>((resolve, reject) => {
          const changed = (): void => {
            if (worker.state !== 'activated' && worker.state !== 'redundant') return
            worker.removeEventListener('statechange', changed)
            if (worker.state === 'activated') resolve()
            else reject(new Error('notify-web worker activation failed'))
          }
          worker.addEventListener('statechange', changed)
          changed()
        })
      }
      return value
    }).catch(error => { registration = undefined; throw error })
    return registration
  }
  // Serialize every show/close/inventory so a decision that arrives during a
  // pending API call is observed before the next native mutation.
  let queue: Promise<void> = Promise.resolve()
  const run = <T>(action: (value: ServiceWorkerRegistration) => Promise<T>): Promise<T> => {
    const result = queue.catch(() => {}).then(async () => action(await ready()))
    queue = result.then(() => {}, () => {})
    return result
  }

  const notificationId = (value: Notification): string | undefined => {
    const data: unknown = value.data
    if (typeof data !== 'object' || data === null) return undefined
    const id = (data as { id?: unknown }).id
    return typeof id === 'string' ? id : undefined
  }

  const notificationSession = (value: Notification): string | undefined => {
    const data: unknown = value.data
    if (typeof data !== 'object' || data === null) return undefined
    const sessionId = (data as { sessionId?: unknown }).sessionId
    return typeof sessionId === 'string' ? sessionId : undefined
  }

  return {
    script,

    /**
     * Show one notification unless a same-tag notification already exists.
     *
     * @param id - canonical notification id stored in notification data.
     * @param sessionId - owning root Session stored in notification data.
     * @param title - notification title.
     * @param body - notification body.
     * @param tag - stable same-origin tag for idempotent replacement.
     * @param guard - last-moment delivery policy, evaluated immediately before the native call.
     * @param closeIf - post-check; true closes what this call/its existing peer showed.
     * @returns what happened, for seen bookkeeping in the caller.
     */
    show(
      id: string,
      sessionId: string,
      title: string,
      body: string,
      tag: string,
      guard: () => boolean,
      closeIf: () => boolean,
    ): Promise<ShowOutcome> {
      return run(async value => {
        const existing = await value.getNotifications({ tag })
        if (existing.length > 0) {
          if (!closeIf()) return 'existing'
          for (const notification of existing) notification.close()
          return 'existing-closed'
        }
        // No await between this check and the native show call.
        if (!guard()) return 'skipped'
        await value.showNotification(title, { body, tag, requireInteraction: true, data: { id, sessionId } })
        if (!closeIf()) return 'shown'
        try {
          for (const notification of await value.getNotifications({ tag })) notification.close()
          return 'shown-closed'
        } catch (error) {
          // The notification exists; keeping it is safer than reporting failure
          // and retrying a duplicate.
          console.warn('[notify-web] cannot re-check the notification just shown:', error)
          return 'shown'
        }
      })
    },

    /** Close every notification carrying this full id; absent ids are a no-op. */
    close(id: string) {
      return run(async value => {
        for (const notification of await value.getNotifications()) {
          if (notificationId(notification) === id) notification.close()
        }
      })
    },

    /** Close every notification matching the exact predicate. */
    closeWhere(match: (notification: PersistentNotification) => boolean) {
      return run(async value => {
        for (const notification of await value.getNotifications()) {
          const id = notificationId(notification)
          if (id === undefined) continue
          const sessionId = notificationSession(notification)
          if (match(sessionId === undefined ? { id } : { id, sessionId })) notification.close()
        }
      })
    },

    /** Largest completion source seq among this Session's persistent notifications. */
    completionMax(sessionId: string): Promise<number | undefined> {
      return run(async value => {
        let max: number | undefined
        for (const notification of await value.getNotifications()) {
          const id = notificationId(notification)
          if (id === undefined || notificationSession(notification) !== sessionId) continue
          const parsed = parseCompletionId(id)
          if (parsed === undefined || parsed.sessionId !== sessionId) continue
          if (max === undefined || parsed.sourceSeq > max) max = parsed.sourceSeq
        }
        return max
      })
    },

    /**
     * One authoritative inventory pass, closing each notification the caller
     * marks invalid/consumed. Decisions run inside the serialized queue before
     * any later show action, so recovery cannot be overtaken by a new display.
     *
     * @param decide - current fact-based decision for one notification.
     * @returns present/closed/failed ids, including close failures that must retain records.
     */
    reconcile(decide: (notification: PersistentNotification) => ReconcileDecision): Promise<ReconcileResult> {
      return run(async value => {
        const items: PersistentNotification[] = []
        const present = new Set<string>()
        const closed: string[] = []
        const failed: string[] = []
        for (const notification of await value.getNotifications()) {
          const id = notificationId(notification)
          if (id === undefined) continue
          present.add(id)
          const sessionId = notificationSession(notification)
          const item = sessionId === undefined ? { id } : { id, sessionId }
          items.push(item)
          let decision: ReconcileDecision
          try {
            decision = decide(item)
          } catch (error) {
            console.warn('[notify-web] notification recovery decision failed:', error)
            continue
          }
          if (!decision.close) continue
          try {
            notification.close()
            closed.push(id)
          } catch (error) {
            failed.push(id)
            console.warn('[notify-web] cannot close a stale notification; keeping its record:', error)
          }
        }
        return { items, present: [...present], closed, failed }
      })
    },

    /** Resolve once every action started so far, including post-checks, settled. */
    drain(): Promise<void> {
      return queue.catch(() => {})
    },
  }
}
