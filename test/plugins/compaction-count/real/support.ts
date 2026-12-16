/**
 * Shared browser-side helpers for the compaction-count L5 suite and the A4
 * restart test. They only navigate the real UI, call the test fixture's
 * authenticated driver, and read the actual status-bar item.
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox } from 'playwright-core'
import type { Browser, Page } from 'playwright-core'

export interface FixtureEvent {
  readonly type: string
  readonly seq: number
  readonly time?: number
  readonly data?: Record<string, unknown>
  readonly surfaceOp?: unknown
  readonly sourceEventSeqs?: readonly number[]
}

export interface FixtureCall {
  readonly provider?: string
  readonly model?: string
  readonly purpose?: string
  readonly sessionId?: string
}

export interface CommandOutcome {
  readonly kind: string
  readonly text?: string
}

export interface FixtureEvidence {
  readonly sessionId: string
  readonly preset: string | null
  readonly live: boolean
  readonly seeded?: boolean
  readonly inheritedEventCount?: number
  readonly events: readonly FixtureEvent[]
  readonly projection?: number
  readonly asOfSeq?: number
  readonly projectionSeq?: number
  readonly calls?: readonly FixtureCall[]
  readonly command?: CommandOutcome | null
  readonly childId?: string
}

export interface CompactionTransaction {
  readonly id: string
  readonly start: FixtureEvent
  readonly summary: FixtureEvent
  readonly checkpoint: FixtureEvent
  readonly end: FixtureEvent
}

export interface FailedCompaction {
  readonly id: string
  readonly start: FixtureEvent
  readonly end: FixtureEvent
  readonly summary?: FixtureEvent
  readonly checkpoint?: FixtureEvent
}

interface FixtureBridge {
  readonly ready: boolean
  readonly error: string | null
  readonly sessionId: string | null
  call(action: string, body?: Record<string, unknown>): Promise<unknown>
  create(preset: 'manual' | 'auto', path: string): Promise<string>
  openSession(sessionId: string): void
  sessionIds(): readonly string[]
  setLocale(locale: 'en' | 'zh'): void
  setTheme(theme: 'light' | 'dark' | 'system'): void
}

declare global {
  interface Window {
    __COMPACTION_COUNT_FIXTURE__?: FixtureBridge
  }
}

export async function launchBrowser(env: NodeJS.ProcessEnv = process.env): Promise<Browser> {
  return env['DSH_E2E_BROWSER'] === 'firefox'
    ? await firefox.launch({ headless: true, executablePath: env['CHROME_PATH'] || undefined })
    : await chromium.launch({ headless: true, executablePath: env['CHROME_PATH'] || undefined })
}

export function collectBrowserErrors(page: Page, errors: string[]): void {
  page.on('pageerror', error => { errors.push(`pageerror: ${error.message}`) })
  page.on('console', message => {
    if (message.type() !== 'error') return
    const location = message.location().url
    const text = message.text()
    if (process.platform === 'linux'
      && location.includes('/open-in-app/icon/vscode')
      && text.includes('404')) return
    errors.push(`${location}: ${text}`)
  })
}

export async function openPage(page: Page, url: string, fixture: boolean): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const notice = page.getByRole('dialog', { name: 'Preview Notice' })
  await notice.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Continue', exact: true }).click()
  const onboarding = page.getByRole('dialog', { name: /Get started|开始使用/ })
  await onboarding.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await onboarding.isVisible()) await onboarding.getByRole('button', { name: /^(Close|关闭)$/ }).click()
  const sessions = page.getByRole('tree', { name: /Sessions|会话/, exact: true })
  await sessions.waitFor({ state: 'visible', timeout: 15_000 })
  if (fixture) await waitFixture(page)
}

export async function waitFixture(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__COMPACTION_COUNT_FIXTURE__?.ready === true)
  const error = await page.evaluate(() => window.__COMPACTION_COUNT_FIXTURE__?.error ?? null)
  assert.equal(error, null, 'fixture bridge failed')
}

export async function fixtureCall<T = FixtureEvidence>(
  page: Page,
  action: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const value = await page.evaluate(async ({ action, body }) => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    if (bridge === undefined) throw new Error('compaction-count fixture bridge is unavailable')
    return bridge.call(action, body)
  }, { action, body })
  return value as T
}

export async function createFixtureSession(page: Page, preset: 'manual' | 'auto'): Promise<string> {
  return page.evaluate(async ({ preset, path }) => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    if (bridge === undefined) throw new Error('compaction-count fixture bridge is unavailable')
    return bridge.create(preset, path)
  }, { preset, path: process.env.DSH_E2E_WORKSPACE! })
}

export async function openSession(page: Page, sessionId: string): Promise<void> {
  await page.waitForFunction(id => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    return bridge !== undefined && bridge.sessionIds().includes(id)
  }, sessionId, { timeout: 15_000 })
  await page.evaluate(id => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    if (bridge === undefined) throw new Error('compaction-count fixture bridge is unavailable')
    bridge.openSession(id)
  }, sessionId)
}

export async function sessionIds(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => window.__COMPACTION_COUNT_FIXTURE__?.sessionIds() ?? [])
}

export async function setLocale(page: Page, locale: 'en' | 'zh'): Promise<void> {
  const saved = page.waitForResponse(response => {
    const request = response.request()
    return new URL(response.url()).pathname === '/api/settings/mutate' && request.method() === 'POST'
  }, { timeout: 10_000 })
  await page.evaluate(value => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    if (bridge === undefined) throw new Error('compaction-count fixture bridge is unavailable')
    bridge.setLocale(value)
  }, locale)
  const response = await saved
  assert.equal(response.status(), 200, 'locale preference did not persist')
  await response.finished()
}

export async function setTheme(page: Page, theme: 'light' | 'dark' | 'system'): Promise<void> {
  await page.evaluate(value => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    if (bridge === undefined) throw new Error('compaction-count fixture bridge is unavailable')
    bridge.setTheme(value)
  }, theme)
}

export async function waitCount(page: Page, expected: number, sessionId?: string): Promise<string> {
  await page.waitForFunction(({ expected, sessionId }) => {
    const item = document.querySelector('[data-compaction-count]')
    if (item === null) return false
    if (item.getAttribute('data-compaction-count') !== String(expected)) return false
    return sessionId === undefined || item.getAttribute('data-session-id') === sessionId
  }, { expected, sessionId })
  const item = page.locator('[data-compaction-count]')
  assert.equal(await item.count(), 1)
  return (await item.innerText()).trim()
}

export async function expectHidden(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('[data-compaction-count]') === null)
}

export function compactionTransactions(events: readonly FixtureEvent[]): CompactionTransaction[] {
  const transactions = new Map<string, {
    start?: FixtureEvent
    summary?: FixtureEvent
    checkpoint?: FixtureEvent
    end?: FixtureEvent
  }>()
  for (const event of events) {
    if (event.type === 'compaction/start') {
      const id = String(event.data?.['compactionId'] ?? '')
      if (id !== '') transactions.set(id, { start: event })
      continue
    }
    if (event.type === 'compaction/summary') {
      const id = String(event.data?.['compactionId'] ?? '')
      const transaction = transactions.get(id)
      if (transaction !== undefined) transaction.summary = event
      continue
    }
    if (event.type === 'user/message') {
      const source = event.data?.['source'] as { kind?: unknown; compactionId?: unknown } | undefined
      const surfaceOp = event.surfaceOp as { op?: unknown } | undefined
      if (source?.kind !== 'compact-checkpoint' || surfaceOp?.op !== 'replace') continue
      const transaction = transactions.get(String(source.compactionId ?? ''))
      if (transaction !== undefined) transaction.checkpoint = event
      continue
    }
    if (event.type === 'compaction/end') {
      const id = String(event.data?.['compactionId'] ?? '')
      const transaction = transactions.get(id)
      if (transaction !== undefined) transaction.end = event
    }
  }
  const complete: CompactionTransaction[] = []
  for (const [id, transaction] of transactions) {
    if (transaction.start === undefined || transaction.summary === undefined
      || transaction.checkpoint === undefined || transaction.end === undefined
      || transaction.end.data?.['error'] !== undefined) continue
    const { start, summary, checkpoint, end } = transaction
    assert.ok(start.seq < summary.seq && summary.seq < checkpoint.seq && checkpoint.seq < end.seq,
      `compaction ${id} stages are out of order`)
    complete.push({ id, start, summary, checkpoint, end })
  }
  return complete
}

export function failedCompactions(events: readonly FixtureEvent[]): FailedCompaction[] {
  const starts = new Map<string, FixtureEvent>()
  const summaries = new Map<string, FixtureEvent>()
  const checkpoints = new Map<string, FixtureEvent>()
  const ends = new Map<string, FixtureEvent>()
  for (const event of events) {
    if (event.type === 'compaction/start') starts.set(String(event.data?.['compactionId'] ?? ''), event)
    if (event.type === 'compaction/summary') summaries.set(String(event.data?.['compactionId'] ?? ''), event)
    if (event.type === 'user/message') {
      const source = event.data?.['source'] as { kind?: unknown; compactionId?: unknown } | undefined
      const surfaceOp = event.surfaceOp as { op?: unknown } | undefined
      if (source?.kind === 'compact-checkpoint' && surfaceOp?.op === 'replace') {
        checkpoints.set(String(source.compactionId ?? ''), event)
      }
    }
    if (event.type === 'compaction/end') ends.set(String(event.data?.['compactionId'] ?? ''), event)
  }
  const failed: FailedCompaction[] = []
  for (const [id, end] of ends) {
    if (end.data?.['error'] === undefined) continue
    const start = starts.get(id)
    if (start === undefined) continue
    failed.push({ id, start, end, ...(summaries.has(id) ? { summary: summaries.get(id)! } : {}), ...(checkpoints.has(id) ? { checkpoint: checkpoints.get(id)! } : {}) })
  }
  return failed
}

export function assertCompactionEvidence(
  evidence: FixtureEvidence,
  expectedCompleted: number,
  expectedFailed = 0,
): CompactionTransaction[] {
  assert.equal(evidence.asOfSeq, evidence.events.at(-1)?.seq ?? -1, 'snapshot must cover the durable log')
  assert.equal(evidence.projectionSeq, evidence.asOfSeq, 'count must cover the full snapshot')
  const complete = compactionTransactions(evidence.events)
  const failed = failedCompactions(evidence.events)
  assert.equal(complete.length, expectedCompleted, `expected ${expectedCompleted} complete compaction(s), got ${complete.length}`)
  assert.equal(failed.length, expectedFailed, `expected ${expectedFailed} failed compaction(s), got ${failed.length}`)
  assert.equal(evidence.projection, expectedCompleted, 'Host projection count differs from complete transactions')
  return complete
}

export async function assertCountMatches(page: Page, evidence: FixtureEvidence, expected: number): Promise<string> {
  assert.equal(evidence.projection, expected, 'Host projection does not match the expected count')
  return waitCount(page, expected, evidence.sessionId)
}

export function evidenceDirectory(artifacts: string, name: string): string {
  const directory = join(artifacts, name)
  mkdirSync(directory, { recursive: true })
  return directory
}

export async function savePageEvidence(page: Page, artifacts: string, name: string): Promise<void> {
  const directory = evidenceDirectory(artifacts, name)
  await page.screenshot({ path: join(directory, 'page.png') }).catch(() => {})
  writeFileSync(join(directory, 'aria.txt'), await page.locator('body').ariaSnapshot().catch(() => 'page unavailable'))
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}
