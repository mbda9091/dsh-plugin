/** Test-only browser driver: real UI navigation and locale/theme services. */
window.__COMPACTION_COUNT_FIXTURE__ = {
  ready: false,
  error: null,
  sessionId: null,
  call: async () => { throw new Error('compaction-count fixture is not ready') },
  create: async () => { throw new Error('compaction-count fixture is not ready') },
  openSession: () => { throw new Error('compaction-count fixture is not ready') },
  sessionIds: () => [],
  setLocale: () => { throw new Error('compaction-count fixture is not ready') },
  setTheme: () => { throw new Error('compaction-count fixture is not ready') },
}

window.__ModuleLoader__.load({
  id: '@mbda9091/compaction-count-fixture',
  factory() {
    return {
      inject: ['uiWorkspace', 'sessions', 'workspaces', 'locale', 'theme'],
      apply(ctx) {
        const state = window.__COMPACTION_COUNT_FIXTURE__
        state.call = async (action, body = {}) => {
          const response = await fetch(new URL('api/compaction-count-fixture', document.baseURI), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, ...body }),
          })
          const value = await response.json()
          if (!response.ok) throw new Error(value?.error ?? `fixture request failed: ${response.status}`)
          return value
        }
        state.create = async (preset) => {
          const workspace = ctx.workspaces.list.getSnapshot().items[0]
          if (workspace === undefined) throw new Error('compaction-count fixture has no workspace')
          const sessionId = await ctx.sessions.create({
            workspaceId: workspace.workspaceId,
            sessionId: crypto.randomUUID(),
            agentPreset: preset === 'auto' ? 'compaction-count-auto' : 'compaction-count-manual',
          })
          ctx.uiWorkspace.openSession(sessionId)
          state.sessionId = sessionId
          return sessionId
        }
        state.openSession = (sessionId) => {
          ctx.uiWorkspace.openSession(sessionId)
          state.sessionId = sessionId
        }
        state.sessionIds = () => ctx.sessions.list.getSnapshot().ids
        state.setLocale = (locale) => { ctx.locale.setLocale(locale) }
        state.setTheme = (theme) => { ctx.theme.setTheme(theme) }
        state.error = null
        state.ready = true
        ctx.effect(() => () => {
          state.ready = false
          state.error = null
          state.sessionId = null
          state.call = async () => { throw new Error('compaction-count fixture is disposed') }
          state.create = async () => { throw new Error('compaction-count fixture is disposed') }
          state.openSession = () => { throw new Error('compaction-count fixture is disposed') }
          state.sessionIds = () => []
          state.setLocale = () => { throw new Error('compaction-count fixture is disposed') }
          state.setTheme = () => { throw new Error('compaction-count fixture is disposed') }
        }, 'compaction-count fixture: bridge')
      },
    }
  },
})
