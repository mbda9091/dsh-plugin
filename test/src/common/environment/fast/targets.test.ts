import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { environmentCase, environmentTest as it, snapshot } from '../../harness/environment.js'
import { prepareTarget, prepareDelivery, targetPackages, fakeAcceptance, installOptions, deliveryReport } from '../../harness/targets.js'
import { inspectTarget } from "../../../../../scripts/.build/core/formal-target.js"
import { resolveInstallTarget } from "../../../../../scripts/.build/core/install-target.js"
import { loadCommandContext } from "../../../../../scripts/.build/core/command-context.js"
import { runProfileInstall, deliveryDiagnostics } from "../../../../../scripts/.build/commands/profile-install.js"
import { runStatus } from "../../../../../scripts/.build/commands/status.js"

it('TGT-01 explicit external target rejects workspace aliases and rechecks path replacement', () => environmentCase('TGT-01', f => {
  const t = prepareTarget(f), bin = join(f.root, 'node_modules/.bin'); mkdirSync(bin, { recursive: true })
  const alias = join(bin, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
  if (process.platform === 'win32') writeFileSync(alias, `@echo off\n"%_prog%" "${t.entry}" %*\n`)
  else symlinkSync(t.entry, alias, 'file')
  const before = readFileSync(f.paths.local)
  const target = resolveInstallTarget(t.fields, f.root, t.env)
  assert.equal(target.dshCli, t.cli)
  assert.equal(target.home, t.home)
  const inspect = (dshCli: string) => inspectTarget(loadCommandContext({ ...t.fields, dshCli }, f.root, t.env, 'target'))
  assert.throws(() => inspect(t.entry), /workspace development/)
  assert.throws(() => inspect(alias), /workspace development/)
  const identity = inspectTarget(t.context()).identity
  assert.equal(identity.entry, t.cli)
  for (const home of ['plugins/common/forbidden-home', 'archive-plugins/forbidden-home']) {
    const context = loadCommandContext({ ...t.fields, home: join(f.root, home) }, f.root, t.env, 'target')
    assert.throws(() => inspectTarget(context), /overlap/)
  }
  renameSync(t.host, t.host + '-original'); symlinkSync(dirname(t.entry), t.host, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => inspectTarget(t.context()), /workspace development/)
  assert.equal(existsSync(t.home), false)
  assert.deepEqual(readFileSync(f.paths.local), before)
}))

it('TGT-02 invalid selection platform version coverage and all fail before target writes', () => environmentCase('TGT-02', async f => {
  const t = prepareDelivery(f), set = targetPackages(t.root); fakeAcceptance(set)
  const before = snapshot(t.home)
  for (const flags of [{}, { home: t.home }, { target: 'missing' }, { target: 'missing', ...t.fields }]) assert.throws(() => loadCommandContext(flags, f.root, t.env, 'target'))
  const options = installOptions(t.root)
  for (const only of ['', '@mbda9091/missing', '@mbda9091/role-agent,@mbda9091/role-agent']) await assert.rejects(runProfileInstall({ ...options, only }, t.context()))
  await assert.rejects(runProfileInstall(options, { ...t.context(), target: { ...t.context().target!, platform: t.fields.platform === 'windows' ? 'mac' : 'windows' } }), /platform/)
  await assert.rejects(runProfileInstall(options, { ...t.context(), target: { ...t.context().target!, surface: 'desktop' } }), /surface|compatible/)
  writeFileSync(t.mode, 'version'); await assert.rejects(runProfileInstall(options, t.context()), /incompatible DSH version/)
  assert.equal(existsSync(t.trace), false); assert.deepEqual(snapshot(t.home), before)
  const profile = join(t.home, 'profiles/web'); renameSync(profile, profile + '-original'); symlinkSync(f.personal, profile, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => inspectTarget(t.context()), /link/)
}))

it('TGT-03 previews do not write targets and execution rechecks artifact bytes and explicit subsets', () => environmentCase('TGT-03', async f => {
  const t = prepareDelivery(f), set = targetPackages(t.root); fakeAcceptance(set)
  const before = snapshot(t.home), options = { ...installOptions(t.root), only: '@mbda9091/role-agent' }
  assert.equal(await runProfileInstall({ ...options, dryRun: true }, t.context()), 0)
  assert.deepEqual(snapshot(t.home), before); assert.equal(existsSync(options.archiveRoot), false)
  let report = ''
  assert.equal(await runProfileInstall(options, t.context(), p => { report = p }), 0)
  assert.deepEqual(deliveryReport(report).packages.map(p => p.status), ['installed', 'skipped', 'skipped'])
  const installed = snapshot(t.home)
  writeFileSync(join(dirname(set.path), set.manifest.packages[0]!.path), 'changed after preview')
  await assert.rejects(runProfileInstall(options, t.context()), /hash changed/)
  assert.deepEqual(snapshot(t.home), installed)
  const next = targetPackages(t.root); fakeAcceptance(next)
  assert.equal(await runProfileInstall(installOptions(t.root), t.context(), p => { report = p; writeFileSync(f.paths.local, 'broken legacy config') }), 0)
  assert.equal(deliveryReport(report).status, 'installed')
}))

it('TGT-05 link overwrite reparses without remove and status detects residual source junctions', () => environmentCase('TGT-05', async f => {
  const t = prepareDelivery(f), source = join(f.root, 'alpha'); mkdirSync(source); writeFileSync(join(source, 'sentinel'), 'source stays')
  const set = targetPackages(t.root, ['role-agent']); fakeAcceptance(set)
  const profile = join(t.home, 'profiles/web'), installed = join(profile, 'node_modules/@mbda9091/role-agent')
  mkdirSync(dirname(installed), { recursive: true }); symlinkSync(source, installed, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { '@mbda9091/role-agent': 'file:old.tgz' }, dsh: { profile: { bundles: ['@mbda9091/role-agent'] } } }))
  assert.equal(runStatus({ manifest: set.path }, t.context()), 1)
  const before = snapshot(source)
  const stores = (env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(env).filter(([key]) => /^(npm|pnpm)_config_store_dir$/i.test(key)))
  for (const explicit of [true, false]) {
    // Existing metadata cannot override the caller's system settings or create a store override.
    writeFileSync(join(profile, 'node_modules/.modules.yaml'), explicit ? JSON.stringify({ storeDir: join(f.root, 'legacy-store/v11') }) : '[invalid yaml')
    writeFileSync(t.storeTrace, '')
    const context = t.context()
    if (!explicit) for (const key of Object.keys(stores(context.env))) delete context.env[key]
    let report = ''
    assert.equal(await runProfileInstall(installOptions(t.root), context, p => { report = p }), 0)
    assert.equal(deliveryReport(report).packageConfiguration, 'system')
    assert.equal('store' in deliveryReport(report), false)
    const recorded = readFileSync(t.storeTrace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.ok(recorded.length >= 3, 'version, add and update must receive system settings')
    for (const env of recorded) assert.deepEqual(env, stores(context.env))
  }
  assert.deepEqual(snapshot(source), before); assert.equal(runStatus({ manifest: set.path }, t.context()), 0)
  const calls = readFileSync(t.trace, 'utf8'); assert.doesNotMatch(calls, /remove/); assert.match(calls, /update/)
}))

