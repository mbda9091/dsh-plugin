import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { makeTempDir, removeDir, repoRoot } from '../../../tool/.build/test/harness/tmp.js'
import { assertPackedFiles, assertPackedImport, packAndExtract } from './package.js'
import { discover, readJson, record, stringArray } from '../repo/build/discovery.js'
import { generatePreset } from '../../../tool/.build/build/preset.js'

/**
 * L2: package and contract checks, independent of the build pipeline.
 *
 * These tests read the repository as a consumer would: package metadata,
 * targets, bundle patch, locale prefix, packaged files, built entry point. They
 * intentionally re-derive the scenario prefix instead of calling the scripts,
 * so a bug in the generator cannot hide a broken package.
 */

const ALLOWED_SURFACES = ['desktop', 'web']
const ALLOWED_PLATFORMS = ['windows', 'mac', 'linux']

function array(value: unknown, label: string): unknown[] {
  assert.ok(Array.isArray(value), `${label} must be an array`)
  return value
}

/** The scenario prefix AGENTS.md requires at the start of meta.description. */
function scenarioPrefix(surfaces: readonly string[], platforms: readonly string[], language: 'zh' | 'en'): string {
  const surface = surfaces.includes('desktop') && surfaces.includes('web')
    ? (language === 'zh' ? '通用' : 'Universal')
    : surfaces.includes('desktop')
      ? (language === 'zh' ? '桌面' : 'Desktop')
      : surfaces.includes('web')
        ? 'Web'
        : (language === 'zh' ? '未声明' : 'Undeclared')
  const labels = [['windows', 'Windows'], ['mac', 'macOS'], ['linux', 'Linux']] as const
  const platform = labels.every(([platform]) => platforms.includes(platform))
    ? (language === 'zh' ? '通用平台' : 'All platforms')
    : labels.filter(([platform]) => platforms.includes(platform)).map(([, label]) => label).join(' / ')
      || (language === 'zh' ? '未声明' : 'Undeclared')
  return language === 'zh' ? `【${surface} · ${platform}】` : `[${surface} · ${platform}]`
}

function globToRegExp(glob: string): RegExp {
  const parts = glob.split('/')
  let pattern = ''
  parts.forEach((part, index) => {
    const last = index === parts.length - 1
    if (part === '**') {
      pattern += last ? '.*' : '(?:[^/]+/)*'
      return
    }
    pattern += part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')
    if (!last) pattern += '/'
  })
  return new RegExp(`^${pattern}$`)
}

function listFiles(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else files.push(relative(root, path).split(/[\\/]/).join('/'))
    }
  }
  walk(root)
  return files
}

const plugins = discover()

