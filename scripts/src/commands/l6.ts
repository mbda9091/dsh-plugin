import { loadTestEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import { runBuild } from './build.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { L6Options, L6Report } from '../core/test-contract.js'
export async function runL6(input: L6Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: L6Report) => void): Promise<number> {
  return withTestSession(settings.root, async () => (await loadTestEntry('l6')).runL6(input, settings, onReport, runBuild))
}
