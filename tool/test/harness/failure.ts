/** Teardown could not prove that this test environment stopped. */
export class UnconfirmedTestExit extends Error {}

/** Report the failing layer without copying logs, launch URLs or browser data to public annotations. */
export function failureSummary(step: { name: string; detail?: string }, checks: readonly string[] = []): string {
  const detail = step.detail ?? ''
  const passed = new Set(Array.from(detail.matchAll(/(?:^|\s)PASS ([a-z0-9-]+)(?=\s|$)/g), m => m[1]))
  const next = checks.find(name => !passed.has(name))
  const cause = /timed? ?out|timeout/i.test(detail) ? 'timeout'
    : /AssertionError/.test(detail) ? 'assertion'
    : /unexpected loader warnings|activation failed/.test(detail) ? 'activation'
    : /error TS\d+/.test(detail) ? 'compilation' : 'failed'
  const frame = /web-l5\.js:(\d+):(\d+)/.exec(detail)
  return [step.name, cause, next && `first unconfirmed check: ${next}`, frame && `web-l5.js:${frame[1]}:${frame[2]}`].filter(Boolean).join('; ')
}
