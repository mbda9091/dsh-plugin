import { requirePlugin } from '../repo/plugins.js'
import { fullScope } from './scope.js'
import { isTargetCompatible, resolveTarget } from '../repo/targets.js'
import type { Scope } from './verification.js'

export const testUsage = 'test unit ID | test real ID | test all'

export function parseTestScope(root: string, args: readonly string[]): Scope {
  const [kind, id] = args
  if (kind === 'all' && args.length === 1) return fullScope(root)
  if ((kind !== 'unit' && kind !== 'real') || !id || args.length !== 2) throw new Error(testUsage)
  try {
    const plugin = requirePlugin(root, id)
    if (kind === 'real' && !isTargetCompatible(plugin, resolveTarget({ surface: 'web' }))) throw new Error(`incompatible Web target: ${id}`)
  } catch (error) { throw new Error(`${error}; ${testUsage}`) }
  return { all: false, repo: [], unit: [id], real: kind === 'real' ? [id] : [] }
}
