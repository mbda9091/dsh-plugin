interface Row { name: string; disabled: boolean }

/** Parse the flat loader rows printed by `--dump-config`. */
export function parseRows(config: string): Map<string, Row> {
  const lines = config.split(/\r?\n/)
  const rows = new Map<string, Row>()
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*- id:\s*(\S+)\s*$/.exec(lines[index] ?? '')
    if (match === null) continue
    const id = match[1]
    if (id === undefined) continue

    let name = ''
    let disabled = false
    for (let inner = index + 1; inner < lines.length; inner += 1) {
      const line = lines[inner] ?? ''
      if (/^\s*- id:/.test(line) || /^#/.test(line)) break
      const nameMatch = /^\s+name:\s*'([^']*)'/.exec(line)
      if (nameMatch !== null) name = nameMatch[1] ?? ''
      if (/^\s+disabled:\s*true\s*$/.test(line)) disabled = true
    }
    rows.set(id, { name, disabled })
  }
  return rows
}

export function assertRow(rows: Map<string, Row>, id: string, name: string): void {
  const row = rows.get(id)
  if (row === undefined) throw new Error(`loader row '${id}' is missing from --dump-config`)
  if (row.name !== name) {
    throw new Error(`loader row '${id}' has name ${JSON.stringify(row.name)}, expected ${JSON.stringify(name)}`)
  }
  if (row.disabled) throw new Error(`loader row '${id}' is disabled`)
}
