import { readL5Suites, selectedSuiteIds } from '../../../scripts/.build/core/l5-contract.js'
import type { ArtifactSet } from '../../../scripts/.build/core/artifacts.js'
import { discoverPlugins } from '../../../scripts/.build/core/plugins.js'
import { isTargetCompatible, resolveTarget } from '../../../scripts/.build/core/targets.js'
import type { Target } from '../../../scripts/.build/core/targets.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'

export function resolveL5Suites(ids: readonly string[], artifacts?: ArtifactSet, target: Target = resolveTarget({ surface: 'web' }), root = repoRoot) {
  const definitions = readL5Suites(), plugins = artifacts ? [] : discoverPlugins(root)
  return selectedSuiteIds(ids).map(id => {
    const definition = definitions[id]!
    const owner = artifacts ? artifacts.manifest.packages.find(p => p.name === definition.owner) : plugins.find(p => p.packageName === definition.owner)
    if (!owner || !isTargetCompatible(owner, target)) throw new Error(`L5 suite ${id}: owner missing or incompatible with ${target.surface}/${target.platform}: ${definition.owner}`)
    return { id, definition, ownerVersion: owner.version, ...('sha256' in owner ? { ownerSha256: owner.sha256 } : {}) }
  })
}
