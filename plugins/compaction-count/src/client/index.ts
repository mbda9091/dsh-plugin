/**
 * Browser half of `@mbda9091/compaction-count`.
 *
 * The entry registers one read-only status-bar item in the host's existing
 * `conversation.composer.dock` list. It renders only the current Session's
 * projection value and never owns a Session, performs compaction, changes the
 * cache/context meters, or persists state. `undefined` means the projection
 * has not arrived (or the Host half is absent), so the item stays hidden; a
 * ready `0` renders normally.
 *
 * @module @mbda9091/compaction-count/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type { UseProjection } from '@deepseek-ai/dsh-api-session-controller/client'
import type { LocaleRuntime, TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ClientModuleLoaderTarget } from '@deepseek-ai/dsh-client-modules/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { COMPACTION_COUNT_PROJECTION_KEY } from '../projection-key.js'

/** Client locale namespace owned by this plugin. */
const NS = 'compaction-count'
type CountKey = 'count.one' | 'count.other'
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'compaction-count': CountKey }
}

/** Chinese copy; singular and plural read identically. */
const ZH: Record<CountKey, string> = {
  'count.one': '压缩 {count} 次',
  'count.other': '压缩 {count} 次',
}

/** English copy with the grammatical singular the host uses for counts. */
const EN: Record<CountKey, string> = {
  'count.one': '{count} compaction',
  'count.other': '{count} compactions',
}

/** Minimal React surface taken from the host module table, never installed. */
interface ReactElementLike {
  readonly type: string
}

interface ReactRuntime {
  createElement(type: string, props: Record<string, unknown> | null, ...children: string[]): ReactElementLike
}

/** Standard props supplied to a session-scoped dock entry. */
interface CompactionCountPillProps {
  /** Current Session identity, supplied by the standard session scope. */
  readonly sessionId: SessionId
  /** Session-scoped projection reader from the standard kit. */
  readonly useProjection: UseProjection
  /** Locale-bound translate seat for {@link NS}. */
  readonly t: TranslateNS<typeof NS>
}

/**
 * One non-interactive reading. The hook is session-scoped; React re-renders
 * with the next Session's binding, and a missing value hides the item rather
 * than showing a number that belongs to another conversation.
 */
function createCompactionCountPill(React: ReactRuntime) {
  return function CompactionCountPill({ sessionId, useProjection, t }: CompactionCountPillProps): ReactElementLike | null {
    const count = useProjection(COMPACTION_COUNT_PROJECTION_KEY)
    if (count === undefined) return null
    const label = t(count === 1 ? 'count.one' : 'count.other', { count: String(count) })
    return React.createElement('span', {
      'data-compaction-count': String(count),
      'data-session-id': sessionId,
      // Host secondary reading: same 20px row and tertiary label token as the
      // built-in cache/context statistics, without adding an interactive target.
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        boxSizing: 'border-box',
        padding: '1px 8px',
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
        lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      },
    }, label)
  }
}

/** Register the dictionaries and the dock entry on the Client fiber. */
function activate(ctx: Context, React: ReactRuntime): void {
  const locale = ctx.locale as LocaleRuntime
  ctx.effect(() => {
    const disposeZh = locale.register(NS, 'zh', ZH)
    const disposeEn = locale.register(NS, 'en', EN)
    return () => {
      disposeEn()
      disposeZh()
    }
  }, 'compaction-count: locale dictionaries')

  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock',
    id: 'compaction-count',
    order: 2,
    locale: NS,
  }, createCompactionCountPill(React)))
}

declare global {
  interface Window {
    readonly __ModuleLoader__: ClientModuleLoaderTarget
  }
}

window.__ModuleLoader__.load({
  id: '@mbda9091/compaction-count',
  factory(require) {
    const React = require('react') as ReactRuntime
    return {
      inject: ['slots', 'locale'],
      apply(ctx: Context) {
        activate(ctx, React)
      },
    }
  },
})
