import type { Context } from '@deepseek-ai/cordis'
import type { AdapterRegistrationHandle } from '@deepseek-ai/dsh-llm'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import { nativeProfile } from './environment.js'
import { plusAdapter } from './plus-adapter.js'
import { PLUS } from './tiers.js'

interface Registration {
  profile: PiAiProviderProfile
  modelIds: ReadonlySet<string>
  release: AdapterRegistrationHandle
}

/** Keep a single optional route, independent of the login and quota endpoints. */
export function installPlus(
  ctx: Context, useFast: (id: string) => boolean, changed: () => void, invalidGrant: () => void,
): (model?: string) => boolean {
  let current: Registration | undefined
  ctx.inject(['llm', 'settings', 'authorization', 'credentials'], scope => {
    let updating = false
    function release(): void {
      const old = current
      current = undefined
      old?.release()
    }

    function sync(): void {
      // Registering or releasing an adapter emits llm/adapters-updated synchronously.
      if (updating) return
      updating = true
      const before = current
      try {
        const next = nativeProfile(scope)
        if (typeof next === 'string') return release()
        if (current && deepEqualJson(next, current.profile)) return
        release()
        if (scope.llm.listProviders().some(provider => provider.id === PLUS)) return
        const profile = structuredClone(next)
        const { adapter, modelIds } = plusAdapter(scope, profile, useFast, () => current?.profile === profile, invalidGrant)
        current = { profile, modelIds, release: scope.llm.registerAdapter([PLUS], adapter) }
      } catch {
        release()
        scope.logger.warn('Codex Plus unavailable: check the native Codex subscription configuration')
      } finally {
        updating = false
        if (before !== current) changed()
      }
    }

    scope.on('llm/adapters-updated', sync)
    scope.on('settings/document-updated', sync)
    scope.on('authorization/settled', sync)
    scope.effect(() => {
      queueMicrotask(sync)
      return () => {
        updating = true
        if (!current) return
        release()
        changed()
      }
    })
  })
  return model => current !== undefined && (model === undefined || current.modelIds.has(model))
}
