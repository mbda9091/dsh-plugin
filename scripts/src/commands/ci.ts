import { loadTestEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import { runBuild } from './build.js'
import { prepareCiArtifacts } from './pack.js'
import { runTest } from './test.js'
import { runTestEnv } from './test-env.js'
import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { CiOptions } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runCi(input: CiOptions, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test')): Promise<number> {
  return withTestSession(settings.root, async () => {
    const entry = await loadTestEntry('ci')
    return entry.runCi(input, settings, { runBuild, prepareCiArtifacts, runTest, runTestEnv })
  })
}
