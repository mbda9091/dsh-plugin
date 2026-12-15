import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { safeConfigPath } from './fs-safety.js'
import { isRecord } from './json.js'
import { hasUnstoppedOwnedProcesses, sleep } from './exec.js'

const stateFile = 'cleanup-state.json'
let handledInterruptions = 0
export const handledTestInterruptionCount = () => handledInterruptions
export const noteTestInterruption = () => { handledInterruptions++ }

export interface CleanupState {
  version: 2; root: string; run: string; started: string; ended: string | null
  status: 'running' | 'failed' | 'interrupted'; keep: boolean; identity: string
}
export interface CleanupItem { path: string; action: 'remove' | 'retain' | 'skip'; reason: string; removed?: boolean }
export interface CleanupResult { status: 'preview' | 'passed' | 'failed' | 'skipped'; items: CleanupItem[]; error?: string }

function writeState(root: string, run: string, state: object): void {
  const path = join(run, stateFile), temporary = join(run, `.cleanup-${randomUUID()}.json`)
  safeConfigPath(root, path); safeConfigPath(root, temporary)
  try { writeFileSync(temporary, JSON.stringify(state, null, 2), { flag: 'wx' }); renameSync(temporary, path) }
  finally { rmSync(temporary, { force: true }) }
}

function workPath(root: string, run: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(run)) throw new Error('invalid work ID')
  const work = join(root, '.tmp/tests', run, 'work')
  safeConfigPath(root, work)
  return work
}

function identity(work: string): string {
  const stat = lstatSync(work, { bigint: true })
  if (!stat.isDirectory()) throw new Error('not a work directory')
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

export function startWork(root: string, run: string): string {
  root = realpathSync(root)
  const work = workPath(root, run), dir = dirname(work)
  mkdirSync(dirname(dir), { recursive: true }); mkdirSync(dir); mkdirSync(work)
  writeState(root, dir, { version: 2, root, run, started: new Date().toISOString(), ended: null,
    status: 'running', keep: false, identity: identity(work) })
  return work
}

export function readState(root: string, dir: string): CleanupState {
  const path = join(dir, stateFile), work = workPath(root, basename(dir))
  safeConfigPath(root, path)
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!isRecord(value) || dirname(work) !== dir || value.version !== 2 || value.root !== root || value.run !== basename(dir)
    || (value.ended === null ? value.status !== 'running' : value.status !== 'failed' && value.status !== 'interrupted')
    || typeof value.started !== 'string' || new Date(value.started).toISOString() !== value.started
    || (value.ended !== null && (typeof value.ended !== 'string' || new Date(value.ended).toISOString() !== value.ended || value.ended < value.started))
    || typeof value.keep !== 'boolean' || value.identity !== identity(work)) throw new Error('invalid cleanup record or replaced work directory')
  return value as unknown as CleanupState
}

export function finishWork(root: string, run: string, status: 'passed' | 'failed' | 'interrupted'): void {
  root = realpathSync(root)
  const work = workPath(root, run), dir = dirname(work), state = readState(root, dir)
  if (state.ended !== null || state.status !== 'running') throw new Error('work already finished')
  if (hasUnstoppedOwnedProcesses()) throw new Error('owned process exit unconfirmed; work retained')
  if (status === 'passed') {
    rmSync(work, { recursive: true }) // nested links are unlinked without traversing them
    unlinkSync(join(dir, stateFile))
  } else writeState(root, dir, { ...state, ended: new Date().toISOString(), status })
}

// Until the legacy command is removed, keep its exit diagnostic but never reclaim its data.
export function startEnvironmentCleanup(root: string, dir: string, keep: boolean): void {
  safeConfigPath(join(realpathSync(root), '.tmp/environment-tests'), dir)
  writeState(root, dir, { version: 1, root, run: basename(dir), keep, complete: false })
}

export function finishEnvironmentCleanup(root: string, dir: string, status: 'passed' | 'failed', complete: boolean): void {
  safeConfigPath(join(realpathSync(root), '.tmp/environment-tests'), dir)
  writeState(root, dir, { version: 1, root, run: basename(dir), status, complete: complete && !hasUnstoppedOwnedProcesses() })
}

