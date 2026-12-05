import { loadTestEntry } from '../core/test-entry.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { CiOptions } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runCi(input: CiOptions, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test')): Promise<number> {
  const entry = await loadTestEntry('ci')
  return entry.runCi(input, settings)
}
