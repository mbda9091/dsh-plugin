import type { HostCapabilityCheck, WebHarness } from '../../../../scripts/.build/core/test-contract.js'
import { webArtifacts, checkArtifactInstallations } from '../harness/artifact-install.js'
import { runDsh, serveAndCheck } from '../harness/web.js'
import { fetchAuthorizedPage } from './http.js'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

// Legacy standalone L4 only. The single-instance runner calls checkRoleContract directly.
export async function checkRoleAgentCapability(context: WebHarness): Promise<readonly string[]> {
  const probe = await import(new URL('../../plugins/role-agent/l4/capability.js', import.meta.url).href)
  const { fixtures, patch } = probe.roleContract(false)
  await runDsh(context, 'install-role-contract', ['plugin', '--profile', 'web', 'add', join(context.settings.root, fixtures[0])], context.home)
  const previous = context.webPatch ? parse(readFileSync(context.webPatch, 'utf8')) : []
  const webPatch = join(context.runDir, 'role-m5-contract.patch.yml')
  writeFileSync(webPatch, JSON.stringify([...previous, ...patch]))
  let checks: string[] | undefined
  await serveAndCheck({ ...context, webPatch }, 'role-agent-capability', async (url, stderr) => {
    if (/entry did not activate/.test(stderr)) throw new Error('Role capability fixture did not activate')
    const { pageUrl, cookie } = await fetchAuthorizedPage(url)
    checks = await probe.checkRoleContract(pageUrl, cookie, AbortSignal.timeout(105000))
    return JSON.stringify(checks)
  })
  if (!checks) throw new Error('Missing role capability evidence')
  return checks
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
