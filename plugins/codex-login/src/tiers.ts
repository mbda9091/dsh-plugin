export const PLUS = 'codex-plus'

// Intersection with pi-ai 1.12.0. Recheck exact IDs when upgrading:
// https://github.com/openai/codex/blob/219674a394f68f29af6b2a10225c5bd176c9b74c/codex-rs/models-manager/models.json
const priorityModels = new Set([
  'gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra',
  'gpt-6-astra', 'gpt-6-luna', 'gpt-6-sol',
  'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra',
])

export function fastTier(model: string): 'priority' | undefined {
  return priorityModels.has(model) ? 'priority' : undefined
}
