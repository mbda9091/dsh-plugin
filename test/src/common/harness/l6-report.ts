import { join } from 'node:path'
import { workspaceDshVersion } from './dsh-version.js'
import { readIntegrationScenarios, integrationFixtures } from '../../../../scripts/.build/core/l6-contract.js'
import { resolveTarget } from '../../../../scripts/.build/core/targets.js'
import type { IntegrationMember, L6Report } from '../../../../scripts/.build/core/test-contract.js'

export function l6ReportFixture(root: string, members: IntegrationMember[]): L6Report {
  const now = new Date().toISOString(), names = members.map(m => m.name), runDir = join(root, '.tmp/l6/stub')
  const fixtures = integrationFixtures(names).map(f=>f.name).sort()
  const evidence: Record<string, object> = {
    I1: { members: names, clientModules: members.filter(m=>m.client).map(m=>m.name), sessionId: 'main-session' },
    I2: { sessionId: 'main-session', quotaText: 'Weekly 72% left', approvalTag: 'main-session:approval', completionTag: 'main-session:complete', quotaHidden: true },
    I3: { sessionId: 'reloaded-session', reload: true, notificationLocale: 'zh', notificationTitle: '需要确认权限', themes: [{ theme:'light',quotaColor:'black',fixtureColor:'black' },{ theme:'dark',quotaColor:'white',fixtureColor:'white' }] },
    I4: { roleSessionId:'role-session',ordinarySessionId:'normal-session',roleScoped:true,ordinaryScoped:false,modelLabel:'Fixture',quotaVisible:names.includes('@mbda9091/codex-login'),approvalTag:'role-session:approval',scopeChecks:['scoped-persona','scoped-context','ordinary-mode-unchanged','subagent-excluded','blank-mode-switch-in-and-out'] },
  }
  return { version: 2, kind: 'l6', ok: true, runDir, startedAt: now, finishedAt: now, node: process.version, platform: process.platform,
    target: resolveTarget({ surface: 'web' }), host: workspaceDshVersion, members, installedMembers: names, installedFixtures: fixtures, installedBundles: [...names,...fixtures].sort(), cleanup: 'removed owned data',
    lifecycle: { version: 1, kind: 'l6', ok: true, runDir, home: join(runDir, 'home'), startedAt: now, finishedAt: now, node: process.version, platform: process.platform, cleanup: 'removed owned data',
      steps: ['context', 'build', 'prerequisites', 'profile-init', 'install-all', 'composition', 'integration', 'cleanup'].map(name => ({ name, ok: true, durationMs: 1, ...(name==='install-all'?{detail:JSON.stringify(names)}:{}) })) },
    browser: { version: 2, kind: 'l6-browser', passed: true, members: names, errors: [], scenarios: Object.entries(readIntegrationScenarios()).map(([id, d]) => {
      const applicable = d.requires.every(name => names.includes(name))
      return { id, status: applicable ? 'passed' : 'not-applicable', checks: applicable ? d.checks : [], ...(applicable ? {evidence:evidence[id]} : { reason: 'excluded by target' }) }
    }) } }
}
