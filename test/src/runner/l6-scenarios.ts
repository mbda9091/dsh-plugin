import { discoverPlugins } from '../../../scripts/.build/core/plugins.js'
import { isTargetCompatible, resolveTarget } from '../../../scripts/.build/core/targets.js'
import type { Target } from '../../../scripts/.build/core/targets.js'
import type { ArtifactSet } from '../../../scripts/.build/core/artifacts.js'
import type { IntegrationMember } from '../../../scripts/.build/core/test-contract.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'

export function integrationMembers(artifacts?: ArtifactSet, target: Target = resolveTarget({ surface: 'web' }), root = repoRoot): IntegrationMember[] {
  const plugins = discoverPlugins(root).filter(p => isTargetCompatible(p, target))
  if (!plugins.length) throw new Error('no compatible active plugins for L6')
  return plugins.map(p => {
    if (!artifacts) return { name: p.packageName, version: p.version, client: p.dsh.client !== undefined }
    const item = artifacts.manifest.packages.find(item => item.name === p.packageName)
    if (!item || !isTargetCompatible(item, target)) throw new Error(`L6 manifest missing compatible combination member: ${p.packageName}`)
    return { name: item.name, version: item.version, client: item.client, sha256: item.sha256 }
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}
