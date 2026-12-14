import { buildPackage } from './core/build-package.js'
import { isolatedTestEnv } from './core/command-context.js'

// Leaf worker, invoked by Wireit from the package directory. Never dispatch the CLI here.
const task = process.argv[2]
if (task !== 'build' && task !== 'check') throw new Error(`unknown package task: ${task}`)
process.exitCode = await buildPackage(process.cwd(), task === 'check', isolatedTestEnv(process.env))
