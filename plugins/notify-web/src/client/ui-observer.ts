/**
 * Main-view completion observation for `notify-web` v4.
 *
 * The native conversation UI owns the Session selection; this plugin adds one
 * local readability condition on top of the public `mainView` retention. The
 * module only borrows that already-retained binding and reads its public event
 * window; it never retains or opens a Session, never reads the private Session
 * face, and never inspects the DOM, scroll position, or status dots. Focus and
 * visibility are supplied by the Client-owned local port, not guessed here.
 *
 * Entering the main view reads the completion-class `turn/end` entries already
 * in the window and then follows the window's incremental changes. A completion
 * host candidate observed while the Session is the main view is confirmed at
 * its own source seq. Ordinary user/message tails and transient entries are
 * never treated as a completed turn, and seq 0 is a valid source seq.
 *
 * @module @mbda9091/notify-web/client/ui-observer
 */
import type {
  ISessions,
  SessionBinding,
  SessionEventLikeEntry,
  SessionEventSource,
  SessionEventWindow,
  SessionListState,
} from '@deepseek-ai/dsh-api-session-controller/client'

/**
 * The native UI declares this consumer label through the package's canonical
 * `/client` entry. This plugin only reads the count, so it needs the same
 * declaration-extensible key without importing the UI package at runtime.
 */
declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** The application's main conversation view. */
    mainView: unknown
  }
}

/** The public Sessions slice this observer borrows. */
export interface MainViewSessions {
  readonly list: ISessions['list']
  binding(id: Parameters<ISessions['binding']>[0]): SessionBinding | undefined
}

/** Local page facts supplied by the Client; unavailable means not readable. */
export interface PageReadabilityPorts {
  isPageReadable(): boolean
  subscribePageReadability(listener: () => void): () => void
}

/** Catalog-only face used by notification navigation readiness. */
export interface SessionCatalog {
  readonly list: ISessions['list']
}

/** Outcome of waiting for one Session to enter the public catalog. */
export type SessionKnownResult = 'known' | 'missing'

/**
 * Invoke once when the public Session catalog is ready and either contains the
 * target or has completed without it. This is a one-shot public state
 * subscription, not polling or a timer.
 *
 * @param catalog - borrowed public Sessions list.
 * @param sessionId - target Session id.
 * @param callback - known/missing outcome; called at most once.
 * @returns a disposer that prevents a pending callback.
 */
export function watchSessionKnown(
  catalog: SessionCatalog,
  sessionId: string,
  callback: (result: SessionKnownResult) => void,
): () => void {
  let active = true
  let unsubscribe: (() => void) | undefined
  const finish = (result: SessionKnownResult): void => {
    if (!active) return
    active = false
    unsubscribe?.()
    callback(result)
  }
  const inspect = (): void => {
    if (!active) return
    const state: SessionListState = catalog.list.getSnapshot()
    if (state.phase !== 'ready') return
    finish(state.byId[sessionId as keyof typeof state.byId] === undefined ? 'missing' : 'known')
  }
  unsubscribe = catalog.list.subscribe(inspect)
  if (active) inspect()
  else unsubscribe?.()
  return () => {
    if (!active) return
    active = false
    unsubscribe?.()
  }
}

/** Everything the observer needs from the notification layer. */
export interface MainViewPorts {
  readonly sessions: MainViewSessions
  /** Page visibility/focus facts and their local change notifications. */
  readonly pageReadability: PageReadabilityPorts
  /** Largest Host completion candidate source seq this page already knows. */
  candidateSourceSeq(sessionId: string): number | undefined
  /** Merge one completion max into the shared record and broadcast it. */
  confirm(sessionId: string, sourceSeq: number): Promise<number>
  /** Close completion notifications of one Session at or below the merged max. */
  closeUpTo(sessionId: string, sourceSeq: number): void
  /**
   * Largest completion seq in already-present persistent notifications.
   * The result is applied only while the Session is still the main view and this page is readable.
   */
  nativeSourceSeq?(sessionId: string): Promise<number | undefined> | undefined
}

/** The observation face consumed by the Client delivery path. */
export interface MainViewObserver {
  /** Whether one Session currently has positive native main-view retention. */
  isMain(sessionId: string): boolean
  /**
   * Confirm one candidate when its Session is the main view.
   *
   * @param sessionId - Session that completed.
   * @param sourceSeq - the Host completion's persisted source seq.
   * @returns whether this Session was an eligible readable main view at the call.
   */
  observeCandidate(sessionId: string, sourceSeq: number): boolean
  /** Stop following the main view and its event windows. */
  dispose(): void
}

/** One active Session binding followed while its main view is retained. */
interface ActiveSource {
  readonly source: SessionEventSource
  readonly unsubscribe: () => void
}

/**
 * Completion-class turn-end source seq carried by one durable event entry.
 *
 * @param entry - event window entry, possibly a client-only transient row.
 * @returns the source seq for a completed/max-tokens/error turn, else undefined.
 */
function completionSourceSeq(entry: SessionEventLikeEntry): number | undefined {
  if (entry.type !== 'event') return undefined
  const event = entry.event
  if (event.type !== 'turn/end') return undefined
  const kind = event.data.reason.kind
  if (kind !== 'completed' && kind !== 'max-tokens' && kind !== 'error') return undefined
  const sourceSeq = Number(event.seq)
  return Number.isSafeInteger(sourceSeq) && sourceSeq >= 0 ? sourceSeq : undefined
}

