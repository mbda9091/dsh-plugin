import { AssertionError } from 'node:assert'
import { lstatSync } from 'node:fs'
import { relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { safeConfigPath } from '../shared/fs-safety.js'
import { redactLaunchTokens } from '../shared/redaction.js'
import { repoRoot } from '../shared/root.js'

/** Use only for a summary assembled from already filtered fields, never for raw logs. */
export class DiagnosticError extends Error {}

export function safeText(text: string, limit = 400): string {
  const line = stripVTControlCharacters(text).split(/[\r\n\u2028\u2029]/, 1)[0]!
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  // Never include a payload following a sensitive key, even for quoted or multi-word values.
  const clean = redactLaunchTokens(line.replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/(?:authorization|cookie|token|password|secret|api[_-]?key|credential|private[_-]?key)[\w.-]{0,32}["']?\s*[:=].*$/i, '[redacted]')
    .replace(/(?:\b(?:basic|bearer)\s+|\bsk-[\w-]{8,}|-----BEGIN |<\/?[a-z][^>]*>|[{:\[]\s*["']).*$/i, '[redacted]')
    .replaceAll(repoRoot + '/', ''))
  return clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean
}

/** Evidence paths are constructed by the parent, never accepted from child messages. */
export function evidence(root: string, path: string): string {
  try {
    safeConfigPath(root, path)
    if (lstatSync(path).isFile()) return relative(root, path)
  } catch { /* evidence is optional */ }
  return ''
}

export function withEvidence(message: string, root: string, paths: string[]): string {
  const files = paths.map(path => evidence(root, path)).filter(file => file && file.length <= 200).slice(0, 5)
  const suffix = files.length ? `\nevidence: ${files.join(', ')}` : ''
  return message.slice(0, 1500 - suffix.length) + suffix
}

export function diagnostic(error: unknown): string {
  try {
    if (error instanceof DiagnosticError) return error.message.slice(0, 1500)
    if (!(error instanceof Error)) return typeof error === 'string' ? safeText(error) : 'unknown failure'
    const message = safeText(error.message, 800)
    const name = safeText(error.name, 80)
    const stack = error.stack ?? ''
    const frame = stack.slice(stack.indexOf(error.message) + error.message.length).split('\n')
      .find(line => /^\s+at /.test(line) && line.includes(repoRoot + '/') && /\/test\/(plugins|integration)\//.test(line))
    const location = frame && /\/(test\/(?:plugins|integration)\/[\w./-]+\.(?:m?js|ts):\d+:\d+)\)?$/.exec(frame)?.[1]
    const diff = error instanceof AssertionError && !message.includes('[redacted]') && typeof error.actual === 'number' && typeof error.expected === 'number'
      ? ` · expected ${error.expected}, actual ${error.actual}` : ''
    return `${name}: ${message || 'failed'}${diff}${location ? ` · ${location}${frame?.includes('/compiled/') ? ' (compiled)' : ''}` : ''}`.slice(0, 1500)
  } catch { return 'failure (diagnostic unavailable)' }
}
