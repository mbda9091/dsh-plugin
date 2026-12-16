import type { CommandContext } from '../command-context.js'
import type { DshRunner } from '../shared/dsh-cli.js'

export interface WebHarness {
  readonly signal?: AbortSignal | undefined
  readonly settings: CommandContext
  readonly runner: DshRunner
  readonly home: string
  readonly runDir: string
  readonly logDir: string
  readonly options: { readonly timeoutMs: number }
  pnpmDir?: string | undefined
  webPatch?: string | undefined
}
