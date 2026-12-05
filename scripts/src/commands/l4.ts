import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configuredPnpm, loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import { fetchPage } from '../core/exec.js'
import { ensurePnpmShim, initProfile, runDsh, childEnv, serveAndCheck } from '../core/web-harness.js'
import type { WebHarness } from '../core/web-harness.js'
import { runToFilesAsync } from '../core/exec.js'
import { isRecord, readJson, stringArray } from '../core/json.js'
import { repoRoot } from '../core/repo.js'
import { runIsolatedTest } from '../core/test-run.js'
import type { TestReport } from '../core/test-run.js'
import type { ArtifactSet } from '../core/artifacts.js'
import { artifactPrerequisites, installArtifacts, checkArtifactInstallations, webArtifacts } from '../core/artifact-harness.js'
import { checkHostCapabilities } from '../core/host-capability.js'
import { checkRoleAgentCapability } from '../core/role-agent-capability.js'
import type { HostCapabilityCheck } from '../core/host-capability.js'
import { discoverPlugins } from '../core/plugins.js'
import type { Plugin } from '../core/plugins.js'
import { isTargetCompatible, resolveTarget } from '../core/targets.js'
import type { Target } from '../core/targets.js'

/**
 * L4: install into a disposable profile, then assert the loader's observable
 * state — no browser.
 *
 * The phases follow docs/testing-plan.md §4:
 *   1. a fresh workspace-local `DSH_HOME` assembles the shipped web profile;
 *   2. `link:` install puts a Web fixture and a real dual-target plugin in;
 *   3. `dsh web` serves HTTP 200 and its boot HTML contains the client module;
 *   4. a plugin whose declared target cannot match is reported as *failed*
 *      (`dsh: warning: N entry did not activate`), not silently ignored;
 *   5. the same plugin installed from a packed tarball is a real copy and still
 *      loads (`files`/`exports` are correct for the stable install mode).
 *
 * Everything the child prints goes to files (DSH's sandbox denies pipes), and
 * the server is a direct child so it can be stopped deterministically.
 */
export interface L4Options {
  readonly keep: boolean
  readonly home?: string | undefined
  readonly skipTarball: boolean
  readonly timeoutMs?: number
  readonly artifacts?: ArtifactSet
  readonly hostCapabilityCheck?: HostCapabilityCheck
}

interface Row {
  name: string
  disabled: boolean
}

const WEB_PROFILE = 'web'

/** Smoke-test candidates, filtered by their manifests rather than a second target matrix. */
export function selectL4Plugins(root: string = repoRoot, target: Target = resolveTarget({ surface: 'web' })): { links: Plugin[]; tarball: Plugin } {
  const plugins = discoverPlugins(root)
  const ids = ['notify-web', ...['role-agent', 'codex-login'].filter(id => plugins.some(p => p.dirName === id))]
  const links = ids.flatMap(id => {
    const plugin = plugins.find(plugin => plugin.dirName === id)
    if (!plugin) throw new Error(`L4 smoke plugin manifest is missing: ${id}`)
    return isTargetCompatible(plugin, target) ? [plugin] : []
  })
  // The link phase also checks notify-web's client module and authenticated SSE.
  if (!links.some(plugin => plugin.dirName === 'notify-web')) throw new Error(`L4 requires notify-web support for ${target.surface}/${target.platform}`)
  const tarball = links[0]
  if (!tarball) throw new Error(`no L4 tarball plugin supports ${target.surface}/${target.platform}`)
  return { links, tarball }
}

