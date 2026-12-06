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

/** Read the Host-minted identity returned by the fixture's question action. */
function parseStart(body: string): HostIdentity {
  const value = JSON.parse(body) as { ok?: unknown; request?: Partial<HostIdentity> }
  assert.equal(value.ok, true, 'Host fixture did not start the question')
  const request = value.request
  assert.ok(request !== undefined, 'Host fixture did not return its request identity')
  assert.equal(request.protocol, 4)
  assert.ok(typeof request.hostEpoch === 'string')
  assert.match(request.hostEpoch, UUID)
  assert.ok(typeof request.requestId === 'string')
  assert.match(request.requestId, UUID)
  return request as HostIdentity
}

/** Read the real executor outcome returned by question-result. */
function parseOutcome(body: string): ToolOutcome {
  const value = JSON.parse(body) as { ok?: unknown; outcome?: ToolOutcome }
  assert.equal(value.ok, true, 'Host fixture question-result failed')
  assert.ok(value.outcome !== undefined, 'Host fixture question-result returned no outcome')
  return value.outcome
}

/** Assert one page saw exactly the Host-minted identity and a missing legacy wait. */
function assertReceipt(records: LegacyIdentityRecord[], index: number, expected: HostIdentity, pageIndex: number): void {
  const record = records[index]
  assert.ok(record !== undefined, `page ${pageIndex} missed receipt ${index}`)
  assert.equal(record.metadataPresent, true, `page ${pageIndex} receipt ${index} has no __notifyWeb metadata`)
  assert.deepEqual(record.metadataKeys, ['hostEpoch', 'protocol', 'requestId'], `page ${pageIndex} receipt ${index} metadata keys`)
  assert.equal(record.protocol, expected.protocol)
  assert.equal(record.hostEpoch, expected.hostEpoch)
  assert.equal(record.requestId, expected.requestId)
  // The default legacy tool calls userQuestions.ask() without a foreground wait.
  assert.equal(record.waitPresent, false, `page ${pageIndex} receipt ${index} unexpectedly carries wait`)
  assert.equal(record.waitTimed, false)
  assert.equal(record.waitCallId, null)
}

/**
 * D0: prove the standard default-legacy request carries the same enumerable
 * identity to three real tabs, that a second invocation gets a new request id
 * under the same activation epoch, and that a real native answer/cancel still
 * returns the untouched Host tool outcome.
 */
export async function checkLegacyQuestionIdentity(deps: LegacyIdentityDependencies): Promise<void> {
  const { page, context, directory } = deps
  const pages: Page[] = [page]
  const evidence: Record<string, unknown> = {}
  try {
    await deps.prepareFixture(page, 'legacy-question-identity')
    const sessionId = await page.evaluate(() => window.__DSH_WEB_HELLO__?.sessionId)
    assert.ok(typeof sessionId === 'string' && sessionId.length > 0, 'fixture session was not created')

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
        state.openSession(id)
      }, sessionId)
      await follower.getByTestId('web-hello').waitFor({ state: 'visible' })
      await follower.waitForFunction(id => window.__DSH_WEB_HELLO__?.sessionId === id, sessionId)
      pages.push(follower)
    }
    evidence.pages = pages.map(target => target.url())
    for (const [index, target] of pages.entries()) {
      assert.equal(await target.evaluate(() => window.__DSH_WEB_HELLO__?.earlyObserver), true, `page ${index} early observer is not installed`)
      assert.deepEqual(await snapshot(target), [], `page ${index} had a receipt before the first question`)
    }

    const firstHost = parseStart((await deps.notify(page, 'question')).body)
    evidence.firstHost = firstHost
    await deps.notify(page, 'question-release')
    const firstReceipts = await Promise.all(pages.map(target => waitForRecords(target, 1)))
    for (const [index, records] of firstReceipts.entries()) assertReceipt(records, 0, firstHost, index)
    evidence.firstReceipts = firstReceipts
    const firstIdentity = (record: LegacyIdentityRecord) => JSON.stringify({
      metadataPresent: record.metadataPresent,
      metadataKeys: record.metadataKeys,
      protocol: record.protocol,
      hostEpoch: record.hostEpoch,
      requestId: record.requestId,
      waitPresent: record.waitPresent,
      waitTimed: record.waitTimed,
      waitCallId: record.waitCallId,
    })
    assert.equal(new Set(firstReceipts.map(records => firstIdentity(records[0]!))).size, 1, 'tabs recorded different first identities')
    for (const target of pages) await target.getByRole('radio', { name: 'A', exact: true }).waitFor({ state: 'visible' })

    // A real native answer must return the original expected answer value.
    await page.getByRole('radio', { name: 'A', exact: true }).click()
    await page.getByRole('button', { name: /^(Submit|提交)$/ }).click()
    const answered = parseOutcome((await deps.notify(page, 'question-result')).body)
    assert.equal(answered.isError, false, 'real legacy answer became a tool error')
    assert.deepEqual(answered.value, { answers: [{ id: 'q', selected: ['A'] }] })
    await page.waitForFunction(() => window.__DSH_WEB_HELLO__?.questionRequests[0]?.next.kind !== 'pending')
    const answeredRecord = (await snapshot(page))[0]
    assert.ok(answeredRecord !== undefined)
    assert.ok(answeredRecord.next.kind === 'fulfilled', 'early observer did not receive the real answer')
    assert.deepEqual(answeredRecord.next.value, answered.value)
    evidence.firstAnswer = { host: answered, page: answeredRecord.next }

    // A second independent call under the same fixture activation must use a
    // new request id and the same epoch, while the first receipt stays intact.
    const secondHost = parseStart((await deps.notify(page, 'question')).body)
    assert.notEqual(secondHost.requestId, firstHost.requestId)
    assert.equal(secondHost.hostEpoch, firstHost.hostEpoch)
    evidence.secondHost = secondHost
    await deps.notify(page, 'question-release')
    const secondReceipts = await Promise.all(pages.map(target => waitForRecords(target, 2)))
    for (const [index, records] of secondReceipts.entries()) {
      assertReceipt(records, 0, firstHost, index)
      assertReceipt(records, 1, secondHost, index)
    }
    evidence.secondReceipts = secondReceipts
    await page.getByRole('radio', { name: 'A', exact: true }).waitFor({ state: 'visible' })

    // Native legacy cancellation closes the real Host request with its error.
    await page.getByRole('button', { name: /^(Dismiss all questions|放弃整组问题)$/ }).click()
    const cancelled = parseOutcome((await deps.notify(page, 'question-result')).body)
    assert.equal(cancelled.isError, true, 'native legacy cancellation did not fail the real tool call')
    const cancelCode = cancelled.error?.info?.code ?? cancelled.error?.code
    assert.equal(cancelCode, 'ASK_CANCELLED')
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
