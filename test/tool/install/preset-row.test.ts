import assert from 'node:assert/strict'
import { it } from 'node:test'
import { checkDeliveryRow, checkPresetAvailability } from '../../../tool/.build/install/profile-install.js'
import { assertRow, parseRows } from '../../../tool/.build/test/host/profile.js'

const name = '@mbda9091/sample-preset'
const preset = { id: 'sample', name: 'sample-标准模式' }
const row = { id: 'sample-preset', name: '@deepseek-ai/dsh-agent-preset', config: {
  ...preset, plugins: [{ id: 'tool', name: 'native', disabled: true }],
} }
const other = { ...row, id: 'other' }
const standard = { ...row, id: 'preset-standard', config: { ...row.config, id: 'standard', name: 'Standard' } }

it('checks both loader identity and preset identity without flattening nested plugin rows', () => {
  const check = (rows: unknown[]) => {
    const output = JSON.stringify(rows)
    return [() => checkDeliveryRow(output, name, preset), () => assertRow(parseRows(output), row.id, name, preset)]
  }
  for (const verify of check([standard, row])) verify()
  for (const rows of [[standard], [row, row], [{ ...row, disabled: true }], [{ ...row, name }], [{ ...row, config: preset }],
    [{ ...row, config: { ...row.config, id: 'wrong' } }], [{ ...row, config: { ...row.config, name: 'wrong' } }]]) {
    for (const verify of check(rows)) assert.throws(verify)
  }
  const dump = JSON.stringify([standard, row])
  assert.throws(() => checkDeliveryRow(dump, name))
  assert.throws(() => assertRow(parseRows(dump), row.id, name))
  assert.throws(() => assertRow(parseRows(JSON.stringify([row, other])), row.id, name, preset))
})

it('rejects occupied loader and preset IDs before installation, except a matching upgrade', () => {
  const available = (rows: unknown[], upgrade: boolean) => checkPresetAvailability(JSON.stringify(rows), name, preset, upgrade)
  available([standard], false)
  available([standard, row], true)
  assert.throws(() => available([row], false))
  for (const upgrade of [false, true]) {
    for (const rows of [[other], [row, other], [row, row], [{ ...row, name: 'third-party' }], [{ ...row, config: standard.config }]]) {
      assert.throws(() => available(rows, upgrade))
    }
  }
})
