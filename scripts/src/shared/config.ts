import { resolve } from 'node:path'

/** Explicit installation target, resolved per command rather than saved in a registry. */
export interface InstallTarget {
  name: string
  dshCli: string
  home: string
  profile: string
  surface: 'desktop' | 'web'
  platform: 'windows' | 'mac' | 'linux'
}

/** In-memory settings shared by current commands; never read from local.json. */
export interface RuntimeSettings {
  tools: { pnpmScript: string | null }
  web: { browser: 'edge' | 'default'; browserPath: string | null; openBrowser: boolean; startupTimeoutMs: number }
  test: { browser: 'chrome' | 'chromium' | 'firefox'; browserPath: string | null; timeoutMs: number }
}

export interface ConfigOverrides {
  dshCli?: string
  /** Kept as an input solely so removed named targets are rejected explicitly. */
  target?: string
  home?: string
  profile?: string
  surface?: string
  platform?: string
  pnpmScript?: string
  browser?: string
  browserPath?: string
  openBrowser?: boolean
  startupTimeoutMs?: number
  testBrowser?: string
  testBrowserPath?: string
  testTimeoutMs?: number
}

export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.hasOwn(env, name) ? name : Object.keys(env).find(key => key.toUpperCase() === name.toUpperCase())
  const value = key === undefined ? undefined : env[key]
  return value === undefined || value.trim() === '' ? undefined : value
}

/** In-memory defaults only. No local JSON, migration state, or target registry. */
export function runtimeSettings(overrides: ConfigOverrides, env: NodeJS.ProcessEnv, testing: boolean): RuntimeSettings {
  const path = (value: string | undefined): string | null => {
    if (value === undefined) return null
    if (!value.trim() || /[\0\r\n]/.test(value)) throw new Error('invalid tool/browser path')
    return resolve(value)
  }
  const timeout = (value: number | undefined, fallback: number): number => {
    if (value === undefined) return fallback
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647) throw new Error('timeout must be a positive integer no greater than 2147483647 ms')
    return value
  }
  const browser = overrides.browser ?? 'edge'
  const testBrowser = overrides.testBrowser ?? (testing ? envValue(env, 'DSH_E2E_BROWSER') : undefined) ?? 'chrome'
  if (browser !== 'edge' && browser !== 'default') throw new Error('browser must be edge or default')
  if (testBrowser !== 'chrome' && testBrowser !== 'chromium' && testBrowser !== 'firefox') throw new Error('test browser must be chrome, chromium or firefox')
  return {
    tools: { pnpmScript: path(overrides.pnpmScript ?? envValue(env, 'DSH_PNPM')) },
    web: { browser, browserPath: path(overrides.browserPath), openBrowser: overrides.openBrowser ?? true, startupTimeoutMs: timeout(overrides.startupTimeoutMs, 30000) },
    test: { browser: testBrowser, browserPath: path(overrides.testBrowserPath ?? (testing ? envValue(env, 'CHROME_PATH') : undefined)), timeoutMs: timeout(overrides.testTimeoutMs, 120000) },
  }
}
