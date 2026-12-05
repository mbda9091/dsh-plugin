import { loadTestEntry } from '../core/test-entry.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { L4Options, TestReport } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runL4(input: L4Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: TestReport) => void): Promise<number> {
  const entry = await loadTestEntry('l4')
  return entry.runL4(input, settings, onReport)
}
