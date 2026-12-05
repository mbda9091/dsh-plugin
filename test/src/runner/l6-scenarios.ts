import { compatibleIntegrationMembers, artifactIntegrationMembers } from '../../../scripts/.build/core/l6-contract.js'
import { resolveTarget } from '../../../scripts/.build/core/targets.js'
import type { Target } from '../../../scripts/.build/core/targets.js'
import type { ArtifactSet } from '../../../scripts/.build/core/artifacts.js'
import type { IntegrationMember } from '../../../scripts/.build/core/test-contract.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'

export function integrationMembers(artifacts?: ArtifactSet, target: Target = resolveTarget({ surface: 'web' }), root = repoRoot): IntegrationMember[] {
  const expected = compatibleIntegrationMembers(target, root)
  if (!expected.length) throw new Error('no compatible active plugins for L6')
  if (!artifacts) return expected
  const fixed = artifactIntegrationMembers(artifacts, target, root)
  if (!fixed) throw new Error('L6 manifest missing compatible combination member; no source fill is allowed')
  return fixed
}
