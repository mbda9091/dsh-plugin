import type { CommandContext } from './command-context.js'
import type { DshRunner } from './dsh-cli.js'
import type { ArtifactSet } from './artifacts.js'

/** Data passed through the CLI/test-runtime boundary; no test execution here. */
export interface TestStep { name: string; ok: boolean; durationMs: number; detail?: string }
export interface TestReport {
  version: 1; kind: string; ok: boolean; runDir: string; home?: string; dsh?: string
  platform: string; node: string; startedAt: string; finishedAt: string
  cleanup: string; steps: TestStep[]; terminal?: boolean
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
export interface TestOptions { readonly kinds: readonly string[]; readonly build: boolean }
export type BuildTask = (input: { check: boolean }, settings: CommandContext) => Promise<number>
export type EnvironmentTask = (suite: string, keep: boolean, pnpmScript?: string, only?: string,
  onReport?: (path: string) => void, browser?: { browser?: string | undefined; browserPath?: string | null | undefined }) => Promise<number>
export interface CiTasks {
  runBuild: BuildTask
  prepareCiArtifacts: (settings: CommandContext) => Promise<ArtifactSet>
  runTest: (input: TestOptions, settings: CommandContext) => Promise<number>
  runTestEnv: EnvironmentTask
}
export interface L4Options {
  readonly keep: boolean
  readonly home?: string | undefined
  readonly skipTarball: boolean
  readonly timeoutMs?: number
  readonly artifacts?: ArtifactSet
  readonly hostCapabilityCheck?: HostCapabilityCheck
}
export interface L5Options { readonly suites: readonly string[]; readonly keep: boolean; readonly timeoutMs?: number; readonly artifacts?: ArtifactSet }
export interface CiOptions { readonly integration?: boolean; readonly noL5Reason?: string; readonly suites?: readonly string[]; readonly keep: boolean; readonly timeoutMs?: number }
export interface VerifyArtifactsOptions { integration?: boolean; suites?: readonly string[]; manifest: string; keep: boolean; check?: boolean }

export interface L5SuiteDefinition {
  owner: string; plugin: string; fixtures: string[]; fixtureNames: string[]; entry: string; compileBrowser: boolean
  format: 'array' | 'named'; baseline: string[]; fixture: string[]
}
export interface L5SuiteEvidence {
  id: string; owner: string; ownerVersion: string; ownerSha256?: string; installed: string[]; installedBundles: string[]
  report: TestReport; browser: { baseline?: unknown; fixture?: unknown }
}
export interface L5Report {
  version: 2; kind: 'l5'; ok: boolean; runDir: string; platform: string; node: string
  startedAt: string; finishedAt: string; cleanup: string; requestedSuites: string[]
  manifestSha256?: string; suites: L5SuiteEvidence[]
}

export interface L6Options { readonly keep: boolean; readonly timeoutMs?: number; readonly artifacts?: ArtifactSet }
export interface IntegrationMember { name: string; version: string; client: boolean; sha256?: string }
export interface IntegrationScenario { requires: string[]; checks: string[] }
export interface L6Report {
  version: 2; kind: 'l6'; ok: boolean; runDir: string; startedAt: string; finishedAt: string
  platform: string; node: string; target: { surface: string; platform: string }; host: string
  manifestSha256?: string; members: IntegrationMember[]; installedMembers: string[]
  installedBundles: string[]; installedFixtures: string[]; lifecycle: TestReport; browser?: unknown; cleanup: string
}