export async function runL4(input: L4Options, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test'), onReport?: (report: TestReport) => void): Promise<number> {
  const options = { ...input, timeoutMs: input.timeoutMs ?? settings.config.test.timeoutMs }
  return runIsolatedTest('l4', settings, options, async run => {
    const context: L4Context = { ...run, artifactDir: join(run.runDir, 'artifacts'), options }
    const step = run.step
    if (options.artifacts) {
      const artifacts = options.artifacts
      if (options.skipTarball) throw new Error('artifact mode cannot skip tarball checks')
      await step('package-contracts', async () => artifactPrerequisites(context, artifacts))
      await step('profile-init', () => initProfile(context, 'profile-init', context.home))
      await step('install-artifacts', async () => {
        const evidence = await installArtifacts(context, artifacts)
        const rows = parseRows(await dumpConfig(context, 'dump-artifacts', context.home))
        for (const item of webArtifacts(artifacts)) assertRow(rows, item.name.split('/').at(-1)!, item.name)
        return evidence
      })
      await step('host-capabilities', () => (options.hostCapabilityCheck ?? checkHostCapabilities)(context, artifacts))
      await step('web-artifacts', () => serveAndCheck(context, 'artifacts', async (url, stderr) => {
        const page = await fetchAuthorizedPage(url)
        if (/did not activate|@mbda9091\//.test(stderr)) throw new Error(`artifact activation failed: ${stderr}`)
        for (const item of webArtifacts(artifacts).filter(p => p.client)) if (!page.html.includes(item.name)) throw new Error(`missing client: ${item.name}`)
        if (artifacts.packages.has('@mbda9091/notify-web')) await checkSse(page.pageUrl, page.cookie)
        if (artifacts.packages.has('@mbda9091/codex-login')) await checkCodexLogin(page.pageUrl, page.cookie)
        checkArtifactInstallations(context, artifacts)
        return `HTTP, client modules and applicable SSE passed; manifest ${artifacts.hash}`
      }))
      return
    }
    await step('prerequisites', () => checkPrerequisites(context))
    await step('profile-init', () => initProfile(context, 'profile-init', context.home))
    await step('install-link', () => installLinks(context))
    if (selectL4Plugins().links.some(p => p.dirName === 'role-agent')) await step('role-agent-capability', async () => JSON.stringify(await checkRoleAgentCapability(context)))
    await step('web-link', () =>
      serveAndCheck(context, 'link', async (url, stderr) => {
        const page = await fetchAuthorizedPage(url)
        for (const module of ['@mbda9091/web-hello', '@mbda9091/notify-web']) {
          if (!page.html.includes(module)) throw new Error(`boot HTML is missing the ${module} client module`)
        }
        if (stderr.includes('did not activate')) throw new Error(`compatible plugins failed to activate:\n${stderr}`)
        if (/@mbda9091\//.test(stderr)) throw new Error(`unexpected @mbda9091 warning in server stderr:\n${stderr}`)
        const sse = await checkSse(page.pageUrl, page.cookie)
        if (selectL4Plugins().links.some(p => p.dirName === 'codex-login')) {
          if (!page.html.includes('@mbda9091/codex-login')) throw new Error('Codex client module is missing')
          await checkCodexLogin(page.pageUrl, page.cookie)
        }
        return `HTTP 200, boot HTML contains both client modules, no activation warnings, ${sse}`
      }),
    )
    await step('install-mismatch', () => installMismatch(context))
    await step('web-mismatch', () =>
      serveAndCheck(context, 'mismatch', async (url, stderr) => {
        if (!/entry did not activate/.test(stderr)) {
          throw new Error(`a target-mismatched plugin was not reported as failed; stderr:\n${stderr || '(empty)'}`)
        }
        if (!/target-mismatch/.test(stderr)) throw new Error(`failure does not name the plugin; stderr:\n${stderr}`)
        if (!/target mismatch/.test(stderr)) throw new Error(`failure does not explain the target mismatch; stderr:\n${stderr}`)
        const html = await fetchHtml(url)
        if (html === '') throw new Error('server did not serve the page')
        return 'failed row is reported by the loader and the server stays up'
      }),
    )
    if (!options.skipTarball) {
      await step('install-tarball', () => installTarball(context))
      await step('web-tarball', () =>
        serveAndCheck(
          context,
          'tarball',
          async (url, stderr) => {
            const html = await fetchHtml(url)
            if (html === '') throw new Error('server did not serve the page')
            if (stderr.includes('did not activate')) throw new Error(`tarball-installed plugin failed to activate:\n${stderr}`)
            return 'HTTP 200, tarball-installed plugin activates'
          },
          context.tarballHome,
        ),
      )
    }
  }, onReport)
}

/** Read-only native-service probe: never initiates account authorization. */
async function checkCodexLogin(pageUrl: string, cookie: string): Promise<void> {
  const usageUrl = new URL('api/codex-login/usage', pageUrl)
  const usageDenied = await fetch(usageUrl, { headers: { origin: usageUrl.origin } })
  if (![401, 403].includes(usageDenied.status)) throw new Error('Codex usage accepted an unauthenticated request')
  const usage = await fetch(usageUrl, { headers: { cookie, origin: usageUrl.origin } })
  const quota: unknown = await usage.json()
  if (usage.status !== 200 || usage.headers.get('cache-control') !== 'no-store' || !isRecord(quota)
    || !['signed-out', 'unsupported'].includes(String(quota.state)) || quota.weekly !== undefined) {
    throw new Error('Codex unauthenticated-account usage probe failed')
  }
  const url = new URL('api/codex-login/status', pageUrl)
  const denied = await fetch(url, { headers: { origin: url.origin } })
  if (![401, 403].includes(denied.status)) throw new Error('Codex route accepted an unauthenticated request')
  const response = await fetch(url, { headers: { cookie, origin: url.origin } })
  const status: unknown = await response.json()
  if (response.status !== 200 || !isRecord(status) || status.credential !== 'absent'
    || !['route-missing', 'ready'].includes(String(status.environment))) throw new Error('Codex native status probe failed')
  if (response.headers.get('cache-control') !== 'no-store') throw new Error('Codex status must disable caching')
}

interface L4Context extends WebHarness {
  readonly artifactDir: string
  readonly options: L4Options & { readonly timeoutMs: number }
  tarballHome?: string | undefined
}

async function checkPrerequisites(context: L4Context): Promise<string> {
  const required = [
    ...selectL4Plugins().links.map(plugin => join(plugin.dir, 'lib', 'index.js')),
    join(repoRoot, 'plugins', 'notify-web', 'lib', 'client.js'),
    join(repoRoot, 'test', 'fixtures', 'common', 'web-hello', 'client.js'),
    join(repoRoot, 'test', 'fixtures', 'common', 'target-mismatch', 'index.js'),
  ]
  for (const path of required) {
    if (!existsSync(path)) throw new Error(`missing ${path}; run node scripts/dev.mjs build first`)
  }
  ensurePnpmShim(context)
  return 'built plugin and fixtures are present; pnpm shim ready'
}

/** Install through the manager, then check both manifest and composed rows. */
async function installLinks(context: L4Context): Promise<string> {
  const plugins = selectL4Plugins().links
  const targets = [
    join(repoRoot, 'test', 'fixtures', 'common', 'web-hello'),
    ...plugins.map(plugin => plugin.dir),
  ]
  for (const target of targets) {
    await runDsh(
      context,
      `install-link-${lastSegment(target)}`,
      ['plugin', '--profile', WEB_PROFILE, 'add', target],
      context.home,
      context.options.timeoutMs,
    )
  }

  const profile = readProfile(context.home)
  const dependencies = isRecord(profile['dependencies']) ? profile['dependencies'] : {}
  const bundles = readBundles(profile)
  for (const name of ['@mbda9091/web-hello', ...plugins.map(plugin => plugin.packageName)]) {
    const spec = dependencies[name]
    if (typeof spec !== 'string' || !spec.toLowerCase().startsWith('link:')) {
      throw new Error(`${name} is not a link: dependency (got ${JSON.stringify(spec)})`)
    }
    if (!bundles.includes(name)) throw new Error(`${name} is missing from dsh.profile.bundles`)
  }

  const rows = parseRows(await dumpConfig(context, 'dump-link', context.home))
  assertRow(rows, 'web-hello', '@mbda9091/web-hello')
  for (const plugin of plugins) assertRow(rows, plugin.dirName, plugin.packageName)
  return 'link install + rows enabled'
}

async function installMismatch(context: L4Context): Promise<string> {
  await runDsh(
    context,
    'install-mismatch',
    ['plugin', '--profile', WEB_PROFILE, 'add', join(repoRoot, 'test', 'fixtures', 'common', 'target-mismatch')],
    context.home,
    context.options.timeoutMs,
  )
  const rows = parseRows(await dumpConfig(context, 'dump-mismatch', context.home))
  assertRow(rows, 'target-mismatch', '@mbda9091/target-mismatch')
  return 'mismatched fixture installed; failure asserted at runtime'
}

async function installTarball(context: L4Context): Promise<string> {
  const plugin = selectL4Plugins().tarball
  const home = join(context.runDir, 'dsh-home-tarball')
  context.tarballHome = home
  await initProfile(context, 'profile-init-tarball', home)

  const pnpm = configuredPnpm(context.settings)
  const packDir = join(context.artifactDir, 'tarball')
  mkdirSync(packDir, { recursive: true })
  const pack = await runToFilesAsync(process.execPath, [pnpm, 'pack', '--pack-destination', packDir], {
    cwd: plugin.dir,
    signal: context.signal,
    env: childEnv(context, home),
    timeoutMs: context.options.timeoutMs,
    stdoutPath: join(context.logDir, 'pack.out.log'),
    stderrPath: join(context.logDir, 'pack.err.log'),
  })
  if (pack.status !== 0) {
    throw new Error(`pnpm pack exited with ${pack.status}\nstdout:\n${pack.stdout.trim()}\nstderr:\n${pack.stderr.trim()}`)
  }

  const tarballs = readdirSync(packDir)
    .filter((name) => name.endsWith('.tgz'))
    .map((name) => join(packDir, name))
  if (tarballs.length !== 1) throw new Error(`expected exactly one packed tarball in ${packDir}, found ${tarballs.length}`)
  const tarball = tarballs[0]
  if (tarball === undefined) throw new Error('packed tarball path is missing')

  await runDsh(context, 'install-tarball', ['plugin', '--profile', WEB_PROFILE, 'add', tarball], home, context.options.timeoutMs)

  const profile = readProfile(home)
  const dependencies = isRecord(profile['dependencies']) ? profile['dependencies'] : {}
  const spec = dependencies[plugin.packageName]
  if (typeof spec !== 'string' || !/\.tgz$/i.test(spec)) {
    throw new Error(`${plugin.packageName} is not installed from a tarball (got ${JSON.stringify(spec)})`)
  }
  if (!readBundles(profile).includes(plugin.packageName)) {
    throw new Error(`${plugin.packageName} is missing from dsh.profile.bundles`)
  }

  const installed = join(home, 'profiles', WEB_PROFILE, 'node_modules', ...plugin.packageName.split('/'))
  if (!existsSync(installed)) throw new Error(`tarball install did not create ${installed}`)
  if (lstatSync(installed).isSymbolicLink()) {
    throw new Error(`${installed} is still a link; the stable install did not copy files`)
  }

  assertRow(parseRows(await dumpConfig(context, 'dump-tarball', home)), plugin.dirName, plugin.packageName)
  return `${plugin.packageName} tarball install is a real copy (${lastSegment(tarball)})`
}

/** Start `dsh web`, run the assertions, then stop it and prove the port closed. */
async function dumpConfig(context: L4Context, label: string, home: string): Promise<string> {
  return (await runDsh(context, label, ['--profile', WEB_PROFILE, '--dump-config'], home)).stdout
}

function readProfile(home: string): Record<string, unknown> {
  const path = join(home, 'profiles', WEB_PROFILE, 'package.json')
  if (!existsSync(path)) throw new Error(`profile manifest not found: ${path}`)
  const manifest = readJson(path)
  if (!isRecord(manifest)) throw new Error(`profile manifest is not an object: ${path}`)
  return manifest
}

function readBundles(profile: Record<string, unknown>): string[] {
  const dsh = isRecord(profile['dsh']) ? profile['dsh'] : undefined
  const section = isRecord(dsh?.['profile']) ? dsh['profile'] : undefined
  return stringArray(section?.['bundles'])
}

/** Parse the flat loader rows printed by `--dump-config`. */
function parseRows(config: string): Map<string, Row> {
  const lines = config.split(/\r?\n/)
  const rows = new Map<string, Row>()
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*- id:\s*(\S+)\s*$/.exec(lines[index] ?? '')
    if (match === null) continue
    const id = match[1]
    if (id === undefined) continue

    let name = ''
    let disabled = false
    for (let inner = index + 1; inner < lines.length; inner += 1) {
      const line = lines[inner] ?? ''
      if (/^\s*- id:/.test(line) || /^#/.test(line)) break
      const nameMatch = /^\s+name:\s*'([^']*)'/.exec(line)
      if (nameMatch !== null) name = nameMatch[1] ?? ''
      if (/^\s+disabled:\s*true\s*$/.test(line)) disabled = true
    }
    rows.set(id, { name, disabled })
  }
  return rows
}

