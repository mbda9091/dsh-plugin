import { AssertionError } from 'node:assert'

const prefix = 'browser-failure-v1 '
const phases = ['launch', 'setup', 'body', 'assertion', 'console', 'deadline', 'close', 'evidence', 'results'] as const
type Phase = typeof phases[number]
type Detail = { phase: Phase; message: string; id?: string; teardown?: string }
const location = /(?:^|\/)((?:test\/plugins\/[a-z0-9-]+\/real|test\/integration)\/[\w-]+\.[cm]?[jt]s:\d+:\d+)\)?$/
const kinds = ['AssertionError', 'TimeoutError', 'TypeError', 'ReferenceError', 'SyntaxError', 'Error']

// Only fixed error kinds and project frames cross the worker boundary. In particular,
// Playwright errors and assertion messages may contain URLs, page text or HTTP bodies.
function summary(error: unknown) {
  if (!(error instanceof Error)) return 'Error'
  const kind = error instanceof AssertionError ? 'AssertionError' : kinds.includes(error.name) ? error.name : 'Error'
  const stack = error.stack ?? ''
  const index = stack.indexOf(error.message)
  if (index === -1) return kind
  const frames = stack.slice(index + error.message.length).split('\n')
  for (const frame of frames) {
    const path = /^\s+at /.test(frame) && location.exec(frame)?.[1]
    if (path) return `${kind} at ${path}`
  }
  return kind
}

export class BrowserFailure extends Error {
  readonly detail: Detail
  constructor(phase: Phase, cause: unknown, id?: string) {
    let message = 'Error'
    try { message = summary(cause) } catch { /* a broken stack getter cannot mask the primary failure */ }
    super(message, { cause })
    this.detail = { phase, message }
    if (phase === 'assertion' && id && cause instanceof AssertionError) this.detail.id = id
  }
}

/** An explicit case scope can identify a Node assertion, never a timeout or setup failure. */
export async function browserCase<T>(id: string, body: () => Promise<T>): Promise<T> {
  try { return await body() } catch (error) {
    if (error instanceof AssertionError) throw new BrowserFailure('assertion', error, id)
    if (error instanceof BrowserFailure && error.detail.phase === 'body' && error.cause instanceof AssertionError) {
      error.detail.phase = 'assertion'
      error.detail.id = id
    }
    throw error
  }
}

export async function browserCheck<T>(checks: string[], id: string, body: () => Promise<T>): Promise<T> {
  const result = await browserCase(id, body)
  checks.push(id)
  return result
}

export function setupFailure(error: unknown): never { throw browserFailure('setup', error) }

export function browserFailure(phase: Phase, error: unknown, first?: BrowserFailure): BrowserFailure {
  const next = error instanceof BrowserFailure ? error : new BrowserFailure(phase, error)
  // A shared fixture helper can be called again to release it during cleanup.
  if (!first) return phase === 'close' && next.detail.phase === 'setup' ? new BrowserFailure('close', next.cause) : next
  if (phase === 'close' || phase === 'results' || phase === 'evidence') {
    first.detail.teardown ??= `${phase}: ${next.detail.message}`
  }
  return first
}

export function browserFailureLine(failure: BrowserFailure) {
  return prefix + JSON.stringify(failure.detail)
}

function validMessage(message: unknown): message is string {
  if (typeof message !== 'string') return false
  const [kind, path, extra] = message.split(' at ')
  return !!kind && kinds.includes(kind) && extra === undefined && (path === undefined || location.exec(path)?.[1] === path)
}

/** Untrusted stderr: reject conflicting or malformed records. The parent must also
 * validate group membership, observed progress, and the worker exit status. */
export function readBrowserFailure(stderr: string): Detail | undefined {
  const records = stderr.split(/\r?\n/).filter(line => line.startsWith(prefix))
  if (records.length !== 1 || records[0]!.length > 1024) return
  try {
    const raw = records[0]!.slice(prefix.length)
    const value = JSON.parse(raw)
    if (JSON.stringify(value) !== raw || !phases.includes(value.phase) || !validMessage(value.message) ||
        Object.keys(value).some(k => !['phase', 'message', 'id', 'teardown'].includes(k))) return
    if (value.id !== undefined && (value.phase !== 'assertion' || typeof value.id !== 'string' || !/^[\w-]+$/.test(value.id) ||
        !value.message.startsWith('AssertionError'))) return
    if (value.teardown !== undefined && (typeof value.teardown !== 'string' ||
        !validMessage(/^(close|results|evidence): (.*)$/.exec(value.teardown)?.[2]))) return
    return value
  } catch { return }
}
