/**
 * Test-only classification for the rc.5 sidebar-right teardown diagnostic.
 *
 * Firefox reports the same generic console text for both the known released
 * reference and a real history-open failure, so the generic prefix is never
 * sufficient. The caller supplies the real Error detail; this helper accepts
 * only the exact released message and keeps the real message/stack for the
 * diagnostic artifact. Queueing keeps asynchronous console classification
 * inside the final error gate.
 */

const SIDEBAR_SOURCE = '@deepseek-ai/dsh-client-ui-sidebar-right/client.js'
const CHROMIUM_RELEASED = /^Sidebar Session opening failed: Error: Session reference ("[^"]+") is released/u
const FIREFOX_GENERIC = /^Sidebar Session opening failed: Error$/u
const RELEASED_DETAIL = /^Session reference "[^"]+" is released$/u

export interface SidebarConsoleFacts {
  readonly location: string
  readonly text: string
  readonly firefox: boolean
  readonly errorDetail?: () => Promise<unknown>
}

export interface KnownSidebarDiagnostic {
  readonly kind: 'known'
  readonly location: string
  readonly text: string
  readonly message: string
  readonly stack?: string
}

export interface ErrorSidebarDiagnostic {
  readonly kind: 'error'
  readonly entry: string
}

export type SidebarConsoleClassification = KnownSidebarDiagnostic | ErrorSidebarDiagnostic

function errorEntry(facts: SidebarConsoleFacts): ErrorSidebarDiagnostic {
  return { kind: 'error', entry: `console: ${facts.text.split('\n')[0]} (${facts.location})` }
}

/**
 * Classify one console message. The exact Chromium released string stays
 * exact; Firefox's generic prefix requires a real released Error.message.
 * Missing/unparseable detail is always an error, never an allowlist hit.
 */
export async function classifySidebarConsole(facts: SidebarConsoleFacts): Promise<SidebarConsoleClassification> {
  if (!facts.location.includes(SIDEBAR_SOURCE)) return errorEntry(facts)
  const chromium = facts.text.match(CHROMIUM_RELEASED)
  if (chromium !== null) {
    return {
      kind: 'known',
      location: facts.location,
      text: facts.text,
      message: `Session reference ${chromium[1]} is released`,
    }
  }
  if (!facts.firefox || !FIREFOX_GENERIC.test(facts.text) || facts.errorDetail === undefined) return errorEntry(facts)
  let detail: unknown
  try {
    detail = await facts.errorDetail()
  } catch {
    return errorEntry(facts)
  }
  if (typeof detail !== 'object' || detail === null || typeof (detail as { message?: unknown }).message !== 'string') {
    return errorEntry(facts)
  }
  const message = (detail as { message: string }).message
  if (!RELEASED_DETAIL.test(message)) return errorEntry(facts)
  const stack = (detail as { stack?: unknown }).stack
  return {
    kind: 'known',
    location: facts.location,
    text: facts.text,
    message,
    ...(typeof stack === 'string' ? { stack } : {}),
  }
}

/** Ordered asynchronous classifications plus the single final error gate. */
export class ConsoleDiagnosticQueue {
  readonly errors: string[] = []
  readonly known: Array<string | KnownSidebarDiagnostic> = []
  private readonly tasks = new Set<Promise<void>>()

  collect(classification: Promise<SidebarConsoleClassification>): void {
    const task = classification.then(result => {
      if (result.kind === 'known') this.known.push(result)
      else this.errors.push(result.entry)
    }).catch(error => {
      this.errors.push(`console classification failed: ${String(error)}`)
    })
    this.tasks.add(task)
    void task.finally(() => { this.tasks.delete(task) })
  }

  /** Drain tasks, including those queued while an earlier drain was awaiting. */
  async drain(): Promise<void> {
    while (this.tasks.size > 0) await Promise.all([...this.tasks])
  }
}
