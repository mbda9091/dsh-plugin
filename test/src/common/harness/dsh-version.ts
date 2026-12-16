import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from '../../../../scripts/.build/shared/root.js'

/** Match real-host fixtures and evidence to the workspace's exact DSH pin. */
export const workspaceDshVersion: string = JSON.parse(
  readFileSync(join(repoRoot, 'package.json'), 'utf8'),
).devDependencies['@deepseek-ai/dsh']
