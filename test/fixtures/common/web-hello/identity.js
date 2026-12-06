// Read-only helpers for the real default legacy ask_user_question path.
// Production notify-web attaches the shared identity before forwarding; this
// fixture only reports what it actually received and serializes tool outcomes.

/**
 * Copy the real plugin namespace attached by the production Host hook.
 * Never invents an identity: a missing or foreign value stays visible as null.
 * @param request - live user-questions request object, or undefined.
 * @returns a detached metadata copy, or null when none is present.
 */
export function detachQuestionMetadata(request) {
  const raw = request !== null && typeof request === 'object' ? request.__notifyWeb : undefined
  if (raw === null || typeof raw !== 'object') return null
  return { ...raw }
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
