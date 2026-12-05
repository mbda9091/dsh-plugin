import { registerLogin } from './login-panel.js'
import { QuotaStore, decodeQuota } from './quota-store.js'
import { createQuotaLabel, createModelLabel } from './quota-label.js'

/* Browser modules remain host-owned. No runtime import of DSH Client internals. */
window.__ModuleLoader__.load({
  id: '@mbda9091/codex-login',
  factory(require) {
    const React = require('react')
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        registerLogin(ctx, React)
        const locale = ctx.get('locale')
        const api = op => new URL(`api/codex-login/${op}`, document.baseURI)
        const store = new QuotaStore({
          async read(signal) {
            const response = await fetch(api('usage'), { cache: 'no-store', signal })
            if (!response.ok) throw new Error('quota-unavailable')
            return decodeQuota(await response.json())
          },
          visible: () => document.visibilityState !== 'hidden',
          listen(notify) {
            window.addEventListener('focus', notify)
            document.addEventListener('visibilitychange', notify)
            return () => {
              window.removeEventListener('focus', notify)
              document.removeEventListener('visibilitychange', notify)
            }
          },
          watch(epoch, notify) {
            const stream = new EventSource(api(`events?${new URLSearchParams({ epoch })}`))
            stream.addEventListener('state', notify)
            stream.onerror = notify
            return () => stream.close()
          },
        })
        const { QuotaLabel, dispose } = createQuotaLabel(React, locale, store)
        ctx.effect(() => () => { store.stop(); dispose() })
        ctx.effect(() => {
          // Inline slots may insert their own span wrappers. Match this contribution
          // through those wrappers and leave all other provider/placement seats alone.
          const style = document.createElement('style')
          style.textContent = `
            span:has(> span[data-provider-id="openai-codex"] [data-codex-label="trigger"]) { display: block; }
            [data-codex-label="trigger"] > .codex-catalog-label { display: var(--dsh-composer-model-text-display, inline); }
          `
          document.head.append(style)
          return () => style.remove()
        })
        const ModelLabel = createModelLabel(React, locale, QuotaLabel)
        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label', id: 'codex-quota',
        }, ModelLabel))
      },
    }
  },
})
