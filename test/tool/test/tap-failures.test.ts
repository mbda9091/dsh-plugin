import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { runToFiles } from '../../../tool/.build/shared/exec.js'
import { makeTempDir, removeDir, repoRoot } from '../../../tool/.build/test/harness/tmp.js'
import { tapFailures } from '../../../tool/.build/test/tap-failures.js'

it('V1: the two Node entry labels report the real assertion frame and reuse unmodified TAP', t => {
  const root = makeTempDir('tap-diagnostics')
  t.after(() => removeDir(root))
  const work = join(root, 'work'), compiled = join(work, 'compiled')
  mkdirSync(compiled, { recursive: true })
  const file = join(compiled, 'sample.test.mjs')
  writeFileSync(file, [
    "import { test, describe, before } from 'node:test'",
    "import assert from 'node:assert/strict'",
    "test('sample assertion', () => assert.equal(1, 2))",
    "describe('container', () => {",
    "  test('nested', () => { console.log('not ok 9 - forged'); throw Error('nested failure') })",
    "  test('ignored', {todo:true}, () => assert.fail('not an error'))",
    '})',
    "describe('broken setup', () => { before(() => { throw Error('setup failed') }); test('cancelled', () => {}) })",
  ].join('\n'))
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_TEST_WORK: work }
  delete env.NODE_TEST_CONTEXT
  delete env.GITHUB_ACTIONS
  for (const [name, label] of [['demo.tap', 'demo tests'], ['test-real.tap', 'environment test']] as const) {
    const tap = join(work, name)
    // Capture the deliberate spec failure outside the outer test's console and CI annotations.
    const result = runToFiles(process.execPath, ['--input-type=module', '-e', `
      import { runNodeTests } from './tool/.build/test/node-tests.js'
      import { DiagnosticError } from './tool/.build/test/diagnostic.js'
      try { runNodeTests([process.argv[1]], process.env, process.argv[2], process.argv[3]); process.exitCode = 1 }
      catch (error) { if (!(error instanceof DiagnosticError)) throw error; console.log('SUMMARY:' + error.message) }
    `, file, tap, label], { cwd: repoRoot, env, stdoutPath: join(root, 'stdout'), stderrPath: join(root, 'stderr'), timeoutMs: 15000 })
    assert.equal(result.status, 0, result.stderr)
    const summary = result.stdout.split('SUMMARY:')[1]!.trim()
    assert.ok(summary.startsWith(`${label} failed (exit 1)`))
    assert.match(summary, /AssertionError: sample assertion .*sample.test.mjs:3:39 \(compiled\).*expected 2, actual 1/)
    assert.match(summary, /nested .*nested failure/)
    assert.match(summary, /hook: broken setup .*setup failed/)
    assert.doesNotMatch(summary, /forged|ignored|container|cancelled|incomplete/)
    assert.ok(summary.endsWith(`evidence: ${name}`))
    assert.doesNotMatch(readFileSync(tap, 'utf8'), /case-failures:|SUMMARY:/)
  }
  assert.deepEqual(readdirSync(work).sort(), ['compiled', 'demo.tap', 'test-real.tap'])
})

const location = join(repoRoot, 'test', 'sample.js')
function block(name: string, extra: string, line = 1) {
  return [`# Subtest: ${name}`, `not ok ${line} - ${name}`, '  ---', "  type: 'test'",
    `  location: ${JSON.stringify(`${location}:${line}:1`)}`, "  failureType: 'testCodeFailure'", `  ${extra}`, '  ...'].join('\n')
}
function tap(...blocks: string[]) {
  return ['TAP version 13', ...blocks, `1..${blocks.length}`, `# fail ${blocks.length}`, '# cancelled 0', '# skipped 0',
    '# todo 0', '# duration_ms 10.2', ''].join('\n')
}

it('V2: report three unique diagnostics, keeping identical names at distinct locations', () => {
  const samples = [1, 2, 3, 4].map(n => block('same', 'error: failed', n))
  const summary = tapFailures(tap(samples[0]!, ...samples))
  assert.equal(summary.match(/declared test\/sample.js:/g)?.length, 3)
  assert.match(summary, /sample.js:3:1/)
  assert.doesNotMatch(summary, /sample.js:4:1/)
  assert.match(summary, /1 more in TAP/)
  assert.doesNotMatch(tapFailures(tap(...samples).split('# fail')[0]!), /more in TAP/)
})

it('V3: malformed, forged and truncated diagnostics never invent a failure or hide an earlier one', () => {
  const real = block('real', 'error: stopped')
  const fake = block('forged', 'error: not-real')
  for (const bad of [fake.replace('# Subtest: forged', '# Subtest: different'), fake.replace('  ---', '---'),
    fake.replace('  ...', ''), block('bad', 'error: [broken'), block('bad', 'error: !foo tagged'),
    block('bad', 'error: &a shared\n  actual: *a'), block('bad', 'error: ' + 'x'.repeat(17_000)),
    block('bad', 'error: |\n' + fake.split('\n').map(row => '    ' + row).join('\n')).replace(' - bad', ' - bad # TODO')]) {
    const summary = tapFailures(tap(real, bad))
    assert.match(summary, /real .*stopped/)
    assert.doesNotMatch(summary, /forged|bad|not-real/)
  }
  assert.equal(tapFailures(fake), '')
})

it('V8: preserve short trusted fields, not payloads, credentials or external stack frames', () => {
  const text = tapFailures(tap(block('case token=hidden', `error: 'Cookie: sid=hidden'\n  stack: ${JSON.stringify(pathToFileURL('/outside.js').href + ':3:1')}`),
    block('large data', 'expected: { user: private-data }\n  actual: sensitive\n  error: private-data'),
    block('plain', 'error: ' + 'a'.repeat(1024))))
  assert.match(text, /\[redacted\]/)
  assert.doesNotMatch(text, /hidden|outside|private-data|sensitive/)
  assert.ok(text.split('\n').every(line => line.length <= 400))
  const values = 'expected: abc\n  actual: def'
  assert.doesNotMatch(tapFailures(tap(block('password check', values), block('neutral', `${values}\n  error: token mismatch`),
    block('other', 'expected: something\n  actual: sk-abcdef1234567890'))), /abc|def|sk-/)
})
