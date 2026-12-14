import { withAcceptanceEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import { runBuild } from './build.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { L5Options, L5Report } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runL5(input: L5Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: L5Report) => void): Promise<number> {
  return withTestSession(settings.root, () => withAcceptanceEntry('l5', undefined, entry => entry.runL5(input, settings, onReport, runBuild)))
}
