import { modelBadgeStyle } from './model-badge.js'

/** A reusable, non-interactive label. The future selection panel shares this component/store. */
export function createQuotaLabel(React, locale, store) {
  const h = React.createElement
  const dictionaries = {
    zh: {
      remaining: '周剩余 {percent}%', unavailable: '额度暂不可用',
      'signed-out': '未登录', 'auth-required': '授权需更新', unsupported: '额度不受支持',
      'no-weekly-window': '周额度未提供', stale: '已过期', blocked: '订阅用量受限',
      description: 'Codex 订阅周额度', reset: '重置：{time}', updated: '更新：{time}',
      authHint: '请在设置 → 模型中检查 Codex 登录；授权刷新仍由宿主管理。',
    },
    en: {
      remaining: 'Weekly {percent}% left', unavailable: 'Quota unavailable',
      'signed-out': 'Not signed in', 'auth-required': 'Authorization needs updating', unsupported: 'Quota unsupported',
      'no-weekly-window': 'Weekly quota not provided', stale: 'Outdated', blocked: 'Subscription usage restricted',
      description: 'Codex subscription weekly quota', reset: 'Resets: {time}', updated: 'Updated: {time}',
      authHint: 'Check Codex sign-in in Settings → Models. The host manages authorization refresh.',
    },
  }
  const dispose = locale.register('codex-quota', dictionaries)
  const t = locale.bind('codex-quota')
  function QuotaLabel() {
    React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot())
    const value = React.useSyncExternalStore(store.subscribe, store.snapshot)
    // Keep subscribing while pending, but do not insert a transient label into the composer.
    if (!value || value.state === 'loading') return null
    // Floor avoids reporting a full allowance when a fraction was consumed.
    const percent = value?.weekly ? Math.floor(value.weekly.remainingPercent) : undefined
    const message = percent !== undefined ? t('remaining', { percent: String(percent) }) : t(value.state)
    const stale = value?.stale || (value?.weekly && value.weekly.resetsAt <= Date.now())
    const details = [t('description'), message]
    if (stale) details.push(t('stale'))
    if (value?.allowed === false) details.push(t('blocked'))
    if (value?.weekly) details.push(t('reset', { time: new Date(value.weekly.resetsAt).toLocaleString() }))
    if (value?.fetchedAt) details.push(t('updated', { time: new Date(value.fetchedAt).toLocaleString() }))
    if (['auth-required', 'signed-out'].includes(value?.state)) details.push(t('authHint'))
    return h('span', { className: 'codex-quota-label', 'data-testid': 'codex-quota',
      'data-state': value.state, 'data-stale': stale ? 'true' : 'false',
      title: details.join('\n'), 'aria-label': details.join('; '),
      style: { fontSize: 'inherit', border: '1px solid var(--dsw-alias-settings-card-stroke)',
        borderRadius: 'var(--dsw-radius-sm)', padding: '0 4px', whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-base)' } },
    message, stale ? ` · ${t('stale')}` : '', value?.allowed === false ? ` · ${t('blocked')}` : '')
  }
  return { QuotaLabel, dispose }
}

/** Keep catalog names and badges in all placements when occupying the single label slot. */
export function createModelLabel(React, locale, QuotaLabel, plus) {
  const h = React.createElement
  function PlusLabel({ name }) {
    const host = React.useSyncExternalStore(plus.subscribe, plus.snapshot)
    return host?.ready ? trigger(name) : name
  }
  function trigger(name) {
    return h('span', { 'data-codex-label': 'trigger', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
      h(QuotaLabel), name)
  }
  return function ModelLabel({ provider, model, placement }) {
    React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot())
    const badge = model.badge && h('span', { 'data-model-badge': model.badge.tone,
      style: modelBadgeStyle(model.badge.tone) }, locale.resolveText(model.badge.text))
    const name = h('span', { className: 'codex-catalog-label' },
      placement === 'trigger' && badge, placement === 'trigger' && badge ? ' ' : '',
      model.name, placement !== 'trigger' && badge ? ' ' : '', placement !== 'trigger' && badge)
    if (placement !== 'trigger') return name
    if (provider.id === 'codex-plus') return h(PlusLabel, { name })
    return provider.id === 'openai-codex' ? trigger(name) : name
  }
}