function assertRow(rows: Map<string, Row>, id: string, name: string): void {
  const row = rows.get(id)
  if (row === undefined) throw new Error(`loader row '${id}' is missing from --dump-config`)
  if (row.name !== name) {
    throw new Error(`loader row '${id}' has name ${JSON.stringify(row.name)}, expected ${JSON.stringify(name)}`)
  }
  if (row.disabled) throw new Error(`loader row '${id}' is disabled`)
}

async function fetchHtml(url: string): Promise<string> {
  const { status, html } = await fetchPage(url)
  if (status !== 200) throw new Error(`GET ${url} returned ${status}, expected 200`)
  return html
}

/**
 * Exchange the one-time launch token for the browser auth cookie and return the
 * authenticated page plus the cookie needed by a follow-up API request.
 *
 * @param url - launch URL printed by `dsh web`.
 * @returns the page body, authorized page URL, and cookie header.
 */
async function fetchAuthorizedPage(url: string): Promise<{ html: string; pageUrl: string; cookie: string }> {
  const signal = AbortSignal.timeout(10_000)
  const first = await fetch(url, { redirect: 'manual', signal })
  if (first.status < 300 || first.status >= 400) {
    const html = await first.text()
    if (first.status !== 200) throw new Error(`GET ${url} returned ${first.status}, expected 200 or a redirect`)
    return { html, pageUrl: url, cookie: '' }
  }
  const location = first.headers.get('location')
  const getSetCookie = first.headers.getSetCookie
  const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(first.headers) : []
  const cookie = cookies.map((entry) => entry.split(';')[0] ?? '').filter((entry) => entry !== '').join('; ')
  await first.text()
  const pageUrl = location === null ? url : new URL(location, url).href
  const second = await fetch(pageUrl, { headers: cookie === '' ? undefined : { cookie }, signal })
  if (second.status !== 200) throw new Error(`GET ${pageUrl} returned ${second.status}, expected 200`)
  return { html: await second.text(), pageUrl, cookie }
}

