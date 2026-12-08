import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import {
  assertCompactionEvidence,
  assertCountMatches,
  collectBrowserErrors,
  compactionTransactions,
  createFixtureSession,
  failedCompactions,
  evidenceDirectory,
  expectHidden,
  fixtureCall,
  launchBrowser,
  openPage,
  openSession,
  savePageEvidence,
  sessionIds,
  setLocale,
  setTheme,
  waitCount,
  writeJson,
} from './support.js'
import type { FixtureEvidence } from './support.js'

const url = process.env['DSH_E2E_URL']
const artifacts = process.env['DSH_E2E_ARTIFACTS']
const mode = process.env['DSH_E2E_MODE']
assert.ok(url && artifacts && (mode === 'baseline' || mode === 'fixture'), 'run through the compaction-count L5 suite')
mkdirSync(artifacts, { recursive: true })

const results: Array<{ name: string; ok: boolean }> = []
const errors: string[] = []
let browser: Browser | undefined
let context: BrowserContext | undefined
let page: Page | undefined

function pass(name: string): void {
  results.push({ name, ok: true })
  console.log(`PASS ${name}`)
}

async function labelledCount(): Promise<{ count: number; text: string; sessionId: string | null }> {
  assert.ok(page)
  const value = await page.evaluate(() => {
    const item = document.querySelector('[data-compaction-count]')
    return item === null ? null : {
      count: Number(item.getAttribute('data-compaction-count')),
      text: item.textContent?.trim() ?? '',
      sessionId: item.getAttribute('data-session-id'),
    }
  })
  assert.ok(value)
  return value
}

async function waitLocalizedCount(expected: number, locale: 'en' | 'zh'): Promise<void> {
  assert.ok(page)
  await page.waitForFunction(({ expected, locale }) => {
    const item = document.querySelector('[data-compaction-count]')
    if (item === null || item.getAttribute('data-compaction-count') !== String(expected)) return false
    const text = item.textContent?.trim() ?? ''
    return locale === 'zh' ? text === `压缩 ${expected} 次` : text === `${expected} compaction${expected === 1 ? '' : 's'}`
  }, { expected, locale })
}

async function createSession(preset: 'manual' | 'auto'): Promise<FixtureEvidence> {
  const sessionId = await createFixtureSession(page!, preset)
  await fixtureCall(page!, 'select', { sessionId })
  const evidence = await inspect(sessionId)
  assert.equal(evidence.projection, 0)
  await openSession(page!, sessionId)
  return evidence
}

async function turn(sessionId: string, label: string): Promise<FixtureEvidence> {
  return fixtureCall<FixtureEvidence>(page!, 'turn', {
    sessionId,
    text: `${label} ${'Synthetic padding for context pressure. '.repeat(6)}`,
  })
}

async function compact(sessionId: string): Promise<FixtureEvidence> {
  return fixtureCall<FixtureEvidence>(page!, 'compact', { sessionId })
}

async function inspect(sessionId: string): Promise<FixtureEvidence> {
  return fixtureCall<FixtureEvidence>(page!, 'inspect', { sessionId })
}

function turnEndSeq(evidence: FixtureEvidence, turnNumber: number): number {
  const event = evidence.events.find(item => item.type === 'turn/end' && item.data?.['turn'] === turnNumber)
  assert.ok(event, `turn ${turnNumber} has no turn/end event`)
  return event.seq
}

