import { isRecord } from '../../../../../scripts/.build/shared/json.js'

export function roleContract(integrationProof: boolean) {
  return { fixtures: ['test/fixtures/plugins/role-agent/contract'], patch: [
    { id: 'web', config: { searchProvider: 'm5-test', fetchProvider: 'm5-test' } },
    { id: 'role-agent', config: { batchTurns: 2, maxAttempts: 1, reflection: { provider: 'role-contract', model: 'synthetic' } } },
    { id: 'role-agent-contract', config: { auditProof: true, m5Proof: true, integrationProof } },
  ] }
}

export const roleChecks: readonly string[] = [
  'dedicated-preset', 'scoped-persona', 'scoped-context', 'four-role-tools', 'ordinary-mode-unchanged', 'subagent-excluded',
  'durable-binding', 'synthetic-model-only', 'real-tool-execution-unavailable-not-empty', 'runtime-context-deduplicated',
  'durable-conversation-log', 'blank-mode-switch-in-and-out', 'standard-tool-parity', 'standard-schema-parity',
  'no-delegation-tools', 'native-files-search-shell', 'native-web-provider-contract', 'native-jobs-schedule',
  'native-skill-todo-goal-present-question', 'native-plan-isolation', 'reflection-audit-exact-log', 'reflection-audit-closed-reopen',
  'reflection-audit-no-reentry', 'revoked-tool-step-denied', 'source-feedback-correction',
]

export async function checkRoleContract(pageUrl: string, cookie: string, signal: AbortSignal): Promise<string[]> {
  const response = await fetch(new URL('api/role-agent-contract', pageUrl), { method: 'POST', headers: { cookie }, signal })
  const value: unknown = await response.json()
  const checks = isRecord(value) && value.status === 'passed' ? value.checks : undefined
  if (!response.ok || !Array.isArray(checks) || checks.length !== roleChecks.length || !roleChecks.every(c => checks.includes(c))) {
    throw new Error(`Role capability contract failed: ${JSON.stringify(value)}`)
  }
  return checks
}
