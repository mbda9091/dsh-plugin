import { join } from 'node:path'
import { assertArtifactsUnchanged, assertConsumed, copyArtifact } from '../../../../scripts/.build/core/artifacts.js'
import type { ArtifactSet } from '../../../../scripts/.build/core/artifacts.js'
import { checkInstalledPackage, checkPackageImports } from '../../../../scripts/.build/core/artifact-package.js'
import { ensurePnpmShim, runDsh } from './web.js'
import type { WebHarness } from '../../../../scripts/.build/core/test-contract.js'
import { resolveTarget, isTargetCompatible } from '../../../../scripts/.build/core/targets.js'

export function webArtifacts(set: ArtifactSet) {
  const target = resolveTarget({ surface: 'web' })
  return set.manifest.packages.filter(p => isTargetCompatible(p, target))
}
export function artifactPrerequisites(context: WebHarness, set: ArtifactSet): string {
  assertArtifactsUnchanged(set); ensurePnpmShim(context)
  for (const item of set.manifest.packages) checkPackageImports(set.packages.get(item.name)!, join(context.runDir, 'contracts', item.name.split('/').at(-1)!))
  return `package contracts/imports passed; manifest SHA-256 ${set.hash}`
}
export async function installArtifacts(context: WebHarness, set: ArtifactSet): Promise<string> {
  const names = webArtifacts(set).map(item => item.name)
  // Preserve the all-packages harness's existing no-applicable-packages result.
  return names.length ? installArtifactPackages(context, set, names) : '[]'
}
/** Select by name from the original validated manifest; never construct a subset manifest/hash. */
export async function installArtifactPackages(context: WebHarness, set: ArtifactSet, names: readonly string[]): Promise<string> {
  assertArtifactsUnchanged(set)
  if (!names.length || new Set(names).size !== names.length) throw new Error('artifact package selection must be nonempty and unique')
  const compatible = webArtifacts(set)
  const selected = names.map(name => {
    const item = compatible.find(item => item.name === name)
    if (!item) throw new Error(`artifact package is missing or incompatible with this Web platform: ${name}`)
    return item
  })
  const evidence = []
  for (const item of selected) {
    const archive = copyArtifact(set, item, join(context.runDir, 'inputs', item.path))
    await runDsh(context, `install-${item.name.split('/').at(-1)!}`, ['plugin', '--profile', 'web', 'add', archive], context.home)
    assertConsumed(set, item, archive)
    const actual = checkInstalledPackage(set.packages.get(item.name)!, join(context.home, 'profiles/web'), set.root)
    evidence.push({ name: item.name, sha256: item.sha256, actual })
  }
  return JSON.stringify(evidence)
}
export function checkArtifactInstallations(context: WebHarness, set: ArtifactSet, names?: readonly string[]): void {
  assertArtifactsUnchanged(set)
  for (const item of webArtifacts(set).filter(item => !names || names.includes(item.name))) {
    assertConsumed(set, item, join(context.runDir, 'inputs', item.path))
    checkInstalledPackage(set.packages.get(item.name)!, join(context.home, 'profiles/web'), set.root)
  }
}
