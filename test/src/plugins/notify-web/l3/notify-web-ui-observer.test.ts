import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { bundleNotifyWebSource } from './notify-web-bundle.js'
import type { BundledNotifyWebModule } from './notify-web-bundle.js'

/**
 * L3: the real `client/ui-observer.ts` against the public Sessions contract.
 *
 * A tiny observable fixture supplies the same `list` snapshot and
 * `binding(id).eventSource` window the SDK exposes. The test proves that only
 * a positive native `mainView` retention reads completions, that seq 0 and
 * append/replace deltas are honored, and that ordinary tails, transients and
 * late inventory results after leaving never become a confirmation.
 */

interface Fn {
  readonly type: 'event'
  readonly event: { readonly type: string; readonly seq: number; readonly data: unknown }
}
interface Transient {
  readonly type: 'transient'
  readonly event: { readonly type: string; readonly seq: number; readonly data: unknown }
}
type Entry = Fn | Transient
interface WindowState {
  readonly entries: readonly Entry[]
  readonly hasMore: boolean
  readonly revision: number
  readonly change: { readonly kind: 'replace' | 'append' | 'prepend' | 'settle-assistant'; readonly entries: readonly Entry[] }
}
interface Row {
  readonly retainedBy: Readonly<Partial<Record<'mainView', number>>>
}
interface ListState {
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, Row>>
  readonly phase: 'ready'
  readonly projectionsBySession: Readonly<Record<string, never>>
}
interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

class Store<T> implements Observable<T> {
  private readonly listeners = new Set<() => void>()
  private value: T

  constructor(initial: T) {
    this.value = initial
  }

