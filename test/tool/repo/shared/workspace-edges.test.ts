import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { it, type TestContext } from 'node:test'
import { assertWorkspaceEdges } from '../../../../scripts/.build/repo/workspace-edges.js'
import { makeTempDir, removeDir } from '../../../../scripts/.build/test/harness/tmp.js'

function fixture(t: TestContext) {
  const root = makeTempDir('workspace-edges')
  t.after(() => removeDir(root))
  return (name: string, source: string, dependencies: unknown[] = []) => {
    const dir = join(root, 'plugins', name)
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@mbda9091/${basename(dir)}`, wireit: { build: { dependencies } } }))
    writeFileSync(join(dir, 'src', 'index.ts'), source)
    return dir
  }
}

it('checks selected plugin and library imports without loading code or unrelated packages', t => {
  const pkg = fixture(t)
  const plugin = pkg('notify-web', `
    // import '@mbda9091/not-real'
    const text = "export * from '@mbda9091/not-real'"
    throw Error('do not execute')
    import type { Host } /* across lines */ from
      '@mbda9091/notify-host'
    export * from '@mbda9091/notify-host/types'
  `, [{ script: '../common/notify-host:build' }])
  const host = pkg('common/notify-host', `export * from '@mbda9091/notify-core'`, ['../notify-core:build'])
  pkg('common/notify-core', 'export const clip = 1')
  const broken = pkg('other', `import '@mbda9091/not-real'`)
  writeFileSync(join(broken, 'package.json'), '{')
  pkg('common/unrelated', `import '@mbda9091/not-real'`)
  assertWorkspaceEdges(plugin)
  assertWorkspaceEdges(host)
  pkg('common/notify-host', `export * from '@mbda9091/notify-core'`)
  assert.throws(() => assertWorkspaceEdges(plugin), /notify-host.*missing .*notify-core:build.*index\.ts/)
})

it('compares actual module literals with Wireit build dependencies in both directions', t => {
  const pkg = fixture(t)
  pkg('common/notify-core', '')
  const task = '../common/notify-core:build'
  const plugin = pkg('notify-web', '', [task])
  assert.throws(() => assertWorkspaceEdges(plugin), /unexpected.*notify-core:build/)
  mkdirSync(join(plugin, 'src/client'))
  writeFileSync(join(plugin, 'src/client/index.js'), "require('@mbda9091/notify-core')")
  assertWorkspaceEdges(plugin)
  pkg('notify-web', "import('@mbda9091/notify-core')", [task, { script: task }])
  assert.throws(() => assertWorkspaceEdges(plugin), /duplicate.*notify-core:build/)
  pkg('notify-web', '', ['../other:build'])
  assert.throws(() => assertWorkspaceEdges(plugin), /missing.*notify-core:build/)
})

it('rejects undeclared, unknown, computed and cross-package imports at their source', t => {
  const pkg = fixture(t)
  const plugin = pkg('notify-web', "import '@mbda9091/other'")
  pkg('other', '')
  assert.throws(() => assertWorkspaceEdges(plugin), /index\.ts.*unknown.*other/)
  pkg('common/notify-core', '')
  pkg('notify-web', "import('@mbda9091/notify-core')")
  assert.throws(() => assertWorkspaceEdges(plugin), /missing.*notify-core:build.*index\.ts/)
  pkg('notify-web', "import('@mbda9091/' + name)")
  assert.throws(() => assertWorkspaceEdges(plugin), /index\.ts.*literal/)
  pkg('notify-web', "export * from '../../other/src/index.js'")
  assert.throws(() => assertWorkspaceEdges(plugin), /index\.ts.*escapes.*other/)
  pkg('notify-web', '', ['../other:build'])
  assert.throws(() => assertWorkspaceEdges(plugin), /unexpected.*other:build/)
})

it('reports the path through transitive library cycles', t => {
  const pkg = fixture(t)
  const plugin = pkg('notify-web', "import '@mbda9091/notify-host'", ['../common/notify-host:build'])
  pkg('common/notify-host', "import '@mbda9091/notify-core'", ['../notify-core:build'])
  pkg('common/notify-core', "import '@mbda9091/notify-host'", ['../notify-host:build'])
  assert.throws(() => assertWorkspaceEdges(plugin), /cycle: .*notify-web -> .*notify-host -> .*notify-core -> .*notify-host/)
})
