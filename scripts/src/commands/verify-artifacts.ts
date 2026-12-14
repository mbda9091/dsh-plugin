import { withAcceptanceEntry } from '../core/test-entry.js'
import { loadArtifacts } from '../core/artifacts.js'
import { withTestSession } from '../core/test-storage.js'
import type { CommandContext } from '../core/command-context.js'
import type { VerifyArtifactsOptions, HostCapabilityCheck } from '../core/test-contract.js'

/** CLI adapter; test orchestration and assertions live under test/src. */
export async function runVerifyArtifacts(input: VerifyArtifactsOptions, settings: CommandContext, hostCapabilityCheck?: HostCapabilityCheck): Promise<number> {
  return withTestSession(settings.root, async () => {
    const selected = loadArtifacts(settings.root, input.manifest, false)
    return withAcceptanceEntry('verify-artifacts', input.check ? undefined : selected,
      entry => entry.runVerifyArtifacts(input, settings, hostCapabilityCheck, selected))
  })
}
