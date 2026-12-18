import assert from 'node:assert/strict'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { it, type TestContext } from 'node:test'
import { runToTemporaryFiles } from '../../../tool/.build/shared/exec.js'
import { commonGroup, fullScope, needsBrowser, selectScope } from '../../../tool/.build/test/scope.js'
import { makeTempDir, removeDir } from '../../../tool/.build/test/harness/tmp.js'

const ids = ['compaction-count', 'notify-web', 'role-agent']
const empty = { all: false, repo: [], unit: [], real: [] }
function plugin(id: string) {
  return { name: `@mbda9091/${id}`, version: '1.0.0', devDependencies: { sdk: '1.0.0-rc.2' },
    dsh: { bundle: {}, targets: { surfaces: ['web'], platforms: ['linux', 'mac'] }, ...(id === 'role-agent' ? {} : { client: {} }) },
    wireit: { build: { dependencies: id === 'notify-web' ? ['../common/display:build'] : [] } } }
}
function lock(transitive = '1.0.9', checksum = 'A') {
  return { lockfileVersion: '9.0', importers: {
    'plugins/role-agent': { devDependencies: { sdk: { specifier: '1.0.0-rc.2', version: '1.0.0-rc.2(hash)' } } },
  }, packages: { 'sdk@1.0.0-rc.2': {}, [`@scope/util@${transitive}`]: { resolution: { integrity: checksum } } },
  snapshots: { 'sdk@1.0.0-rc.2(hash)': { dependencies: { '@scope/util': transitive } }, [`@scope/util@${transitive}`]: {} } }
}
function fixture(t: TestContext) {
  const root = makeTempDir('scope')
  t.after(() => removeDir(root))
  const git = (...args: string[]) => {
    const result = runToTemporaryFiles(root, 'git', args, { cwd: root, timeoutMs: 10000 })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const put = (path: string, content: unknown = '') => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content))
  }
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid')
  put('.gitignore', '.tmp/\n*.log\n')
  put('package.json', { devDependencies: { tool: '^1.0.0' } })
  put('pnpm-lock.yaml', lock())
  for (const id of ids) put(`plugins/${id}/package.json`, plugin(id))
  put('plugins/common/core/package.json', { name: '@mbda9091/core' })
  put('plugins/common/display/package.json', { name: '@mbda9091/display', devDependencies: { '@mbda9091/core': 'workspace:*' } })
  put('plugins/compaction-count/src/projection.ts', 'export const n = 1')
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD') }
  const base = commit()
  return { root, put, commit, base, scope: (ci = false) => selectScope(root, base, ci) }
}

it('keeps preset generator and policy changes local but checks all consumers for framework changes', t => {
  const { root, put, commit } = fixture(t)
  const preset = { ...plugin('sample'), dshPlugin: { preset: { id: 'sample', name: 'Sample' } } }
  delete preset.dsh.client
  put('plugins/sample/package.json', preset)
  const base = commit()
  const one = { ...empty, unit: ['sample'], real: ['sample'] }
  for (const file of ['policy.yml', 'build/preset.ts']) {
    put(`plugins/sample/${file}`)
    assert.deepEqual(selectScope(root, base, false), one)
  }
  put('plugins/sample/package.json', { ...preset, version: '1.0.1' })
  commit()
  assert.deepEqual(selectScope(root, base, true), one)
  put('tool/build/preset.ts')
  assert.deepEqual(selectScope(root, base, false).real, [...ids, 'sample'])
})

