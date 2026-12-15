// Shared startup only: compile scripts/src with the
// repository's own tsc, then run the emitted CLI. Everything else is TypeScript.
//
// Used by dev.mjs and install.mjs.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The compiler runs before the TypeScript context exists. Keep the directory
// alive for the whole CLI, including libraries that call os.tmpdir() directly.
function commandScratch(repo) {
  const base = join(repo, '.tmp', 'commands')
  for (const path of [join(repo, '.tmp'), base]) {
    mkdirSync(path, { recursive: true })
    if (!lstatSync(path).isDirectory()) throw new Error(`unsafe temporary directory: ${path}`)
  }
  const run = mkdtempSync(join(base, 'run-'))
  process.once('exit', () => {
    if (!lstatSync(dirname(base)).isDirectory() || !lstatSync(base).isDirectory()) throw new Error('temporary directory changed')
    rmSync(run, { recursive: true, force: true })
  })
  process.env.TMPDIR = process.env.TMP = process.env.TEMP = run
  return run
}

export function compileScripts() {
  const here = dirname(fileURLToPath(import.meta.url))
  const repo = dirname(here)
  const tsc = join(repo, 'node_modules', 'typescript', 'bin', 'tsc')

  const expected = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).engines?.node
  if (process.versions.node !== expected || process.versions.electron !== undefined) {
    console.error(`ordinary Node ${expected} required; current Node ${process.versions.node}; select Node ${expected} explicitly`)
    process.exit(1)
  }

  if (!existsSync(tsc)) {
    console.error('typescript is not installed. Run `pnpm install` first.')
    process.exit(1)
  }

  const run = commandScratch(repo)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^DSH_/i.test(key)) delete env[key]
  env.DSH_HOME = join(run, 'worker-home')
  env.DSH_PROFILE = 'web'
  env.DSH_PROFILE_DIR = join(env.DSH_HOME, 'profiles/web')
  // stdio must be inherited: DSH's sandbox denies piped child stdio (EPERM).
  // Test commands select scope before type checking, so preview stays read-only
  // with respect to package tasks and failures can be recorded in the run report.
  const deferred = ['ci', 'test'].includes(process.argv[2])
  const compiled = spawnSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.json'), ...(deferred ? ['--noCheck'] : [])], {
    stdio: 'inherit', env,
  })
  if (compiled.error) {
    console.error(`cannot run tsc: ${compiled.error.message}`)
    process.exit(1)
  }
  if (compiled.status !== 0) {
    process.exit(compiled.status ?? 1)
  }

  return here
}

export async function launch(entry) {
  const here = compileScripts()
  const { main } = await import(pathToFileURL(join(here, '.build', entry)).href)
  process.exitCode = await main(process.argv.slice(2))
}
