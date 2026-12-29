import { registerLogin } from './login-panel.js'
import { QuotaStore, decodeQuota } from './quota-store.js'
import { createQuotaLabel, createModelLabel } from './quota-label.js'
import { PlusStore } from './fast-store.js'
import { registerFast } from './fast-control.js'

// Quota and Plus share the existing unscoped invalidation stream (including its baseline).
function events(api) {
  const streams = new Map()
  return (epoch, notify) => {
    let entry = streams.get(epoch)
    if (!entry) {
      const stream = new EventSource(api(`events?${new URLSearchParams({ epoch })}`))
      const listeners = new Set()
      entry = { stream, listeners }
      streams.set(epoch, entry)
      stream.addEventListener('state', () => { for (const fn of listeners) fn(true) })
      stream.onerror = () => { for (const fn of listeners) fn(false) }
    } else if (entry.stream.readyState === EventSource.OPEN) {
      queueMicrotask(() => { if (entry.listeners.has(notify)) notify(true) })
    }
    entry.listeners.add(notify)
    return () => {
      entry.listeners.delete(notify)
      if (entry.listeners.size) return
      entry.stream.close()
      streams.delete(epoch)
    }
  }
}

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
        const shared = {
          watch: events(api),
          listen(notify) {
            window.addEventListener('focus', notify)
            window.addEventListener('online', notify)
            document.addEventListener('visibilitychange', notify)
            return () => {
              window.removeEventListener('focus', notify)
              window.removeEventListener('online', notify)
              document.removeEventListener('visibilitychange', notify)
            }
          },
        }
        const plus = new PlusStore({
          ...shared,
          async request(operation, data) {
            const options = data ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : {}
            const response = await fetch(api(operation), { ...options, cache: 'no-store', signal: AbortSignal.timeout(15_000) })
            if (!response.ok) throw response.status
            return response.json()
          },
        })
        registerFast(ctx, React, plus)
        const store = new QuotaStore({
          ...shared,
          visible: () => document.visibilityState !== 'hidden',
          async read(signal) {
            const response = await fetch(api('usage'), { cache: 'no-store', signal })
            if (!response.ok) throw new Error('quota-unavailable')
            return decodeQuota(await response.json())
          },
        })
        const { QuotaLabel, dispose } = createQuotaLabel(React, locale, store)
        ctx.effect(() => () => { store.stop(); dispose() })
        ctx.effect(() => {
          // Inline slots may insert their own span wrappers. Match this contribution
          // through those wrappers and leave all other provider/placement seats alone.
          const style = document.createElement('style')
          style.textContent = `
            span:has(> span[data-provider-id] [data-codex-label="trigger"]) { display: block; }
            [data-codex-label="trigger"] > .codex-catalog-label { display: var(--dsh-composer-model-text-display, inline); }
            .codex-fast-toggle {
              display: inline-flex; align-items: center; gap: 4px; flex: none;
              height: 28px; padding: 0 7px; border: none; border-radius: var(--dsw-radius-sm);
              font: inherit; font-size: 13px; line-height: 20px; font-weight: 400;
              color: var(--dsw-alias-label-secondary); background: transparent; cursor: pointer;
            }
            .codex-fast-toggle:enabled:hover { background: var(--dsw-alias-interactive-bg-hover); }
            .codex-fast-toggle[data-state="on"] {
              color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 65%, var(--dsw-alias-label-primary));
              background: var(--dsw-alias-state-business-tertiary);
            }
            .codex-fast-toggle[data-state="on"] svg {
              color: var(--dsw-alias-state-warn-primary);
              color: hsl(from var(--dsw-alias-state-warn-primary) calc(h + 8) s calc(l + 3));
              stroke: none;
            }
            @media (prefers-reduced-motion: no-preference) {
              .codex-fast-toggle:enabled .codex-fast-current {
                filter: drop-shadow(0 0 1px currentColor);
                animation: codex-fast-current 2.8s linear infinite;
              }
              @keyframes codex-fast-current {
                0% { stroke-dashoffset: 48; opacity: 0; }
                4%, 14% { opacity: 1; }
                21%, 100% { stroke-dashoffset: -100; opacity: 0; }
              }
            }
            .codex-fast-toggle[data-state="on"]:enabled:hover {
              background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent);
            }
            .codex-fast-toggle:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
            .codex-fast-toggle:disabled { cursor: default; opacity: 1; }
            .codex-fast-toggle:disabled:not([aria-busy="true"]) { opacity: .6; }
          `
          document.head.append(style)
          return () => style.remove()
        })
        const ModelLabel = createModelLabel(React, locale, QuotaLabel, plus)
        ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
          name: 'conversation.input.model.label', id: 'codex-quota',
        }, ModelLabel))
      },
    }
  },
})
