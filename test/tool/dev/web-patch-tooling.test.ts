import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { discoverDsh, webDsh } from "../../../scripts/.build/shared/config-tools.js"
import { inspectWebPatch, renderWebPatch } from "../../../scripts/.build/dev/web-patch.js"
import { webArguments } from "../../../scripts/.build/dev/web.js"
import { runtimeFixture } from './runtime-fixture.js'
import { removeDir } from '../../../scripts/.build/test/harness/tmp.js'

describe('L1 Web patch and launcher tooling', () => {
  it('renders quoted repository paths and managed development documents', () => {
    const f = runtimeFixture()
    try {
      const patch = renderWebPatch(readFileSync(f.paths.patchExample, 'utf8'), f.root)
      const parsed = parse(patch) as Array<{ id: string; config: { root?: string[] } }>
      assert.equal(parsed[0]?.config.root?.[0], join(f.root, 'plugins/notify-web/lib'))
      const devPatch = renderWebPatch(readFileSync(join(f.root, 'profiles/web/cordis.dev.patch.yml'), 'utf8'), f.root)
      const workspace = (parse(devPatch) as Array<{ id: string; config: { documentsDirectory?: string } }>).find(row => row.id === 'workspace-controller')
      assert.equal(workspace?.config.documentsDirectory, join(f.root, '.local/dsh-dev/home/documents'))
    } finally { removeDir(f.root) }
  })

  it('checks moved-repository patch metadata even when the old directories exist', () => {
    const f = runtimeFixture()
    try {
      writeFileSync(f.paths.patch, renderWebPatch(readFileSync(f.paths.patchExample, 'utf8'), f.root))
      for (const root of inspectWebPatch(f.paths.patch, f.root).roots) mkdirSync(root, { recursive: true })
      assert.deepEqual(inspectWebPatch(f.paths.patch, f.root).warnings, [])
      assert.match(inspectWebPatch(f.paths.patch, join(f.root, 'other-checkout')).warnings.join('\n'), /location changed/)
    } finally { removeDir(f.root) }
  })

  it('expands only supported YAML fields, preserves Windows globs and never evaluates !!js', () => {
    const f = runtimeFixture()
    try {
      const template = readFileSync(f.paths.patchExample, 'utf8')
      assert.throws(() => renderWebPatch(template + '\n- id: x\n  config: {url: "${secret}"}\n', f.root), /placeholder outside/)
      assert.throws(() => renderWebPatch(template.replace('plugins/notify-web/lib', '../escape'), f.root), /invalid HMR/)
      const patch = renderWebPatch(template, f.root)
      assert.deepEqual(parse(patch)[0].config.ignored, parse(template)[0].config.ignored)
      writeFileSync(f.paths.patch, patch + '\n- id: x\n  disabled: !!js "throw new Error(\'must not execute\')"\n')
      assert.deepEqual(inspectWebPatch(f.paths.patch, f.root).roots, [
        join(f.root, 'plugins/notify-web/lib'),
      ])
      writeFileSync(f.paths.patch, '- id: x\n  config: [\n')
      assert.throws(() => inspectWebPatch(f.paths.patch, f.root), /invalid YAML/)
      writeFileSync(f.paths.patch, '- id: hmr\n  config: {root: [relative]}\n')
      assert.throws(() => inspectWebPatch(f.paths.patch, f.root), /absolute paths/)
    } finally { removeDir(f.root) }
  })

  it('selects a recognized Node shim and rejects opaque and Electron launchers', { skip: process.platform !== 'win32' }, () => {
    const f = runtimeFixture()
    try {
      assert.equal(discoverDsh(null, { Path: f.root }).path, f.cli)
      const opaque = join(f.root, 'unknown.cmd')
      writeFileSync(opaque, '@echo off\r\necho unknown\r\n')
      assert.throws(() => webDsh(opaque, f.env), /unrecognized CLI engine/)
      const electron = join(f.root, 'electron.cmd')
      writeFileSync(electron, `"${process.execPath}" --expose-internals "${f.entry}"`)
      assert.throws(() => webDsh(electron, f.env), /Electron CLI/)
    } finally { removeDir(f.root) }
  })

  it('separates launcher overrides from DSH arguments', () => {
    assert.deepEqual(webArguments(['--no-open', '--startup-timeout=750', '--port', '0', '--browser', 'default']), {
      overrides: { openBrowser: false, startupTimeoutMs: 750, browser: 'default' }, forward: ['--port', '0'], help: false,
    })
    assert.throws(() => webArguments(['--dsh-cli']), /cannot redirect/)
  })
})
