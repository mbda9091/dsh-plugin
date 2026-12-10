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
