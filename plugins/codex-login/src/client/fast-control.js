import { FastStore } from './fast-store.js'

const messages = {
  zh: {
    on: 'Fast 开', off: 'Fast 关', pending: '正在切换…', unknown: 'Fast 状态未知',
    warning: '从下一次符合条件的请求起请求优先处理，不保证提速。本会话的子 Agent、压缩和定时任务也会跟随。并发或无人值守时可能消耗更多额度。',
    unsupported: '此模型不支持 Fast。', 'auth-required': '请先登录 Codex。', unavailable: 'Fast 暂不可用。',
    reconnect: '重新连接或返回本页面后将重新读取状态。断线不代表已关闭。',
  },
  en: {
    on: 'Fast on', off: 'Fast off', pending: 'Switching…', unknown: 'Fast status unknown',
    warning: 'Requests priority from the next eligible call. Speed is not guaranteed. Subagents, compaction and scheduled tasks in this session follow this setting. Concurrent or unattended use may consume more quota.',
    unsupported: 'This model does not support Fast.', 'auth-required': 'Sign in to Codex first.', unavailable: 'Fast unavailable.',
    reconnect: 'Reconnect or return to this page to check again. Disconnecting does not turn Fast off.',
  },
}

export function registerFast(ctx, React, plus) {
  const locale = ctx.get('locale')
  ctx.effect(() => locale.register('codex-fast', messages))
  const t = locale.bind('codex-fast')
  const h = React.createElement

  function FastButton({ sessionId }) {
    React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot())
    const host = React.useSyncExternalStore(plus.subscribe, plus.snapshot)
    const store = React.useMemo(() => new FastStore(plus, sessionId), [sessionId])
    const { view, pending, missing } = React.useSyncExternalStore(store.subscribe, store.snapshot)
    if (!host || missing) return null
    const state = !view ? 'unknown' : view.enabled ? 'on' : 'off'
    const label = t(pending ? 'pending' : state)
    const detail = t(!view ? 'reconnect' : view.available ? 'warning' : view.reason ?? 'unavailable')
    return h('button', {
      type: 'button', disabled: pending || !view?.available, onClick: store.toggle,
      role: view ? 'switch' : undefined, 'aria-checked': view?.enabled, 'aria-busy': pending,
      'aria-label': `${label}. ${detail}`, title: detail,
      'data-testid': 'codex-fast', 'data-session-id': sessionId, 'data-state': state,
      style: {
        font: 'inherit', fontSize: '13px', whiteSpace: 'nowrap', borderRadius: 'var(--dsw-radius-sm)',
        border: '1px solid var(--dsw-alias-settings-card-stroke)', padding: '3px 6px',
        background: view?.enabled ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsw-alias-bg-base)',
        color: view?.available ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
        cursor: pending || !view?.available ? 'default' : 'pointer',
      },
    }, label)
  }

  function FastSeat({ sessionId, directory, root }) {
    const { current, routable } = React.useSyncExternalStore(fn => directory.subscribe(fn), () => directory.getSnapshot())
    if (!root || !routable || current?.provider !== 'codex-plus') return null
    return h(FastButton, { key: current.model, sessionId })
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
