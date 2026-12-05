/** Subscription percentages, never request-token counts or credential data. */
export interface QuotaWindow {
  usedPercent: number
  remainingPercent: number
  windowSeconds: number
  /** Unix time in milliseconds. */
  resetsAt: number
}

export type QuotaState = 'loading' | 'ready' | 'no-weekly-window' | 'signed-out'
  | 'auth-required' | 'unsupported' | 'unavailable'

export interface QuotaView {
  epoch: string
  generation: number
  state: QuotaState
  stale: boolean
  fetchedAt?: number
  retryAt?: number
  weekly?: QuotaWindow
  /** Ordinary subscription usage may be blocked independently of a weekly window. */
  allowed?: boolean
}

/** JSON boundaries are checked before becoming an internal model. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The weekly window is identified by duration, not primary/secondary position. */
export function parseQuota(value: unknown): Pick<QuotaView, 'state' | 'weekly' | 'allowed'> {
  if (!isRecord(value)) throw new Error('invalid-quota')
  const rate = value.rate_limit
  if (rate === null || rate === undefined) return { state: 'no-weekly-window' }
  if (!isRecord(rate)) throw new Error('invalid-quota')
  const allowed = typeof rate.allowed === 'boolean' ? rate.allowed : undefined
  const windows = [rate.primary_window, rate.secondary_window].filter(entry => entry != null)
  let weekly: QuotaWindow | undefined
  for (const entry of windows) {
    if (!isRecord(entry) || typeof entry.used_percent !== 'number' || !Number.isFinite(entry.used_percent)
      || entry.used_percent < 0 || entry.used_percent > 100
      || typeof entry.limit_window_seconds !== 'number' || !Number.isSafeInteger(entry.limit_window_seconds)
      || entry.limit_window_seconds <= 0 || typeof entry.reset_at !== 'number'
      || !Number.isSafeInteger(entry.reset_at) || entry.reset_at <= 0 || entry.reset_at > 8_640_000_000_000) {
      throw new Error('invalid-quota')
    }
    if (entry.limit_window_seconds === 604_800) {
      if (weekly) throw new Error('ambiguous-weekly-window')
      weekly = { usedPercent: entry.used_percent, remainingPercent: 100 - entry.used_percent,
        windowSeconds: entry.limit_window_seconds, resetsAt: entry.reset_at * 1000 }
    }
  }
  return { state: weekly ? 'ready' : 'no-weekly-window', ...(weekly ? { weekly } : {}),
    ...(allowed === undefined ? {} : { allowed }) }
}
