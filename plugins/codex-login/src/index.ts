import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-authorization'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
import { LoginController } from './controller.js'
import { KEY } from './environment.js'
import { registerRoutes } from './http.js'
import { assertTarget } from './targets.js'
import { QuotaController } from './quota.js'

export const name = 'codex-login'
// Other services remain optional so the panel can explain missing capabilities.
export const inject = ['connection']
export interface Config {
  /** Maximum lifetime of a plugin-owned login attempt. @default 600000 */
  loginTimeoutMs?: number
  /** Subscription quota cache lifetime. @default 60000 */
  quotaCacheMs?: number
  /** Read-only usage request timeout. @default 10000 */
  quotaRequestTimeoutMs?: number
}

export function apply(ctx: Context, config: Config = {}): void {
  assertTarget(ctx, name)
  const controller = new LoginController(ctx, config.loginTimeoutMs ?? 600_000)
  const quota = new QuotaController(ctx, controller.epoch, {
    cacheMs: config.quotaCacheMs ?? 60_000, timeoutMs: config.quotaRequestTimeoutMs ?? 10_000,
  })
  const changed = (): void => { quota.invalidate(); controller.changed() }
  ctx.on('credentials/record-updated', key => { if (key === KEY) changed() })
  ctx.on('authorization/settled', key => { if (key === KEY) changed() })
  ctx.on('settings/document-updated', changed)
  ctx.on('llm/adapters-updated', changed)
  ctx.effect(() => {
    const unregister = registerRoutes(ctx, controller, quota)
    return async () => { quota.dispose(); controller.dispose(); await unregister() }
  })
}
