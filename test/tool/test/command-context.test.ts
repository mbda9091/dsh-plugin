import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { commandEnv, configuredDsh, configuredPnpm, checkTestBrowser, loadCommandContext } from "../../../tool/.build/command-context.js"
import { childEnv } from "../../../tool/.build/test/harness/web.js"
import { fixedBundleHarness } from '../../../tool/.build/test/harness/fixed-bundles.js'
import { profileDir } from "../../../tool/.build/shared/dsh.js"
import { runtimeFixture } from '../dev/runtime-fixture.js'
import { removeDir, repoRoot } from '../../../tool/.build/test/harness/tmp.js'

it('fixed bundles: DSH reads the profile manifest rather than a same-name workspace package', () => {
  const f = runtimeFixture()
  try {
    const settings = loadCommandContext({}, f.root, f.env, 'test')
    const home = join(f.root, 'home'), profile = join(home, 'profiles/web')
    const name = '@fixture/patch-only', installed = join(profile, 'node_modules', name)
    const workspace = join(f.root, 'node_modules', name)
    for (const dir of [workspace, installed]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: dir === installed ? '1.0.0' : '2.0.0' }))
    }
    const source = join(f.root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
    mkdirSync(dirname(source))
    writeFileSync(source, '// synthetic launcher')
    const runner = { ...configuredDsh(settings, true), source }
    const dsh = createRequire(realpathSync(join(repoRoot, 'node_modules/@deepseek-ai/dsh/package.json')))
    const { resolveBundleDir } = dsh('@deepseek-ai/dsh-app-boot')
    const resolved = (bin: string) => realpathSync(resolveBundleDir('dsh', name, join(dirname(bin), '../package.json'), profile))
    assert.equal(resolved(source), realpathSync(workspace))
    const fixed = fixedBundleHarness({ runner, settings, home, runDir: f.root, logDir: f.root, options: { timeoutMs: 1000 } }, [name])
    for (const args of [['--profile', 'web', '--dump-config'], ['web', '--no-open']]) {
      const [entry, ...rest] = fixed.runner.build(args)
      assert.deepEqual(rest, args)
      assert.equal(resolved(entry!), realpathSync(installed))
    }
    unlinkSync(join(installed, 'package.json'))
    assert.throws(() => fixed.runner.build(['web']), /missing or shadowed/)
  } finally { removeDir(f.root) }
})

it('L1 command context: flags override environment and ignore legacy files, including test settings', () => {
  const f = runtimeFixture()
  try {
    writeFileSync(f.paths.local, '{ malformed legacy JSON must not be read')
    const saved = readFileSync(f.paths.local, 'utf8')
    const env = { ...f.env, Path: 'extra', DSH_CLI: 'missing', DSH_PNPM: 'missing', CHROME_PATH: 'missing', DSH_E2E_BROWSER: 'chrome' }
    const before = { ...env }
    const settings = loadCommandContext({ ...f.options, testBrowser: 'chromium', testTimeoutMs: 1234 }, f.root, env, 'test')
    assert.equal(settings.config.test.timeoutMs, 1234)
    assert.equal(loadCommandContext({}, f.root, f.env).config.test.timeoutMs, 120000)
    assert.equal(configuredPnpm(settings), f.options.pnpmScript)
    assert.equal(configuredDsh(settings, true).source, f.entry)
    assert.doesNotThrow(() => checkTestBrowser(settings))
    const child = commandEnv(settings)
    assert.equal(child.DSH_CLI, undefined)
    assert.equal(child.DSH_PNPM, f.options.pnpmScript)
    assert.equal(child.DSH_E2E_BROWSER, 'chromium')
    assert.deepEqual(Object.keys(child).filter(k => k.toUpperCase() === 'PATH'), ['PATH'])
    assert.deepEqual(env, before)
    assert.equal(readFileSync(f.paths.local, 'utf8'), saved)
    assert.throws(() => configuredPnpm(loadCommandContext({ pnpmScript: 'missing' }, f.root, f.env)), /tools.pnpmScript/)
  } finally { removeDir(f.root) }
})

it('L1 command context: absent tools never trigger discovery; unrelated browsers are checked only when used', () => {
  const f = runtimeFixture()
  try {
    writeFileSync(f.paths.local, '{ legacy tool and browser paths must be ignored')
    const settings = loadCommandContext({ pnpmScript: 'missing', testBrowserPath: 'missing-chrome' }, f.root, f.env)
    assert.equal(configuredDsh(settings, true).source, f.entry)
    assert.throws(() => configuredPnpm(settings), /tools.pnpmScript/)
    assert.throws(() => checkTestBrowser(settings), /test.browserPath/)
    assert.equal(commandEnv(settings).DSH_CLI, undefined)
    assert.ok(commandEnv(settings).DSH_PNPM?.endsWith('missing'))
  } finally { removeDir(f.root) }
})

it('L1 command context: Firefox uses an isolated Playwright browser without discovering Chrome', () => {
  const f = runtimeFixture()
  try {
    const settings = loadCommandContext({}, f.root, { ...f.env, DSH_E2E_BROWSER: 'firefox', CHROME_PATH: 'missing-chrome' }, 'test')
    assert.equal(settings.config.test.browser, 'firefox')
    assert.doesNotThrow(() => checkTestBrowser(settings))
    assert.equal(commandEnv(settings).DSH_E2E_BROWSER, 'firefox')
  } finally { removeDir(f.root) }
})

it('L1 harness configuration: disposable homes override session settings and do not read the personal patch', () => {
  const f = runtimeFixture()
  try {
    writeFileSync(f.paths.patch, 'invalid personal YAML: [')
    const settings = loadCommandContext({}, f.root, {
      ...f.env, dsh_home: 'personal', dsh_profile: 'personal', dsh_profile_dir: 'personal', dsh_web_url: 'private',
      PNPM_CONFIG_STORE_DIR: 'personal-store',
    })
    const home = join(f.root, 'disposable')
    assert.equal(profileDir('web', { dsh_home: home, dsh_profile: 'personal', dsh_profile_dir: 'personal' }), join(home, 'profiles/web'))
    const env = childEnv({ settings, runner: configuredDsh(settings, true), home, runDir: f.root, logDir: f.root, options: { timeoutMs: 10 } }, home)
    assert.equal(env.DSH_HOME, home)
    assert.equal(env.DSH_PROFILE, 'web')
    assert.equal(env.DSH_PROFILE_DIR, join(home, 'profiles/web'))
    assert.equal(Object.keys(env).some(k => k.toUpperCase() === 'DSH_WEB_URL'), false)
    assert.deepEqual(Object.keys(env).filter(k => k.toUpperCase() === 'DSH_HOME'), ['DSH_HOME'])
    assert.equal(env.PNPM_CONFIG_STORE_DIR, 'personal-store')
  } finally { removeDir(f.root) }
})
