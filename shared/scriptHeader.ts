/**
 * Parse the header comment of a provision script into a title, a description,
 * a list of commands and a list of options the UI renders as a form, and turn
 * the form's values into the script's command line.
 *
 * The header is the run of comment / blank lines at the top of the file (after
 * the shebang); parsing stops at the first line of code. Recognised tags:
 *
 *     #!/usr/bin/env bash
 *     # @title       Flash controller firmware
 *     # @description Flashes the motor controller over serial.
 *     # @description Repeat the tag for more lines.
 *     #
 *     # @command flash  "Flash firmware"          -- Writes and verifies the image
 *     # @command erase  "Erase flash"
 *     # @command apply  "Apply settings"  args:   -- Run without a subcommand
 *     #
 *     # @option PORT    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyUSB0 arg:--port
 *     # @option BAUD    number:9600..921600               "Baud rate"    115200 for:flash arg:baud:={}
 *     # @option VERIFY  bool                              "Verify after flashing"  true for:flash arg:--verify
 *     # @option HOST    string                            "Robot host"   -- Passed as $HOST
 *
 * Command syntax: `@command NAME ["Label"] [args:WORDS] [-- help text]`
 *   - The form gets a Command picker; the first command is the default.
 *   - The script runs as `bash script NAME [option args...]`. `args:` replaces
 *     NAME with other words (`args:` alone = no subcommand; quote several words).
 *
 * Option syntax: `@option NAME TYPE "Label" [DEFAULT] [for:..] [if:..] [required] [arg:..] [-- help text]`
 *   - NAME   identifier; also the environment variable when there is no `arg:`.
 *   - TYPE   `string`, `bool`, `number`, `number:MIN..MAX` (either bound optional;
 *            an empty number means "not set"),
 *            or `select:A|B|C`. Quote the type to allow spaces in choices:
 *            `"select:Option A|Option B"`.
 *   - Label  shown next to the field; quote it if it contains spaces.
 *   - DEFAULT optional; quote it to include spaces. Defaults to empty, `false`,
 *            or the first choice.
 *   The words below go after the default, in any order:
 *   - for:a|b     only for commands a and b; `for:!a|b` for all others.
 *   - if:X=a|b    only while option X is a or b; `if:X!=a|b` while it is neither.
 *   - required    must not be empty; `required:a|b` only for commands a and b.
 *   - arg:WORDS   pass the value as command-line words instead of an environment
 *                 variable: `{}` is replaced by the value (`arg:canid:={}`), or the
 *                 value is appended (`arg:--port`). Empty values are left out; a
 *                 bool adds WORDS only when ticked (`arg:!--no-x`: only when not).
 * Options that do not apply (for:/if:) are neither shown, checked nor passed on.
 */
import type {
  ProvisionCommand,
  ProvisionCondition,
  ProvisionOption,
  ProvisionScriptInfo,
  ProvisionValues,
} from './ipc'

/** Only this much of the file is read when looking for the header. */
export const HEADER_MAX_BYTES = 64 * 1024

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/
/** Variables an option may not override, because they change how bash or the loader behave. */
const RESERVED = new Set(['PATH', 'HOME', 'SHELL', 'USER', 'IFS', 'ENV', 'BASH_ENV', 'PS4', 'SHELLOPTS', 'BASHOPTS', 'AMPHIX_PROVISION_DIR', 'SUDO_ASKPASS'])
const RESERVED_PREFIX = /^(LD_|DYLD_|BASH_FUNC_)/
const CONDITION_RE = /^if:([A-Za-z_][A-Za-z0-9_]*)(!?=)(.*)$/s
/** Trailing words of an `@option` line that are settings rather than NAME TYPE Label DEFAULT. */
const SETTING_RE = /^(for|if|required|arg):|^required$/

