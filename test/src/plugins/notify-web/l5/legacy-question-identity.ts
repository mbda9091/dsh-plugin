import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Page } from 'playwright-core'

/** Browser-recorded receipt of one real forwarded user-questions request. */
export interface LegacyIdentityRecord {
  metadataPresent: boolean
  metadataKeys: string[]
  protocol: number | null
  hostEpoch: string | null
  requestId: string | null
  waitPresent: boolean
  waitTimed: boolean
  waitCallId: string | null
  next:
    | { kind: 'pending' }
    | { kind: 'fulfilled'; value: unknown }
    | { kind: 'rejected'; error: { name: string | null; message: string; code?: string } }
}

/** The metadata the Host says it actually attached, copied from the live request. */
interface HostIdentity {
  protocol: number
  hostEpoch: string
  requestId: string
}

interface ToolOutcome {
  callId?: string | null
  isError?: boolean
  missing?: boolean
  rejected?: boolean
  value?: unknown
  content?: string[]
  error?: { name?: string | null; message?: string; code?: string; info?: { name?: string; code?: string } }
}

interface HostQuestionResult {
  outcome: ToolOutcome
  request: HostIdentity | null
}

/** One stub-recorded browser notification from the L5 notification ledger. */
interface NotificationRecord {
  title: string
  body: string
  tag: string
  closed: boolean
}

interface NotifyResponse {
  status: number
  body: string
}

