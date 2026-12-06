// Test-only D0 transport probe for the default legacy ask_user_question path.
// The Host fixture attaches this namespace to one real request; browsers record
// the metadata they actually receive. This file is not production protocol.
import { randomUUID } from 'node:crypto'

/** Test protocol number; production SSE remains v3 in this milestone. */
export const NOTIFY_WEB_TEST_PROTOCOL = 4

/**
 * Mint the identity for one fixture question call.
 * @param hostEpoch - UUID for this fixture activation.
 * @returns protocol, activation epoch, and a fresh call-scoped request id.
 */
export function createQuestionIdentity(hostEpoch) {
  return { protocol: NOTIFY_WEB_TEST_PROTOCOL, hostEpoch, requestId: randomUUID() }
}

/**
 * Attach the enumerable JSON namespace before the Host waterfall calls next().
 * @param request - live user-questions request object.
 * @param identity - identity minted for this call.
 * @returns the detached JSON value attached to the request.
 */
export function attachQuestionIdentity(request, identity) {
  if (!Object.isExtensible(request)) throw new Error('web-hello: user-questions request is not extensible')
  const metadata = {
    protocol: identity.protocol,
    hostEpoch: identity.hostEpoch,
    requestId: identity.requestId,
  }
  request.__notifyWeb = metadata
  return { ...metadata }
}

/**
 * Serialize the first tool outcome of a batch for the Host probe response.
 * @param batch - ToolBatchResult from the real executor.
 * @returns JSON-safe observable fields, including the canonical value/error.
 */
export function summarizeToolBatch(batch) {
  const first = Array.isArray(batch?.results) ? batch.results[0] : undefined
  const result = first?.result
  if (result === undefined) return { callId: first?.callId ?? null, missing: true }
  return {
    callId: first?.callId ?? null,
    isError: result.isError === true,
    ...(result.isError === true ? { error: summarizeError(result.error) } : { value: result.value ?? null }),
    content: Array.isArray(result.content)
      ? result.content.flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
      : [],
  }
}

/**
 * Serialize an observed error without changing it.
 * @param error - thrown value.
 * @returns name, message, optional code/info.
 */
export function summarizeError(error) {
  return {
    name: typeof error?.name === 'string' ? error.name : null,
    message: typeof error?.message === 'string' ? error.message : String(error),
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
    ...(typeof error?.info === 'object' && error.info !== null ? { info: error.info } : {}),
  }
}
