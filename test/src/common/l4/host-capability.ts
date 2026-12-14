import type { HostCapabilityCheck, WebHarness } from '../../../../scripts/.build/core/test-contract.js'
import { webArtifacts, checkArtifactInstallations } from '../harness/artifact-install.js'

export async function checkRoleAgentCapability(context: WebHarness): Promise<readonly string[]> {
  const probe = await import(new URL('../../plugins/role-agent/l4/capability.js', import.meta.url).href)
  return probe.checkRoleAgentCapability(context)
}

export interface HostCapabilityEvidence { name: string; sha256: string; adapter: string; checks: readonly string[]; status: 'passed' }

/** Registered Host-only contracts execute actual capabilities; unknown packages fail closed. */
export const checkHostCapabilities: HostCapabilityCheck = async (context, set) => {
  const evidence: HostCapabilityEvidence[] = []
  for (const pkg of webArtifacts(set).filter(p => !p.client)) {
    if (pkg.name !== '@mbda9091/role-agent') throw new Error(`Host plugin lacks a capability adapter: ${pkg.name}`)
    const checks = await checkRoleAgentCapability(context)
    evidence.push({ name: pkg.name, sha256: pkg.sha256, adapter: 'role-agent-v1', checks, status: 'passed' })
  }
  checkArtifactInstallations(context, set)
  return JSON.stringify(evidence)
}