/** The Host fixture actions this probe needs; the L5 entry supplies real implementations. */
export interface LegacyIdentityDependencies {
  readonly page: Page
  readonly context: BrowserContext
  readonly directory: string
  open(page: Page, baseline: boolean): Promise<void>
  prepareFixture(page: Page, name: string, alreadyOpen?: boolean): Promise<void>
  notify(page: Page, action: 'question' | 'question-release' | 'question-result'): Promise<NotifyResponse>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const METADATA_KEYS = ['hostEpoch', 'protocol', 'requestId']
const QUESTION_TITLE = 'Reply needed'

/** Copy the page's actual records; never merge in Host expectations. */
async function snapshot(page: Page): Promise<LegacyIdentityRecord[]> {
  return page.evaluate(() => {
    const state = window.__DSH_WEB_HELLO__
    if (state === undefined) throw new Error('web-hello state is missing')
    return JSON.parse(JSON.stringify(state.questionRequests)) as LegacyIdentityRecord[]
  })
}

/** Wait for exactly this many page-local receipts, then read them. */
async function waitForRecords(page: Page, count: number): Promise<LegacyIdentityRecord[]> {
  await page.waitForFunction(expected => (window.__DSH_WEB_HELLO__?.questionRequests.length ?? 0) === expected, count)
  return snapshot(page)
}

/** Read the real executor outcome and the request metadata the fixture observed. */
function parseResult(body: string): HostQuestionResult {
  const value = JSON.parse(body) as { ok?: unknown; outcome?: ToolOutcome; request?: HostIdentity | null }
  assert.equal(value.ok, true, 'Host fixture question-result failed')
  assert.ok(value.outcome !== undefined, 'Host fixture question-result returned no outcome')
  return { outcome: value.outcome, request: value.request ?? null }
}

/** Validate the identity reported by the Host without filling in page values. */
function assertHostIdentity(value: HostIdentity | null, label: string): HostIdentity {
  assert.ok(value !== null, `${label}: Host did not report request metadata`)
  assert.deepEqual(Object.keys(value).sort(), METADATA_KEYS, `${label}: Host metadata keys`)
  assert.equal(value.protocol, 4, `${label}: protocol`)
  assert.match(value.hostEpoch, UUID, `${label}: hostEpoch`)
  assert.match(value.requestId, UUID, `${label}: requestId`)
  return value
}

/** Validate one page's raw receipt; this is the page's own observed value. */
function assertPageReceipt(records: LegacyIdentityRecord[], index: number, pageIndex: number): LegacyIdentityRecord {
  const record = records[index]
  assert.ok(record !== undefined, `page ${pageIndex} missed receipt ${index}`)
  assert.equal(record.metadataPresent, true, `page ${pageIndex} receipt ${index} has no __notifyWeb metadata`)
  assert.deepEqual(record.metadataKeys, METADATA_KEYS, `page ${pageIndex} receipt ${index} metadata keys`)
  assert.equal(record.protocol, 4, `page ${pageIndex} receipt ${index} protocol`)
  assert.match(record.hostEpoch ?? '', UUID, `page ${pageIndex} receipt ${index} hostEpoch`)
  assert.match(record.requestId ?? '', UUID, `page ${pageIndex} receipt ${index} requestId`)
  // The default legacy tool calls userQuestions.ask() without a foreground wait.
  assert.equal(record.waitPresent, false, `page ${pageIndex} receipt ${index} unexpectedly carries wait`)
  assert.equal(record.waitTimed, false)
  assert.equal(record.waitCallId, null)
  return record
}

/** The page-observed metadata subset, used to compare pages before Host results. */
function receiptIdentity(record: LegacyIdentityRecord): string {
  return JSON.stringify({ protocol: record.protocol, hostEpoch: record.hostEpoch, requestId: record.requestId })
}

/** Assert a page's receipt is byte-for-byte the identity the Host reported. */
function assertReceiptMatchesHost(record: LegacyIdentityRecord, host: HostIdentity, label: string): void {
  assert.equal(record.protocol, host.protocol, `${label}: protocol differs from Host`)
  assert.equal(record.hostEpoch, host.hostEpoch, `${label}: hostEpoch differs from Host`)
  assert.equal(record.requestId, host.requestId, `${label}: requestId differs from Host`)
}

/** Read the page's cumulative stub-notification ledger. */
async function questionCalls(pages: Page[]): Promise<NotificationRecord[][]> {
  return Promise.all(pages.map(page => page.evaluate(() =>
    window.__L5_NOTIFICATIONS__.calls.filter(call => call.title === 'Reply needed'))))
}

async function totalQuestionCalls(pages: Page[]): Promise<number> {
  const records = await questionCalls(pages)
  return records.reduce((count, calls) => count + calls.length, 0)
}

/** Wait for the cumulative API delivery count, then prove no duplicate arrived. */
async function settleQuestionCalls(pages: Page[], expected: number): Promise<NotificationRecord[][]> {
  const deadline = Date.now() + 15_000
  while (true) {
    const records = await questionCalls(pages)
    const total = records.reduce((count, calls) => count + calls.length, 0)
    if (total >= expected) {
      // Observe real SSE/BC scheduling beyond the immediate show, not a production delay.
      await pages[0]!.waitForTimeout(300)
      const settled = await questionCalls(pages)
      const settledTotal = settled.reduce((count, calls) => count + calls.length, 0)
      assert.equal(settledTotal, expected, 'the same API request must produce exactly one browser notification')
      return settled
    }
    if (Date.now() > deadline) throw new Error(`expected ${String(expected)} question notifications, received ${String(total)}`)
    await pages[0]!.waitForTimeout(50)
  }
}

/** Wait until the given number of question notifications were physically closed. */
async function waitForClosed(pages: Page[], expected: number): Promise<void> {
  const deadline = Date.now() + 15_000
  while (true) {
    const records = await questionCalls(pages)
    const closed = records.reduce((count, calls) => count + calls.filter(call => call.closed).length, 0)
    if (closed >= expected) return
    if (Date.now() > deadline) throw new Error(`expected ${String(expected)} closed question notifications, received ${String(closed)}`)
    await pages[0]!.waitForTimeout(50)
  }
}

/**
 * Prove the default legacy path through the real production Host hook:
 * one shared identity per invocation under one activation epoch, raw page
 * receipts compared with the Host's own observed metadata, one browser
 * notification per API call across three tabs, and native answer/cancel
 * semantics unchanged.
 */
export async function checkLegacyQuestionIdentity(deps: LegacyIdentityDependencies): Promise<void> {
  const { page, context, directory } = deps
  const pages: Page[] = [page]
  const evidence: Record<string, unknown> = {}
  try {
    await deps.prepareFixture(page, 'legacy-question-identity')
    const sessionId = await page.evaluate(() => window.__DSH_WEB_HELLO__?.sessionId)
    assert.ok(typeof sessionId === 'string' && sessionId.length > 0, 'fixture session was not created')
    // The SSE leader must be consuming before the first candidate can arrive.
    await page.waitForFunction(() => localStorage.getItem('notify-web:v4:cursor:/') !== null)

    // Every tab must really retain the same session so its Agent Context can
    // receive the scoped Remote request. Selection uses the real UI service.
    for (let index = 1; index < 3; index++) {
      const follower = await context.newPage()
      follower.setDefaultTimeout(15_000)
      follower.setDefaultNavigationTimeout(30_000)
      await deps.open(follower, false)
      await follower.evaluate(id => {
        const state = window.__DSH_WEB_HELLO__
        if (state?.openSession === undefined) throw new Error('web-hello openSession is unavailable')
        return state.openSession(id)
      }, sessionId)
      await follower.getByTestId('web-hello').waitFor({ state: 'visible' })
      await follower.waitForFunction(id => window.__DSH_WEB_HELLO__?.sessionId === id, sessionId)
      pages.push(follower)
    }
    evidence.pages = pages.map(target => target.url())
    for (const [index, target] of pages.entries()) {
      assert.equal(await target.evaluate(() => window.__DSH_WEB_HELLO__?.earlyObserver), true, `page ${index} early observer is not installed`)
      assert.deepEqual(await snapshot(target), [], `page ${index} had a receipt before the first question`)
      await target.evaluate(() => { window.__L5_NOTIFICATIONS__.calls = [] })
    }

    // First invocation: raw page receipts, compared with each other first.
    const firstStart = await deps.notify(page, 'question')
    assert.deepEqual(JSON.parse(firstStart.body), { ok: true }, 'question start must not mint or return metadata')
    await deps.notify(page, 'question-release')
    const firstReceipts = await Promise.all(pages.map(target => waitForRecords(target, 1)))
    const firstRecords = firstReceipts.map((records, index) => assertPageReceipt(records, 0, index))
    evidence.firstReceipts = firstReceipts
    assert.equal(new Set(firstRecords.map(receiptIdentity)).size, 1, 'tabs recorded different first identities')
    const firstPageIdentity = receiptIdentity(firstRecords[0]!)
    const firstDelivered = await settleQuestionCalls(pages, 1)
    evidence.firstDelivered = firstDelivered
    const firstExpectedTag = `dsh-question:${sessionId}:question-request:${firstRecords[0]!.hostEpoch}:${firstRecords[0]!.requestId}`
    assert.ok(firstDelivered.flat().some(call => call.tag === firstExpectedTag),
      'the first notification tag must derive from the page-observed identity')
    for (const target of pages) await target.getByRole('radio', { name: 'A', exact: true }).waitFor({ state: 'visible' })

    // A real native answer must return the original expected answer value and
    // let the Host report the exact metadata the page already observed.
    await page.getByRole('radio', { name: 'A', exact: true }).click()
    await page.getByRole('button', { name: /^(Submit|提交)$/ }).click()
    const answered = parseResult((await deps.notify(page, 'question-result')).body)
    const firstHost = assertHostIdentity(answered.request, 'first question')
    assert.equal(answered.outcome.isError, false, 'real legacy answer became a tool error')
    assert.deepEqual(answered.outcome.value, { answers: [{ id: 'q', selected: ['A'] }] })
    assert.equal(receiptIdentity(firstRecords[0]!), JSON.stringify({
      protocol: firstHost.protocol, hostEpoch: firstHost.hostEpoch, requestId: firstHost.requestId,
    }), 'page receipt differs from the Host-observed identity')
    await waitForClosed(pages, 1)
    await page.waitForFunction(() => window.__DSH_WEB_HELLO__?.questionRequests[0]?.next.kind !== 'pending')
    const answeredRecord = (await snapshot(page))[0]
    assert.ok(answeredRecord !== undefined)
    assert.ok(answeredRecord.next.kind === 'fulfilled', 'early observer did not receive the real answer')
    assert.deepEqual(answeredRecord.next.value, answered.outcome.value)
    evidence.firstAnswer = { host: answered, page: answeredRecord.next }

    // A second independent call under the same fixture activation must use a
    // new request id and the same epoch, while the first receipt stays intact.
    const secondStart = await deps.notify(page, 'question')
    assert.deepEqual(JSON.parse(secondStart.body), { ok: true }, 'second question start must not return metadata')
    await deps.notify(page, 'question-release')
    const secondReceipts = await Promise.all(pages.map(target => waitForRecords(target, 2)))
    evidence.secondReceipts = secondReceipts
    for (const [index, records] of secondReceipts.entries()) {
      const first = assertPageReceipt(records, 0, index)
      assert.equal(receiptIdentity(first), firstPageIdentity, `page ${index} first receipt changed after the second call`)
      assertPageReceipt(records, 1, index)
    }
    const secondPageIdentities = new Set(secondReceipts.map(records => receiptIdentity(records[1]!)))
    assert.equal(secondPageIdentities.size, 1, 'tabs recorded different second identities')
    const secondPageIdentity = JSON.parse([...secondPageIdentities][0]!) as HostIdentity
    assert.equal(secondPageIdentity.hostEpoch, firstHost.hostEpoch, 'one activation must reuse the host epoch')
    assert.notEqual(secondPageIdentity.requestId, firstHost.requestId, 'each invocation needs a new request id')
    const secondDelivered = await settleQuestionCalls(pages, 2)
    evidence.secondDelivered = secondDelivered
    assert.ok(secondDelivered.flat().some(call =>
      call.tag === `dsh-question:${sessionId}:question-request:${secondPageIdentity.hostEpoch}:${secondPageIdentity.requestId}`),
    'the second notification tag must derive from the page-observed identity')

    // Native legacy cancellation closes the real Host request with its error.
    await page.getByRole('button', { name: /^(Dismiss all questions|放弃整组问题)$/ }).click()
    const cancelled = parseResult((await deps.notify(page, 'question-result')).body)
    const secondHost = assertHostIdentity(cancelled.request, 'second question')
    assert.equal(receiptIdentity(secondReceipts[0]![1]!), JSON.stringify({
      protocol: secondHost.protocol, hostEpoch: secondHost.hostEpoch, requestId: secondHost.requestId,
    }), 'second page receipt differs from the Host-observed identity')
    assert.equal(cancelled.outcome.isError, true, 'native legacy cancellation did not fail the real tool call')
    const cancelCode = cancelled.outcome.error?.info?.code ?? cancelled.outcome.error?.code
    assert.equal(cancelCode, 'ASK_CANCELLED')
    await waitForClosed(pages, 2)
    await page.waitForFunction(() => window.__DSH_WEB_HELLO__?.questionRequests[1]?.next.kind === 'rejected')
    const cancelledRecord = (await snapshot(page))[1]
    assert.ok(cancelledRecord !== undefined)
    assert.ok(cancelledRecord.next.kind === 'rejected', 'early observer did not pass through the native cancellation')
    assert.equal(cancelledRecord.next.error.code, 'ASK_CANCELLED')
    assert.equal(cancelledRecord.next.error.name, 'UserQuestionError')
    evidence.cancel = { host: cancelled, page: cancelledRecord.next }
  } finally {
    // Keep page-local receipts even when an assertion fails.
    evidence.pageReceipts = await Promise.all(pages.map(async target => ({
      url: target.url(),
      records: await snapshot(target).catch(() => []),
    })))
    writeFileSync(join(directory, 'legacy-question-identity.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  }
}