it('V4: local untracked, rename and mixed paths form a union; CI only compares commits', t => {
  const { root, put, commit, scope, base } = fixture(t)
  put('docs/guide.md'); put('plugins/common/README.md'); put('tool.log'); put('pnpm-lock.yaml', JSON.stringify(lock(), null, 2))
  assert.deepEqual(scope(), empty)
  put('test/src/plugins/role-agent/l3/logic.test.ts')
  put('plugins/compaction-count/src/projection.ts', 'export const n = 2')
  const unit = { ...empty, unit: ['compaction-count', 'role-agent'] }
  assert.deepEqual(scope(), unit); assert.equal(needsBrowser(root, scope()), false)
  assert.deepEqual(scope(true), empty)
  commit()
  put('plugins/notify-web/src/client/index.ts'); put('plugins/notify-web/src/index.ts')
  renameSync(join(root, 'plugins/compaction-count/src/projection.ts'), join(root, 'plugins/notify-web/src/mixed.ts'))
  put('test/src/plugins/role-agent/l4/probe.ts')
  assert.deepEqual(scope(true), unit)
  assert.deepEqual(scope(), { ...empty, unit: ids, real: ['notify-web', 'role-agent'] })
  assert.ok(needsBrowser(root, scope()))
  assert.equal(needsBrowser(root, { ...empty, unit: ['role-agent'], real: ['role-agent'] }), false)
  assert.throws(() => selectScope(root, '0'.repeat(base.length), true), /base/)
  assert.throws(() => selectScope(root, 'f'.repeat(base.length), true), /base/)
  put('unknown/tool.ts'); put('plugins/not-active/src/new.ts')
  assert.throws(() => scope(), error => String(error).includes('unknown/tool.ts') && String(error).includes('not-active'))
})

it('V4: shared workspace and Wireit consumers are transitive; all impacted is not all mode', t => {
  const { scope, put } = fixture(t)
  put('plugins/common/core/src/format.ts')
  assert.deepEqual(scope(), { all: false, repo: ['shared'], unit: ['notify-web'], real: ['notify-web'] })
  put('scripts/init.sh'); put('scripts/src/commands/pack.ts'); put('scripts/src/core/install-host.ts')
  assert.deepEqual(scope(), { all: false, repo: ['init', 'build', 'install', 'shared'], unit: ids, real: ids })
})

it('V4: changed cross-package contracts need all build outputs; legacy integration changes select all', t => {
  const { root, scope, put } = fixture(t)
  put('test/src/common/l1/plugin-target-guard.test.ts')
  put('test/src/common/l3/target-environment.test.ts')
  put('test/src/common/l2/contracts.test.ts')
  put('test/src/common/l3/l4-retention.test.ts')
  put('test/src/runner/units.ts')
  assert.deepEqual(scope(), { ...empty, repo: ['build', 'install', 'test'], unit: ids })
  put('test/src/integration/conversations.ts')
  assert.deepEqual(scope(), fullScope(root))
})

it('uses plugin case ownership, keeping manual acceptance out of CI', t => {
  const { scope, put } = fixture(t)
  put('test/plugins/role-agent/acceptance/run-dsh.mjs')
  assert.deepEqual(scope(), empty)
  put('test/plugins/notify-web/unit/notification.test.ts')
  assert.deepEqual(scope(), { ...empty, unit: ['notify-web'] })
  put('test/plugins/role-agent/fixtures/contract/package.json', {})
  put('test/plugins/compaction-count/real/host.ts')
  assert.deepEqual(scope(), { ...empty, unit: ids, real: ['compaction-count', 'role-agent'] })
  put('test/fixtures/web-hello/package.json', {})
  assert.deepEqual(scope(), { ...empty, repo: ['test'], unit: ids, real: ids })
  put('test/plugins/role-agent/typo/case.ts')
  assert.throws(() => scope(), /unknown change paths/)
})

it('recognizes old and new launchers, manual tooling and embedded integration inputs', t => {
  const { scope, put, root } = fixture(t)
  put('tool/test/acceptance/run-service.mjs')
  assert.deepEqual(scope(), empty)
  put('scripts/src/git-hooks.ts'); put('tool/git-hooks.mjs')
  assert.deepEqual(scope(), { ...empty, repo: ['init'] })
  put('tool/package-work.ts')
  assert.deepEqual(scope(), { ...empty, repo: ['init', 'build'], unit: ids, real: ids })
  put('test/plugins/role-agent/fixtures/contract/integration.js')
  assert.deepEqual(scope(), fullScope(root))
})

it('groups tool tests by owner rather than file name, and schedules a real batch for artifact checks', t => {
  const { scope, put } = fixture(t)
  for (const [path, expected] of Object.entries({ build: 'build', pack: 'build', dev: 'install',
    install: 'install', test: 'test', 'repo/init': 'init', 'repo/real': 'init', 'repo/shared': 'shared', 'repo/build': 'build' })) {
    assert.equal(commonGroup(`test/tool/${path}/profile-build.test.ts`), expected)
  }
  assert.throws(() => commonGroup('test/tool/unknown/profile.test.ts'), /unknown tool test/)
  put('test/tool/dev/real/build.test.ts')
  put('test/tool/repo/init/helper.ts')
  assert.deepEqual(scope(), { ...empty, repo: ['init', 'install'] })
  put('test/tool/build/contracts.test.ts')
  assert.deepEqual(scope(), { ...empty, repo: ['init', 'build', 'install'], unit: ids })
  put('test/tool/pack/real/artifacts.test.ts')
  assert.deepEqual(scope(), { ...empty, repo: ['init', 'build', 'install'], unit: ids, real: ids })
})

