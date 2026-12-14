/**
 * Minimal manual A11 lifecycle for the final notify-web tarball.
 *
 * This is control-plane glue only: it installs the fixed batch into a fresh
 * temporary profile, serves it on a random loopback port, prepares two
 * synthetic Sessions through the real fixture UI, writes a private ready file,
 * and keeps the owned server alive until a human writes finish.json. It never
 * replaces Notification, ServiceWorker or WebLocks, never triggers a notify
 * action, and never treats its own lifecycle as OS evidence.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, watch, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import type { Page } from 'playwright-core'
import { loadArtifacts } from '../../../../../scripts/.build/core/artifacts.js'
import { configuredDsh, loadCommandContext } from '../../../../../scripts/.build/core/command-context.js'
import { declaredDshVersion } from '../../../../../scripts/.build/core/toolchain.js'
import { repoRoot } from '../../../../../scripts/.build/core/repo.js'
import type { WebHarness } from '../../../../../scripts/.build/core/test-contract.js'
import { ensurePnpmShim, initProfile, runDsh, serveAndCheck } from '../../../common/harness/web.js'

declare global {
  interface Window {
    __DSH_WEB_HELLO__?: {
      registered?: boolean
      error?: string | null
      sessionId?: string
      openWorkspace(path: string): Promise<void>
      openSession(sessionId: string): Promise<void>
    }
  }
}

const PACKAGE = '@mbda9091/notify-web'
const VERSION = '3.0.0'
const SDK = declaredDshVersion(repoRoot)
const LIVE_ROOT = '.tmp/native-a11'

interface SessionInfo {
  readonly id: string
  readonly path: string
}

interface ReadyFile {
  readonly version: 1
  readonly createdAt: string
  readonly origin: string
  /** Temporary authenticated URL; this file is mode 0600 inside .tmp. */
  readonly authUrl: string
  readonly runDir: string
  readonly home: string
  readonly manifest: { readonly path: string; readonly sha256: string; readonly batch: string }
  readonly artifact: { readonly name: string; readonly version: string; readonly sha256: string; readonly sdk: string }
  readonly sessions: { readonly A: SessionInfo; readonly B: SessionInfo }
  readonly finishFile: string
  readonly note: string
}

/** Parse the explicit live acceptance arguments. */
function argumentsOf(argv: readonly string[]): { manifest: string; pnpmScript?: string } {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      live: { type: 'boolean', default: false },
      manifest: { type: 'string' },
      'pnpm-script': { type: 'string' },
    },
    allowPositionals: false,
  })
  if (!values.live) throw new Error('Pass --live for the explicit manual A11 acceptance')
  if (typeof values.manifest !== 'string') throw new Error('Pass --manifest <final notify-web batch manifest>')
  return {
    manifest: values.manifest,
    ...(typeof values['pnpm-script'] === 'string' ? { pnpmScript: values['pnpm-script'] } : {}),
  }
}

/** Resolve the managed Chromium used only to prepare synthetic Sessions. */
function browserExecutable(): string | undefined {
  if (process.env.DSH_E2E_BROWSER === 'chromium') return undefined
  if (typeof process.env.CHROME_PATH === 'string' && process.env.CHROME_PATH.length > 0) return process.env.CHROME_PATH
  throw new Error('set DSH_E2E_BROWSER=chromium or CHROME_PATH to prepare the synthetic Sessions')
}

/** Create one fixture Session through the real workspace controller. */
async function createSession(page: Page, label: string, path: string): Promise<SessionInfo> {
  mkdirSync(path, { recursive: true })
  const previous = await page.evaluate(() => window.__DSH_WEB_HELLO__?.sessionId ?? null)
  await page.evaluate(workspace => window.__DSH_WEB_HELLO__!.openWorkspace(workspace), path)
  try {
    await page.waitForFunction(previousId => {
      const state = window.__DSH_WEB_HELLO__
      return state?.error === null && typeof state?.sessionId === 'string' && state.sessionId !== previousId
    }, previous)
  } catch (error) {
    const reason = await page.evaluate(() => window.__DSH_WEB_HELLO__?.error ?? 'fixture session creation timed out')
    throw new Error(`cannot create ${label}: ${reason}`, { cause: error })
  }
  const id = await page.evaluate(() => window.__DSH_WEB_HELLO__?.sessionId)
  if (typeof id !== 'string' || id.length === 0) throw new Error(`${label} has no Session id`)
  await page.getByTestId('web-hello').waitFor({ state: 'visible' })
  return { id, path }
}

/**
 * Prepare QA-A/QA-B against the live temporary Web URL. This browser is only
 * a setup client; it is closed before the user opens Windows Edge.
 */
async function prepareSessions(authUrl: string, workspaces: string): Promise<{ A: SessionInfo; B: SessionInfo }> {
  const executablePath = browserExecutable()
  const browser = await chromium.launch({ headless: true, ...(executablePath === undefined ? {} : { executablePath }) })
  try {
    const browserContext = await browser.newContext({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 1000 } })
    try {
      const page = await browserContext.newPage()
      page.setDefaultTimeout(15_000)
      page.setDefaultNavigationTimeout(30_000)
      await page.goto(authUrl, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => window.__DSH_WEB_HELLO__?.registered === true)
      const login = page.getByRole('dialog', { name: /Get started|开始使用/ })
      if (await login.isVisible().catch(() => false)) {
        await login.getByRole('button', { name: /Close|关闭/, exact: true }).click()
        await login.waitFor({ state: 'hidden' })
      }
      const A = await createSession(page, 'QA-A', join(workspaces, 'QA-A'))
      const B = await createSession(page, 'QA-B', join(workspaces, 'QA-B'))
      return { A, B }
    } finally {
      await browserContext.close()
    }
  } finally {
    await browser.close()
  }
}

