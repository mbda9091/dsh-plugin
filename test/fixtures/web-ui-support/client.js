window.__DSH_WEB_UI_SUPPORT__ = { applied: false, error: null }
window.__ModuleLoader__.load({
  id: '@mbda9091/web-ui-support',
  factory() {
    return { inject: ['workspaces', 'uiWorkspace', 'configForms', 'locale'], apply(ctx) {
      const state = window.__DSH_WEB_UI_SUPPORT__
      const language = ctx.configForms.get('locale')
      state.localeConfirmed = id => {
        const form = language.getSnapshot()
        return form.status === 'ready' && form.value?.preference === id && ctx.locale.getSnapshot().active === id
      }
      state.applied = true
      state.openSession = id => ctx.get('uiWorkspace').openSession(id)
      state.openWorkspace = async path => {
        try {
          const workspace = await ctx.get('workspaces').create({ path })
          const sessionId = await ctx.get('uiWorkspace').connectWorkspace(workspace.workspaceId)
          const response = await fetch(new URL('api/web-ui-support/seed', document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
          if (!response.ok) throw new Error(`seed: ${response.status}`)
          state.sessionId = sessionId
          ctx.get('uiWorkspace').openSession(sessionId)
        } catch (e) { state.error = String(e) }
      }
    } }
  },
})