/**
 * Largest completion-class source seq in one set of window entries.
 *
 * @param entries - durable and transient window entries.
 * @returns the maximum source seq, or undefined when none completed.
 */
function completionMax(entries: readonly SessionEventLikeEntry[]): number | undefined {
  let max: number | undefined
  for (const entry of entries) {
    const sourceSeq = completionSourceSeq(entry)
    if (sourceSeq === undefined) continue
    if (max === undefined || sourceSeq > max) max = sourceSeq
  }
  return max
}

/**
 * Start observing the native main view.
 *
 * @param ports - borrowed Sessions read face and completion confirmation ports.
 * @returns the observation face; call {@link MainViewObserver.dispose} on teardown.
 */
export function observeMainViews(ports: MainViewPorts): MainViewObserver {
  const active = new Map<string, ActiveSource>()
  /** Largest source seq this page already handed to the shared confirmation. */
  const confirmed = new Map<string, number>()
  let disposed = false

  const isMain = (sessionId: string): boolean => {
    const state: SessionListState = ports.sessions.list.getSnapshot()
    for (const [id, row] of Object.entries(state.byId)) {
      if (id !== sessionId) continue
      return (row.retainedBy.mainView ?? 0) > 0
    }
    return false
  }

  const isReadable = (sessionId: string): boolean => isMain(sessionId) && ports.pageReadability.isPageReadable()

  const apply = (sessionId: string, sourceSeq: number): void => {
    if (disposed || !isReadable(sessionId)) return
    const known = confirmed.get(sessionId)
    if (known !== undefined && sourceSeq <= known) return
    confirmed.set(sessionId, sourceSeq)
    void ports.confirm(sessionId, sourceSeq).then(merged => {
      if (disposed) return
      const current = confirmed.get(sessionId)
      if (current === undefined || merged > current) confirmed.set(sessionId, merged)
      ports.closeUpTo(sessionId, merged)
    }, error => {
      console.warn('[notify-web] main-view completion confirmation failed:', error)
    })
  }

  /**
   * Read one window revision. Entry also considers a known Host candidate and,
   * once, the already-present persistent notification inventory.
   */
  const read = (sessionId: string, source: SessionEventSource, entry: boolean): void => {
    if (!isReadable(sessionId)) return
    const window: SessionEventWindow = source.getSnapshot()
    const observed = completionMax(window.entries)
    if (observed !== undefined) apply(sessionId, observed)
    let candidate: number | undefined
    if (entry) candidate = ports.candidateSourceSeq(sessionId)
    if (candidate !== undefined) apply(sessionId, candidate)
    if (!entry || ports.nativeSourceSeq === undefined) return
    // A late inventory result must not confirm a completion the user never
    // observed after leaving this main view.
    void Promise.resolve(ports.nativeSourceSeq(sessionId)).then(native => {
      if (disposed || native === undefined || !isReadable(sessionId)) return
      apply(sessionId, native)
    }).catch(error => {
      console.warn('[notify-web] main-view notification inventory failed:', error)
    })
  }

  const onChange = (sessionId: string, source: SessionEventSource): void => {
    if (disposed || !isReadable(sessionId)) return
    const window: SessionEventWindow = source.getSnapshot()
    const change = window.change
    // A replace is the initial history publication, append a live tail, and
    // prepend newly retained older history that was not observed before.
    // Settle-assistant remains transient and never counts as a read.
    if (change.kind !== 'replace' && change.kind !== 'append' && change.kind !== 'prepend') return
    const observed = completionMax(change.entries)
    if (observed !== undefined) apply(sessionId, observed)
  }

  const sync = (): void => {
    if (disposed) return
    const state: SessionListState = ports.sessions.list.getSnapshot()
    const viewed = new Set<string>()
    for (const [id, row] of Object.entries(state.byId)) {
      if ((row.retainedBy.mainView ?? 0) > 0) viewed.add(id)
    }
    for (const [sessionId, current] of [...active]) {
      if (viewed.has(sessionId)) continue
      current.unsubscribe()
      active.delete(sessionId)
    }
    for (const sessionId of viewed) {
      if (active.has(sessionId)) continue
      const binding = ports.sessions.binding(sessionId as Parameters<MainViewSessions['binding']>[0])
      if (binding === undefined) {
        // The binding is materialized with the retaining reference; an absent
        // one means the generation ended between the list and this read.
        continue
      }
      const source = binding.eventSource
      read(sessionId, source, true)
      const unsubscribe = source.subscribe(() => { onChange(sessionId, source) })
      active.set(sessionId, { source, unsubscribe })
    }
  }

  /** Re-read every currently viewed window/candidate/inventory on a readable event. */
  const rescan = (): void => {
    if (disposed || !ports.pageReadability.isPageReadable()) return
    sync()
    for (const [sessionId, current] of active) read(sessionId, current.source, true)
  }

  const unsubscribeReadability = ports.pageReadability.subscribePageReadability(() => {
    if (!disposed && ports.pageReadability.isPageReadable()) rescan()
  })
  const unsubscribeList = ports.sessions.list.subscribe(sync)
  sync()

  return {
    isMain,
    observeCandidate(sessionId, sourceSeq) {
      if (disposed || !isReadable(sessionId)) return false
      apply(sessionId, sourceSeq)
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribeReadability()
      unsubscribeList()
      for (const current of active.values()) current.unsubscribe()
      active.clear()
      confirmed.clear()
    },
  }
}
