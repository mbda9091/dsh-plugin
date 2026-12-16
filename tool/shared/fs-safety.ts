import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export const digest = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** Require containment and reject links at every component, including dangling links. */
export function safeConfigPath(root: string, path: string): void {
  const inside = relative(resolve(root), resolve(path))
  if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`) || resolve(root, inside) !== resolve(path)) throw new Error('configuration path escapes repository')
  let current = resolve(path)
  while (true) {
    try { if (lstatSync(current).isSymbolicLink()) throw new Error(`configuration path is a link: ${current}`) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
}
