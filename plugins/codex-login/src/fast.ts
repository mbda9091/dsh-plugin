import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-workspace'
import { LoginController, LoginError } from './controller.js'
import { KEY } from './environment.js'
import type { FastView } from './protocol.js'
import { isRecord } from './quota-protocol.js'
import { fastTier, PLUS } from './tiers.js'

interface Switch {
  model: string | undefined
  revision: number
  enabled: boolean
}

/** Only a live root may write. Never cache an executor's parent or copy its root's preference. */
export class FastController {
  private readonly switches = new Map<string, Switch>()
  private revision = 0
  private credentialRevision = 0
  private grant = false
  private rejected = false

  constructor(private readonly ctx: Context, private readonly login: LoginController, readonly owned: (model?: string) => boolean) {
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'model/selection' && event.type !== 'request/header') return
      const entry = this.switches.get(session.id)
      if (!entry) return
      const agent = this.ctx.get('agents')?.get(session.id)
      if (agent && this.syncModel(agent, entry)) login.notify()
    }, { global: true })
    ctx.on('agent/disposed', ({ agent }) => {
      const entry = this.switches.get(agent.id)
      if (entry) entry.revision = ++this.revision
    }, { global: true })
    ctx.on('workspace/session-deleted', ({ sessionIds }) => {
      for (const id of sessionIds) this.switches.delete(id)
    })
  }

  private root(id: string): Agent | undefined {
    const agent = this.ctx.get('agents')?.get(id as SessionId)
    if (!agent) return undefined
    try { return this.ctx.get('subagents')?.rootOf(agent) } catch { return undefined }
  }

  private syncModel(root: Agent, entry: Switch): boolean {
    const selection = root.model.current()
    const model = selection?.provider === PLUS && this.owned(selection.model) ? selection.model : undefined
    if (model === entry.model) return false
    entry.model = model
    if (!model || !fastTier(model)) entry.enabled = false
    entry.revision = ++this.revision
    return true
  }

  refreshModels(): void {
    for (const [id, entry] of this.switches) {
      const root = this.root(id)
      if (root?.id === id) this.syncModel(root, entry)
    }
  }

  ownershipChanged(): void {
    if (!this.owned()) this.clear()
    else {
      // A narrowed directory may also invalidate a currently unloaded root.
      for (const entry of this.switches.values()) {
        if (entry.model && !this.owned(entry.model)) entry.enabled = false
        entry.revision = ++this.revision
      }
    }
    this.login.notify()
  }

  clear(): void {
    // Keep the epoch-wide sequence: an old tab must never regain a valid write token.
    this.switches.clear()
  }

  private async readGrant(): Promise<boolean> {
    const record = await this.ctx.get('credentials')?.readRecord(KEY)
    if (record?.kind !== 'grant') return false
    const payload = record.payload
    // Do not retain tokens or reject a refreshable grant on the basis of age.
    return isRecord(payload) && payload.type === 'oauth'
      && typeof payload.access === 'string' && !!payload.access.trim()
      && typeof payload.refresh === 'string' && !!payload.refresh.trim()
      && typeof payload.expires === 'number' && Number.isSafeInteger(payload.expires) && payload.expires >= 0
  }

  private updateGrant(grant: boolean): void {
    if (grant === this.grant) return
    this.grant = grant
    this.clear()
  }

  invalidGrant(): void {
    // A failed refresh leaves the old OAuth payload in the native store.
    this.rejected = true
    this.clear()
    this.login.notify()
  }

  credentialChanged(): void {
    if (this.rejected) this.clear()
    this.rejected = false
    const revision = ++this.credentialRevision
    if (!this.switches.size) return
    // A grant-to-grant refresh leaves user intent intact. An unreadable record
    // is not evidence of a logout; native authorization still gates every call.
    void this.readGrant().then(grant => {
      if (revision === this.credentialRevision) this.updateGrant(grant)
    }, () => {})
  }

  /** Called synchronously at Plus stream dispatch, including child and auxiliary calls. */
  useFast(sessionId: string): boolean {
    if (!this.grant || !this.owned()) return false
    const root = this.root(sessionId)
    if (!root) return false
    const entry = this.switches.get(root.id)
    if (!entry) return false
    if (this.syncModel(root, entry)) this.login.notify()
    return entry.enabled
  }

  async state(epoch: string, sessionId: string, write?: Pick<FastView, 'revision' | 'enabled'>): Promise<FastView> {
    this.login.checkEpoch(epoch)
    if (this.root(sessionId)?.id !== sessionId) throw new LoginError('session-missing', 404)
    for (;;) {
      const revision = this.credentialRevision
      const grant = await this.readGrant()
      if (revision !== this.credentialRevision) continue
      this.updateGrant(grant)
      break
    }
    // No await between the authoritative checks, compare-and-set, and notification.
    this.login.checkEpoch(epoch)
    const root = this.root(sessionId)
    if (!root || root.id !== sessionId) throw new LoginError('session-missing', 404)
    let entry = this.switches.get(sessionId)
    if (!entry) {
      entry = { model: undefined, revision: ++this.revision, enabled: false }
      this.switches.set(sessionId, entry)
    }
    this.syncModel(root, entry)
    const reason = !entry.model ? 'unavailable'
      : !fastTier(entry.model) ? 'unsupported' : !this.grant || this.rejected ? 'auth-required' : undefined
    if (write) {
      if (write.revision !== entry.revision) throw new LoginError('stale-revision')
      if (write.enabled && reason) throw new LoginError(reason)
      entry.enabled = write.enabled
      entry.revision = ++this.revision
      this.login.notify()
    }
    return {
      epoch, sessionId, revision: entry.revision, enabled: entry.enabled,
      available: !reason, ...(reason ? { reason } : {}),
    }
  }
}