/**
 * Prove the real Connection route accepts the browser cookie and immediately
 * emits the SSE `sync` frame. This is not a browser notification test; it is the
 * transport/authentication half that L4 can exercise without a browser.
 *
 * @param pageUrl - authenticated page URL (no launch token required).
 * @param cookie - cookie header from {@link fetchAuthorizedPage}.
 * @returns a short assertion detail.
 */
async function checkSse(pageUrl: string, cookie: string): Promise<string> {
  const endpoint = new URL('api/notify-web/events', pageUrl)
  endpoint.searchParams.set('protocol', '3')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const anonymous = await fetch(endpoint, {
      signal: controller.signal,
      headers: { accept: 'text/event-stream' },
    })
    await anonymous.text()
    if (anonymous.status !== 401 && anonymous.status !== 403) {
      throw new Error(`unauthenticated GET ${endpoint.pathname} returned ${anonymous.status}, expected 401/403`)
    }
    const response = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        accept: 'text/event-stream',
        ...cookie === '' ? {} : { cookie },
      },
    })
    if (response.status !== 200) throw new Error(`GET ${endpoint.pathname} returned ${response.status}, expected 200`)
    if (!/\btext\/event-stream\b/.test(response.headers.get('content-type') ?? '')) {
      throw new Error(`GET ${endpoint.pathname} returned ${JSON.stringify(response.headers.get('content-type'))}, expected text/event-stream`)
    }
    if (response.body === null) throw new Error('notify-web SSE route returned no body')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    for (let chunk = 0; chunk < 10 && !text.includes('event: sync'); chunk += 1) {
      const { done, value } = await reader.read()
      if (done || value === undefined) break
      text += decoder.decode(value, { stream: true })
    }
    if (!text.includes('event: sync')) throw new Error(`notify-web SSE first frame is not sync: ${JSON.stringify(text.slice(0, 120))}`)
    await reader.cancel()
    return 'authenticated SSE route emitted sync'
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] ?? path
}