it('unions deleted legacy cases and new paths, and runs integration on both addition and deletion', t => {
  const { root, put, commit } = fixture(t)
  put('test/src/plugins/role-agent/l3/logic.test.ts')
  const legacy = commit()
  const old = join(root, 'test/src/plugins/role-agent/l3/logic.test.ts')
  const moved = join(root, 'test/plugins/notify-web/unit/logic.test.ts')
  mkdirSync(dirname(moved), { recursive: true })
  renameSync(old, moved)
  const migrated = commit()
  assert.deepEqual(selectScope(root, legacy, true), { ...empty, unit: ['notify-web', 'role-agent'] })
  put('test/integration/fixture.json', {})
  const added = commit()
  const full = selectScope(root, migrated, true)
  assert.deepEqual(full, fullScope(root))
  assert.ok(needsBrowser(root, full))
  renameSync(join(root, 'test/integration/fixture.json'), join(root, 'removed.log'))
  assert.deepEqual(selectScope(root, added, false), full)
  put('unmapped.ts')
  assert.throws(() => selectScope(root, added, false), /unmapped.ts/)
})

it('V4: plugin README edits alone select nothing and never mask other changes', t => {
  const { scope, put, commit, root } = fixture(t)
  put('plugins/role-agent/README.md')
  const baseline = commit()
  put('plugins/role-agent/README.md', 'updated links')
  assert.deepEqual(selectScope(root, baseline, false), empty)
  commit()
  assert.deepEqual(selectScope(root, baseline, true), empty)
  put('plugins/role-agent/src/index.ts')
  const one = { ...empty, unit: ['role-agent'], real: ['role-agent'] }
  assert.deepEqual(scope(), one)
  renameSync(join(root, 'plugins/role-agent/src/index.ts'), join(root, 'source.log'))
  renameSync(join(root, 'plugins/role-agent/README.md'), join(root, 'old.log'))
  assert.deepEqual(selectScope(root, baseline, false), one)
  assert.deepEqual(selectScope(root, baseline, true), empty)
})

it('V4: new plugins and direct lock changes stay scoped to the package', t => {
  const { scope, put } = fixture(t)
  put('plugins/role-agent/README.md')
  put('plugins/new-plugin/package.json', plugin('new-plugin'))
  const members = ['new-plugin']
  assert.deepEqual(scope(), { ...empty, unit: members, real: members })
  const direct = lock()
  direct.importers['plugins/role-agent'].devDependencies.sdk.version = '1.0.0-rc.11'
  put('pnpm-lock.yaml', direct)
  assert.equal(scope().all, true)
})

it('V4: checksums, downgrades and package releases only select consumers; resolved transitive upgrades select all', t => {
  const { root, scope, put } = fixture(t)
  const one = { ...empty, unit: ['role-agent'], real: ['role-agent'] }
  put('pnpm-lock.yaml', lock('1.0.9', 'B')); assert.deepEqual(scope(), one)
  put('pnpm-lock.yaml', lock('1.0.8')); assert.deepEqual(scope(), one)
  put('plugins/role-agent/package.json', { ...plugin('role-agent'), version: '1.1.0' }); assert.deepEqual(scope(), one)
  put('pnpm-lock.yaml', lock('1.0.10'))
  assert.deepEqual(scope(), fullScope(root)); assert.equal(scope().all, true)
  put('pnpm-lock.yaml', lock()); put('plugins/role-agent/package.json', { ...plugin('role-agent'), devDependencies: { sdk: '1.0.0-rc.10' } })
  assert.deepEqual(scope(), fullScope(root))
  put('plugins/role-agent/package.json', plugin('role-agent')); put('package.json', { devDependencies: { tool: '^1.0.1' } })
  assert.deepEqual(scope(), { all: true, repo: ['init', 'build', 'install', 'test', 'shared'], unit: ids, real: ids })
})
