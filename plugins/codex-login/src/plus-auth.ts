import type { Context } from '@deepseek-ai/cordis'
import type { PiAiAdapterOptions } from '@deepseek-ai/dsh-llm-pi-ai'
import { authContextFrom, credentialStoreFrom } from '@deepseek-ai/dsh-llm-pi-ai/src/auth.ts'
import type { Credential, OAuthCredential } from '@earendil-works/pi-ai'
import { registerLazyOAuthFlows } from '@earendil-works/pi-ai/lazy-oauth'
import { PROVIDER } from './environment.js'
import { PLUS } from './tiers.js'

function subscription(credential: Credential | undefined): OAuthCredential {
  if (credential?.type !== 'oauth') throw new Error('Codex Plus requires a Codex subscription login')
  return credential
}

/** The private Models collections only perform inference; login and deletion stay native. */
export function plusAuth(ctx: Context, invalidGrant: () => void): PiAiAdapterOptions['auth'] {
  registerLazyOAuthFlows()
  const store = credentialStoreFrom(ctx)
  return {
    authContext: authContextFrom(ctx),
    credentials: {
      async read(id, options) {
        if (id !== PLUS) return undefined
        return subscription(await store.read(PROVIDER, options))
      },
      async modify(id, mutate, options) {
        if (id !== PLUS) throw new Error('Unknown Codex Plus credential')
        // Re-read inside DSH's native modifyRecord lock, never cache a refresh token.
        return store.modify(PROVIDER, async current => {
          const stored = subscription(current)
          try {
            const next = await mutate(stored)
            // Another stream may already have refreshed. Undefined means no change.
            return next === undefined ? undefined : subscription(next)
          } catch (error) {
            // pi-ai 1.12 wraps the token endpoint error, including its response body.
            // Only a definite rejection clears intent. Never forward the body to DSH.
            const cause = error instanceof Error ? error.cause : undefined
            if (cause instanceof Error && /^OpenAI Codex token refresh failed \(40[01]\): .*\binvalid_grant\b/s.test(cause.message)) {
              invalidGrant()
            }
            throw new Error('Codex Plus subscription refresh failed')
          }
        }, options)
      },
      async list() { return [] },
      async delete() { throw new Error('Sign out through Codex') },
    },
  }
}
