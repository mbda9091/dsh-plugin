import type { CommandContext } from './command-context.js'
import type { DshRunner } from './dsh-cli.js'
import type { ArtifactSet } from './artifacts.js'

/** Data passed through the CLI/test-runtime boundary; no test execution here. */
export interface TestStep { name: string; ok: boolean; durationMs: number; detail?: string }
export interface TestReport {
  version: 1; kind: string; ok: boolean; runDir: string; home?: string; dsh?: string
  platform: string; node: string; startedAt: string; finishedAt: string
  cleanup: string; steps: TestStep[]
}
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
export type HostCapabilityCheck = (context: WebHarness, set: ArtifactSet) => Promise<string>
export interface L4Options {
  readonly keep: boolean
  readonly home?: string | undefined
  readonly skipTarball: boolean
  readonly timeoutMs?: number
  readonly artifacts?: ArtifactSet
  readonly hostCapabilityCheck?: HostCapabilityCheck
}
export interface L5Options { readonly keep: boolean; readonly timeoutMs?: number; readonly artifacts?: ArtifactSet }
export interface CiOptions { readonly keep: boolean; readonly timeoutMs?: number }
export interface VerifyArtifactsOptions { manifest: string; keep: boolean; check?: boolean }
