import { readVerificationPolicy } from '../../../../../scripts/.build/core/verification-contract.js'
import { isRecord } from '../../../../../scripts/.build/core/json.js'

/** The Codex adapter's offline browser contract; online OAuth is separate. */
export const codexBrowserChecks = readVerificationPolicy().codexBrowserChecks

export function assertCodexBrowserReport(value: unknown, mode: 'baseline' | 'fixture'): void {
  if (!isRecord(value) || value.passed !== true || value.mode !== mode
    || JSON.stringify(value.checks) !== JSON.stringify(codexBrowserChecks[mode])) {
    throw new Error(`incomplete Codex ${mode} browser evidence`)
  }
}
