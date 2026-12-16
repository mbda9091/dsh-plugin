import assert from 'node:assert/strict'
import { it } from 'node:test'
import { failureAnnotation } from "../../../scripts/.build/test/github-reporter.js"
import { failureSummary } from '../../../scripts/.build/test/harness/failure.js'

it('L1 CI annotations preserve diagnostics while redacting tokens and escaping workflow commands', () => {
  const result = failureAnnotation('failed 50%\r\n::warning::injected\nhttp://localhost/?token=PRIVATE_TOKEN Bearer PRIVATE_BEARER')
  assert.match(result, /^::error title=Test failure::failed 50%25%0D%0A::warning::injected%0A/)
  assert.doesNotMatch(result, /[\r\n]|PRIVATE_TOKEN|PRIVATE_BEARER/)
})

it('L1 shared acceptance failures identify the first unconfirmed contract without exposing logs', () => {
  const detail = 'browser notify-web/fixture failed: PASS first-case\nPASS next-case\nPRIVATE\npage.waitForFunction: Timeout 15000ms exceeded.\n at /private/web-l5.js:522:24'
  assert.equal(failureSummary({ name: 'fixture', detail }, ['first-case', 'next-case', 'question-real-tool-sse']),
    'fixture; timeout; first unconfirmed check: question-real-tool-sse; web-l5.js:522:24')
  assert.equal(failureSummary({ name: 'web-artifacts', detail: 'artifact activation failed: PRIVATE' }), 'web-artifacts; activation')
})
