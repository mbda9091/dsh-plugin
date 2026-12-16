import { gzipSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describeArtifact, loadArtifacts, newBatch, publishManifest, sourceState, type ArtifactSet } from '../../../../scripts/.build/pack/artifacts.js'
import { plannedChecks, type Report, type Scope } from '../../../../scripts/.build/test/verification.js'

/** Minimal real USTAR fixture: tests mutate bytes/metadata, not the validator. */
export function tarball(files: Record<string, string | Buffer>): Buffer {
  const blocks: Buffer[] = []
  for (const [path, value] of Object.entries(files)) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value), header = Buffer.alloc(512)
    header.write(`package/${path}`, 0, 100); header.write('0000644\0', 100); header.write('0000000\0', 108); header.write('0000000\0', 116)
    header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124); header.write('00000000000\0', 136); header.fill(32, 148, 156)
    header.write('0', 156); header.write('ustar\0', 257); header.write('00', 263)
    const sum = header.reduce((a, b) => a + b, 0); header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    blocks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512))
  }
  blocks.push(Buffer.alloc(1024)); return gzipSync(Buffer.concat(blocks))
}
export function packageFixture() {
  const manifest = { name: '@mbda9091/alpha', version: '1.0.0', type: 'module', exports: { '.': { default: './lib/index.js' }, './icon': './icon.svg' },
    dsh: { bundle: { patch: './cordis.patch.yml' }, targets: { surfaces: ['web'], platforms: ['windows', 'mac', 'linux'] } } }
  const files: Record<string, string> = { 'package.json': JSON.stringify(manifest), 'lib/index.js': "export const name='alpha'; export function apply(ctx) { ctx.on('fixture/check', () => name) }",
    'cordis.patch.yml': "- insert:\n    - id: alpha\n      name: '@mbda9091/alpha'\n", 'README.md': 'test Web plugin', 'icon.svg': '<svg/>',
    'locale/en.json': JSON.stringify({ meta: { title: 'Alpha', description: '[Web · All platforms] Test' } }),
    'locale/zh.json': JSON.stringify({ meta: { title: 'Alpha', description: '【Web · 通用平台】测试' } }) }
  return { manifest, files }
}
export function artifactFixture(root: string, bytes = tarball(packageFixture().files)): ArtifactSet {
  const { batch, directory } = newBatch(root), file = 'local-alpha-1.0.0.tgz'
  writeFileSync(join(directory, file), bytes)
  const path = publishManifest(root, { version: 1, batch, createdAt: new Date().toISOString(), source: sourceState(root), tools: { node: process.version, pnpm: '11.28.5' }, packages: [describeArtifact(join(directory, file), file)] })
  return loadArtifacts(root, path)
}

export const fixtureDsh = '0.3.0-rc.2'
export function publish(root: string, scope: Scope, extra = ''): ArtifactSet {
  const { batch, directory } = newBatch(root)
  const packages = scope.real.map(plugin => {
    const { manifest, files } = packageFixture()
    if (plugin !== 'role-agent') {
      Object.assign(manifest.dsh, { client: { platform: 'web' } })
      Object.assign(manifest.exports, { './client': './lib/client.js' })
      files['lib/client.js'] = 'void 0'
    }
    files['package.json'] = JSON.stringify(manifest)
    for (const key in files) files[key] = files[key]!.replaceAll('alpha', plugin)
    files['README.md'] += extra
    const file = `${plugin}.tgz`
    writeFileSync(join(directory, file), tarball(files))
    return describeArtifact(join(directory, file), file)
  })
  const path = publishManifest(root, { version: 2, batch, packages, scope: scope.all ? 'all' : scope.real.join('+'),
    source: sourceState(root), createdAt: new Date().toISOString(), fingerprint: {}, tools: { node: process.version, pnpm: '11.28.5', dsh: fixtureDsh } })
  return loadArtifacts(root, path, false)
}

export function pass(scope: Scope, artifact?: Report['artifact']): Report {
  const now = new Date().toISOString()
  return { version: 3, status: 'passed', startedAt: now, finishedAt: now, platform: 'linux', node: process.version, scope,
    ...(artifact ? { dsh: fixtureDsh, artifact } : {}), checks: plannedChecks(scope).map(check => ({ ...check, status: 'passed' })) }
}
