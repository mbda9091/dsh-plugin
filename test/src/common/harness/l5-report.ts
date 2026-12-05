import { join } from 'node:path'
import { readL5Suites } from '../../../../scripts/.build/core/l5-contract.js'
import type { L5Report } from '../../../../scripts/.build/core/test-contract.js'

/** Complete data fixture; no browser or host execution is claimed by this helper. */
export function l5ReportFixture(root: string, ids = ['notify-web']): L5Report {
  const policy = readL5Suites(), now = new Date().toISOString()
  return { version: 2, kind: 'l5', ok: true, runDir: join(root, '.tmp/l5/stub'), node: process.version, platform: process.platform,
    startedAt: now, finishedAt: now, cleanup: 'retained --keep', requestedSuites: ids,
    suites: ids.map(id => {
      const d = policy[id]!
      return { id, owner: d.owner, ownerVersion: 'fixture', installed: [d.owner, ...d.fixtures], installedBundles: [d.owner, ...d.fixtureNames].sort(),
        report: { version: 1, kind: 'l5-suite', ok: true, runDir: join(root, '.tmp/l5/stub', id), home: join(root, '.tmp/l5/stub', id, 'home'),
          node: process.version, platform: process.platform, startedAt: now, finishedAt: now, cleanup: 'retained --keep',
          steps: ['context', 'build', ...(d.compileBrowser ? ['compile-browser'] : []), 'prerequisites', 'profile-init', 'baseline', 'install-owner', 'fixture', 'cleanup'].map(name => ({ name, ok: true, durationMs: 1 })) },
        browser: Object.fromEntries((['baseline', 'fixture'] as const).map(mode => [mode, d.format === 'array' ? d[mode].map(name => ({ name, ok: true })) : { passed: true, mode, checks: d[mode] }])) }
    }) }
}
