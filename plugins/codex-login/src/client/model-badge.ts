import type { LlmModelBadgeTone } from '@deepseek-ai/dsh-llm'

/** Keep catalog badge semantics without importing the host's internal UI package. */
const tones: Record<LlmModelBadgeTone, { background: string; color: string }> = {
  neutral: { background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-secondary)' },
  info: { background: 'var(--dsw-alias-state-business-tertiary)', color: 'var(--dsw-alias-state-business-primary)' },
  success: { background: 'var(--dsw-alias-state-success-tertiary)', color: 'var(--dsw-alias-state-success-primary)' },
  warning: { background: 'var(--dsw-alias-state-warn-tertiary)', color: 'var(--dsw-alias-state-warn-label)' },
}

export function modelBadgeStyle(tone: LlmModelBadgeTone): Record<string, string> {
  return { fontSize: '11px', borderRadius: 'var(--dsw-radius-sm)', padding: '0 3px', ...tones[tone] }
}
