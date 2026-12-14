import { readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { run } from 'node:test'
import type { TestEvent } from 'node:test/reporters'
import { inspect } from 'node:util'
import { environmentIds } from '../../../scripts/.build/core/environment-results.js'
import { hasUnstoppedOwnedProcesses, synchronousInterruptCount } from '../../../scripts/.build/core/exec.js'
import { safeConfigPath } from '../../../scripts/.build/core/fs-safety.js'
import { failureAnnotation } from '../../../scripts/.build/core/github-annotations.js'
import { redactLaunchTokens } from '../../../scripts/.build/core/redaction.js'
import { repoRoot } from '../../../scripts/.build/core/repo.js'
import { handledTestInterruptionCount } from '../../../scripts/.build/core/test-storage.js'

export interface EnvironmentOutcome {
  pid: number
  stopped: boolean
  cancelled: boolean
  failure?: string
  results: { id: string; name: string; status: string; durationMs: number; evidence: string }[]
}

const directory = process.env.DSH_ENV_TEST_RUN
const suite = process.argv[2]
const expected = process.env.DSH_ENV_TEST_ONLY?.split(',')
if (!directory || dirname(directory) !== join(repoRoot, '.tmp/environment-tests') || !/^run-[\w-]+$/.test(basename(directory))
  || !suite || !['fast', 'real', 'all'].includes(suite) || !expected?.length || expected.some(id => !environmentIds(suite).includes(id))) {
  throw new Error('environment worker requires a reserved run and selected cases')
}
safeConfigPath(repoRoot, directory)
const outcome: EnvironmentOutcome = { pid: process.pid, stopped: false, cancelled: false, results: [] }
const controller = new AbortController()
const interrupt = () => { outcome.cancelled = true; controller.abort() }
process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt)
try {
  const folders = suite === 'all' ? ['fast', 'real'] : [suite]
  const files = folders.flatMap(kind => {
    const folder = join(repoRoot, 'test/.build-env/common/environment', kind)
    return readdirSync(folder).filter(name => name.endsWith('.test.js')).map(name => join(folder, name))
  })
  const stream = run({ files, signal: controller.signal, isolation: 'none', concurrency: 1, testNamePatterns: [new RegExp(`^(?:${expected.join('|')}) `)] })
  for await (const raw of stream) {
    const event = raw as TestEvent
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue
    const { data } = event
    const id = data.name.split(' ')[0]!
    if (event.type === 'test:fail') {
      const detail = redactLaunchTokens(`${id}: ${inspect(event.data.details.error, { depth: 6, colors: false })}`)
      if (/testTimeoutFailure|cancelledByParent|testAborted/.test(detail)) outcome.cancelled = true
      console.error(detail)
      if (process.env.GITHUB_ACTIONS === 'true') console.error(failureAnnotation(detail))
      outcome.failure ||= 'environment tests failed'
    }
    if (!expected.includes(id)) continue
    const status = event.type === 'test:fail' ? 'fail' : data.skip || data.todo ? 'skip' : 'pass'
    outcome.results.push({ id, name: data.name, status, durationMs: data.details.duration_ms ?? 0, evidence: `${id}.json` })
    console.log(`test-env: ${status} ${redactLaunchTokens(data.name)}`)
  }
} catch (error) {
  outcome.failure = error instanceof Error ? error.message : 'environment worker failed'
}

// Only a normal drain can certify that detached descendants have finished.
process.once('exit', () => {
  outcome.cancelled ||= handledTestInterruptionCount() !== 0 || synchronousInterruptCount() !== 0
  outcome.stopped = !hasUnstoppedOwnedProcesses()
  const path = join(directory, 'worker.json')
  safeConfigPath(repoRoot, path)
  writeFileSync(path, redactLaunchTokens(JSON.stringify(outcome)), { flag: 'wx' })
})
