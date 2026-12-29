import { FastStore } from './fast-store.js'

const messages = {
  zh: {
    on: 'Fast 开', off: 'Fast 关', pending: '正在切换…', unknown: 'Fast 状态尚未确认',
    warning: '从下一次符合条件的请求起请求优先处理，不保证提速。本会话的子 Agent、压缩和定时任务也会跟随。并发或无人值守时可能消耗更多额度。',
    unsupported: '此模型不支持 Fast。', 'auth-required': '请先登录 Codex。', unavailable: 'Fast 暂不可用。',
    reconnect: '显示上次确认的状态，当前状态待核实。重新连接或返回本页面后会自动刷新。',
    initial: '暂时无法确认 Fast 状态。显示的是默认值，不代表实际档位。',
  },
  en: {
    on: 'Fast on', off: 'Fast off', pending: 'Switching…', unknown: 'Fast status not confirmed',
    warning: 'Requests priority from the next eligible call. Speed is not guaranteed. Subagents, compaction and scheduled tasks in this session follow this setting. Concurrent or unattended use may consume more quota.',
    unsupported: 'This model does not support Fast.', 'auth-required': 'Sign in to Codex first.', unavailable: 'Fast unavailable.',
    reconnect: 'Showing the last confirmed state. Reconnect or return to this page to check again.',
    initial: 'Fast status is unavailable. The default shown may not reflect the actual setting.',
  },
}

export function registerFast(ctx, React, plus) {
  const locale = ctx.get('locale')
  ctx.effect(() => locale.register('codex-fast', messages))
  const t = locale.bind('codex-fast')
  const h = React.createElement

  function FastButton({ sessionId, model, selecting }) {
    React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot())
    const host = React.useSyncExternalStore(plus.subscribe, plus.snapshot)
    const store = React.useMemo(() => new FastStore(plus, sessionId), [sessionId])
    const { view, pending, refreshing, missing, failed } = React.useSyncExternalStore(store.subscribe, store.snapshot)
    // A new model needs a fresh revision, not a new button or an empty snapshot.
    React.useLayoutEffect(() => { store.recheck() }, [store, model])
    if (!host || missing) return null
    const enabled = view?.enabled ?? store.lastEnabled(host.epoch)
    // Reserve the seat on a cold load. Never paint a false off → on transition on reload.
    const waiting = enabled === undefined && !failed && !host.failed
    const state = enabled ? 'on' : 'off'
    const busy = waiting || selecting || pending || !!refreshing
    const label = t(state)
    const detail = view ? t(view.available ? 'warning' : view.reason ?? 'unavailable')
      : t(enabled === undefined ? 'initial' : 'reconnect')
    return h('button', {
      type: 'button', disabled: busy || !view?.available, onClick: store.toggle,
      role: view ? 'switch' : undefined, 'aria-checked': view?.enabled, 'aria-busy': busy,
      'aria-label': `${!view ? t('unknown') : pending ? t('pending') : label}. ${detail}`, title: detail,
      'data-testid': 'codex-fast', 'data-session-id': sessionId, 'data-state': state,
      style: {
        font: 'inherit', fontSize: '13px', whiteSpace: 'nowrap', borderRadius: 'var(--dsw-radius-sm)',
        border: '1px solid var(--dsw-alias-settings-card-stroke)', padding: '3px 6px',
        visibility: waiting ? 'hidden' : 'visible',
        background: enabled ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsw-alias-bg-base)',
        color: view?.available ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
        minWidth: '5em', opacity: 1, cursor: view?.available ? 'pointer' : 'default',
      },
    }, label)
  }

  function FastSeat({ sessionId, directory, root }) {
    const { current, routable, status, pending } = React.useSyncExternalStore(fn => directory.subscribe(fn), () => directory.getSnapshot())
    // During catalog refresh DSH retains the selection but routable temporarily becomes null.
    const loading = routable === null && status === 'loading'
    if (!root || current?.provider !== 'codex-plus' || (!routable && !loading)) return null
    return h(FastButton, { key: sessionId, sessionId, model: current.model, selecting: loading || !!pending })
  }

  ctx.inject(['modelDirectories', 'sessions'], scope => {
    scope.slots.inject('conversation.input.right', () => scope.slots.register({
      name: 'conversation.input.right', id: 'codex-fast',
      inject: sessionId => ({
        directory: scope.modelDirectories.directoryFor(sessionId).store,
        root: scope.sessions.subagentAddress(sessionId) === undefined,
      }),
    }, FastSeat))
  })
}
