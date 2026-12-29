import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveEsbuild } from '../../../../tool/.build/build/build-package.js'

// The shipped host bundles its internals. Build a test-only entry in the managed
// work directory rather than exposing private controllers in the plugin API.
const work = process.env.DSH_TEST_WORK
if (!work) throw new Error('Run through node tool/dev.mjs test unit codex-login')
const root = fileURLToPath(new URL('../../../../plugins/codex-login/', import.meta.url))
const dir = mkdtempSync(join(work, 'codex-modules-'))
copyFileSync(join(root, 'package.json'), join(dir, 'package.json'))
mkdirSync(join(dir, 'lib'))
const entry = join(dir, 'entry.ts')
const output = join(dir, 'lib/index.js')
const modules = ['controller', 'environment', 'http', 'quota', 'quota-protocol', 'client/quota-store',
  'client/model-badge', 'fast', 'client/fast-store', 'plus', 'plus-adapter', 'tiers']
writeFileSync(entry, modules.map(name => `export * from ${JSON.stringify(join(root, `src/${name}.ts`))}`).join('\n'))
execFileSync(resolveEsbuild(), [entry, '--bundle', '--platform=node', '--format=esm', '--target=es2022',
  `--outfile=${output}`, '--log-level=warning'], { stdio: 'inherit' })

type Exports = typeof import('../../../../plugins/codex-login/lib/controller.js')
  & typeof import('../../../../plugins/codex-login/lib/environment.js')
  & typeof import('../../../../plugins/codex-login/lib/http.js')
  & typeof import('../../../../plugins/codex-login/lib/quota.js')
  & typeof import('../../../../plugins/codex-login/lib/quota-protocol.js')
  & typeof import('../../../../plugins/codex-login/lib/client/quota-store.js')
  & typeof import('../../../../plugins/codex-login/lib/client/model-badge.js')
  & typeof import('../../../../plugins/codex-login/lib/fast.js')
  & typeof import('../../../../plugins/codex-login/lib/client/fast-store.js')
  & typeof import('../../../../plugins/codex-login/lib/plus.js')
  & typeof import('../../../../plugins/codex-login/lib/plus-adapter.js')
  & typeof import('../../../../plugins/codex-login/lib/tiers.js')
export type { FastTransport } from '../../../../plugins/codex-login/lib/client/fast-store.js'
export const { KEY, LoginController, safeUrl, registerRoutes, QuotaController, parseQuota, QuotaStore,
  decodeQuota, modelBadgeStyle, FastController, PlusStore, FastStore, installPlus, streamSimple, fastTier, PLUS }: Exports =
  await import(pathToFileURL(output).href)
