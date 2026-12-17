// Timing is diagnostic only. Never use it as proof that a check passed.
const phases = ['launch', 'context', 'navigation', 'ready', 'setup', 'body', 'focus', 'evidence', 'trace', 'close', 'shutdown', 'end'] as const
const events = ['deadline', 'error', 'console-error', 'missing-evidence'] as const
type Phase = typeof phases[number]
type Marker = Phase | typeof events[number]
const prefix = 'browser-time '
let sequence = 0

export function markBrowser(marker: Marker, id = '-') {
  console.log(`${prefix}${++sequence} ${Math.round(performance.now())} ${marker} ${id}`)
}

/** Only print known markers, expected IDs and durations, never arbitrary worker output. */
export function browserSummary(stdout: string, ids: readonly string[]): string[] {
  const totals = new Map<string, Map<Phase, number>>()
  const notes: string[] = []
  let current = '-', phase: Phase = 'launch', previous = 0, start = 0, count = 0, last = 0
  for (const line of stdout.split('\n')) {
    if (!line.startsWith(prefix)) continue
    const [seq, stamp, marker, id, extra] = line.slice(prefix.length).split(' ')
    const now = Number(stamp)
    if (++count > 1024 || Number(seq) !== count || !Number.isSafeInteger(now) || now < last || !stamp ||
        !id || (id !== '-' && !ids.includes(id)) || extra !== undefined || !marker ||
        ![...phases, ...events].some(key => key === marker)) {
      notes.push('incomplete timing')
      break
    }
    last = now
    if (count === 1) start = now
    if (events.some(key => key === marker)) {
      notes.push(`${now - start}ms ${current}/${phase} ${marker}`)
      continue
    }
    // Teardown of a timed-out check can emit phases after group shutdown starts.
    if (phase === 'end' || (phase === 'shutdown' && marker !== 'end')) continue
    if (count > 1) {
      const row = totals.get(current) ?? new Map<Phase, number>()
      row.set(phase, (row.get(phase) ?? 0) + now - previous)
      totals.set(current, row)
    }
    if (marker === 'context' || marker === 'shutdown') current = id
    phase = marker as Phase
    previous = now
  }
  if (count && phase !== 'end') notes.push(`interrupted at ${current}/${phase}`)
  let slowest = '', longest = 0
  const rows = [...totals].map(([id, times]) => {
    const total = [...times.values()].reduce((a, b) => a + b, 0)
    if (id !== '-' && total > longest) { slowest = id; longest = total }
    return `${id === '-' ? 'group' : id} ${total}ms ${[...times].map(([key, ms]) => `${key}=${ms}`).join(' ')}`
  })
  if (slowest && phase === 'end' && !notes.length) rows.push(`slowest ${slowest} ${longest}ms`)
  return [...rows, ...notes]
}
