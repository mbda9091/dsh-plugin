import { loadTestEntry, withAcceptanceEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { L4Options, TestReport } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runL4(input: L4Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: TestReport) => void): Promise<number> {
  return withTestSession(settings.root, async () => input.artifacts
    ? withAcceptanceEntry('l4', input.artifacts, entry => entry.runL4(input, settings, onReport))
    : (await loadTestEntry('l4')).runL4(input, settings, onReport))
}
