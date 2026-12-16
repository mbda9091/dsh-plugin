import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** Create one fixture Session through the real workspace controller. */
async function createSession(page, label, path) {
  mkdirSync(path, { recursive: true })
  const previous = await page.evaluate(() => window['__DSH_WEB_HELLO__']?.sessionId ?? null)
  await page.evaluate(workspace => window['__DSH_WEB_HELLO__'].openWorkspace(workspace), path)
  try {
    await page.waitForFunction(previousId => {
      const state = window['__DSH_WEB_HELLO__']
      return state?.error === null && typeof state?.sessionId === 'string' && state.sessionId !== previousId
    }, previous)
  } catch (error) {
    const reason = await page.evaluate(() => window['__DSH_WEB_HELLO__']?.error ?? 'fixture session creation timed out')
    throw new Error(`cannot create ${label}: ${reason}`, { cause: error })
  }
  const id = await page.evaluate(() => window['__DSH_WEB_HELLO__']?.sessionId)
  if (typeof id !== 'string' || id.length === 0) throw new Error(`${label} has no Session id`)
  await page.getByTestId('web-hello').waitFor({ state: 'visible' })
  return { id, path }
}

export async function prepareSessions(page, workspaces) {
  await page.waitForFunction(() => window['__DSH_WEB_HELLO__']?.registered === true)
  const login = page.getByRole('dialog', { name: /Get started|开始使用/ })
  if (await login.isVisible().catch(() => false)) {
    await login.getByRole('button', { name: /Close|关闭/, exact: true }).click()
    await login.waitFor({ state: 'hidden' })
  }
  const A = await createSession(page, 'QA-A', join(workspaces, 'QA-A'))
  const B = await createSession(page, 'QA-B', join(workspaces, 'QA-B'))
  return { A, B }
}