  getSnapshot(): T {
    return this.value
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  set(next: T): void {
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}

class Readability {
  private value = true
  private readonly listeners = new Set<() => void>()
  readonly isPageReadable = (): boolean => this.value
  get subscriptions(): number { return this.listeners.size }
  readonly subscribePageReadability = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  set(next: boolean): void {
    if (this.value === next) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}

interface ObserverModule {
  observeMainViews(ports: {
    sessions: {
      list: Observable<ListState>
      binding(id: string): { readonly eventSource: Observable<WindowState> } | undefined
    }
    pageReadability: Readability
    candidateSourceSeq(sessionId: string): number | undefined
    confirm(sessionId: string, sourceSeq: number): Promise<number>
    closeUpTo(sessionId: string, sourceSeq: number): void
    nativeSourceSeq?(sessionId: string): Promise<number | undefined> | undefined
  }): {
    isMain(sessionId: string): boolean
    observeCandidate(sessionId: string, sourceSeq: number): boolean
    dispose(): void
  }
}

interface Origin {
  readonly list: Store<ListState>
  readonly windows: Map<string, Store<WindowState>>
  readonly candidate: Map<string, number>
  readonly confirmed: Map<string, number>
  readonly confirmCalls: Array<{ sessionId: string; sourceSeq: number }>
  readonly closeCalls: Array<{ sessionId: string; sourceSeq: number }>
  readonly native: Map<string, Promise<number | undefined> | undefined>
}

function createOrigin(): Origin {
  return {
    list: new Store<ListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
    windows: new Map(),
    candidate: new Map(),
    confirmed: new Map(),
    confirmCalls: [],
    closeCalls: [],
    native: new Map(),
  }
}

function windowState(entries: readonly Entry[], kind: 'replace' | 'append' | 'prepend' = 'replace'): WindowState {
  return { entries, hasMore: false, revision: 1, change: { kind, entries } }
}

function bindingFor(origin: Origin, sessionId: string): { readonly eventSource: Store<WindowState> } {
  let window = origin.windows.get(sessionId)
  if (window === undefined) {
    window = new Store<WindowState>(windowState([]))
    origin.windows.set(sessionId, window)
  }
  return { eventSource: window }
}

function setMain(origin: Origin, sessionId: string, count: number): void {
  const current = origin.list.getSnapshot()
  const byId: Record<string, Row> = { ...current.byId }
  if (count > 0) byId[sessionId] = { retainedBy: { mainView: count } }
  else byId[sessionId] = { retainedBy: {} }
  origin.list.set({
    ids: count > 0 ? [...new Set([...current.ids, sessionId])] : current.ids,
    byId,
    phase: 'ready',
    projectionsBySession: {},
  })
}

function push(origin: Origin, sessionId: string, entry: Entry, kind: 'append' | 'replace' | 'prepend' = 'append'): void {
  const window = origin.windows.get(sessionId) ?? new Store<WindowState>(windowState([]))
  origin.windows.set(sessionId, window)
  const entries = kind === 'replace' ? [entry] : [...window.getSnapshot().entries, entry]
  window.set(windowState(entries, kind))
}

function turnEnd(seq: number, kind = 'completed'): Fn {
  return { type: 'event', event: { type: 'turn/end', seq, data: { turn: 1, reason: { kind } } } }
}
function message(seq: number): Fn {
  return { type: 'event', event: { type: 'user/message', seq, data: {} } }
}
function transient(seq: number): Transient {
  return { type: 'transient', event: { type: 'assistant/live-chunk', seq, data: {} } }
}

function observe(origin: Origin, readability = new Readability()): ReturnType<ObserverModule['observeMainViews']> {
  const module = bundled as unknown as ObserverModule
  return module.observeMainViews({
    sessions: {
      list: origin.list,
      binding: sessionId => bindingFor(origin, sessionId),
    },
    pageReadability: readability,
    candidateSourceSeq: sessionId => origin.candidate.get(sessionId),
    confirm(sessionId, sourceSeq) {
      origin.confirmCalls.push({ sessionId, sourceSeq })
      const current = origin.confirmed.get(sessionId)
      const merged = current === undefined ? sourceSeq : Math.max(current, sourceSeq)
      origin.confirmed.set(sessionId, merged)
      return Promise.resolve(merged)
    },
    closeUpTo(sessionId, sourceSeq) {
      origin.closeCalls.push({ sessionId, sourceSeq })
    },
    nativeSourceSeq: sessionId => origin.native.get(sessionId),
  })
}

let bundle: BundledNotifyWebModule
let bundled: unknown

before(async () => {
  bundle = bundleNotifyWebSource('client/ui-observer.ts', 'esm')
  bundled = await import(pathToFileURL(bundle.path).href)
})

after(() => { bundle?.dispose() })

describe('L3 notify-web ui observer: native main view', () => {
  it('does not read a retained event window without a positive main-view count', () => {
    const origin = createOrigin()
    setMain(origin, 's', 0)
    push(origin, 's', turnEnd(7), 'replace')
    const observer = observe(origin)
    try {
      assert.equal(observer.isMain('s'), false)
      assert.equal(origin.confirmCalls.length, 0)
    } finally {
      observer.dispose()
    }
  })

  it('reads an already-present completion on entry and preserves source seq 0', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    push(origin, 's', turnEnd(0), 'replace')
    const observer = observe(origin)
    try {
      assert.equal(observer.isMain('s'), true)
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls, [{ sessionId: 's', sourceSeq: 0 }])
      assert.deepEqual(origin.closeCalls, [{ sessionId: 's', sourceSeq: 0 }])
    } finally {
      observer.dispose()
    }
  })

  it('follows append deltas only for completion-class turn ends', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    const observer = observe(origin)
    try {
      push(origin, 's', message(1))
      push(origin, 's', transient(2))
      push(origin, 's', turnEnd(3, 'blocked'))
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0)
      push(origin, 's', turnEnd(4, 'max-tokens'))
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls, [{ sessionId: 's', sourceSeq: 4 }])
      push(origin, 's', turnEnd(6, 'error'))
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [4, 6])
    } finally {
      observer.dispose()
    }
  })

  it('reads a replace and a higher prepend but never regresses to an older seq', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    const observer = observe(origin)
    try {
      push(origin, 's', turnEnd(3), 'replace')
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [3])
      push(origin, 's', turnEnd(8), 'prepend')
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [3, 8])
      push(origin, 's', turnEnd(5), 'prepend')
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [3, 8])
    } finally {
      observer.dispose()
    }
  })

  it('confirms a completion first added by prepend before the main view is left', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    push(origin, 's', message(20), 'replace')
    const observer = observe(origin)
    try {
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0)
      const window = origin.windows.get('s')
      assert.ok(window !== undefined)
      window.set({
        entries: [turnEnd(10), message(20)],
        hasMore: false,
        revision: 2,
        change: { kind: 'prepend', entries: [turnEnd(10)] },
      })
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [10])
      setMain(origin, 's', 0)
      assert.equal(observer.observeCandidate('s', 10), false)
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [10])
    } finally {
      observer.dispose()
    }
  })

  it('applies the known candidate and then the present-notification max on entry', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    push(origin, 's', turnEnd(2), 'replace')
    origin.candidate.set('s', 5)
    origin.native.set('s', Promise.resolve(6))
    const observer = observe(origin)
    try {
      await Promise.resolve()
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [2, 5, 6])
      assert.deepEqual(origin.confirmed.get('s'), 6)
      assert.equal(origin.closeCalls.at(-1)?.sourceSeq, 6)
    } finally {
      observer.dispose()
    }
  })

  it('ignores a native inventory result that arrives after the main view left', async () => {
    const origin = createOrigin()
    let resolve!: (value: number | undefined) => void
    origin.native.set('s', new Promise(resolvePromise => { resolve = resolvePromise }))
    setMain(origin, 's', 1)
    const observer = observe(origin)
    try {
      setMain(origin, 's', 0)
      resolve(9)
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0)
    } finally {
      observer.dispose()
    }
  })

  it('applies a native inventory result while the main view is still retained', async () => {
    const origin = createOrigin()
    let resolve!: (value: number | undefined) => void
    origin.native.set('s', new Promise(resolvePromise => { resolve = resolvePromise }))
    setMain(origin, 's', 1)
    const observer = observe(origin)
    try {
      resolve(4)
      await Promise.resolve()
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls, [{ sessionId: 's', sourceSeq: 4 }])
    } finally {
      observer.dispose()
    }
  })

  it('keeps captured reads after leaving while stopping later appends', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    push(origin, 's', turnEnd(2), 'replace')
    const observer = observe(origin)
    try {
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [2])
      setMain(origin, 's', 0)
      push(origin, 's', turnEnd(5))
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [2])
      // Re-entering reads the newer retained window; the earlier confirmation
      // is not undone by having left.
      setMain(origin, 's', 1)
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [2, 5])
      assert.equal(origin.confirmed.get('s'), 5)
    } finally {
      observer.dispose()
    }
  })

  it('confirms a candidate at its own seq only while its Session is the main view', async () => {
    const origin = createOrigin()
    setMain(origin, 'a', 1)
    const observer = observe(origin)
    try {
      assert.equal(observer.observeCandidate('b', 8), false)
      assert.equal(origin.confirmCalls.length, 0)
      assert.equal(observer.observeCandidate('a', 3), true)
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls, [{ sessionId: 'a', sourceSeq: 3 }])
      assert.equal(observer.observeCandidate('a', 7), true)
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [3, 7])
      assert.deepEqual(origin.closeCalls.map(entry => entry.sourceSeq), [3, 7])
    } finally {
      observer.dispose()
    }
  })

  it('requires page readability for the initial window, append, and prepend and rescans after restore', async () => {
    const origin = createOrigin()
    const readability = new Readability()
    readability.set(false)
    setMain(origin, 's', 1)
    push(origin, 's', turnEnd(2), 'replace')
    origin.candidate.set('s', 5)
    origin.native.set('s', Promise.resolve(6))
    const observer = observe(origin, readability)
    try {
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0, 'unreadable pages must not confirm initial, candidate, or inventory data')
      push(origin, 's', turnEnd(3), 'append')
      push(origin, 's', turnEnd(7), 'prepend')
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0)
      readability.set(true)
      await Promise.resolve()
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [7])
      assert.deepEqual(origin.closeCalls.map(entry => entry.sourceSeq), [7])
    } finally {
      observer.dispose()
    }
  })

  it('rejects a candidate while unreadable and confirms candidate plus inventory after focus', async () => {
    const origin = createOrigin()
    const readability = new Readability()
    readability.set(false)
    setMain(origin, 's', 1)
    origin.candidate.set('s', 5)
    origin.native.set('s', Promise.resolve(6))
    const observer = observe(origin, readability)
    try {
      assert.equal(observer.observeCandidate('s', 5), false)
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0)
      readability.set(true)
      await Promise.resolve()
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [5, 6])
    } finally {
      observer.dispose()
    }
  })

  it('ignores a late native inventory result after blur and retries it on focus', async () => {
    const origin = createOrigin()
    const readability = new Readability()
    let resolve!: (value: number | undefined) => void
    origin.native.set('s', new Promise(resolvePromise => { resolve = resolvePromise }))
    setMain(origin, 's', 1)
    const observer = observe(origin, readability)
    try {
      readability.set(false)
      resolve(9)
      await Promise.resolve()
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0, 'a late inventory result must not confirm a blurred page')
      readability.set(true)
      await Promise.resolve()
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [9])
    } finally {
      observer.dispose()
    }
  })

  it('does not confirm a completion appended while blurred and reads it after focus', async () => {
    const origin = createOrigin()
    const readability = new Readability()
    setMain(origin, 's', 1)
    const observer = observe(origin, readability)
    try {
      readability.set(false)
      push(origin, 's', turnEnd(4), 'append')
      await Promise.resolve()
      assert.equal(origin.confirmCalls.length, 0)
      assert.equal(observer.observeCandidate('s', 8), false)
      assert.equal(origin.confirmCalls.length, 0)
      readability.set(true)
      await Promise.resolve()
      assert.deepEqual(origin.confirmCalls.map(entry => entry.sourceSeq), [4])
    } finally {
      observer.dispose()
    }
  })
  it('removes page-readability subscriptions on dispose', async () => {
    const origin = createOrigin()
    const readability = new Readability()
    setMain(origin, 's', 1)
    const observer = observe(origin, readability)
    assert.equal(readability.subscriptions, 1)
    observer.dispose()
    assert.equal(readability.subscriptions, 0)
    readability.set(true)
    push(origin, 's', turnEnd(5))
    await Promise.resolve()
    assert.equal(origin.confirmCalls.length, 0)
  })

  it('stops list and window subscriptions on dispose', async () => {
    const origin = createOrigin()
    setMain(origin, 's', 1)
    const observer = observe(origin)
    observer.dispose()
    push(origin, 's', turnEnd(5))
    setMain(origin, 's', 0)
    setMain(origin, 's', 1)
    await Promise.resolve()
    assert.equal(origin.confirmCalls.length, 0)
  })
})
