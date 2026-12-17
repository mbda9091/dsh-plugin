import assert from 'node:assert/strict'
import { cpSync, existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'
import { runPackageTask } from '../../../tool/.build/build/package-task.js'
import { isolatedTestEnv, loadCommandContext } from '../../../tool/.build/command-context.js'
import { requirePlugin } from '../../../tool/.build/repo/plugins.js'
import { runToTemporaryFiles } from '../../../tool/.build/shared/exec.js'
import { makeTempDir, removeDir, repoRoot } from '../../../tool/.build/test/harness/tmp.js'
import { checkTestProject, compileTestProject } from '../../../tool/.build/test/test-entry.js'
import { assertUnitResults, runBeforeReal } from '../../../tool/.build/test/units.js'
import type { Check } from '../../../tool/.build/test/verification.js'

it('V3: incomplete unit results distinguish missing totals, skipped cases and absent evidence', t => {
  const root = makeTempDir('unit-incomplete'), tap = join(root, 'sample.tap')
  t.after(() => removeDir(root))
  const text = '# pass 1\n# skipped 2\n# todo 0\n'
  assertUnitResults(text, 'repo', root, tap)
  assert.throws(() => assertUnitResults('', 'repo', root, tap), { message: 'incomplete unit results: no confirmed passes' })
  writeFileSync(tap, text)
  assert.throws(() => assertUnitResults(text, 'sample', root, tap), /skipped: 2, cancelled: missing total\nevidence: sample.tap/)
})

it('V4: compiler keeps its numeric API and reports the first real TS diagnostic on verification failure', async t => {
  const root = makeTempDir('type-check')
  t.after(() => removeDir(root))
  const project = join(root, 'tsconfig.json'), env = isolatedTestEnv(process.env, root)
  writeFileSync(project, JSON.stringify({ compilerOptions: { types: [], noEmit: true }, files: ['broken.ts'] }))
  writeFileSync(join(root, 'broken.ts'), 'const value: number = true\nconst next: boolean = 2\n')
  assert.notEqual(compileTestProject(project, env), 0)
  const check: Check = { owner: 'repo', id: 'type-check', status: 'not-run' }
  await assert.rejects(runBeforeReal([check], async () => checkTestProject(project, env)), /type-check failed/)
  assert.equal(check.status, 'failed')
  assert.match(check.error!, /broken\.ts\(1,\d+\): error TS2322:/)
  assert.doesNotMatch(check.error!, /broken\.ts\(2,|\n/)
})

it('V4/V7: early tool failures keep the primary diagnostic even when publishing fails', t => {
  const root = makeTempDir('tool-check')
  t.after(() => removeDir(root))
  cpSync(join(repoRoot, 'tool/.build'), join(root, 'tool/.build'), { recursive: true })
  cpSync(join(repoRoot, 'package.json'), join(root, 'package.json'))
  const compiler = join(root, 'node_modules/typescript/bin')
  mkdirSync(compiler, { recursive: true })
  writeFileSync(join(compiler, 'tsc'), `console.error('tool/example.ts(8,3): error TS1234: token=privateValue'); process.exitCode = 1`)
  const run = (cwd: string) => runToTemporaryFiles(cwd, process.execPath, ['--input-type=module', '-e', `
    import { verify } from './tool/.build/test/test-entry.js'
    import { loadCommandContext } from './tool/.build/command-context.js'
    process.exitCode = await verify({ all: false, repo: ['test'], unit: [], real: [] }, loadCommandContext({}, process.cwd(), process.env, 'test'))
  `], { cwd, env: isolatedTestEnv(process.env, cwd), timeoutMs: 15000 })
  const first = run(root)
  assert.equal(first.status, 1, first.stderr)
  const [report] = globSync('.tmp/tests/*/report.json', { cwd: root })
  assert.ok(report, first.stderr)
  const text = readFileSync(join(root, report), 'utf8')
  assert.match(JSON.parse(text).checks[0].error, /tool type-check failed .*tool\/example.ts\(8,3\): error TS1234/)
  assert.doesNotMatch(text + first.stderr, /privateValue/)
  // A file instead of the tests directory forces a publication error even as root.
  const blocked = makeTempDir('blocked-report')
  t.after(() => removeDir(blocked))
  cpSync(join(root, 'tool'), join(blocked, 'tool'), { recursive: true })
  cpSync(join(root, 'package.json'), join(blocked, 'package.json'))
  cpSync(join(root, 'node_modules'), join(blocked, 'node_modules'), { recursive: true })
  mkdirSync(join(blocked, '.tmp'))
  writeFileSync(join(blocked, '.tmp/tests'), '')
  const second = run(blocked)
  assert.equal(second.status, 1)
  assert.match(second.stderr, /tool type-check failed .*TS1234[\s\S]*report write failed/)
  assert.doesNotMatch(second.stderr, /privateValue/)
})

it('V4/V8: only verification captures package errors, redacts them and drops the temporary output', async t => {
  const root = makeTempDir('package-check'), dir = join(root, 'plugins', 'sample')
  t.after(() => removeDir(root))
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@mbda9091/sample', dsh: { bundle: {} },
    scripts: { check: 'node check.cjs', build: 'node build.cjs' } }))
  writeFileSync(join(dir, 'check.cjs'), `
    require('node:fs').writeFileSync('scratch', process.env.TMPDIR)
    console.log('Wireit progress')
    console.error('src/index.ts(4,2): error TS1234: invalid token=privateValue')
    console.error('src/index.ts(5,2): error TS5678: secondary')
    process.exitCode = 1`)
  writeFileSync(join(dir, 'build.cjs'), `console.error('not a TS diagnostic'); process.exitCode = 1`)
  const plugin = requirePlugin(root, 'sample'), context = loadCommandContext({}, root, process.env, 'test')
  await assert.rejects(runPackageTask(plugin, 'check', context), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /sample check failed \(exit 1\): src\/index.ts\(4,2\): error TS1234: invalid/)
    assert.doesNotMatch(error.message, /privateValue|progress|secondary/)
    return true
  })
  assert.equal(existsSync(readFileSync(join(dir, 'scratch'), 'utf8')), false)
  await assert.rejects(runPackageTask(plugin, 'build', context), { message: 'sample build failed (exit 1)' })
  assert.equal(await runPackageTask(plugin, 'build', { ...context, purpose: 'tools' }), 1)
})
