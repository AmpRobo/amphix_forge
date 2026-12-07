import { describe, expect, it } from 'vitest'
import { buildInvocation, forCommand, parseScriptHeader, resolveValues, tokenize, visibleOptions } from '../shared/scriptHeader'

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

describe('if: conditions', () => {
  const info = parseScriptHeader(`#!/bin/bash
# @option CMD   "select:read|write|setup" Command read
# @option VALUE number:0..10 Value if:CMD=write -- write only
# @option IFACE string Interface can0 if:CMD!=setup
# @option RATE  select:250|500 Rate 500 if:CMD=setup
# @option FAST  bool Fast
# @option TURBO bool Turbo true if:FAST=true if:CMD=write|setup
# @option BAD1  string Bad1 if:NOPE=x
# @option BAD2  string Bad2 if:CMD=erase
echo
`)
  const names = (values: Record<string, string>) => visibleOptions(info.options, values).map((o) => o.name)

  it('parses conditions after the default without counting them as words', () => {
    expect(info.options.find((o) => o.name === 'IFACE')).toMatchObject({
      default: 'can0',
      when: [{ name: 'CMD', negate: true, values: ['setup'] }],
    })
    expect(info.options.find((o) => o.name === 'VALUE')).toMatchObject({ default: '', help: 'write only' })
    expect(info.options.find((o) => o.name === 'TURBO')?.when).toHaveLength(2)
  })

  it('warns about and drops conditions on unknown options or choices', () => {
    expect(info.warnings).toEqual([
      expect.stringMatching(/BAD1: if:NOPE ignored, "NOPE" is not an option/),
      expect.stringMatching(/BAD2: if:CMD ignored, "erase" is not a choice of CMD/),
    ])
    expect(info.options.find((o) => o.name === 'BAD1')?.when).toBeUndefined()
  })

  it('shows only the options that apply, using defaults for missing values', () => {
    expect(names({})).toEqual(['CMD', 'IFACE', 'FAST', 'BAD1', 'BAD2'])
    expect(names({ CMD: 'write' })).toEqual(['CMD', 'VALUE', 'IFACE', 'FAST', 'BAD1', 'BAD2'])
    expect(names({ CMD: 'setup', FAST: 'true' })).toEqual(['CMD', 'RATE', 'FAST', 'TURBO', 'BAD1', 'BAD2'])
  })

  it('neither passes nor checks hidden options', () => {
    const { env, errors } = resolveValues(info.options, { CMD: 'read', VALUE: '99', RATE: 'bogus' })
    expect(errors).toEqual([])
    expect(env).toEqual({ CMD: 'read', IFACE: 'can0', FAST: 'false', BAD1: '', BAD2: '' })
    expect(resolveValues(info.options, { CMD: 'write', VALUE: '99' }).errors).toHaveLength(1)
  })
})

describe('@command, for:, required, arg:', () => {
  const info = parseScriptHeader(`#!/usr/bin/env bash
# tool.sh — usage notes
#
# @title Tool
# @command read   "Read it"
# @command apply  "Apply" args:          -- no subcommand
# @command setup  "Set up" args:"setup --yes"
# @command commission
#
# @option volts   number:0..50 "Volts" for:apply|commission required:commission arg:set-volts:={}
# @option canid   select:00|07 "can_id" 00 for:!setup arg:canid:={}
# @option port    string Port /dev/ttyACM0 for:setup arg:--port
# @option verbose bool Verbose arg:--verbose
# @option symlink bool Symlink true arg:!--no-symlink
# @option iface   string Interface can0 required arg:"--iface {}"
# @option HOST    string Host "robot 1" -- env var
# @option bad     string Bad for:nope
set -euo pipefail
`)

  it('parses commands with labels, help and args', () => {
    expect(info.commands).toEqual([
      { name: 'read', label: 'Read it', help: undefined, args: ['read'] },
      { name: 'apply', label: 'Apply', help: 'no subcommand', args: [] },
      { name: 'setup', label: 'Set up', help: undefined, args: ['setup', '--yes'] },
      { name: 'commission', label: 'commission', help: undefined, args: ['commission'] },
    ])
    expect(info.warnings).toEqual([expect.stringMatching(/bad: for: ignored, "nope" is not a @command/)])
  })

  it('keeps settings out of the NAME TYPE Label DEFAULT words', () => {
    expect(info.options.find((o) => o.name === 'canid')).toMatchObject({
      default: '00',
      commands: { negate: true, names: ['setup'] },
      arg: ['canid:={}'],
    })
    expect(info.options.find((o) => o.name === 'volts')).toMatchObject({ default: '', required: ['commission'] })
    expect(info.options.find((o) => o.name === 'iface')).toMatchObject({ required: true, arg: ['--iface', '{}'] })
  })

  it('lists only the options a command uses, defaulting to the first command', () => {
    const names = (cmd?: string) => forCommand(info, cmd).options.map((o) => o.name)
    expect(forCommand(info).command).toBe('read')
    expect(names('read')).toEqual(['canid', 'verbose', 'symlink', 'iface', 'HOST', 'bad'])
    expect(names('setup')).toEqual(['port', 'verbose', 'symlink', 'iface', 'HOST', 'bad'])
    expect(names('apply')).toEqual(['volts', 'canid', 'verbose', 'symlink', 'iface', 'HOST', 'bad'])
    expect(forCommand(info, 'nope').command).toBe('read')
  })

  it('builds the command line in declaration order', () => {
    expect(buildInvocation(info, 'read', { canid: '07', verbose: 'true' })).toEqual({
      command: 'read',
      args: ['read', 'canid:=07', '--verbose', '--iface', 'can0'],
      env: { HOST: 'robot 1', bad: '' },
      errors: [],
    })
    expect(buildInvocation(info, 'apply', { volts: '26.5', symlink: 'false', canid: '00' }).args).toEqual([
      'set-volts:=26.5',
      'canid:=00',
      '--no-symlink',
      '--iface',
      'can0',
    ])
    // Values for other commands are ignored, empty values are left out, values stay one word.
    expect(buildInvocation(info, 'setup', { volts: '99', port: '/dev/tty USB' }).args).toEqual([
      'setup',
      '--yes',
      '--port',
      '/dev/tty USB',
      '--iface',
      'can0',
    ])
  })

  it('reports required and unknown commands', () => {
    expect(buildInvocation(info, 'commission', {}).errors).toEqual([expect.stringMatching(/Volts \(volts\) is required/)])
    expect(buildInvocation(info, 'apply', {}).errors).toEqual([])
    expect(buildInvocation(info, 'read', { iface: ' ' }).errors).toEqual([expect.stringMatching(/Interface \(iface\) is required/)])
    expect(buildInvocation(info, 'erase', {}).errors).toEqual([expect.stringMatching(/Unknown command "erase"/)])
  })
})