async function branchThroughUi(
  parent: string,
  cutSeq: number,
): Promise<{ childId: string; path: 'ui' | 'host'; reason?: string }> {
  assert.ok(page)
  const fallback = async (reason: string): Promise<{ childId: string; path: 'host'; reason: string }> => {
    const value = await fixtureCall<FixtureEvidence>(page!, 'fork', { sessionId: parent, atSeq: cutSeq })
    assert.ok(value.childId)
    return { childId: value.childId, path: 'host', reason }
  }
  const tail = page.locator('[data-turn-tail="2"]')
  if (await tail.count() === 0) {
    return fallback('the turn-2 reply tail is not rendered after later turns and the second compaction')
  }
  await tail.hover()
  const branch = tail.getByRole('button', { name: 'Branch into a new conversation' })
  if (await branch.count() === 0) {
    return fallback('the UI branch action is not rendered on the turn-2 reply tail')
  }
  if (await branch.getAttribute('aria-disabled') === 'true') {
    return fallback('the UI branch action is disabled by DSH because a later completed turn exists')
  }
  const before = await sessionIds(page)
  await branch.click()
  await page.waitForFunction(previous => {
    const bridge = window.__COMPACTION_COUNT_FIXTURE__
    return bridge !== undefined && bridge.sessionIds().length > previous.length
  }, [...before])
  const after = await sessionIds(page)
  const created = after.filter(id => !before.includes(id))
  assert.ok(created.length > 0, 'UI fork did not create a Session')
  for (const id of created) {
    const evidence = await inspect(id)
    if (evidence.seeded === true) return { childId: id, path: 'ui' }
  }
  throw new Error('UI fork created no seeded child Session')
}

async function statusBarOrder(): Promise<void> {
  assert.ok(page)
  const evidence = await page.evaluate(() => {
    const dock = document.querySelector('[data-composer-dock]')
    if (dock === null) return null
    const usage = dock.querySelector('[data-composer-stat="usage"]')
    const count = dock.querySelector('[data-compaction-count]')
    const buttons = [...dock.querySelectorAll('button[aria-haspopup="dialog"]')]
    const meter = buttons.find(button => button.closest('[data-composer-stat]') === null
      && (button.getAttribute('aria-label')?.includes('context') || button.getAttribute('aria-label')?.includes('上下文'))) ?? null
    if (usage === null || count === null || meter === null) return null
    const follows = (left: Element, right: Element): boolean =>
      Boolean(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING)
    const usageBox = usage.getBoundingClientRect()
    const countBox = count.getBoundingClientRect()
    const meterBox = meter.getBoundingClientRect()
    const row = (box: DOMRect): number => (box.top + box.bottom) / 2
    return {
      order: follows(usage, count) && follows(count, meter),
      sameRow: Math.abs(row(usageBox) - row(countBox)) < 8 && Math.abs(row(countBox) - row(meterBox)) < 8,
      visible: usageBox.width > 0 && countBox.width > 0 && meterBox.width > 0
        && usageBox.height > 0 && countBox.height > 0 && meterBox.height > 0,
      usageDialogButton: usage.querySelector('button[aria-haspopup="dialog"]') !== null,
      boxes: {
        usage: { left: usageBox.left, right: usageBox.right, top: usageBox.top, bottom: usageBox.bottom },
        count: { left: countBox.left, right: countBox.right, top: countBox.top, bottom: countBox.bottom },
        meter: { left: meterBox.left, right: meterBox.right, top: meterBox.top, bottom: meterBox.bottom },
      },
    }
  })
  assert.ok(evidence, 'usage pill, compaction count or context meter is missing')
  assert.equal(evidence.order, true, 'status-bar order is not usage -> count -> context meter')
  assert.equal(evidence.sameRow, true, 'status-bar entries are not on the same row')
  assert.equal(evidence.visible, true, 'a status-bar host control is not visible')
  assert.equal(evidence.usageDialogButton, true, 'the built-in usage/cache pill lost its native dialog button')
  writeJson(join(evidenceDirectory(artifacts!, '09-order-controls'), 'geometry.json'), evidence)

  const usageButton = page.locator('[data-composer-dock] [data-composer-stat="usage"] button[aria-haspopup="dialog"]')
  await usageButton.click()
  const usageDialog = page.getByRole('dialog', { name: /Token usage|Token 用量/ })
  await usageDialog.waitFor({ state: 'visible' })
  await savePageEvidence(page, artifacts!, '09-usage-dialog')
  await page.keyboard.press('Escape')
  await usageDialog.waitFor({ state: 'hidden' })

  const meterButton = page.locator('[data-composer-dock] button[aria-haspopup="dialog"]').last()
  await meterButton.click()
  const dialog = page.getByRole('dialog', { name: /context used|上下文已用/ })
  await dialog.waitFor({ state: 'visible' })
  await savePageEvidence(page, artifacts!, '09-context-dialog')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
}

