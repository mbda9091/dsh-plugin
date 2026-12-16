import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, safeConfigPath } from '../../../scripts/.build/shared/fs-safety.js'
import { makeTempDir, removeDir } from '../../../scripts/.build/test/harness/tmp.js'

it('L1 filesystem safety: SHA-256 accepts both text and bytes', () => {
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  assert.equal(digest('abc'), expected)
  assert.equal(digest(Buffer.from('abc')), expected)
  assert.notEqual(digest('abd'), expected)
})

it('L1 filesystem safety: allows owned descendants and rejects traversal and sibling prefixes', () => {
  const root = makeTempDir('fs-safety')
  try {
    mkdirSync(join(root, 'owned'))
    writeFileSync(join(root, 'owned/existing'), 'sentinel')
    for (const path of [root, join(root, 'owned/existing'), join(root, 'owned/not-created/child')]) {
      assert.doesNotThrow(() => safeConfigPath(root, path))
    }
    for (const path of [join(root, '..'), join(root, '../escape'), root + '-sibling/file']) {
      assert.throws(() => safeConfigPath(root, path), /escapes/)
    }
  } finally { removeDir(root) }
})

it('L1 filesystem safety: rejects linked parents and dangling links before writing', { skip: process.platform === 'win32' && 'requires directory symlink privileges; covered on POSIX' }, () => {
  const root = makeTempDir('fs-safety-links')
  try {
    const owned = join(root, 'owned'), alias = join(root, 'alias'), dangling = join(root, 'dangling')
    mkdirSync(owned)
    symlinkSync(owned, alias, 'dir')
    symlinkSync(join(root, 'missing'), dangling, 'dir')
    for (const path of [alias, join(alias, 'new/child'), dangling, join(dangling, 'child')]) {
      assert.throws(() => safeConfigPath(root, path), /link/)
    }
    // The configured root itself may also have been replaced by an alias.
    assert.throws(() => safeConfigPath(alias, join(alias, 'child')), /link/)
  } finally { removeDir(root) }
})
