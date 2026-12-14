import { loadTestEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import type { CommandContext } from '../core/command-context.js'
import type { VerifyArtifactsOptions, HostCapabilityCheck } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runVerifyArtifacts(input: VerifyArtifactsOptions, settings: CommandContext, hostCapabilityCheck?: HostCapabilityCheck): Promise<number> {
  return withTestSession(settings.root, async () => (await loadTestEntry('verify-artifacts')).runVerifyArtifacts(input, settings, hostCapabilityCheck))
}
