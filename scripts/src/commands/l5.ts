import { loadTestEntry } from '../core/test-entry.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { L5Options, TestReport } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runL5(input: L5Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: TestReport) => void): Promise<number> {
  const entry = await loadTestEntry('l5')
  return entry.runL5(input, settings, onReport)
}
