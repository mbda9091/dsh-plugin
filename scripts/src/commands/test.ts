import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { TestOptions } from '../core/test-contract.js'
import { loadTestEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import { runBuild } from './build.js'

export async function runTest(input: TestOptions, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test')): Promise<number> {
  return withTestSession(settings.root, async () => (await loadTestEntry('quick')).runTest(input, settings, runBuild))
}
