import { workspaceDshVersion } from '../../harness/dsh-version.js'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { environmentTest as it } from '../../harness/environment.js'
import { runWeb } from "../../../../../scripts/.build/commands/web.js"
import { runInstall } from "../../../../../scripts/.build/commands/install.js"
import { loadCommandContext } from "../../../../../scripts/.build/core/command-context.js"
import { developmentPaths, verifyDevelopmentLinks } from "../../../../../scripts/.build/core/development.js"
import { developmentStatus, stopDevelopment } from "../../../../../scripts/.build/core/development-process.js"
import { waitForExit, waitForHttpClosed } from "../../../../../scripts/.build/core/exec.js"
import { inspectWebPatch } from "../../../../../scripts/.build/core/web-patch.js"
import { environmentCase, sourceRoot, snapshot } from '../../harness/environment.js'
import { launchDevelopment, prepareDevelopment } from '../../harness/development.js'
import { buildPackage } from '../../../../../scripts/.build/core/build-package.js'
import { chromium, firefox } from 'playwright-core'

type FixturePage = { devSession(path: string): Promise<string>; resumeSession(id: string): boolean }

it('DEV-03 real link, loaded revisions, restart/reset persistence (DEV-01/04/05 real)', { timeout: 240_000 }, () => environmentCase('DEV-03', async f => {
  const d = prepareDevelopment(f)
  const pnpm = process.env.DSH_ENV_TEST_PNPM
  assert.ok(pnpm, 'real suite requires --pnpm-script')
  // Share only the immutable locked host; every mutable directory belongs to this fixture.
  const dependency = join(f.root, 'node_modules/@deepseek-ai/dsh')
  rmSync(dependency, { recursive: true })
  symlinkSync(realpathSync(join(sourceRoot, 'node_modules/@deepseek-ai/dsh')), dependency, process.platform === 'win32' ? 'junction' : 'dir')
  d.env.DSH_PNPM = pnpm;
  f.writeLegacySentinel() // Malformed legacy JSON remains a sentinel, never a source of settings.
  const plugin = { packageName: '@mbda9091/m3-fixture', dir: join(f.root, 'plugins/m3-fixture') }
  const src = join(plugin.dir, 'src')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(plugin.dir, 'package.json'), JSON.stringify({ name: plugin.packageName, version: '1.0.0', type: 'module', exports: { '.': './lib/index.js', './client': './lib/client.js' }, files: ['lib', 'cordis.patch.yml'],
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', immediately: true }, targets: { surfaces: ['web'], platforms: ['windows', 'mac', 'linux'] } } }))
  writeFileSync(join(plugin.dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { allowJs: true, rootDir: 'src', outDir: 'lib', types: [] }, include: ['src/*.js'] }))
  writeFileSync(join(plugin.dir, 'cordis.patch.yml'), '- insert:\n    - id: m3-fixture\n      name: "@mbda9091/m3-fixture"\n')
  writeFileSync(join(f.root, 'profiles/web/cordis.dev.patch.yml'), "- id: hmr\n  config:\n    root: ['${repoRoot}/plugins/m3-fixture/lib']\n")
  const p = developmentPaths(f.root), marker = join(p.home, 'loaded-revision')
  const host = (n: number) => writeFileSync(join(src, 'index.js'), `import {writeFileSync} from 'node:fs'; export const name='m3-fixture'; export const inject=['connection','sessions'];
    export function apply(ctx){
      writeFileSync(${JSON.stringify(marker)},${JSON.stringify(String(n))});
      ctx.effect(()=>ctx.connection.fetch.register({path:'/api/m3-fixture/seed',methods:['POST'],requestBody:'buffered',async fetch(req){
        const session=ctx.sessions.get(await req.json());
        session.append('turn/start',{turn:0});
        session.append('user/message',{id:crypto.randomUUID(),role:'user',source:{kind:'user'},content:[{type:'text',text:'Persisted development message'}]},{surfaceOp:'append'});
        session.append('turn/end',{turn:0,reason:{kind:'blocked'}});
        return Response.json({ok:true})
      }}))
    }`)
  const client = (n: number) => writeFileSync(join(src, 'client.js'), `window.__ModuleLoader__.load({id:'@mbda9091/m3-fixture',factory(require){
    const h=require('react').createElement;
    return {inject:['slots','workspaces','uiWorkspace','sessions'],apply(ctx){
      window.devSession=async path=>{
        const id=await ctx.get('uiWorkspace').connectWorkspace((await ctx.get('workspaces').create({path})).workspaceId);
        const response=await fetch(new URL('api/m3-fixture/seed',document.baseURI),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(id)});
        if(!response.ok)throw new Error('seed failed');return id
      };
      window.resumeSession=id=>{ if(!ctx.get('sessions').list.getSnapshot().byId?.[id])return false;ctx.get('uiWorkspace').openSession(id);return true };
      ctx.slots.inject('conversation.composer.dock',()=>ctx.slots.register({name:'conversation.composer.dock',id:'m3-fixture'},()=>h('span',null,'Client revision ${n}')))
    }}
  }})`)
  const build = () => assert.equal(buildPackage(plugin.dir, false, d.env), 0)
  host(1); client(1); build()
  const context = loadCommandContext({}, f.root, d.env, 'development')
  assert.equal(await runInstall({ mode: 'link', dryRun: false, skipBuild: true, all: false }, context), 0)
  verifyDevelopmentLinks(context, [plugin])
  const linked = join(p.profile, 'node_modules', plugin.packageName)
  const beforeRepeat = lstatSync(linked, { bigint: true })
  assert.equal(await runInstall({ mode: 'link', developmentPlugin: 'm3-fixture', dryRun: false, skipBuild: true, all: false }, context), 0)
  verifyDevelopmentLinks(context, [plugin])
  assert.equal(lstatSync(linked, { bigint: true }).ctimeNs, beforeRepeat.ctimeNs, 'a valid link must not be reinstalled')
  assert.deepEqual(inspectWebPatch(p.patch, f.root).roots, [join(plugin.dir, 'lib')])
  const patch = readFileSync(p.patch)
  writeFileSync(join(p.home, 'debug-session'), 'keep me')
  await runWeb(['init'], f.root, d.env); assert.deepEqual(readFileSync(p.patch), patch)
  const browser = process.env.DSH_ENV_TEST_BROWSER
  let session: string | undefined
  for (let i = 1; i <= 2; i++) {
    const { started } = await launchDevelopment(f.root, d.env)
    let cleanUrl: string | undefined
    try {
      const runtime = JSON.parse(readFileSync(p.runtime, 'utf8')); cleanUrl = runtime.url
      assert.equal(readFileSync(marker, 'utf8'), String(i), 'fresh host must actually load changed link output')
      assert.equal(readFileSync(join(p.home, 'debug-session'), 'utf8'), 'keep me')
      assert.deepEqual(readFileSync(p.patch), patch)
      assert.equal(lstatSync(linked, { bigint: true }).ctimeNs, beforeRepeat.ctimeNs)
      if (browser) {
        const instance = await (browser === 'firefox' ? firefox : chromium).launch({ executablePath: process.env.DSH_ENV_TEST_BROWSER_PATH || undefined })
        try {
          const page = await instance.newPage()
          // The runtime record intentionally contains only the origin. Consume
          // this fixture's launch URL locally; never print it or put it in evidence.
          const launch = readFileSync(join(f.root, 'supervisor.out'), 'utf8').match(/dsh web:\s*(https?:\/\/\S+)/)?.[1]
          assert.ok(launch && new URL(launch).origin === cleanUrl)
          await page.goto(launch, { waitUntil: 'domcontentloaded' }).catch(() => assert.fail('could not open development Web'))
          await page.waitForFunction(() => typeof (globalThis as unknown as FixturePage).devSession === 'function')
          if (!session) session = await page.evaluate(root => (globalThis as unknown as FixturePage).devSession(root), f.root)
          assert.ok(session)
          const resume = async (n: number) => {
            await page.waitForFunction(id => (globalThis as unknown as FixturePage).resumeSession?.(id), session!)
            await page.getByText('Persisted development message', { exact: true }).first().waitFor()
            await page.getByText(`Client revision ${n}`, { exact: true }).waitFor()
          }
          await resume(i)
          if (i === 1) {
            client(2); build()
            await page.reload({ waitUntil: 'domcontentloaded' })
            await resume(2)
          }
        } finally { await instance.close() }
      }
      if (i === 1) { host(2); build() }
      await assert.rejects(runWeb(['--no-open', '--port', '0'], f.root, d.env), /already recorded/)
      assert.match(await developmentStatus(context), /running/)
    } finally { await stopDevelopment(context); await waitForExit(started.child, 10_000) }
    assert.ok(cleanUrl); await waitForHttpClosed(cleanUrl, 10_000)
  }
  const before = snapshot(plugin.dir)
  const { started } = await launchDevelopment(f.root, d.env)
  try { await runWeb(['reset', '--yes'], f.root, d.env) }
  finally { if (existsSync(p.runtime)) await stopDevelopment(context); await waitForExit(started.child, 10_000) }
  assert.equal(existsSync(p.directory), false)
  assert.deepEqual(snapshot(plugin.dir), before)
  writeFileSync(join(process.env.DSH_ENV_TEST_RUN!, 'DEV-03-details.json'), JSON.stringify({ coverage: ['DEV-01 real', 'DEV-03', 'DEV-04 real duplicate', 'DEV-05 real'], host: workspaceDshVersion, revisionsLoaded: [1, 2], resetSourceUnchanged: true, personalSentinelsUnchanged: true }, null, 2))
}, false))
