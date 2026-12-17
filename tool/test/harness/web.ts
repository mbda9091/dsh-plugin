import { UnconfirmedTestExit } from './failure.js'
import { diagnostic, DiagnosticError, withEvidence } from '../diagnostic.js'
import type { WebHarness } from '../test-contract.js'
import { readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { runToFilesAsync, sleep, startToFiles, stopOwnedTree, waitForHttp, waitForHttpClosed, waitForServerUrl } from '../../shared/exec.js'
import type { RunResult } from '../../shared/exec.js'
import { repoRoot } from '../../shared/root.js'
import { commandEnv, configuredPnpm, isolatedWebEnv } from '../../command-context.js'
import { writePnpmShim } from '../../shared/pnpm.js'
import { freshTestHome } from './isolation-paths.js'

const WEB_PROFILE = 'web'

/** Never accept an existing home or a symlink escaping the workspace scratch area. */
export function freshHome(runDir: string, requested?: string): string {
  return freshTestHome(repoRoot, runDir, requested)
}

export function childEnv(context: WebHarness, home: string): NodeJS.ProcessEnv {
  const env = isolatedWebEnv({
    ...commandEnv(context.settings),
    ...context.runner.env,
  }, home)
  if (context.pnpmDir !== undefined) {
    env['PATH'] = env['PATH'] === undefined ? context.pnpmDir : `${context.pnpmDir}${delimiter}${env['PATH']}`
  }
  return env
}

export async function runDsh(
  context: WebHarness,
  label: string,
  args: readonly string[],
  home: string,
  timeoutMs = context.options.timeoutMs,
): Promise<RunResult> {
  const result = await runToFilesAsync(context.runner.command, context.runner.build(args), {
    cwd: context.runDir,
    signal: context.signal,
    env: childEnv(context, home),
    timeoutMs,
    verbatim: context.runner.verbatim,
    stdoutPath: join(context.logDir, `${label}.out.log`),
    stderrPath: join(context.logDir, `${label}.err.log`),
  })
  if (result.timedOut || result.status !== 0) {
    const reason = result.timedOut ? `timed out after ${timeoutMs}ms` : `exit ${result.signal ?? result.status}`
    throw new DiagnosticError(withEvidence(`dsh ${label}: ${reason}`, context.runDir,
      ['err', 'out'].map(stream => join(context.logDir, `${label}.${stream}.log`))))
  }
  return result
}


/** Give the child CLI a pinned pnpm without touching the user's Corepack cache. */
export function ensurePnpmShim(context: WebHarness): string {
  const pnpm = configuredPnpm(context.settings)
  const binDir = join(context.runDir, 'bin')
  writePnpmShim(binDir, pnpm)
  context.pnpmDir = binDir
  return binDir
}

export async function initProfile(context: WebHarness, label: string, home: string): Promise<string> {
  const result = await runDsh(context, label, ['--profile', WEB_PROFILE, '--dump-config'], home)
  for (const expected of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']) {
    if (!result.stdout.includes(expected)) throw new Error(`shipped web profile is missing ${expected}`)
  }
  return 'shipped web profile assembled'
}


/** Never let a failed stop replace a prior callback error or lose the lock-retention signal. */
export async function withWebShutdown<T>(run: () => Promise<T>, stop: () => Promise<void>): Promise<T> {
  let primary: ErrorOptions | undefined
  try { return await run() }
  catch (error) { primary = { cause: error }; throw error }
  finally {
    try { await stop() }
    catch (error) { throw new UnconfirmedTestExit(`web/close · ${diagnostic(error)}`, primary) }
  }
}

export async function serveAndCheck(
  context: WebHarness,
  label: string,
  check: (url: string, stderr: string) => Promise<string>,
  home: string | undefined = context.home,
): Promise<string> {
  context.signal?.throwIfAborted()
  const stdoutPath = join(context.logDir, `${label}.web.out.log`)
  const stderrPath = join(context.logDir, `${label}.web.err.log`)
  const started = startToFiles(context.runner.command, context.runner.build([...(context.webPatch ? ['--profile', 'web', '--patch', context.webPatch] : ['web']), '--no-open', '--host', '127.0.0.1', '--port', '0']), {
    cwd: context.runDir,
    env: childEnv(context, home ?? context.home),
    verbatim: context.runner.verbatim,
    stdoutPath,
    stderrPath,
    ownProcessTree: true,
  })

  let url: string | undefined
  return withWebShutdown(async () => {
    try {
      url = await waitForServerUrl(started, { urlPattern: /dsh web:\s*(http:\/\/\S+)/, timeoutMs: context.options.timeoutMs, signal: context.signal })
      const status = await waitForHttp(url, context.options.timeoutMs, 300, context.signal)
      if (status !== 200) throw new Error(`GET ${url} returned ${status}, expected 200`)
      // Let loader warnings reach the captured stderr before checking activation.
      await sleep(500)
    } catch (error) {
      throw new DiagnosticError(withEvidence(`web/start · ${diagnostic(error)}`, context.runDir, [stderrPath, stdoutPath]))
    }
    const detail = await check(url, readTextSafe(stderrPath)).catch(error => {
      if (error instanceof DiagnosticError || error instanceof UnconfirmedTestExit) throw error
      throw new DiagnosticError(diagnostic(error))
    })
    context.signal?.throwIfAborted()
    return `${detail} (${url.replace(/\?.*$/, '')})`
  }, async () => {
    await stopOwnedTree(started.child)
    if (url !== undefined) {
      const clean = new URL(url)
      clean.search = ''
      await waitForHttpClosed(clean.href, 10_000)
    }
  })
}

function readTextSafe(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}
