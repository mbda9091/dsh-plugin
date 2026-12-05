import { loadTestEntry } from '../core/test-entry.js'
import type { CommandContext } from '../core/command-context.js'
import type { VerifyArtifactsOptions, HostCapabilityCheck } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runVerifyArtifacts(input: VerifyArtifactsOptions, settings: CommandContext, hostCapabilityCheck?: HostCapabilityCheck): Promise<number> {
  const entry = await loadTestEntry('verify-artifacts')
  return entry.runVerifyArtifacts(input, settings, hostCapabilityCheck)
}
