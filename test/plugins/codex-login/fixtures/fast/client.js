window.__ModuleLoader__.load({
  id: '@mbda9091/codex-fast-fixture',
  factory() {
    return {
      inject: ['modelDirectories'],
      apply(ctx) {
        const models = ctx.modelDirectories
        window.__CODEX_FAST_FIXTURE__ = {
          refresh: () => models.refreshCatalog(),
          selection: id => models.directoryFor(id).store.getSnapshot(),
        }
        ctx.effect(() => () => { delete window.__CODEX_FAST_FIXTURE__ })
      },
    }
  },
})