for (const plugin of plugins) {
  describe(`L2 package contract: ${plugin.dirName}`, () => {
    it('has the required package metadata', () => {
      assert.equal(plugin.manifest['private'], true)
      assert.equal(plugin.manifest['type'], 'module')
      assert.match(plugin.name, /^@mbda9091\/[a-z0-9-]+$/)
      const version = plugin.manifest['version']
      assert.equal(typeof version, 'string')
      assert.match(version as string, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
      const description = plugin.manifest['description']
      assert.equal(typeof description, 'string')
      assert.ok((description as string).length > 10)
    })

    it('declares a precise, supported target envelope', () => {
      const targets = record(plugin.dsh['targets'], 'dsh.targets')
      for (const key of Object.keys(targets)) {
        assert.ok(['surfaces', 'platforms'].includes(key), `${plugin.dirName}: unexpected dsh.targets field ${key}`)
      }
      assert.ok(plugin.surfaces.length > 0)
      assert.ok(plugin.platforms.length > 0)
      assert.equal(new Set(plugin.surfaces).size, plugin.surfaces.length)
      assert.equal(new Set(plugin.platforms).size, plugin.platforms.length)
      for (const surface of plugin.surfaces) assert.ok(ALLOWED_SURFACES.includes(surface), `bad surface ${surface}`)
      for (const platform of plugin.platforms) assert.ok(ALLOWED_PLATFORMS.includes(platform), `bad platform ${platform}`)
    })

    it('declares a client module only for the Web platform', () => {
      const client = plugin.dsh['client']
      if (client === undefined || client === null) return
      const section = record(client, 'dsh.client')
      assert.equal(section['platform'], 'web')
      if (section['inject'] !== undefined) {
        assert.ok(array(section['inject'], 'dsh.client.inject').every((item) => typeof item === 'string'))
      }
    })

    it('keeps both locales parseable and prefixed with the scenario', () => {
      for (const language of ['zh', 'en'] as const) {
        const path = join(plugin.dir, 'locale', `${language}.json`)
        assert.ok(existsSync(path), `${plugin.dirName}: missing ${path}`)
        const document = record(readJson(path), path)
        const meta = record(document['meta'], `${path}.meta`)
        assert.equal(typeof meta['title'], 'string')
        assert.ok((meta['title'] as string).trim().length > 0)
        assert.equal(typeof meta['description'], 'string')
        const description = meta['description'] as string
        assert.ok(
          description.startsWith(scenarioPrefix(plugin.surfaces, plugin.platforms, language)),
          `${plugin.dirName}: ${language} description must start with '${scenarioPrefix(plugin.surfaces, plugin.platforms, language)}'`,
        )
      }
    })

    it('packages every runtime file listed in files', () => {
      const files = stringArray(plugin.manifest['files'])
      assert.ok(files.length > 0, `${plugin.dirName}: files must be a non-empty array`)
      for (const required of [plugin.preset ? 'lib/cordis.patch.yml' : 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md']) {
        assert.ok(files.includes(required), `${plugin.dirName}: files is missing ${required}`)
      }
      for (const entry of files) {
        if (!entry.includes('*')) {
          assert.ok(existsSync(join(plugin.dir, entry)), `${plugin.dirName}: files entry does not exist: ${entry}`)
          continue
        }
        const matcher = globToRegExp(entry)
        const matches = listFiles(plugin.dir).filter((file) => matcher.test(file))
        assert.ok(matches.length > 0, `${plugin.dirName}: files entry matches nothing: ${entry}`)
      }
    })

    it('exports the declared resources and only Host plugins expose an entry', () => {
      const exportsField = record(plugin.manifest['exports'], 'exports')
      if (plugin.preset) {
        assert.deepEqual(Object.keys(exportsField).sort(), ['./icon', './locale/*.json'])
        assert.equal(plugin.dsh['client'], undefined)
        assert.equal(plugin.patchPath, join(plugin.dir, 'lib/cordis.patch.yml'))
        assert.deepEqual(readdirSync(join(plugin.dir, 'lib')), ['cordis.patch.yml'])
      } else {
        const root = record(exportsField['.'], 'exports["."]')
        assert.equal(root['types'], './lib/index.d.ts')
        assert.equal(root['default'], './lib/index.js')
        assert.ok(existsSync(join(plugin.dir, 'lib', 'index.d.ts')))
        assert.ok(existsSync(join(plugin.dir, 'lib', 'index.js')))
      }
      assert.equal(exportsField['./locale/*.json'], './locale/*.json')
      assert.equal(exportsField['./icon'], './icon.svg')
      assert.ok(existsSync(join(plugin.dir, 'icon.svg')))
    })

    it('packs all generated resources and imports any extracted Host entry', () => {
      const directory = makeTempDir(`pack-${plugin.dirName}-`)
      try {
        const packed = packAndExtract(plugin.dir, directory)
        assertPackedFiles(plugin.dir, packed)
        if (!plugin.preset) assertPackedImport(packed, directory)
      } finally {
        removeDir(directory)
      }
    })

    it('rejects a tarball that omits lib even when the local build exists', () => {
      const directory = makeTempDir(`pack-missing-${plugin.dirName}-`)
      try {
        const source = join(directory, 'source')
        cpSync(plugin.dir, source, { recursive: true, filter: (path) => !path.split(/[\\/]/).includes('node_modules') })
        const manifest = { ...plugin.manifest, files: stringArray(plugin.manifest['files']).filter((file) => !file.startsWith('lib/')) }
        writeFileSync(join(source, 'package.json'), JSON.stringify(manifest))
        if (!plugin.preset) assertPackedImport(source, directory)
        const packed = packAndExtract(source, join(directory, 'packed'))
        assert.throws(() => assertPackedFiles(source, packed), /tarball is missing runtime\/export file: lib\//)
      } finally {
        removeDir(directory)
      }
    })

    if (plugin.preset) it('matches the current upstream and policy without stale build outputs', () => {
      assert.equal(readFileSync(plugin.patchPath, 'utf8'), generatePreset(plugin.dir))
    })
    else it('has a current build of all plugin and bundled workspace sources', () => {
      const built = statSync(join(plugin.dir, 'lib', 'index.js')).mtimeMs
      const inputs = listFiles(join(plugin.dir, 'src')).filter(file => file.endsWith('.ts'))
        .map(file => join(plugin.dir, 'src', file))
      if (existsSync(join(plugin.dir, 'build.json'))) {
        inputs.push(...listFiles(join(repoRoot, 'plugins', 'common')).filter(file => /\/src\/.*\.ts$/.test(file))
          .map(file => join(repoRoot, 'plugins', 'common', file)))
      }
      for (const source of inputs) {
        assert.ok(built >= statSync(source).mtimeMs, `${plugin.dirName}: build is older than ${source}; run the build`)
      }
    })

    if (!plugin.preset) it('loads through its package entry and exposes apply', async () => {
      const compiled = (await import(plugin.name)) as Record<string, unknown>
      assert.equal(typeof compiled['apply'], 'function', `${plugin.name} must export apply`)
      assert.equal(compiled['name'], plugin.dirName, `${plugin.name} must export the loader row id as name`)
      assert.equal(compiled['default'], undefined, `${plugin.name} must not export a default`)
      const inject = compiled['inject']
      if (inject !== undefined) {
        assert.ok(Array.isArray(inject))
        assert.ok((inject as unknown[]).every((item) => typeof item === 'string'))
      }
    })

    it('has a real icon and a README with the scenario section', () => {
      const icon = readFileSync(join(plugin.dir, 'icon.svg'))
      assert.ok(icon.length > 100)
      assert.ok(icon.length <= 256 * 1024)
      const text = icon.toString('utf8').trimStart()
      assert.ok(/^<svg[\s>]/i.test(text), `${plugin.dirName}: icon.svg must be an SVG`)
      assert.ok(!/TODO|placeholder/i.test(text), `${plugin.dirName}: icon.svg looks like a placeholder`)

      const readme = readFileSync(join(plugin.dir, 'README.md'), 'utf8')
      assert.match(readme, /^## 适用场景\s*$/m, `${plugin.dirName}: README must have a '## 适用场景' section`)
      assert.ok(readme.length > 200, `${plugin.dirName}: README is too short to document the plugin`)
    })
  })
}