async function narrowLayout(): Promise<void> {
  assert.ok(page)
  await page.setViewportSize({ width: 390, height: 900 })
  await page.waitForFunction(() => window.innerWidth === 390 && window.innerHeight === 900)
  const geometry = await page.evaluate(() => {
    const dock = document.querySelector('[data-composer-dock]')
    const item = document.querySelector('[data-compaction-count]')
    const usage = dock?.querySelector('[data-composer-stat="usage"]')
    const meter = [...(dock?.querySelectorAll('button[aria-haspopup="dialog"]') ?? [])]
      .find(button => button.closest('[data-composer-stat]') === null) ?? null
    if (dock == null || item == null || usage == null || meter == null) return null
    const itemBox = item.getBoundingClientRect()
    const usageBox = usage.getBoundingClientRect()
    const meterBox = meter.getBoundingClientRect()
    const row = (box: DOMRect): number => (box.top + box.bottom) / 2
    const inside = (box: DOMRect): boolean => box.width > 0 && box.height > 0
      && box.left >= 0 && box.right <= window.innerWidth + 1
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      sameRow: Math.abs(row(usageBox) - row(itemBox)) < 8 && Math.abs(row(itemBox) - row(meterBox)) < 8,
      order: Boolean(usage.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING)
        && Boolean(item.compareDocumentPosition(meter) & Node.DOCUMENT_POSITION_FOLLOWING),
      itemInside: inside(itemBox),
      usageInside: inside(usageBox),
      meterInside: inside(meterBox),
      dockInside: dock.getBoundingClientRect().left >= 0
        && dock.getBoundingClientRect().right <= window.innerWidth + 1,
      boxes: {
        usage: { left: usageBox.left, right: usageBox.right, top: usageBox.top, bottom: usageBox.bottom },
        count: { left: itemBox.left, right: itemBox.right, top: itemBox.top, bottom: itemBox.bottom },
        meter: { left: meterBox.left, right: meterBox.right, top: meterBox.top, bottom: meterBox.bottom },
      },
    }
  })
  assert.ok(geometry, 'narrow status bar is missing an entry')
  assert.equal(geometry.width, 390, 'narrow viewport is not 390px wide')
  assert.equal(geometry.height, 900, 'narrow viewport is not 900px tall')
  assert.equal(geometry.order, true, 'narrow status-bar order is not usage -> count -> context meter')
  assert.equal(geometry.sameRow, true, 'narrow status-bar entries are not on the same row')
  assert.equal(geometry.dockInside, true, 'composer dock overflows the 390px viewport')
  assert.equal(geometry.itemInside, true, 'compaction count overflows the 390px viewport')
  assert.equal(geometry.usageInside, true, 'the built-in usage/cache item overflows the 390px viewport')
  assert.equal(geometry.meterInside, true, 'the context meter overflows the 390px viewport')
  writeJson(join(evidenceDirectory(artifacts!, '12-narrow-390'), 'geometry.json'), geometry)
}

