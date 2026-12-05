import { loadTestEntry } from '../core/test-entry.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { L6Options, L6Report } from '../core/test-contract.js'
export async function runL6(input: L6Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: L6Report) => void): Promise<number> {
  return (await loadTestEntry('l6')).runL6(input, settings, onReport)
}
