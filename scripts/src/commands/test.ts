import { loadCommandContext } from '../core/command-context.js'
import type { CommandContext } from '../core/command-context.js'
import type { TestOptions } from '../core/test-contract.js'
import { loadTestEntry } from '../core/test-entry.js'
import { withTestSession } from '../core/test-storage.js'
import { runBuild } from './build.js'
import { randomUUID } from 'node:crypto'
import type { Plugin } from '../core/plugins.js'
import { runPackageTask } from '../core/package-task.js'

export async function runPluginTest(plugin: Plugin, settings: CommandContext): Promise<number> {
  const runner = await loadTestEntry('plugin-quick')
  const id = plugin.dirName
  const request = randomUUID()
  const reuse = runner.canReuseQuick(id)
  const code = reuse ? await runPackageTask(plugin, 'test:fast', settings, request) : await runPackageTask(plugin, 'build', settings)
  if (code !== 0) return code
  if (reuse) {
    const source = runner.quickSource(id)
    if (source) {
      console.log(`test: ${id} ${source === request ? 'passed' : 'reused'} (source ${source})`)
      return 0
    }
  }
  return runner.runPluginQuick(id)
}

export async function runTest(input: TestOptions, settings: CommandContext = loadCommandContext({}, undefined, undefined, 'test')): Promise<number> {
  return withTestSession(settings.root, async () => (await loadTestEntry('quick')).runTest(input, settings, runBuild))
}
