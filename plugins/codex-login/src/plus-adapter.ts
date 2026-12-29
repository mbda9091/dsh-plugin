import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import { APP_IDENTITY, attributionHeaders, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import llm from '@deepseek-ai/dsh-llm/package.json' with { type: 'json' }
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiAdapterOptions, PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import { closeOpenAICodexWebSocketSessions } from '@earendil-works/pi-ai/api/openai-codex-responses'
import type { Provider, SimpleStreamOptions } from '@earendil-works/pi-ai'
import { PROVIDER } from './environment.js'
import { plusAuth } from './plus-auth.js'
import { fastTier, PLUS } from './tiers.js'

const NAME = 'Codex Plus'
const ROUTING = 'x-codex-routing-hint'

// Match the scope of the bundled SDK's socket cache, across both tiers and profile rebuilds.
// The SDK keys sockets by session and account, not by handshake headers.
const activeRoutes = new Map<string, { hint: string; count: number }>()
const idleHints = new Map<string, string>()

function withSocketRoute(options: SimpleStreamOptions, hint: string,
  send: (options: SimpleStreamOptions) => ReturnType<Provider['streamSimple']>) {
  const id = options.sessionId
  if (!id || options.cacheRetention === 'none' || options.transport === 'sse') return send(options)

  const active = activeRoutes.get(id)
  if (active && active.hint !== hint) return send({ ...options, transport: 'sse' })
  if (!active) {
    // Unknown (including evicted) hints must not authorize reuse. Never close a busy session.
    if (idleHints.get(id) !== hint) closeOpenAICodexWebSocketSessions(id)
    idleHints.delete(id)
  }
  const route = active ?? { hint, count: 0 }
  route.count++
  activeRoutes.set(id, route)
  const release = () => {
    if (--route.count) return
    activeRoutes.delete(id)
    idleHints.set(id, hint)
    if (idleHints.size > 256) idleHints.delete(idleHints.keys().next().value!)
  }
  try {
    const stream = send(options)
    // Track SDK completion, not consumer cancellation: a socket can still be busy.
    void stream.result().then(release, release)
    return stream
  } catch (error) {
    release()
    throw error
  }
}

/** Keep the SDK's payload callback and reject another contributor's conflicting tier. */
export function streamSimple(base: Provider, fast: boolean): Provider['streamSimple'] {
  return (model, context, options) => {
    const tier = fast ? fastTier(model.id) : undefined
    const hint = `model=${model.id}` + (tier ? `;tier=${tier}` : '')
    for (const [key, value] of Object.entries(options?.headers ?? {})) {
      if (key.toLowerCase() === ROUTING && value !== hint) throw new Error('Conflicting Codex routing hint')
    }
    // The bundled LLM module sees our package.json, not the original DSH version.
    const identity = attributionHeaders({ ...APP_IDENTITY, version: llm.version })
    return withSocketRoute({
      ...options,
      headers: { ...options?.headers, ...identity, [ROUTING]: hint },
      async onPayload(body, target) {
        const replacement = await options?.onPayload?.(body, target)
        const payload = replacement === undefined ? body : replacement
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid Codex payload')
        if ('model' in payload && payload.model !== model.id) throw new Error('Conflicting Codex model')
        if ('service_tier' in payload && payload.service_tier !== tier) throw new Error('Conflicting Codex service tier')
        // Keep routing fields before large inputs, including on a replacement payload.
        return {
          ...('model' in payload && { model: payload.model }),
          ...('stream' in payload && { stream: payload.stream }),
          ...(tier && { service_tier: tier }),
          ...payload,
        }
      },
    }, hint, routed => base.streamSimple(model, context, routed))
  }
}

/** One externally visible adapter keeps replay, projection and checkpoint handling in DSH. */
class PlusAdapter extends PiAiAdapter {
  constructor(
    normal: PiAiAdapterOptions,
    private readonly fast: PiAiAdapter,
    private readonly useFast: (id: string) => boolean,
    private readonly active: () => boolean,
  ) { super(normal) }

  private accelerated(options: GenerateOptions): boolean {
    if (!this.active()) throw new Error('Codex Plus route changed; select the model again')
    return options.purpose !== 'session-title' && options.purpose !== 'timeline-report'
      && !!options.sessionId && fastTier(options.model) !== undefined && this.useFast(options.sessionId)
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const normal = await super.prepareCall(provider, model, signal)
    const fast = await this.fast.prepareCall(provider, model, signal)
    return { model: normal.model, stream: options => (this.accelerated(options) ? fast : normal).stream(options) }
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.accelerated(options) ? this.fast.stream(options) : super.stream(options)
  }
}

export function plusAdapter(
  ctx: Context, profile: PiAiProviderProfile, useFast: (id: string) => boolean, active: () => boolean,
  invalidGrant: () => void,
): { adapter: PiAiAdapter; modelIds: ReadonlySet<string> } {
  const resolved = resolveProfiles({ [PROVIDER]: profile }).get(PROVIDER)
  const base = resolved?.piProvider
  if (!resolved || !base?.auth.oauth || resolved.apiKeyEnv) throw new Error('Missing Codex OAuth route')
  const builtin = new Set(builtinModels().getModels(PROVIDER).map(model => model.id))
  const models = base.getModels().filter(model => builtin.has(model.id)
    && model.api === 'openai-codex-responses' && model.baseUrl === 'https://chatgpt.com/backend-api')
    .map(model => ({ ...model, provider: PLUS }))
  if (!models.length) throw new Error('No built-in Codex models')

  const auth = plusAuth(ctx, invalidGrant)
  const options = (fast: boolean): PiAiAdapterOptions => {
    const piProvider: Provider = {
      ...base, id: PLUS, name: NAME, getModels: () => models, streamSimple: streamSimple(base, fast),
    }
    const profiles = new Map([[PLUS, { ...resolved, provider: PLUS, displayName: NAME, piProvider }]])
    return {
      profiles: () => profiles,
      resolveApiKey: async () => undefined,
      auth,
      prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments, hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
      ),
      onReplayDegrade: ({ reason }) => ctx.logger.warn(`Codex Plus: using provider-neutral history (${reason})`),
      onThinkingOmitted: ({ count }) => ctx.logger.debug(`Codex Plus: omitted stale thinking from ${count} message(s)`),
    }
  }
  return {
    adapter: new PlusAdapter(options(false), new PiAiAdapter(options(true)), useFast, active),
    modelIds: new Set(models.map(model => model.id)),
  }
}
