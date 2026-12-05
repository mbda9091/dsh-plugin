import { repoRoot } from '../../../../scripts/.build/core/repo.js'
import { discoverPlugins } from '../../../../scripts/.build/core/plugins.js'
import type { Plugin } from '../../../../scripts/.build/core/plugins.js'
import { isTargetCompatible, resolveTarget } from '../../../../scripts/.build/core/targets.js'
import type { Target } from '../../../../scripts/.build/core/targets.js'

/** Smoke-test candidates, filtered by their manifests rather than a second target matrix. */
export function selectL4Plugins(root: string = repoRoot, target: Target = resolveTarget({ surface: 'web' })): { links: Plugin[]; tarball: Plugin } {
  const plugins = discoverPlugins(root)
  const ids = ['notify-web', ...['role-agent', 'codex-login'].filter(id => plugins.some(p => p.dirName === id))]
  const links = ids.flatMap(id => {
    const plugin = plugins.find(plugin => plugin.dirName === id)
    if (!plugin) throw new Error(`L4 smoke plugin manifest is missing: ${id}`)
    return isTargetCompatible(plugin, target) ? [plugin] : []
  })
  // The link phase also checks notify-web's client module and authenticated SSE.
  if (!links.some(plugin => plugin.dirName === 'notify-web')) throw new Error(`L4 requires notify-web support for ${target.surface}/${target.platform}`)
  const tarball = links[0]
  if (!tarball) throw new Error(`no L4 tarball plugin supports ${target.surface}/${target.platform}`)
  return { links, tarball }
}

