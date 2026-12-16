import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'
import { withTestSession, withTestWorkLock } from '../../../scripts/.build/test/test-storage.js'
import { makeTempDir, removeDir } from '../../../scripts/.build/test/harness/tmp.js'

it('nested adapters share one lock, independent callers contend and a failed run can retry', async () => {
  const root = makeTempDir('test-session')
  const path = join(root, '.tmp/test-work.lock')
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  try {
    const active = withTestSession(root, async () => {
      const lock = readFileSync(path, 'utf8')
      await barrier
      await withTestSession(root, async () => {
        assert.equal(readFileSync(path, 'utf8'), lock)
        throw new Error('controlled failure')
      })
    })
    assert.ok(existsSync(path))
    await assert.rejects(withTestSession(root, async () => assert.fail()), /locked/)
    assert.equal(await withTestWorkLock(root, 'cleanup', async () => assert.fail()), undefined)
    release()
    await assert.rejects(active, /controlled failure/)
    assert.equal(existsSync(path), false)
    assert.equal(await withTestSession(root, async () => 'retry'), 'retry')
  } finally { release(); removeDir(root) }
})
