import { workspaceDshVersion } from './dsh-version.js'
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { it as test } from 'node:test'
import type { TestFn, TestOptions } from 'node:test'
import { digest } from "../../../../scripts/.build/core/fs-safety.js"

export const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
/** node:test run() does not filter in-process registrations on Node 24. */
export function environmentTest(name: string, optionsOrBody: TestOptions | TestFn, body?: TestFn): void {
  const selected = process.env.DSH_ENV_TEST_ONLY?.split(',')
  if (selected && !selected.includes(name.split(' ')[0]!)) return
  if (typeof optionsOrBody === 'function') test(name, optionsOrBody)
  else test(name, optionsOrBody, body)
}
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

export async function environmentCase(id: string, body: (f: ReturnType<typeof fixture>) => void | Promise<void>, captureWorkspace = true): Promise<void> {
  const base = process.env.DSH_ENV_TEST_RUN
  assert.ok(base, 'use test-env runner')
  const f = fixture(base)
  const before = snapshot(f.root)
  let after: Record<string, string> | undefined
  let passed = false
  let cleanup = 'retained failure'
  try {
    await body(f)
    assert.deepEqual(snapshot(f.personal), f.personalBefore)
    after = captureWorkspace ? snapshot(f.root) : { scope: 'real suite: dependency trees omitted; assertions and command evidence recorded separately' }
    if (process.env.DSH_ENV_TEST_KEEP !== '1') { rmSync(f.root, { recursive: true }); cleanup = 'removed owned fixture (links not followed)' }
    else cleanup = 'retained --keep'
    passed = true
  } finally {
    writeFileSync(join(base, `${id}.json`), JSON.stringify({ id, passed, cleanup, fixture: f.root, personalSentinelsUnchanged: passed, before, after }, null, 2))
  }
}

export function fixture(base: string) {
  const root = mkdtempSync(join(base, 'repo 中文 space-'))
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
