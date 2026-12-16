import { runMemory } from './memory.mjs'

await runMemory('m3', 'memory', () => import('../../../../test/plugins/role-agent/acceptance/memory.mjs'))
