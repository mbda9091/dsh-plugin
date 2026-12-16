import { workspaceDshVersion } from '../../../scripts/.build/test/harness/dsh-version.js'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { renderWebPatch } from "../../../scripts/.build/dev/web-patch.js"
import { dirname, join } from 'node:path'
import { makeTempDir, repoRoot } from '../../../scripts/.build/test/harness/tmp.js'

export function runtimeFixture() {
  const root = makeTempDir("runtime fixture-中文-'quote")
  // Legacy paths are sentinels only: commands must neither read nor rewrite them.
  const paths = {
    local: join(root, 'scripts/config/local.json'),
    patch: join(root, 'profiles/web/cordis.patch.yml'),
    patchExample: join(root, 'profiles/web/cordis.patch.example.yml'),
  }
  mkdirSync(dirname(paths.local), { recursive: true })
  for (const name of ['typescript', 'esbuild']) {
    mkdirSync(join(root, 'node_modules', name), { recursive: true })
    writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0-fixture' }))
  }
  for (const [source, destination] of [
    ['profiles/web/cordis.patch.example.yml', paths.patchExample],
    ['profiles/web/cordis.dev.patch.yml', join(root, 'profiles/web/cordis.dev.patch.yml')],
  ]) {
    mkdirSync(dirname(destination!), { recursive: true })
    copyFileSync(join(repoRoot, source!), destination!)
  }
  mkdirSync(join(root, 'node_modules/@deepseek-ai/dsh'), { recursive: true })
  const entry = join(root, 'node_modules/@deepseek-ai/dsh/fake-dsh.cjs')
  writeFileSync(entry, '#!/usr/bin/env node\n')
  const targetEntry = join(root, 'fake-dsh.cjs')
  writeFileSync(targetEntry, `#!/usr/bin/env node\nrequire(${JSON.stringify(entry)});\n`)
  const cli = process.platform === 'win32' ? join(root, 'dsh.cmd') : targetEntry
  if (process.platform === 'win32') writeFileSync(cli, '@echo off\r\n"%~dp0\\node.exe" "%~dp0\\fake-dsh.cjs" %*\r\n')
  else chmodSync(targetEntry, 0o755)
  mkdirSync(join(root, 'pnpm/bin'), { recursive: true })
  writeFileSync(join(root, 'pnpm/package.json'), JSON.stringify({ name: 'pnpm', version: '11.28.5' }))
  const pnpm = join(root, 'pnpm/bin/pnpm.cjs')
  writeFileSync(pnpm, '')
  const options = { pnpmScript: pnpm, browser: 'default' }
  mkdirSync(join(root, 'node_modules/@deepseek-ai/dsh'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ engines: { node: process.versions.node }, packageManager: 'pnpm@11.28.5', devDependencies: { '@deepseek-ai/dsh': workspaceDshVersion } }))
  writeFileSync(join(root, 'node_modules/@deepseek-ai/dsh/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: workspaceDshVersion, bin: { dsh: './fake-dsh.cjs' } }))
  const env: NodeJS.ProcessEnv = { PATH: '', DSH_PNPM: pnpm, DSH_HOME: join(root, 'unused-home') }
  return { root, paths, entry, cli, options, env }
}

/** Explicit test-owned managed data; never imported from personal configuration. */
export function developmentPatch(f: ReturnType<typeof runtimeFixture>): string {
  const path = join(f.root, '.local/dsh-dev/cordis.patch.yml')
  mkdirSync(dirname(path), { recursive: true })
  for (const name of ['home', 'store', 'logs', 'bin']) mkdirSync(join(dirname(path), name), { recursive: true })
  writeFileSync(join(dirname(path), 'owner.json'), JSON.stringify({ version: 1, purpose: 'dsh-development', root: realpathSync(f.root), id: randomUUID(), initialized: true, links: {} }))
  for (const name of ['npmrc', 'global.npmrc']) writeFileSync(join(dirname(path), name), '')
  mkdirSync(join(dirname(path), 'home/profiles/web'), { recursive: true })
  writeFileSync(join(dirname(path), 'home/profiles/web/package.json'), JSON.stringify({ dependencies: {} }))
  writeFileSync(path, renderWebPatch(readFileSync(f.paths.patchExample, 'utf8'), f.root))
  return path
}

export function fakeWebServer(code: number, query = ''): string {
  return `const server=require('node:http').createServer((req,res)=>res.end('ready'));
    server.listen(Number(process.argv[process.argv.indexOf('--port')+1]),'127.0.0.1',()=>{
      const url='http://127.0.0.1:'+server.address().port+'/${query}';
      if(process.env.TEST_URL) require('node:fs').writeFileSync(process.env.TEST_URL,url);
      console.log('dsh web: '+url); setTimeout(()=>process.exit(${code}),800);
    });`
}
