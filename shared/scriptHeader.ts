/**
 * Parse the header comment of a provision script into a title, a description
 * and a list of options the UI renders as a form.
 *
 * The header is the run of comment / blank lines at the top of the file (after
 * the shebang); parsing stops at the first line of code. Recognised tags:
 *
 *     #!/usr/bin/env bash
 *     # @title       Flash controller firmware
 *     # @description Flashes the motor controller over serial.
 *     # @description Repeat the tag for more lines.
 *     #
 *     # @option PORT    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyUSB0
 *     # @option BAUD    number:9600..921600               "Baud rate"    115200
 *     # @option VERIFY  bool                              "Verify after flashing"  true
 *     # @option HOST    string                            "Robot host"   192.168.1.10 -- Leave empty to skip upload
 *
 * Option syntax: `@option NAME TYPE "Label" [DEFAULT] [-- help text]`
 *   - NAME   environment variable the value is passed in (letters, digits, `_`).
 *   - TYPE   `string`, `bool`, `number`, `number:MIN..MAX` (either bound optional;
 *            an empty number means "not set"),
 *            or `select:A|B|C`. Quote the type to allow spaces in choices:
 *            `"select:Option A|Option B"`.
 *   - Label  shown next to the field; quote it if it contains spaces.
 *   - DEFAULT optional; quote it to include spaces. Defaults to empty, `false`,
 *            or the first choice.
 */
import type { ProvisionOption, ProvisionScriptInfo, ProvisionValues } from './ipc'

/** Only this much of the file is read when looking for the header. */
export const HEADER_MAX_BYTES = 64 * 1024

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Variables an option may not override, because they change how bash or the loader behave. */
const RESERVED = new Set(['PATH', 'HOME', 'SHELL', 'USER', 'IFS', 'ENV', 'BASH_ENV', 'PS4', 'SHELLOPTS', 'BASHOPTS', 'AMPHIX_PROVISION_DIR'])
const RESERVED_PREFIX = /^(LD_|DYLD_|BASH_FUNC_)/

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

function parseOption(body: string): ProvisionOption {
  // `--` (as its own word) starts the help text.
  const helpAt = body.search(/(^|\s)--(\s|$)/)
  const spec = helpAt < 0 ? body : body.slice(0, helpAt)
  const help = helpAt < 0 ? undefined : body.slice(helpAt).replace(/^\s*--\s*/, '').trim() || undefined

  const tokens = tokenize(spec)
  if (tokens.length < 2) throw new Error('expected `@option NAME TYPE "Label" [DEFAULT]`')
  if (tokens.length > 4) throw new Error('too many words; quote the label or default if it contains spaces')
  const [name, typeSpec, label = name, rawDefault] = tokens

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

/** Parse script text (only the header part is looked at). */
export function parseScriptHeader(text: string): ProvisionScriptInfo {
  const info: ProvisionScriptInfo = { ok: true, options: [], warnings: [] }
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

  const joined = description.join('\n').trim()
  if (joined) info.description = joined
  return info
}

/** Why a value is not acceptable for an option; structured so the UI can translate it. */
export type CheckIssue =
  | { code: 'nul' }
  | { code: 'bool' }
  | { code: 'choice'; choices: string }
  | { code: 'nan'; value: string }
  | { code: 'min'; limit: number }
  | { code: 'max'; limit: number }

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
  }
}

/** Returns an error message, or `undefined` if `value` is acceptable for `option`. */
export function checkValue(option: ProvisionOption, value: string): string | undefined {
  const issue = checkIssue(option, value)
  return issue && formatIssue(issue)
}

/**
 * Fill in defaults and validate `values` against the declared options.
 * Keys that are not declared options are dropped.
 */
export function resolveValues(options: ProvisionOption[], values: ProvisionValues = {}): { env: ProvisionValues; errors: string[] } {
  const env: ProvisionValues = {}
  const errors: string[] = []
  for (const option of options) {
    const raw = Object.prototype.hasOwnProperty.call(values, option.name) ? values[option.name] : option.default
    const value = typeof raw === 'string' ? raw : String(raw ?? '')
    const error = checkValue(option, value)
    if (error) errors.push(`${option.label} (${option.name}) ${error}`)
    else env[option.name] = value
  }
  return { env, errors }
}
