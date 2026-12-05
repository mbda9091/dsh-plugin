export async function openModels(page) {
  if (!await page.getByRole('dialog', { name: /^(Settings|设置)$/ }).isVisible()) {
    await page.getByRole('button', { name: /^(Account menu|账号菜单|账户菜单)$/ }).click()
    await page.getByRole('menuitem', { name: /Settings|设置/ }).click()
  }
  await page.getByRole('button', { name: /^(Models|模型)$/ }).click()
}
export async function setLanguage(page, value) {
  await page.getByRole('button', { name: /^(General|通用设置)$/ }).click()
  const row = page.getByText(/^(Language|语言)$/).locator('..').locator('..')
  await row.getByRole('button').click()
  await page.getByRole('menuitem', { name: value === 'en' ? 'English' : '中文', exact: true }).click()
  await openModels(page)
}

export async function openPage(page, url) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
  const notice = page.getByRole('dialog', { name: 'Preview Notice' })
  await notice.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Continue', exact: true }).click()
  const onboarding = page.getByRole('dialog', { name: /Get started|开始使用/ })
  await onboarding.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
  if (await onboarding.isVisible()) await onboarding.getByRole('button', { name: /^(Close|关闭)$/ }).click()
  return response
}
export async function enableCodexRoute(page) {
  await openModels(page)
  await page.getByRole('button', { name: /^(Add model provider|添加模型提供商)$/ }).click()
  await page.getByRole('combobox', { name: /^(Provider|提供商)$/ }).selectOption('openai-codex')
  await page.getByRole('tabpanel').getByRole('button', { name: /^(Apply|保存)$/ , exact: true }).click()
  await page.getByTestId('codex-login-environment').filter({ hasText: /Native subscription route enabled|原生订阅路由已启用/ }).waitFor()
}
export async function chooseModel(page, provider, modelId) {
  const trigger = page.getByRole('button', { name: /^(Select model|选择模型|请选择模型)/ })
  await trigger.click()
  const row = page.getByRole('menuitem', { name: /^(Model|模型)/ })
  if (await row.isVisible()) await row.click()
  const selector = `[data-provider-id="${provider}"]${modelId ? `[data-model-id="${modelId}"]` : ''}`
  const option = page.getByRole('menuitemradio').filter({ has: page.locator(selector) }).first()
  await option.waitFor()
  await option.click()
  await page.getByRole('group', { name: /Model and reasoning effort|模型与推理等级/ }).waitFor({ state: 'hidden' })
}
