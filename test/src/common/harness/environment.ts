import { workspaceDshVersion } from './dsh-version.js'
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { repoRoot as sourceRoot } from '../../../../scripts/.build/shared/root.js'
import { digest } from "../../../../scripts/.build/shared/fs-safety.js"

export { sourceRoot }
export { it as environmentTest } from 'node:test'
export function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  function visit(path: string, key: string): void {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) result[key] = `link:${readlinkSync(path)}`
    else if (stat.isDirectory()) { result[key] = 'directory'; for (const child of readdirSync(path).sort()) visit(join(path, child), `${key}/${child}`) }
    else result[key] = digest(readFileSync(path))
  }
  visit(root, '.')
  return result
}

export async function environmentCase(id: string, body: (f: ReturnType<typeof fixture>) => void | Promise<void>): Promise<void> {
  const base = process.env.DSH_ENV_TEST_RUN
  assert.ok(base, 'missing verification work directory')
  const f = fixture(base, id)
  await body(f)
  assert.deepEqual(snapshot(f.personal), f.personalBefore)
  rmSync(f.root, { recursive: true }) // Failed cases stay under this run's work/.
}

export function fixture(base: string, id = 'repo') {
  assert.match(id, /^[\w-]+$/)
  const root = mkdtempSync(join(base, `${id} 中文 space-`))
  // Test-owned legacy locations, never configuration inputs for current commands.
  const paths = { local: join(root, 'scripts/config/local.json'), patch: join(root, 'profiles/web/cordis.patch.yml') }
  mkdirSync(dirname(paths.local), { recursive: true })
  mkdirSync(dirname(paths.patch), { recursive: true })
  const personal = join(root, 'simulated-user')
  mkdirSync(personal)
  for (const name of ['session.json', 'credentials.txt', 'patch.yml']) writeFileSync(join(personal, name), `fake sentinel ${name}`)
  const personalBefore = snapshot(personal)
  const writeLegacySentinel = () => writeFileSync(paths.local, '{ malformed legacy sentinel: must not be read')
  const fake = () => {
    const directory = join(root, 'node_modules/@deepseek-ai/dsh')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ engines: { node: process.versions.node }, packageManager: 'pnpm@11.28.5', devDependencies: { '@deepseek-ai/dsh': workspaceDshVersion } }))
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: workspaceDshVersion, bin: { dsh: './cli.cjs' } }))
    const entry = join(directory, 'cli.cjs')
    writeFileSync(entry, `const fs=require('node:fs');fs.writeFileSync(process.argv[2],JSON.stringify({node:process.execPath,args:process.argv.slice(3),home:process.env.DSH_HOME,profile:process.env.DSH_PROFILE,cli:process.env.DSH_CLI,store:process.env.PNPM_CONFIG_STORE_DIR||process.env.pnpm_config_store_dir}));`)
    return entry
  }
  return { root, paths, personal, personalBefore, writeLegacySentinel, fake }
}
