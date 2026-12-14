import { buildPackage } from './core/build-package.js'
import { isolatedTestEnv } from './core/command-context.js'

// Leaf worker, invoked by Wireit from the package directory. Never dispatch the CLI here.
const task = process.argv[2]
const env = isolatedTestEnv(process.env)
if (task === 'pack:stage') {
  const { packCandidate } = await import('./core/pack-stage.js')
  packCandidate(process.cwd(), env)
} else if (task === 'build' || task === 'check') {
  process.exitCode = await buildPackage(process.cwd(), task === 'check', env)
} else throw new Error(`unknown package task: ${task}`)
