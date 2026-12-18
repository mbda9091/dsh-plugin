import type { ArtifactSet } from '../pack/artifacts.js'
import { pathToFileURL } from 'node:url'
import type { WebHarness } from './test-contract.js'
import { fixturePath, hostEntry, type Scope } from './verification.js'
import { webArtifacts } from './harness/artifact-install.js'
import { runDsh } from './harness/web.js'
import { DiagnosticError, withEvidence } from './diagnostic.js'
import { join } from 'node:path'
import { fetchAuthorizedPage } from './host/http.js'
import { assertRow, parseRows } from './host/profile.js'

type Preparation = { fixtures: string[]; patch: { id: string; config: unknown }[] }
type Probe = {
  prepare?(all: boolean): Preparation
  check(url: string, cookie: string, signal: AbortSignal): Promise<unknown>
}

export async function prepareHost(scope: Scope, emitted: (file: string) => string) {
  const fixtures = new Set<string>(), patch: Preparation['patch'] = [], probes = new Map<string, Probe>()
  for (const id of scope.real) {
    const probe: Probe = await import(pathToFileURL(emitted(hostEntry(id))).href)
    if (typeof probe.check !== 'function') throw new Error(`missing Host check for ${id}`)
    probes.set(id, probe)
    if (!probe.prepare) continue
    const inputs = probe.prepare(scope.all)
    for (const path of inputs.fixtures) fixtures.add(fixturePath(id, path))
    patch.push(...inputs.patch)
  }
  return { fixtures: [...fixtures], patch, probes }
}

export interface HostContext extends WebHarness {
  rows: ReturnType<typeof parseRows>
  page: Awaited<ReturnType<typeof fetchAuthorizedPage>>
}

export async function readyHost(context: WebHarness, url: string, stderr: string): Promise<HostContext> {
  if (/did not activate|@mbda9091\//.test(stderr)) {
    const plugin = /@mbda9091\/[a-z0-9-]+/.exec(stderr)?.[0]
    throw new DiagnosticError(withEvidence(`artifact activation failed${plugin ? `: ${plugin}` : ''}`, context.runDir,
      [join(context.logDir, 'verification.web.err.log')]))
  }
  const args = ['--profile', 'web', ...(context.webPatch ? ['--patch', context.webPatch] : []), '--dump-config']
  const { stdout } = await runDsh(context, 'dump-artifacts', args, context.home)
  return { ...context, rows: parseRows(stdout), page: await fetchAuthorizedPage(url) }
}

function member(set: ArtifactSet, id: string) {
  const pkg = webArtifacts(set).find(item => item.name === `@mbda9091/${id}`)
  if (!pkg) throw new Error(`missing or incompatible Host target: ${id}`)
  return pkg
}

export async function checkLoad(context: HostContext, set: ArtifactSet, id: string): Promise<void> {
  const pkg = member(set, id)
  const content = set.packages.get(pkg.name)
  if (!content) throw new Error(`missing validated package: ${pkg.name}`)
  assertRow(context.rows, id, pkg.name, content.preset)
  if (pkg.client && !context.page.html.includes(pkg.name)) throw new Error(`missing client: ${pkg.name}`)
}

export async function checkHost(context: HostContext, probe: Probe): Promise<void> {
  const { pageUrl, cookie } = context.page
  const deadline = AbortSignal.timeout(Math.min(105000, context.options.timeoutMs))
  const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline
  signal.throwIfAborted()
  await probe.check(pageUrl, cookie, signal)
}