/** Split on whitespace, honouring "double" and 'single' quotes (no escapes inside single quotes). */
export function tokenize(input: string): string[] {
  const tokens: string[] = []
  let i = 0
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++
    if (i >= input.length) break
    let token = ''
    while (i < input.length && !/\s/.test(input[i])) {
      const ch = input[i]
      if (ch === '"' || ch === "'") {
        let close = i + 1
        while (close < input.length && input[close] !== ch) close += ch === '"' && input[close] === '\\' ? 2 : 1
        if (close >= input.length) throw new Error(`unclosed ${ch}`)
        let inner = input.slice(i + 1, close)
        if (ch === '"') inner = inner.replace(/\\(["\\])/g, '$1')
        token += inner
        i = close + 1
      } else {
        token += ch
        i++
      }
    }
    tokens.push(token)
  }
  return tokens
}

function parseNumber(raw: string): number | undefined {
  if (raw === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new Error(`"${raw}" is not a number`)
  return n
}

/** Split `body` into the part before ` -- ` and the help text after it. */
function splitHelp(body: string): { spec: string; help?: string } {
  const helpAt = body.search(/(^|\s)--(\s|$)/)
  if (helpAt < 0) return { spec: body }
  return { spec: body.slice(0, helpAt), help: body.slice(helpAt).replace(/^\s*--\s*/, '').trim() || undefined }
}

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean)
const names = (text: string) => text.split('|').map((v) => v.trim()).filter(Boolean)

function parseCommand(body: string): ProvisionCommand {
  const { spec, help } = splitHelp(body)
  const tokens = tokenize(spec)
  let args: string[] | undefined
  if (tokens.length > 1 && tokens[tokens.length - 1].startsWith('args:')) args = words(tokens.pop()!.slice(5))
  if (tokens.length === 0) throw new Error('expected `@command NAME ["Label"]`')
  if (tokens.length > 2) throw new Error('too many words; quote the label if it contains spaces')
  const [name, label = name] = tokens
  if (!COMMAND_RE.test(name)) throw new Error(`"${name}" is not a valid command name`)
  return { name, label, help, args: args ?? [name] }
}

function parseOption(body: string): ProvisionOption {
  const { spec, help } = splitHelp(body)
  const tokens = tokenize(spec)

  // Settings after the default: for:, if:, required, arg:
  const settings: string[] = []
  while (tokens.length > 2 && SETTING_RE.test(tokens[tokens.length - 1])) settings.unshift(tokens.pop()!)
  if (tokens.length < 2) throw new Error('expected `@option NAME TYPE "Label" [DEFAULT]`')
  if (tokens.length > 4) throw new Error('too many words; quote the label or default if it contains spaces')
  const [name, typeSpec, label = name, rawDefault] = tokens
  const option = parseOptionType(name, typeSpec, label, rawDefault, help)

  const when: ProvisionCondition[] = []
  for (const setting of settings) {
    const colon = setting.indexOf(':')
    const key = colon < 0 ? setting : setting.slice(0, colon)
    const value = colon < 0 ? '' : setting.slice(colon + 1)
    switch (key) {
      case 'if': {
        const m = CONDITION_RE.exec(setting)
        if (!m) throw new Error(`"${setting}" should look like if:OTHER=a|b`)
        when.push({ name: m[1], negate: m[2] === '!=', values: m[3].split('|').map((v) => v.trim()) })
        break
      }
      case 'for': {
        if (option.commands) throw new Error('for: is given twice')
        const negate = value.startsWith('!')
        const list = names(negate ? value.slice(1) : value)
        if (list.length === 0) throw new Error('for: needs command names, e.g. for:read|write')
        option.commands = { negate, names: list }
        break
      }
      case 'required':
        if (option.required !== undefined) throw new Error('required is given twice')
        option.required = colon < 0 ? true : names(value)
        if (Array.isArray(option.required) && option.required.length === 0) throw new Error('required: needs command names')
        break
      case 'arg':
        if (option.arg) throw new Error('arg: is given twice')
        option.arg = words(value)
        if (option.arg.length === 0) throw new Error('arg: needs words, e.g. arg:--port or arg:port:={}')
        break
    }
  }
  if (when.length) option.when = when
  return option
}

function parseOptionType(name: string, typeSpec: string, label: string, rawDefault: string | undefined, help: string | undefined): ProvisionOption {
  if (!NAME_RE.test(name)) throw new Error(`"${name}" is not a valid variable name`)
  if (RESERVED.has(name) || RESERVED_PREFIX.test(name)) throw new Error(`"${name}" is reserved`)

  const colon = typeSpec.indexOf(':')
  const kind = colon < 0 ? typeSpec : typeSpec.slice(0, colon)
  const arg = colon < 0 ? '' : typeSpec.slice(colon + 1)

  switch (kind) {
    case 'string':
    case 'text':
      return { name, type: 'string', label, default: rawDefault ?? '', help }
    case 'bool':
    case 'boolean': {
      const def = (rawDefault ?? 'false').toLowerCase()
      if (!['true', 'false', 'yes', 'no', '1', '0', 'on', 'off'].includes(def)) throw new Error(`bool default must be true or false`)
      return { name, type: 'bool', label, default: ['true', 'yes', '1', 'on'].includes(def) ? 'true' : 'false', help }
    }
    case 'number':
    case 'int': {
      let min: number | undefined
      let max: number | undefined
      if (arg) {
        const m = /^(.*)\.\.(.*)$/.exec(arg)
        if (!m) throw new Error(`number range must look like MIN..MAX`)
        min = parseNumber(m[1].trim())
        max = parseNumber(m[2].trim())
        if (min !== undefined && max !== undefined && min > max) throw new Error(`range ${min}..${max} is empty`)
      }
      const option: ProvisionOption = { name, type: 'number', label, default: rawDefault ?? '', help, min, max }
      if (option.default !== '') {
        const error = checkValue(option, option.default)
        if (error) throw new Error(`default ${error}`)
      }
      return option
    }
    case 'select':
    case 'choice': {
      const choices = arg.split('|').map((c) => c.trim()).filter(Boolean)
      if (choices.length === 0) throw new Error('select needs choices: select:A|B|C')
      const def = rawDefault ?? choices[0]
      if (!choices.includes(def)) throw new Error(`default "${def}" is not one of the choices`)
      return { name, type: 'select', label, default: def, help, choices }
    }
    default:
      throw new Error(`unknown type "${kind}" (use string, number, bool or select)`)
  }
}

/** Parse script text (only the header part is looked at). Lists every command and option. */
export function parseScriptHeader(text: string): ProvisionScriptInfo {
  const info: ProvisionScriptInfo = { ok: true, options: [], warnings: [] }
  const commands: ProvisionCommand[] = []
  const description: string[] = []
  const lines = text.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (i === 0 && line.startsWith('#!')) continue
    if (line === '') continue
    if (!line.startsWith('#')) break

    const m = /^#+\s*@(\w+)\b\s*(.*)$/.exec(line)
    if (!m) continue
    const [, tag, rest] = m
    const where = `line ${i + 1}`
    switch (tag) {
      case 'title':
        info.title = rest.trim() || undefined
        break
      case 'description':
      case 'desc':
        description.push(rest.trim())
        break
      case 'command':
        try {
          const command = parseCommand(rest)
          if (commands.some((c) => c.name === command.name)) throw new Error(`"${command.name}" is declared twice`)
          commands.push(command)
        } catch (err) {
          info.warnings.push(`${where}: @command ${(err as Error).message}`)
        }
        break
      case 'option':
      case 'param':
        try {
          const option = parseOption(rest)
          if (info.options.some((o) => o.name === option.name)) throw new Error(`"${option.name}" is declared twice`)
          info.options.push(option)
        } catch (err) {
          info.warnings.push(`${where}: @${tag} ${(err as Error).message}`)
        }
        break
      default:
        // Unknown tags are left alone so scripts can carry their own metadata.
        break
    }
  }

  if (commands.length) info.commands = commands
  checkCommandRefs(info)
  checkConditions(info)

  const joined = description.join('\n').trim()
  if (joined) info.description = joined
  return info
}

/** Drop (with a warning) `for:` / `required:` lists that name undeclared commands. */
function checkCommandRefs(info: ProvisionScriptInfo) {
  const known = new Set(info.commands?.map((c) => c.name))
  for (const option of info.options) {
    const unknown = (list: string[]) => list.filter((n) => !known.has(n)).map((n) => `"${n}"`).join(', ')
    if (option.commands) {
      const bad = unknown(option.commands.names)
      if (bad) {
        info.warnings.push(`${option.name}: for: ignored, ${bad} ${known.size ? 'is not a @command' : 'needs @command lines'}`)
        delete option.commands
      }
    }
    if (Array.isArray(option.required)) {
      const bad = unknown(option.required)
      if (bad) {
        info.warnings.push(`${option.name}: required: ignored, ${bad} ${known.size ? 'is not a @command' : 'needs @command lines'}`)
        delete option.required
      }
    }
  }
}

/** Drop (with a warning) `if:` conditions that name a missing option or an impossible choice. */
function checkConditions(info: ProvisionScriptInfo) {
  for (const option of info.options) {
    if (!option.when) continue
    for (const cond of option.when) {
      const ref = info.options.find((o) => o.name === cond.name)
      let problem: string | undefined
      if (!ref) problem = `"${cond.name}" is not an option`
      else if (ref === option) problem = 'an option cannot depend on itself'
      else if (ref.type === 'select') {
        const unknown = cond.values.filter((v) => !ref.choices?.includes(v))
        if (unknown.length) problem = `${unknown.map((v) => `"${v}"`).join(', ')} is not a choice of ${cond.name}`
      } else if (ref.type === 'bool' && cond.values.some((v) => v !== 'true' && v !== 'false')) {
        problem = `${cond.name} is a bool: use true or false`
      }
      if (problem) {
        info.warnings.push(`${option.name}: if:${cond.name} ignored, ${problem}`)
        delete option.when
        break
      }
    }
  }
}

// ---------------------------------------------------------------- commands

/** The command `requested` names, else the first declared one; `undefined` without @command lines. */
export function commandOf(info: ProvisionScriptInfo, requested?: string): ProvisionCommand | undefined {
  return info.commands?.find((c) => c.name === requested) ?? info.commands?.[0]
}

/** Whether `option` belongs to `command` (its `for:` list); always true without one. */
export function appliesTo(option: ProvisionOption, command?: string): boolean {
  if (!option.commands || command === undefined) return true
  return option.commands.names.includes(command) !== option.commands.negate
}

/**
 * The header as seen for one command: `command` set to the chosen command and
 * `options` cut down to the ones it uses. This is what the form shows.
 */
export function forCommand(info: ProvisionScriptInfo, requested?: string): ProvisionScriptInfo {
  const command = commandOf(info, requested)?.name
  return { ...info, command, options: info.options.filter((o) => appliesTo(o, command)) }
}

export function isRequired(option: ProvisionOption, command?: string): boolean {
  if (option.required === true) return true
  return Array.isArray(option.required) && command !== undefined && option.required.includes(command)
}

// ---------------------------------------------------------------- values

/** Whether `option` applies, given the current values (defaults fill the gaps). */
export function isOptionVisible(option: ProvisionOption, options: ProvisionOption[], values: ProvisionValues = {}): boolean {
  return (option.when ?? []).every((cond) => {
    const ref = options.find((o) => o.name === cond.name)
    if (!ref) return true
    const value = Object.prototype.hasOwnProperty.call(values, ref.name) ? values[ref.name] : ref.default
    return cond.values.includes(value) !== cond.negate
  })
}

/** The options that apply to the current values, in declaration order. */
export function visibleOptions(options: ProvisionOption[], values: ProvisionValues = {}): ProvisionOption[] {
  return options.filter((o) => isOptionVisible(o, options, values))
}

/** Why a value is not acceptable for an option; structured so the UI can translate it. */
export type CheckIssue =
  | { code: 'nul' }
  | { code: 'bool' }
  | { code: 'choice'; choices: string }
  | { code: 'nan'; value: string }
  | { code: 'min'; limit: number }
  | { code: 'max'; limit: number }
  | { code: 'required' }

/** Returns the problem with `value`, or `undefined` if it is acceptable for `option`. */
export function checkIssue(option: ProvisionOption, value: string): CheckIssue | undefined {
  if (value.includes('\0')) return { code: 'nul' }
  switch (option.type) {
    case 'string':
      return undefined
    case 'bool':
      return value === 'true' || value === 'false' ? undefined : { code: 'bool' }
    case 'select':
      return option.choices?.includes(value) ? undefined : { code: 'choice', choices: option.choices?.join(', ') ?? '' }
    case 'number': {
      if (value.trim() === '') return undefined // empty = not set
      const n = Number(value)
      if (!Number.isFinite(n)) return { code: 'nan', value }
      if (option.min !== undefined && n < option.min) return { code: 'min', limit: option.min }
      if (option.max !== undefined && n > option.max) return { code: 'max', limit: option.max }
      return undefined
    }
  }
}

/** `checkIssue`, plus "required" for an empty value the command needs. */
export function optionIssue(option: ProvisionOption, value: string, command?: string): CheckIssue | undefined {
  return checkIssue(option, value) ?? (isRequired(option, command) && value.trim() === '' ? { code: 'required' } : undefined)
}

/** English text for a check issue (used in main-process messages and header warnings). */
export function formatIssue(issue: CheckIssue): string {
  switch (issue.code) {
    case 'nul':
      return 'must not contain NUL characters'
    case 'bool':
      return 'must be true or false'
    case 'choice':
      return `must be one of ${issue.choices}`
    case 'nan':
      return `"${issue.value}" is not a number`
    case 'min':
      return `must be ≥ ${issue.limit}`
    case 'max':
      return `must be ≤ ${issue.limit}`
    case 'required':
      return 'is required'
  }
}

/** Returns an error message, or `undefined` if `value` is acceptable for `option`. */
export function checkValue(option: ProvisionOption, value: string): string | undefined {
  const issue = checkIssue(option, value)
  return issue && formatIssue(issue)
}

/** Command-line words for one option value (see `arg:`). */
function argWords(option: ProvisionOption, value: string): string[] {
  const template = option.arg ?? []
  if (option.type === 'bool') {
    // `arg:!--no-x` is the reverse switch: added when the box is NOT ticked.
    if (template[0]?.startsWith('!')) return value === 'false' ? [template[0].slice(1), ...template.slice(1)].filter(Boolean) : []
    return value === 'true' ? template : []
  }
  if (value === '') return []
  return template.some((w) => w.includes('{}')) ? template.map((w) => w.split('{}').join(value)) : [...template, value]
}

export interface Invocation {
  /** The command used (`undefined` when the script declares none). */
  command?: string
  /** Arguments after the script path. */
  args: string[]
  /** Environment variables for options without `arg:`. */
  env: ProvisionValues
  errors: string[]
}

/**
 * Turn form values into the script's arguments and environment for `command`.
 * Options the command does not use, or hidden by `if:`, are left out unchecked;
 * keys that are not declared options are dropped.
 */
export function buildInvocation(info: ProvisionScriptInfo, command: string | undefined, values: ProvisionValues = {}): Invocation {
  const errors: string[] = []
  const chosen = commandOf(info, command)
  if (command && info.commands && chosen?.name !== command) errors.push(`Unknown command "${command}"`)
  const args = chosen ? [...chosen.args] : []
  const env: ProvisionValues = {}
  const own = info.options.filter((o) => appliesTo(o, chosen?.name))
  for (const option of visibleOptions(own, values)) {
    const raw = Object.prototype.hasOwnProperty.call(values, option.name) ? values[option.name] : option.default
    const value = typeof raw === 'string' ? raw : String(raw ?? '')
    const issue = optionIssue(option, value, chosen?.name)
    if (issue) errors.push(`${option.label} (${option.name}) ${formatIssue(issue)}`)
    else if (option.arg) args.push(...argWords(option, value))
    else env[option.name] = value
  }
  return { command: chosen?.name, args, env, errors }
}

/** Environment-only view of `buildInvocation` for scripts without commands or `arg:`. */
export function resolveValues(options: ProvisionOption[], values: ProvisionValues = {}): { env: ProvisionValues; errors: string[] } {
  const { env, errors } = buildInvocation({ ok: true, options, warnings: [] }, undefined, values)
  return { env, errors }
}
