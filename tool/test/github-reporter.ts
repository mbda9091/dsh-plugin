import { inspect } from 'node:util'
import type { TestEvent } from 'node:test/reporters'
import { redactLaunchTokens } from '../shared/redaction.js'

/** A single workflow command; diagnostic text cannot inject extra commands. */
export function failureAnnotation(detail: string): string {
  const escaped = redactLaunchTokens(detail).slice(0, 60000).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
  return `::error title=Test failure::${escaped}`
}

/** Supplement the normal spec reporter with actionable GitHub check annotations. */
export default async function* report(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type === 'test:fail') yield failureAnnotation(`${event.data.name}: ${inspect(event.data.details.error, { depth: 6, colors: false })}`) + '\n'
  }
}
