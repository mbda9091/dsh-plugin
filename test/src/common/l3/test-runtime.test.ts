import assert from 'node:assert/strict'
import { it } from 'node:test'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runToFiles } from '../../../../scripts/.build/core/exec.js'
import { makeTempDir, removeDir, repoRoot } from '../harness/tmp.js'

function write(root: string, path: string, value: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), value)
}

/** Actual compiler and sources, with no generated output or DSH declaration.
 * Test runners may fail their host preflight, but cannot start an installed DSH.
 */
function coldFixture(): string {
  const root = makeTempDir("runtime 中文 space-'quote")
  // Do not copy ignored personal configuration into a clean checkout.
  cpSync(join(repoRoot, 'scripts/src'), join(root, 'scripts/src'), { recursive: true })
  for (const path of ['scripts/dev.mjs', 'scripts/install.mjs', 'scripts/launch.mjs', 'scripts/tsconfig.json', 'tsconfig.base.json']) {
    write(root, path, readFileSync(join(repoRoot, path), 'utf8'))
  }
  write(root, 'package.json', JSON.stringify({ type: 'module', engines: { node: process.versions.node }, packageManager: 'pnpm@11.28.5' }))
  symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  return root
}

function run(root: string, args: string[]) {
  return runToFiles(process.execPath, args, {
    cwd: root, timeoutMs: 30_000,
    stdoutPath: join(root, 'out.log'), stderrPath: join(root, 'err.log'),
  })
}

it('L3 runtime: cold CLI startup needs no test tree; test commands compile and load the moved implementations', () => {
  const root = coldFixture()
  try {
    assert.equal(existsSync(join(root, 'scripts/.build')), false)
    for (const args of [['scripts/dev.mjs', '--help'], ['scripts/install.mjs', 'install', '--help'], ['scripts/install.mjs', 'status', '--help']]) {
      const result = run(root, args)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(existsSync(join(root, 'test')), false, 'ordinary startup must not read or prepare tests')
    }
    cpSync(join(repoRoot, 'test/src'), join(root, 'test/src'), { recursive: true })
    cpSync(join(repoRoot, 'test/contracts'), join(root, 'test/contracts'), { recursive: true })
    write(root, 'test/tsconfig.runtime.json', readFileSync(join(repoRoot, 'test/tsconfig.runtime.json'), 'utf8'))
    assert.equal(existsSync(join(root, 'test/.runtime')), false)
    const l4 = run(root, ['scripts/dev.mjs', 'l4', '--skip-tarball'])
    assert.equal(l4.status, 1, l4.stderr)
    const l4Report = JSON.parse(readFileSync(join(root, '.tmp/l4/last-report.json'), 'utf8'))
    assert.equal(l4Report.steps.at(-1).name, 'context')
    assert.equal(l4Report.ok, false)
    assert.equal(existsSync(join(root, 'test/.runtime/plugins/notify-web/l5/web-l5.js')), false, 'L4 does not compile the browser executor')
    write(root, 'plugins/notify-web/package.json', readFileSync(join(repoRoot, 'plugins/notify-web/package.json'), 'utf8'))
    const l5 = run(root, ['scripts/dev.mjs', 'l5', '--suite', 'notify-web'])
    assert.equal(l5.status, 1, l5.stderr)
    assert.equal(JSON.parse(readFileSync(join(root, '.tmp/l5/last-report.json'), 'utf8')).suites[0].report.steps.at(-1).name, 'context')
    write(root, 'load.mjs', `
      import assert from 'node:assert/strict';
      import { loadTestEntry } from './scripts/.build/core/test-entry.js';
      for (const [name, fn] of [['l4','runL4'],['l5','runL5'],['l6','runL6'],['ci','runCi'],['verify-artifacts','runVerifyArtifacts']]) {
        assert.equal(typeof (await loadTestEntry(name))[fn], 'function');
      }
    `)
    assert.equal(run(root, ['load.mjs']).status, 0)

    // Run the real unit command with a single controlled case. Its cleanup must
    // remove unit output while retaining independent runtime files.
    write(root, 'test/.build/old-sentinel', 'old')
    write(root, 'test/.runtime/retained-sentinel', 'retained')
    write(root, 'test/src/common/l1/cold.test.ts', "import { it } from 'node:test'; it('cold controlled unit', () => {});\n")
    write(root, 'test/tsconfig.json', JSON.stringify({ extends: '../tsconfig.base.json', compilerOptions: {
      rootDir: 'src', outDir: '.build', types: ['node'], declaration: false, declarationMap: false,
    }, include: ['src/common/l1/cold.test.ts'] }))
    const unit = run(root, ['scripts/dev.mjs', 'test', '--only', 'l1', '--skip-build'])
    assert.equal(unit.status, 0, `${unit.stdout}\n${unit.stderr}`)
    assert.equal(existsSync(join(root, 'test/.build/old-sentinel')), false)
    assert.equal(readFileSync(join(root, 'test/.runtime/retained-sentinel'), 'utf8'), 'retained')
    assert.equal(run(root, ['load.mjs']).status, 0)

    // A failed recompilation must reject instead of importing old emitted JS.
    write(root, 'test/src/runner/broken.ts', 'const value: string = 42; export { value };\n')
    const failed = run(root, ['load.mjs'])
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /test runtime compilation failed/)
    assert.equal(existsSync(join(root, 'test/.runtime/runner/l4.js')), true)
    rmSync(join(root, 'test/src/runner/broken.ts'))
    rmSync(join(root, 'test/src/runner/ci.ts'))
    const missing = run(root, ['load.mjs'])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /test source entry is missing: ci/)
    assert.equal(existsSync(join(root, 'test/.runtime/runner/ci.js')), true)
  } finally { removeDir(root) }
})