async function runFixture(): Promise<void> {
  assert.ok(page)
  await savePageEvidence(page, artifacts!, '00-initial')
  await expectHidden(page)
  pass('status-bar-hidden-no-session')

  // A2: a real native /compact command, then a real read-back of the durable
  // stages and the browser projection.
  const manual = await createSession('manual')
  await turn(manual.sessionId, 'Manual compaction turn 1.')
  await waitCount(page, 0, manual.sessionId)
  await turn(manual.sessionId, 'Manual compaction turn 2.')
  await turn(manual.sessionId, 'Manual compaction turn 3.')
  const manualCompacted = await compact(manual.sessionId)
  assert.equal(manualCompacted.command?.kind, 'success')
  assertCompactionEvidence(manualCompacted, 1, 0)
  const manualText = await assertCountMatches(page, manualCompacted, 1)
  assert.match(manualText, /1 compaction|压缩 1 次/)
  await savePageEvidence(page, artifacts!, '01-manual')
  writeJson(join(evidenceDirectory(artifacts!, '01-manual'), 'evidence.json'), manualCompacted)
  pass('manual-compact-count-and-events')

  // A2: automatic pressure uses the same real backend and checkpoint path.
  const auto = await createSession('auto')
  await turn(auto.sessionId, 'Automatic pressure first turn.')
  await waitCount(page, 0, auto.sessionId)
  const autoCompacted = await fixtureCall<FixtureEvidence>(page, 'auto', { sessionId: auto.sessionId, maxTurns: 6 })
  await savePageEvidence(page, artifacts!, '02-auto')
  writeJson(join(evidenceDirectory(artifacts!, '02-auto'), 'evidence.json'), autoCompacted)
  assertCompactionEvidence(autoCompacted, 1, failedCompactions(autoCompacted.events).length)
  await assertCountMatches(page, autoCompacted, 1)
  pass('automatic-pressure-count-and-events')

  // A2: no compactable history is a successful command with no transaction.
  const insufficient = await createSession('manual')
  const noHistory = await compact(insufficient.sessionId)
  assert.equal(noHistory.command?.kind, 'success')
  assert.match(noHistory.command?.text ?? '', /No compactable history yet|没有可压缩/)
  assertCompactionEvidence(noHistory, 0, 0)
  await turn(insufficient.sessionId, 'The first real turn after an empty compaction attempt.')
  await assertCountMatches(page, noHistory, 0)
  await savePageEvidence(page, artifacts!, '03-insufficient')
  pass('insufficient-history-keeps-zero')

  // A2: a deterministic summarizer failure leaves the count unchanged; the
  // failed end remains in the log and a later retry succeeds.
  const failing = await createSession('manual')
  await turn(failing.sessionId, 'Summary failure turn 1.')
  await waitCount(page, 0, failing.sessionId)
  await turn(failing.sessionId, 'Summary failure turn 2.')
  await turn(failing.sessionId, 'Summary failure turn 3.')
  await fixtureCall(page, 'summary-failure', { sessionId: failing.sessionId, fail: true })
  const failed = await compact(failing.sessionId)
  assert.equal(failed.command?.kind, 'error')
  assertCompactionEvidence(failed, 0, 1)
  await assertCountMatches(page, failed, 0)
  await fixtureCall(page, 'summary-failure', { sessionId: failing.sessionId, fail: false })
  const recovered = await compact(failing.sessionId)
  assert.equal(recovered.command?.kind, 'success')
  assertCompactionEvidence(recovered, 1, 1)
  await assertCountMatches(page, recovered, 1)
  await savePageEvidence(page, artifacts!, '04-summary-failure')
  writeJson(join(evidenceDirectory(artifacts!, '04-summary-failure'), 'failed.json'), failed)
  writeJson(join(evidenceDirectory(artifacts!, '04-summary-failure'), 'recovered.json'), recovered)
  pass('summary-failure-keeps-zero')

  // A3: the parent must finish BOTH compactions before the fork. The second
  // reply turn is the real cut; an independent third reply keeps the cut
  // outside the second compaction's selected tail.
  const parent = await createSession('manual')
  await turn(parent.sessionId, 'Parent turn before first compaction.')
  await waitCount(page, 0, parent.sessionId)
  const first = await compact(parent.sessionId)
  assertCompactionEvidence(first, 1, 0)
  await assertCountMatches(page, first, 1)
  const [firstTransaction] = compactionTransactions(first.events)
  assert.ok(firstTransaction)
  const beforeSecond = await turn(parent.sessionId, 'Parent reply used as the fork boundary.')
  const cutSeq = turnEndSeq(beforeSecond, 2)
  await turn(parent.sessionId, 'Parent independent reply after the fork boundary.')
  const second = await compact(parent.sessionId)
  assertCompactionEvidence(second, 2, 0)
  await waitCount(page, 2, parent.sessionId)
  const parentBeforeFork = await inspect(parent.sessionId)
  assertCompactionEvidence(parentBeforeFork, 2, 0)
  const transactions = compactionTransactions(parentBeforeFork.events)
  assert.equal(transactions.length, 2)
  const [completedFirst, completedSecond] = transactions
  assert.ok(completedFirst && completedSecond)
  assert.equal(completedFirst.id, firstTransaction.id)
  assert.ok(completedFirst.end.seq < cutSeq, 'the fork cut must follow the first compaction end')
  assert.ok(cutSeq < completedSecond.end.seq, 'the fork cut must precede the second compaction end')
  await savePageEvidence(page, artifacts!, '05-parent-before-fork')
  writeJson(join(evidenceDirectory(artifacts!, '05-parent-before-fork'), 'parent-before-fork.json'), {
    sessionId: parent.sessionId,
    cutSeq,
    firstEndSeq: completedFirst.end.seq,
    secondEndSeq: completedSecond.end.seq,
    projection: parentBeforeFork.projection,
    events: parentBeforeFork.events,
  })
  writeJson(join(evidenceDirectory(artifacts!, '05-parent-before-fork'), 'compactions.json'), {
    first: { id: completedFirst.id, start: completedFirst.start.seq, summary: completedFirst.summary.seq, checkpoint: completedFirst.checkpoint.seq, end: completedFirst.end.seq },
    second: { id: completedSecond.id, start: completedSecond.start.seq, summary: completedSecond.summary.seq, checkpoint: completedSecond.checkpoint.seq, end: completedSecond.end.seq },
  })
  const fork = await branchThroughUi(parent.sessionId, cutSeq)
  await openSession(page, fork.childId)
  await fixtureCall(page, 'select', { sessionId: fork.childId })
  const childInherited = await inspect(fork.childId)
  assert.equal(childInherited.inheritedEventCount, cutSeq + 1, 'child inherited prefix differs from the real fork cut')
  await savePageEvidence(page, artifacts!, '05-child-inherited')
  writeJson(join(evidenceDirectory(artifacts!, '05-child-inherited'), 'fork.json'), { ...fork, cutSeq, childInherited })
  assertCompactionEvidence(childInherited, 1, 0)
  await assertCountMatches(page, childInherited, 1)
  pass('fork-child-inherits-one')

  // The child compacts independently to two.
  await turn(fork.childId, 'Child independent turn before its own compaction.')
  const childCompacted = await compact(fork.childId)
  assertCompactionEvidence(childCompacted, 2, 0)
  await assertCountMatches(page, childCompacted, 2)
  await savePageEvidence(page, artifacts!, '06-child-independent')
  writeJson(join(evidenceDirectory(artifacts!, '06-child-independent'), 'evidence.json'), childCompacted)
  pass('fork-child-independent-to-two')

  // The parent is already at two and must stay there while the child changes.
  await openSession(page, parent.sessionId)
  await waitCount(page, 2, parent.sessionId)
  const parentAfterChild = await inspect(parent.sessionId)
  assertCompactionEvidence(parentAfterChild, 2, 0)
  await openSession(page, fork.childId)
  await waitCount(page, 2, fork.childId)
  await openSession(page, parent.sessionId)
  await waitCount(page, 2, parent.sessionId)
  await savePageEvidence(page, artifacts!, '07-parent-two')
  writeJson(join(evidenceDirectory(artifacts!, '07-parent-two'), 'evidence.json'), parentAfterChild)
  pass('fork-parent-retains-two')

  // A zero session, switching back and a real browser refresh.
  const zero = await createSession('manual')
  await turn(zero.sessionId, 'Zero-count Session first turn.')
  await assertCountMatches(page, zero, 0)
  await openSession(page, parent.sessionId)
  await waitCount(page, 2, parent.sessionId)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openPage(page, url!, true)
  await openSession(page, parent.sessionId)
  await waitCount(page, 2, parent.sessionId)
  await savePageEvidence(page, artifacts!, '08-switch-refresh')
  pass('session-switch-zero-and-refresh')

  // A5: real sibling order and host controls; this runs while the parent is
  // the current Session with two complete compactions.
  await statusBarOrder()
  await savePageEvidence(page, artifacts!, '09-order-controls')
  pass('status-bar-order-and-host-controls')

  await setLocale(page, 'en')
  await waitLocalizedCount(2, 'en')
  await savePageEvidence(page, artifacts!, '10-locale-en')
  await setLocale(page, 'zh')
  await waitLocalizedCount(2, 'zh')
  const zh = await labelledCount()
  assert.match(zh.text, /^压缩 2 次$/)
  await savePageEvidence(page, artifacts!, '10-locale-zh')
  await setLocale(page, 'en')
  await waitLocalizedCount(2, 'en')
  pass('status-bar-en-zh')

  await setTheme(page, 'light')
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'light')
  await savePageEvidence(page, artifacts!, '11-theme-light')
  const light = await labelledCount()
  await setTheme(page, 'dark')
  await page.waitForFunction(() => document.documentElement.style.colorScheme === 'dark')
  await savePageEvidence(page, artifacts!, '11-theme-dark')
  const dark = await labelledCount()
  assert.equal(light.count, 2)
  assert.equal(dark.count, 2)
  pass('status-bar-light-dark')

  await setTheme(page, 'light')
  await narrowLayout()
  await savePageEvidence(page, artifacts!, '12-narrow-390')
  await page.setViewportSize({ width: 1440, height: 1000 })
  pass('status-bar-narrow-390')

  writeJson(join(artifacts!, 'evidence.json'), {
    manual: manualCompacted,
    auto: autoCompacted,
    insufficient: noHistory,
    summaryFailure: failed,
    summaryRecovered: recovered,
    fork,
    childInherited,
    childCompacted,
    parentBeforeFork,
    parentAfterChild,
    zero,
    locales: { en: '2 compactions', zh: zh.text },
  })
}