/** Rare explicit consumers keep their containing historical run, without a reference graph. */
function consumerPaths(root: string, paths: readonly (string | undefined)[]): string[] {
  const result: string[] = []
  for (const path of paths) {
    if (!path) continue
    const lexical = resolve(root, path)
    result.push(lexical)
    let ancestor = lexical
    for (;;) {
      try { result.push(resolve(realpathSync(ancestor), relative(ancestor, lexical))); break }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      const parent = dirname(ancestor)
      if (parent === ancestor) break
      ancestor = parent
    }
  }
  return [...new Set(result)]
}

export function keepEnvironmentPaths(root: string, paths: readonly (string | undefined)[]): void {
  root = realpathSync(root)
  const base = join(root, '.tmp/tests')
  for (const path of consumerPaths(root, paths)) {
    const rel = relative(base, path), name = rel.split(sep)[0]
    if (!name || !/^[a-zA-Z0-9][\w-]*$/.test(name) || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue
    const run = join(base, name)
    let state: CleanupState
    try { state = readState(root, run) }
    catch { console.log(`test cleanup: historical data stays protected (no valid cleanup record): ${run}`); continue }
    if (!state.keep) { writeState(root, run, { ...state, keep: true }); console.log(`test cleanup: keep explicit consumer data in ${run}`) }
  }
}

export function usesEnvironmentPaths(root: string, paths: readonly (string | undefined)[]): boolean {
  const base = join(realpathSync(root), '.tmp/tests')
  return consumerPaths(root, paths).some(path => /^[a-zA-Z0-9][\w-]*(?:[\\/]|$)/.test(relative(base, path)))
}

// Nested adapters in one request share ownership. A concurrent top-level call
// (even in this process) must still contend for the filesystem lock.
const session = new AsyncLocalStorage<{ root: string; active: boolean }>()
export async function withTestSession<T>(root: string, body: () => Promise<T>): Promise<T> {
  root = realpathSync(root)
  const current = session.getStore()
  if (current?.active && current.root === root) return body()
  const owner = { root, active: true }
  return (await withTestWorkLock(root, 'test', async () => {
    try { return await session.run(owner, body) }
    finally { owner.active = false }
  }))!
}

/** One command-level lock. Cleanup never waits; commands may wait for cleanup. */
export async function withTestWorkLock<T>(root: string, kind: 'test' | 'cleanup', body: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  root = realpathSync(root)
  const path = join(root, '.tmp/test-work.lock')
  safeConfigPath(root, path); mkdirSync(dirname(path), { recursive: true })
  const bytes = JSON.stringify({ version: 1, root, kind, pid: process.pid, token: randomUUID() })
  const abort = new AbortController()
  const interrupted = () => abort.abort(new Error('interrupted while waiting for test/cleanup lock'))
  process.on('SIGINT', interrupted); process.on('SIGTERM', interrupted)
  const temporary = join(dirname(path), `.test-work-${randomUUID()}.lock`)
  safeConfigPath(root, temporary)
  let created = false
  try {
    const fd = openSync(temporary, 'wx'); created = true
    try { writeFileSync(fd, bytes) } finally { closeSync(fd) }
    for (;;) {
      signal?.throwIfAborted(); abort.signal.throwIfAborted()
      try {
        linkSync(temporary, path); break // Publish only complete bytes, atomically and exclusively.
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (kind === 'cleanup') return undefined
        let owner: unknown
        try { safeConfigPath(root, path); owner = JSON.parse(readFileSync(path, 'utf8')) }
        catch (readError) { if ((readError as NodeJS.ErrnoException).code === 'ENOENT') continue; throw readError }
        if (!isRecord(owner) || owner.kind !== 'cleanup') throw new Error(`test command locked: ${path}; verify the owner and children before removing a stale lock`)
        await sleep(100)
      }
    }
  } finally {
    process.off('SIGINT', interrupted); process.off('SIGTERM', interrupted)
    if (created) unlinkSync(temporary)
  }
  try { return await body() }
  finally {
    if (hasUnstoppedOwnedProcesses()) throw new Error(`owned process exit unconfirmed; lock retained: ${path}`)
    safeConfigPath(root, path)
    if (readFileSync(path, 'utf8') !== bytes) throw new Error('test/cleanup lock ownership changed')
    unlinkSync(path)
  }
}
