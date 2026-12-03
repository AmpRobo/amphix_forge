import { describe, expect, it } from 'vitest'
import { parseScriptHeader, resolveValues, tokenize } from '../shared/scriptHeader'

const SCRIPT = `#!/usr/bin/env bash
# @title       Flash controller firmware
# @description Flashes the motor controller over serial.
# @description Second line.
#
# @option PORT    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyACM0
# @option BAUD    number:9600..921600               "Baud rate"    115200 -- Must match the bootloader
# @option VERIFY  bool                              "Verify after flashing"  yes
# @option HOST    string                            "Robot host"
# @option MODE    "select:Fast mode|Safe mode"      Mode
set -euo pipefail
# @option IGNORED string "Not in the header"
`

describe('tokenize', () => {
  it('splits on whitespace and honours quotes', () => {
    expect(tokenize(`A "b c" 'd e' f"g h"`)).toEqual(['A', 'b c', 'd e', 'fg h'])
    expect(tokenize(`"say \\"hi\\""`)).toEqual(['say "hi"'])
    expect(() => tokenize(`"open`)).toThrow(/unclosed/)
  })
})

describe('parseScriptHeader', () => {
  const info = parseScriptHeader(SCRIPT)

  it('reads title, description and options up to the first line of code', () => {
    expect(info.title).toBe('Flash controller firmware')
    expect(info.description).toBe('Flashes the motor controller over serial.\nSecond line.')
    expect(info.warnings).toEqual([])
    expect(info.options.map((o) => o.name)).toEqual(['PORT', 'BAUD', 'VERIFY', 'HOST', 'MODE'])
  })

  it('parses each option type', () => {
    const [port, baud, verify, host, mode] = info.options
    expect(port).toMatchObject({ type: 'select', label: 'Serial port', default: '/dev/ttyACM0', choices: ['/dev/ttyUSB0', '/dev/ttyACM0'] })
    expect(baud).toMatchObject({ type: 'number', default: '115200', min: 9600, max: 921600, help: 'Must match the bootloader' })
    expect(verify).toMatchObject({ type: 'bool', label: 'Verify after flashing', default: 'true' })
    expect(host).toMatchObject({ type: 'string', default: '' })
    expect(mode).toMatchObject({ type: 'select', label: 'Mode', default: 'Fast mode', choices: ['Fast mode', 'Safe mode'] })
  })

  it('reports bad option lines as warnings with line numbers', () => {
    const bad = parseScriptHeader(
      [
        '# @option 1BAD string x',
        '# @option PATH string x',
        '# @option A float x',
        '# @option B select:x|y "B" z',
        '# @option C number:5..1 C',
        '# @option D bool D maybe',
        '# @option E string E',
        '# @option E string E',
        '# @option F string Too many words',
      ].join('\n'),
    )
    expect(bad.options.map((o) => o.name)).toEqual(['E'])
    expect(bad.warnings).toHaveLength(8)
    expect(bad.warnings[0]).toMatch(/^line 1: .*not a valid variable name/)
    expect(bad.warnings[1]).toMatch(/reserved/)
    expect(bad.warnings[2]).toMatch(/unknown type "float"/)
    expect(bad.warnings[3]).toMatch(/not one of the choices/)
    expect(bad.warnings[4]).toMatch(/empty/)
    expect(bad.warnings[5]).toMatch(/true or false/)
    expect(bad.warnings[6]).toMatch(/^line 8: .*declared twice/)
    expect(bad.warnings[7]).toMatch(/quote the label/)
  })

  it('returns an empty description for scripts without a header', () => {
    expect(parseScriptHeader('echo hi\n')).toEqual({ ok: true, options: [], warnings: [] })
  })
})

describe('resolveValues', () => {
  const { options } = parseScriptHeader(SCRIPT)

  it('fills defaults and drops undeclared keys', () => {
    const { env, errors } = resolveValues(options, { BAUD: '9600', PATH: '/evil', HOST: 'robot.local' })
    expect(errors).toEqual([])
    expect(env).toEqual({ PORT: '/dev/ttyACM0', BAUD: '9600', VERIFY: 'true', HOST: 'robot.local', MODE: 'Fast mode' })
  })

  it('rejects values that do not fit the declared type', () => {
    const { errors } = resolveValues(options, { PORT: '/dev/sda', BAUD: '1', VERIFY: 'maybe' })
    expect(errors).toHaveLength(3)
    expect(errors[0]).toMatch(/Serial port \(PORT\) must be one of/)
    expect(errors[1]).toMatch(/≥ 9600/)
    expect(errors[2]).toMatch(/true or false/)
  })
})
