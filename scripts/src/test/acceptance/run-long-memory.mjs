import { runMemory } from './memory.mjs'

await runMemory('m5', 'long-memory', () => import('../../../../test/plugins/role-agent/acceptance/long-memory.mjs'))