it('TGT-06 partial failure warnings loading failure and restart remain separate from file delivery', () => environmentCase('TGT-06', async f => {
  const t = prepareDelivery(f), set = targetPackages(t.root); fakeAcceptance(set)
  let report = ''; writeFileSync(t.mode, 'second-fails')
  assert.equal(await runProfileInstall(installOptions(t.root), t.context(), p => { report = p }), 1)
  assert.deepEqual(deliveryReport(report).packages.map(p => p.status), ['installed', 'failed', 'not-attempted'])
  assert.doesNotMatch(readFileSync(t.trace, 'utf8'), /remove/)
  for (const [mode, code, loaded] of [['warning', 1, 'unconfirmed'], ['restart', 0, 'restart-required'], ['load-fail', 1, 'failed']] as const) {
    writeFileSync(t.mode, mode)
    assert.equal(await runProfileInstall({ ...installOptions(t.root), only: '@mbda9091/role-agent' }, t.context(), p => { report = p }), code)
    const p = deliveryReport(report).packages[0]!
    assert.equal(p.status, 'installed'); assert.equal(p.loaded, loaded); assert.equal(p.capability, 'unverified')
    if (mode === 'warning') assert.equal(p.warnings.length, 1)
  }
  assert.equal(deliveryDiagnostics('warnings: []\napplication: applied\nenabled').loaded, 'unconfirmed')
}))