/** Watch the control directory for the main's atomic finish.json rename. */
function waitForFinish(path: string, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(new Error('interrupted before finish.json'))
  if (existsSync(path)) return Promise.resolve()
  return new Promise<void>((resolvePromise, reject) => {
    let settled = false
    const watcher = watch(dirname(path), (_event, name) => {
      if (name !== basename(path) || !existsSync(path)) return
      cleanup()
      resolvePromise()
    })
    const cleanup = (): void => {
      if (settled) return
      settled = true
      watcher.close()
      signal?.removeEventListener('abort', abort)
    }
    const abort = (): void => {
      cleanup()
      reject(new Error('interrupted before finish.json'))
    }
    watcher.on('error', error => {
      cleanup()
      reject(error)
    })
    signal?.addEventListener('abort', abort, { once: true })
    // Re-check after the watcher is attached so an already-renamed file or a
    // rename between the first check and watch setup is not missed.
    if (existsSync(path)) {
      cleanup()
      resolvePromise()
    }
  })
}

/**
 * Run the manual A11 lifecycle. A successful return means only that the
 * server was stopped after finish.json; it is not an OS/A11 pass.
 */
export async function runLive(argv: readonly string[]): Promise<number> {
  const options = argumentsOf(argv)
  const root = repoRoot
  const set = loadArtifacts(root, options.manifest)
  const item = set.manifest.packages.find(entry => entry.name === PACKAGE)
  if (item === undefined) throw new Error(`manifest does not contain ${PACKAGE}`)
  if (item.version !== VERSION) throw new Error(`${PACKAGE} version ${item.version} is not ${VERSION}`)
  const sdk = set.manifest.tools.dsh
  if (sdk !== SDK) throw new Error(`manifest SDK ${String(sdk)} is not ${SDK}`)
  if (!item.surfaces.includes('web')) throw new Error(`${PACKAGE} is not a Web artifact`)
  const tarball = join(dirname(set.path), item.path)
  const fixture = join(root, 'test/fixtures/common/web-hello')
  if (!existsSync(tarball)) throw new Error(`fixed tarball is missing: ${tarball}`)
  if (!existsSync(fixture)) throw new Error(`web-hello fixture is missing: ${fixture}`)

  const liveRoot = join(root, LIVE_ROOT)
  mkdirSync(liveRoot, { recursive: true })
  const runDir = mkdtempSync(join(liveRoot, 'run-'))
  const home = join(runDir, 'home')
  const workspaces = join(runDir, 'workspaces')
  const logDir = join(runDir, 'logs')
  for (const directory of [home, workspaces, logDir]) mkdirSync(directory, { recursive: true })

  const settings = loadCommandContext(options.pnpmScript === undefined ? {} : { pnpmScript: options.pnpmScript }, root, process.env, 'test')
  const controller = new AbortController()
  const context: WebHarness = {
    settings,
    runner: configuredDsh(settings, true),
    home,
    runDir,
    logDir,
    options: { timeoutMs: 180_000 },
    signal: controller.signal,
  }
  let signalCode: 130 | 143 | undefined
  const onSignal = (signal: NodeJS.Signals): void => {
    signalCode = signal === 'SIGINT' ? 130 : 143
    controller.abort(new Error(`received ${signal}`))
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    ensurePnpmShim(context)
    await initProfile(context, 'profile-init', home)
    await runDsh(context, 'install-owner', ['plugin', '--profile', 'web', 'add', tarball], home)
    await runDsh(context, 'install-fixture', ['plugin', '--profile', 'web', 'add', fixture], home)
    const detail = await serveAndCheck(context, 'native-a11', async url => {
      const sessions = await prepareSessions(url, workspaces)
      const readyPath = join(runDir, 'ready.json')
      const finishFile = join(runDir, 'finish.json')
      const ready: ReadyFile = {
        version: 1,
        createdAt: new Date().toISOString(),
        origin: new URL(url).origin,
        authUrl: url,
        runDir,
        home,
        manifest: { path: set.path, sha256: set.hash, batch: set.manifest.batch },
        artifact: { name: item.name, version: item.version, sha256: item.sha256, sdk },
        sessions,
        finishFile,
        note: 'Manual Windows Edge A11 only. Write finish.json atomically after observing OS notifications; lifecycle exit is not a pass.',
      }
      writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`, { mode: 0o600 })
      chmodSync(readyPath, 0o600)
      console.log(`native a11 ready file: ${readyPath}`)
      console.log(`native a11 origin: ${ready.origin}`)
      console.log(`native a11 sessions: QA-A=${sessions.A.id} QA-B=${sessions.B.id}`)
      console.log(`native a11 artifact: ${item.name}@${item.version} sha256=${item.sha256} sdk=${sdk}`)
      console.log(`native a11 awaiting manual finish file: ${finishFile}`)
      await waitForFinish(finishFile, controller.signal)
      return `manual finish observed; ready ${readyPath}`
    })
    console.log(`native a11 lifecycle: ${detail}`)
    return signalCode ?? 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return signalCode ?? 1
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}
