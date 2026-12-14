import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { it } from 'node:test'
import { commandEnv, isolatedTestEnv, loadCommandContext } from '../../../../scripts/.build/core/command-context.js'
import { runToFiles } from '../../../../scripts/.build/core/exec.js'
import { childEnv } from '../../../.runtime/common/harness/web.js'
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

const parent = {
  DSH_HOME: 'daily', dsh_profile_dir: 'personal', DSH_WEB_URL: 'personal', Dsh_Patch: 'personal',
  DSH_ENV_TEST_RUN: 'stale', DSH_CLI: 'external', DSH_E2E_BROWSER: 'chromium',
  DSH_PNPM: join(repoRoot, 'pnpm.cjs'), npm_config_registry: 'system', PNPM_HOME: 'shared',
}

it('L1 child environments: test workers get a private destination, not the parent session', () => {
  const run = makeTempDir('worker env-')
  try {
    const before = { ...parent }
    const env = isolatedTestEnv(parent, run)
    assert.deepEqual(env, {
      DSH_HOME: join(run, 'worker-home'), DSH_PROFILE: 'web', DSH_PROFILE_DIR: join(run, 'worker-home/profiles/web'),
      DSH_PNPM: parent.DSH_PNPM, DSH_E2E_BROWSER: 'chromium', npm_config_registry: 'system', PNPM_HOME: 'shared',
    })
    assert.equal(existsSync(env.DSH_HOME!), false, 'deriving an environment does not create a profile')
    for (const purpose of ['test', 'tools'] as const) {
      const settings = loadCommandContext({}, run, parent, purpose)
      const child = commandEnv(settings)
      assert.ok(child.DSH_HOME && child.DSH_HOME.startsWith(join(run, '.tmp/children/')))
      assert.equal(child.DSH_PROFILE_DIR, join(child.DSH_HOME, 'profiles/web'))
      assert.equal(child.Dsh_Patch, undefined)
      assert.equal(child.DSH_ENV_TEST_RUN, undefined)
      assert.equal(child.DSH_PNPM, parent.DSH_PNPM)
    }
    assert.deepEqual(parent, before)
  } finally { removeDir(run) }
})

it('L1 Web harness: the reserved explicit home wins over runner overlays and the pnpm shim stays first', () => {
  const run = makeTempDir('web env-')
  try {
    const settings = loadCommandContext({}, run, parent, 'test')
    const home = join(run, 'explicit'), pnpmDir = join(run, 'bin')
    const overlay = { dsh_home: 'other', DSH_STORE: 'other', DSH_E2E_URL: 'other' }
    const env = childEnv({ settings, home, runDir: run, logDir: run, pnpmDir, options: { timeoutMs: 100 },
      runner: { command: process.execPath, source: 'fixture', env: overlay, verbatim: false, build: args => [...args] },
    }, home)
    assert.deepEqual(Object.keys(env).filter(k => /^DSH_/i.test(k)).sort(), ['DSH_E2E_BROWSER', 'DSH_HOME', 'DSH_PROFILE', 'DSH_PROFILE_DIR'])
    assert.equal(env.DSH_PROFILE_DIR, join(home, 'profiles/web'))
    assert.equal(env.PATH?.split(delimiter)[0], pnpmDir)
    assert.equal(env.PNPM_HOME, 'shared')
    assert.equal(overlay.dsh_home, 'other')
  } finally { removeDir(run) }
})

it('L1 runtime compiler: isolated subprocess sees shared tool settings and leaves its parent unchanged', () => {
  const run = makeTempDir('compiler env-')
  try {
    cpSync(join(repoRoot, 'scripts/.build/core'), join(run, 'scripts/.build/core'), { recursive: true })
    cpSync(join(repoRoot, 'package.json'), join(run, 'package.json'))
    const tsc = join(run, 'node_modules/typescript/bin')
    mkdirSync(tsc, { recursive: true })
    writeFileSync(join(tsc, 'tsc'), `
      const assert = require('node:assert/strict'), path = require('node:path'), env = process.env;
      assert.ok(env.DSH_HOME.startsWith(path.join(process.cwd(), '.tmp/children/')));
      assert.equal(env.DSH_PROFILE, 'web');
      assert.equal(env.DSH_PROFILE_DIR, path.join(env.DSH_HOME, 'profiles/web'));
      assert.equal(env.DSH_ENV_TEST_RUN, undefined);
      assert.equal(env.DSH_WEB_URL, undefined);
      assert.equal(env.PNPM_HOME, 'shared');
    `)
    const result = runToFiles(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { prepareTestRuntime } from './scripts/.build/core/test-entry.js';
      const before = { ...process.env };
      prepareTestRuntime();
      assert.deepEqual({ ...process.env }, before);
    `], { cwd: run, env: { ...isolatedTestEnv(process.env, run), ...parent }, timeoutMs: 15_000,
      stdoutPath: join(run, 'compiler.out'), stderrPath: join(run, 'compiler.err') })
    assert.equal(result.status, 0, result.stderr)
  } finally { removeDir(run) }
})