async function run(): Promise<void> {
  browser = await launchBrowser()
  if (mode === 'baseline') {
    context = await browser.newContext({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 1000 } })
    page = await context.newPage()
    page.setDefaultTimeout(15_000)
    collectBrowserErrors(page, errors)
    await openPage(page, url!, false)
    await expectHidden(page)
    await savePageEvidence(page, artifacts!, '00-baseline')
    assert.deepEqual(errors, [], 'unexpected console/page errors in the independent baseline')
    writeJson(join(artifacts!, 'results.json'), [{ name: 'independent-baseline-no-compaction-count', ok: true }])
    console.log('PASS independent-baseline-no-compaction-count')
    return
  }

  context = await browser.newContext({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1440, height: 1000 } })
  page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.setDefaultNavigationTimeout(30_000)
  collectBrowserErrors(page, errors)
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
  await openPage(page, url!, true)
  try {
    await runFixture()
    assert.deepEqual(errors, [], 'unexpected console/page errors (including slot crashes)')
    writeJson(join(artifacts!, 'results.json'), results)
  } catch (error) {
    await savePageEvidence(page, artifacts!, 'failure').catch(() => {})
    writeJson(join(artifacts!, 'results.json'), results)
    writeJson(join(artifacts!, 'errors.json'), errors)
    throw error
  } finally {
    await context.tracing.stop({ path: join(artifacts!, 'trace.zip') }).catch(() => {})
  }
}

try {
  await run()
} catch (error) {
  await page?.screenshot({ path: join(artifacts!, 'failure.png') }).catch(() => {})
  writeFileSync(join(artifacts!, 'failure.json'), JSON.stringify({ error: String(error), errors }, null, 2))
  throw error
} finally {
  await context?.close().catch(() => {})
  await browser?.close().catch(() => {})
}
