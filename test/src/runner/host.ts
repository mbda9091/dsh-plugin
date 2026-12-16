import type { ArtifactSet } from '../../../scripts/.build/pack/artifacts.js'
import { isRecord } from '../../../scripts/.build/shared/json.js'
import type { WebHarness } from '../../../scripts/.build/test/test-contract.js'
import type { Scope } from '../../../scripts/.build/test/verification.js'
import { webArtifacts } from '../common/harness/artifact-install.js'
import { runDsh } from '../common/harness/web.js'
import { fetchAuthorizedPage } from '../common/l4/http.js'
import { assertRow, parseRows } from '../common/l4/profile.js'
import { checkCodexLogin } from '../plugins/codex-login/l4/routes.js'
import { checkSse } from '../plugins/notify-web/l4/sse.js'
import { checkRoleContract, roleContract } from '../plugins/role-agent/l4/capability.js'

export function prepareHost(scope: Scope) {
  return scope.real.includes('role-agent') ? roleContract(scope.all) : { fixtures: [], patch: [] }
}

export interface HostContext extends WebHarness {
  rows: ReturnType<typeof parseRows>
  page: Awaited<ReturnType<typeof fetchAuthorizedPage>>
}

export async function readyHost(context: WebHarness, url: string, stderr: string): Promise<HostContext> {
  if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`artifact activation failed: ${stderr}`)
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
  assertRow(context.rows, id, pkg.name)
  if (pkg.client && !context.page.html.includes(pkg.name)) throw new Error(`missing client: ${pkg.name}`)
}

export async function checkHost(context: HostContext, set: ArtifactSet, id: string): Promise<void> {
  const pkg = member(set, id)
  const { pageUrl, cookie } = context.page
  const deadline = AbortSignal.timeout(Math.min(105000, context.options.timeoutMs))
  const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline
  signal.throwIfAborted()
  if (!pkg.client && id === 'role-agent') await checkRoleContract(pageUrl, cookie, signal)
  else if (pkg.client && id === 'codex-login') await checkCodexLogin(pageUrl, cookie, signal)
  else if (pkg.client && id === 'notify-web') await checkSse(pageUrl, cookie, signal)
  else if (pkg.client && id === 'compaction-count') {
    const response = await fetch(new URL('api/compaction-count-fixture', pageUrl), {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ action: 'host-projection' }),
    })
    const data: unknown = await response.json()
    if (!response.ok || !isRecord(data) || data.live !== true || data.projection !== 0 ||
      typeof data.asOfSeq !== 'number' || data.projectionSeq !== data.asOfSeq) throw new Error(`invalid initial compaction projection: ${JSON.stringify(data)}`)
  } else throw new Error(`Host plugin lacks a capability adapter: ${pkg.name}`)
}
