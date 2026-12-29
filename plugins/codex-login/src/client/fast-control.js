import { FastStore } from './fast-store.js'

const messages = {
  zh: {
    name: 'Fast', on: 'Fast 开', off: 'Fast 关', pending: '正在切换…', unknown: 'Fast 状态尚未确认',
    warning: '从下一次符合条件的请求起请求优先处理，不保证提速。本会话的子 Agent、压缩和定时任务也会跟随。并发或无人值守时可能消耗更多额度。',
    unsupported: '此模型不支持 Fast。', 'auth-required': '请先登录 Codex。', unavailable: 'Fast 暂不可用。',
    reconnect: '显示上次确认的状态，当前状态待核实。重新连接或返回本页面后会自动刷新。',
    initial: '暂时无法确认 Fast 状态。显示的是默认值，不代表实际档位。',
  },
  en: {
    name: 'Fast', on: 'Fast on', off: 'Fast off', pending: 'Switching…', unknown: 'Fast status not confirmed',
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
  // Normalize the center trace and both sparks to the same animation distance.
  const current = h('g', {
    className: 'codex-fast-current', opacity: 0, fill: 'none', stroke: 'currentColor',
    strokeLinecap: 'round', strokeDasharray: '48 110',
  },
    h('path', { pathLength: 100, stroke: 'white', d: 'M8.5 3.3 4.8 8.1 11.1 7.9 7.4 12.7' }),
    h('path', { pathLength: 100, strokeWidth: 1.1, d: 'M10.7 5.5 13 3.1l.5 1.7L16 2' }),
    h('path', { pathLength: 100, strokeWidth: 1.1, d: 'M5.3 10.5 3 12.9l-.5-1.7L0 14' }),
  )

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
    const detail = view ? t(view.available ? 'warning' : view.reason ?? 'unavailable')
      : t(enabled === undefined ? 'initial' : 'reconnect')
    const description = `${!view ? t('unknown') : pending ? t('pending') : t(state)}. ${detail}`
    return h('button', {
      type: 'button', className: 'codex-fast-toggle', disabled: busy || !view?.available, onClick: store.toggle,
      role: view ? 'switch' : undefined, 'aria-checked': view?.enabled, 'aria-busy': busy,
      'aria-label': description, title: description,
      'data-testid': 'codex-fast', 'data-session-id': sessionId, 'data-state': state,
      style: { visibility: waiting ? 'hidden' : 'visible' },
    }, h('svg', {
      width: 15, height: 15, viewBox: '0 0 16 16', 'aria-hidden': true,
      fill: enabled ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round',
    }, h('path', { d: 'M9.3 1.2 2.6 9h4.7l-.7 5.8L13.4 7H8.7Z' }), enabled && current), t('name'))
  }

  function FastSeat({ sessionId, directory, root }) {
    const { current, routable, status, pending } = React.useSyncExternalStore(fn => directory.subscribe(fn), () => directory.getSnapshot())
    // Selection can replace 'loading' with 'selecting' before the catalog resolves.
    // A null route is still undecided, not a reason to unmount the session's switch.
    const resolving = routable === null && status !== 'error'
    if (!root || current?.provider !== 'codex-plus' || (!routable && !resolving)) return null
    return h(FastButton, { key: sessionId, sessionId, model: current.model, selecting: resolving || !!pending })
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
