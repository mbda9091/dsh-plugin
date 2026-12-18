/** Test fixture: actual composer slot, host round-trip, and host locale service. */
window.__DSH_WEB_HELLO__ = {
  factory: false, applied: false, registered: false, error: null, slot: null,
  questionRequests: [], earlyObserver: false,
}

/** Copy actual JSON-shaped metadata without inventing fields the page did not receive. */
function questionIdentityRecord(request) {
  const raw = request.__notifyWeb
  const metadata = typeof raw === 'object' && raw !== null ? raw : undefined
  const wait = request.wait
  return {
    metadataPresent: metadata !== undefined,
    metadataKeys: metadata === undefined ? [] : Object.keys(metadata).sort(),
    protocol: typeof metadata?.protocol === 'number' ? metadata.protocol : null,
    hostEpoch: typeof metadata?.hostEpoch === 'string' ? metadata.hostEpoch : null,
    requestId: typeof metadata?.requestId === 'string' ? metadata.requestId : null,
    waitPresent: Object.prototype.hasOwnProperty.call(request, 'wait'),
    waitTimed: wait?.timed === true,
    waitCallId: typeof wait?.callId === 'string' ? wait.callId : null,
    next: { kind: 'pending' },
  }
}

/** JSON-safe copy of an observer-visible value. */
function jsonValue(value) {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? null : JSON.parse(text)
  } catch {
    return null
  }
}

/** Preserve the exact name/message/code of the delegated next() rejection. */
function errorInfo(error) {
  return {
    name: typeof error?.name === 'string' ? error.name : null,
    message: typeof error?.message === 'string' ? error.message : String(error),
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
  }
}

window.__ModuleLoader__.load({
  id: '@mbda9091/web-hello',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const state = window.__DSH_WEB_HELLO__
    state.factory = true
    return {
      // Phase one only needs Remote so this observer runs before the native
      // user-questions answerer; UI services activate in phase two.
      inject: ['remote'],
      apply(ctx) {
        const remote = ctx.get('remote')
        if (remote === undefined) throw new Error('[web-hello] Remote events are unavailable')
        const off = remote.$on('user-questions/request', function (request, next) {
          // Delegate first and synchronously; never wait for UI, HTTP, or answers.
          let result
          try {
            result = next()
          } catch (error) {
            const item = questionIdentityRecord(request)
            item.next = { kind: 'rejected', error: errorInfo(error) }
            state.questionRequests.push(item)
            throw error
          }
          // Record only the metadata this page actually received.
          const item = questionIdentityRecord(request)
          state.questionRequests.push(item)
          // Observe the delegated promise without replacing it or its value/error.
          Promise.resolve(result).then(value => {
            item.next = { kind: 'fulfilled', value: jsonValue(value) }
          }, error => {
            item.next = { kind: 'rejected', error: errorInfo(error) }
          })
          return result
        })
        if (typeof ctx.effect === 'function') ctx.effect(() => off, 'web-hello: early question observer')
        state.earlyObserver = true
        const activate = uiCtx => {
          state.applied = true
          state.fork = (sessionId, atSeq) => uiCtx.get('sessions').fork({ sessionId, atSeq })
          state.ids = () => uiCtx.get('sessions').list.getSnapshot().ids
          state.main = () => Object.entries(uiCtx.get('sessions').list.getSnapshot().byId)
            .filter(([, row]) => row.retainedBy.mainView > 0).map(([id]) => id)
          // Test setup uses the real controllers, avoiding a native folder picker in CI.
          state.openWorkspace = async (path) => {
            try {
              const workspace = await uiCtx.get('workspaces').create({ path })
              const sessionId = await uiCtx.get('uiWorkspace').connectWorkspace(workspace.workspaceId)
              const response = await fetch(new URL('api/web-hello/seed', document.baseURI), {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }),
              })
              if (!response.ok) throw new Error(`seed: ${response.status} ${await response.text()}`)
              await state.openSession(sessionId)
            } catch (error) {
              state.error = error instanceof Error ? error.message : String(error)
            }
          }
          // Select an existing session through the real UI navigation service.
          state.openSession = async (sessionId) => {
            // Registration precedes the initial catalog frame on a newly opened tab.
            const list = uiCtx.get('sessions').list
            const known = () => {
              const current = list.getSnapshot()
              return current.phase === 'ready' && current.byId[sessionId] !== undefined
            }
            if (!known()) {
              let off, timer
              try {
                await new Promise((resolve, reject) => {
                  timer = setTimeout(() => reject(new Error('fixture session missing from catalog')), 10000)
                  const inspect = () => { if (known()) resolve() }
                  off = list.subscribe(inspect)
                  inspect()
                })
              } finally {
                clearTimeout(timer)
                off?.()
              }
            }
            uiCtx.get('uiWorkspace').openSession(sessionId)
            state.sessionId = sessionId
          }
          const locale = uiCtx.get('locale')
          const t = locale.bind('web-hello')
          uiCtx.effect(() => locale.register('web-hello', {
            en: { label: 'Host echo', send: 'Send to Host', waiting: 'Waiting', failed: 'Failed' },
            zh: { label: '主机回声', send: '发送到主机', waiting: '等待中', failed: '失败' },
          }))
          function WebHello() {
            React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot())
            const [text, setText] = React.useState('')
            const [result, setResult] = React.useState('')
            async function send() {
              setResult(t('waiting'))
              try {
                const response = await fetch(new URL('api/web-hello/echo', document.baseURI), {
                  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
                })
                if (!response.ok) throw new Error(`echo: ${response.status}`)
                const data = await response.json()
                setResult(`${data.text} #${data.count}`)
              } catch (error) {
                console.error(error)
                setResult(t('failed'))
              }
            }
            return h('section', { 'data-testid': 'web-hello', style: {
              color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-base)',
              padding: 8, display: 'flex', gap: 8, alignItems: 'center',
            } },
            h('label', null, t('label'), h('input', { 'data-testid': 'web-hello-input', value: text, onChange: event => setText(event.target.value) })),
            h('button', { type: 'button', onClick: send }, t('send')),
            h('output', { 'data-testid': 'web-hello-result' }, result),
            h('button', { type: 'button', onClick: () => locale.setLocale('en') }, 'English'),
            h('button', { type: 'button', onClick: () => locale.setLocale('zh') }, '中文'))
          }
          // Only the notification suite exercises this synthetic echo panel.
          // Do not crowd the real plugins' dock in unrelated browser contexts.
          if (!window.__DSH_TEST_ECHO_PANEL__) return
          uiCtx.slots.inject('conversation.composer.dock', () => {
            const dispose = uiCtx.slots.register({ name: 'conversation.composer.dock', id: 'web-hello', order: 5 }, WebHello)
            state.registered = true
            state.slot = 'conversation.composer.dock'
            return () => { state.registered = false; dispose() }
          })
        }
        if (typeof ctx.inject === 'function') ctx.inject(['slots', 'locale', 'workspaces', 'uiWorkspace', 'sessions'], activate)
        else activate(ctx)
      },
    }
  },
})
