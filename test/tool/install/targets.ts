import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture, sourceRoot } from '../../../scripts/.build/test/harness/environment.js'
import { prepareDevelopment } from '../dev/development.js'
import { packageFixture, tarball } from '../pack/artifacts.js'
import { workspaceDshVersion as dsh } from '../../../scripts/.build/test/harness/dsh-version.js'
import { describeArtifact, loadArtifacts, newBatch, publishManifest, sourceState } from "../../../scripts/.build/pack/artifacts.js"
import { registerVerification, writeReport } from '../../../scripts/.build/test/verification-store.js'
import { plannedChecks, type Report } from '../../../scripts/.build/test/verification.js'
import { loadCommandContext } from "../../../scripts/.build/command-context.js"
import type { DeliveryReport } from "../../../scripts/.build/install/profile-install.js"

// Minimal synthetic bundles, not the project's actual plugins. Exercise the
// same evidence contract and archive path as production without starting a test run.
export function targetPackages(root: string, names = ['role-agent', 'codex-login', 'compaction-count'], version = '1.0.0') {
  const { batch, directory } = newBatch(root)
  const packages = names.map(name => {
    const f = packageFixture()
    Object.assign(f.manifest, { version, dshPlugin: { profileDefaults: './profile.defaults.patch.yml' } })
    if (name !== 'role-agent') {
      Object.assign(f.manifest.dsh, { client: { platform: 'web' } })
      Object.assign(f.manifest.exports, { './client': './lib/client.js' })
      f.files['lib/client.js'] = 'void 0'
    }
    f.files['package.json'] = JSON.stringify(f.manifest)
    f.files['profile.defaults.patch.yml'] = "- id: alpha\n  name: '@mbda9091/alpha'\n  config: {}\n"
    for (const key of Object.keys(f.files)) f.files[key] = f.files[key]!.replaceAll('alpha', name)
    const plugin = join(root, 'plugins', name); mkdirSync(plugin, { recursive: true })
    writeFileSync(join(plugin, 'package.json'), f.files['package.json'])
    const path = `local-${name}-${version}.tgz`; writeFileSync(join(directory, path), tarball(f.files))
    return describeArtifact(join(directory, path), path)
  })
  const scope = [...names].sort().join('+')
  const path = publishManifest(root, { version: 2, scope, fingerprint: {}, batch, createdAt: new Date().toISOString(), source: sourceState(root, scope), tools: { node: process.version, pnpm: '11.28.5', dsh }, packages })
  return loadArtifacts(root, path)
}
export function fakeAcceptance(set: ReturnType<typeof targetPackages>, status: Report['status'] = 'passed') {
  const platform = process.platform === 'darwin' ? 'mac' : 'linux', run = crypto.randomUUID()
  const real = set.manifest.packages.map(p => p.name.split('/')[1]!)
  const scope = { all: false, unit: real, real, repo: [] }, now = new Date().toISOString()
  const artifact = registerVerification(set, scope, platform, dsh, run)
  return writeReport(set.root, run, { version: 3, startedAt: now, finishedAt: now, status, dsh, platform, node: process.version, scope, artifact,
    checks: plannedChecks(scope).map(c => ({ ...c, status: status === 'passed' ? 'passed' : 'failed' })) })
}
export function prepareTarget(f: ReturnType<typeof fixture>) {
  const dev = prepareDevelopment(f), host = join(f.root, '.formal-host'), home = join(f.root, '.formal-home')
  mkdirSync(host)
  const cli = join(host, 'cli.cjs'), trace = join(f.root, '.target-trace'), mode = join(f.root, '.target-mode')
  const storeTrace = trace + '-stores'
  const recordStores = `fs.appendFileSync(${JSON.stringify(storeTrace)},JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(npm|pnpm)_config_store_dir$/i.test(key))))+'\\n');`
  const parser = JSON.stringify(pathToFileURL(join(sourceRoot, 'scripts/.build/pack/artifact-package.js')).href)
  writeFileSync(cli, `const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2);
    ${recordStores}
    const mode=fs.existsSync(${JSON.stringify(mode)})?fs.readFileSync(${JSON.stringify(mode)},'utf8'):'';
    if(args[0]==='--version'){
      require('node:assert/strict').ok(process.cwd().startsWith(${JSON.stringify(join(f.root, '.tmp/'))}));
      require('node:assert/strict').equal(require('node:os').tmpdir(),process.cwd());
      console.log(mode==='version'?'0.9.0':'${dsh}');process.exit(0)}
    if(args.includes('--dump-config')){const m=JSON.parse(fs.readFileSync(path.join(process.env.DSH_PROFILE_DIR,'package.json')));for(const name of m.dsh.profile.bundles)console.log('- id: '+name.split('/').at(-1)+'\\n  name: '+JSON.stringify(name));process.exit(0)}
    fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(args)+'\\n');
    import(${parser}).then(({readPackage})=>{const p=readPackage(fs.readFileSync(args[4])),profile=process.env.DSH_PROFILE_DIR;
      if(mode==='second-fails'&&p.name==='@mbda9091/codex-login')process.exit(2);
      fs.mkdirSync(profile,{recursive:true});const file=path.join(profile,'package.json');
      const manifest=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{};
      manifest.dependencies??={};manifest.dependencies[p.name]='file:'+args[4];
      manifest.dsh??={profile:{bundles:[]}};if(!manifest.dsh.profile.bundles.includes(p.name))manifest.dsh.profile.bundles.push(p.name);
      fs.writeFileSync(file,JSON.stringify(manifest));
      if(mode==='warning')console.error('warning: test diagnostic');
      if(mode==='restart')console.log('restart-required');
      if(mode==='load-fail')console.error('application: failed');
    }).catch(e=>{console.error(e);process.exitCode=1});`)
  writeFileSync(dev.pnpm, `const fs=require('node:fs'),path=require('node:path');
    ${recordStores}
    fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify(process.argv.slice(2))+'\\n');
    import(${parser}).then(({readPackage})=>{const name=process.argv[3],spec=JSON.parse(fs.readFileSync('package.json')).dependencies[name];
      const p=readPackage(fs.readFileSync(path.resolve(spec.slice(5)))),dir=path.join('node_modules',name);
      const integrity='sha512-'+require('node:crypto').createHash('sha512').update(fs.readFileSync(spec.slice(5))).digest('base64');
      const key=name+'@'+spec;
      fs.writeFileSync('pnpm-lock.yaml',JSON.stringify({importers:{'.':{dependencies:{[name]:{specifier:spec,version:spec}}}},packages:{[key]:{resolution:{tarball:spec,integrity}}},snapshots:{[key]:{}}}));
      if(fs.existsSync(dir)&&fs.lstatSync(dir).isSymbolicLink())fs.unlinkSync(dir);
      for(const [file,bytes]of p.files){const dest=path.join(dir,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes)}
    }).catch(e=>{console.error(e);process.exitCode=1});`)
  const fields = { dshCli: cli, home, profile: 'web', surface: 'web', platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux' }
  const context = () => loadCommandContext(fields, f.root, dev.env, 'target')
  return { ...dev, cli, host, home, trace, storeTrace, mode, fields, context }
}
export function prepareDelivery(parent: ReturnType<typeof fixture>) {
  const f = fixture(parent.root), t = prepareTarget(f), home = join(parent.root, 'home')
  t.fields.home = home
  const directory = join(home, 'profiles/web'); mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), '{}')
  return { ...t, home, root: f.root, directory }
}
export const installOptions = (root: string) => ({ archiveRoot: join(dirname(root), 'delivery/releases'), dryRun: false })
export const deliveryReport = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as DeliveryReport
