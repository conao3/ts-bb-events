import {
  type CliDefinition,
  type ParameterDefinition,
  findCommand,
  findSubcommand,
} from "./definitions.ts"
import { errorMessage } from "./errors.ts"
import { parseStructure } from "./shorthand.ts"

export type OutputFormat = "json" | "text" | "table"

export type GlobalOptions = {
  output: OutputFormat
  debug: boolean
}

export type ParameterValue = string | boolean | Record<string, unknown>[]

export type ParsedArgs =
  | { kind: "version" }
  | { kind: "help"; path: string[] }
  | {
      kind: "run"
      command: string
      subcommand: string
      parameters: Record<string, ParameterValue>
      global: GlobalOptions
    }
  | { kind: "error"; message: string }

export type ReadFile = (path: string) => string

const outputFormats: readonly OutputFormat[] = ["json", "text", "table"]

function isOutputFormat(value: string | undefined): value is OutputFormat {
  return value === "json" || value === "text" || value === "table"
}

function readValue(
  raw: string,
  readFile: ReadFile,
): { ok: true; value: string } | { ok: false; error: string } {
  if (!raw.startsWith("file://")) {
    return { ok: true, value: raw }
  }
  const path = raw.slice("file://".length)
  try {
    return { ok: true, value: readFile(path) }
  } catch (error) {
    return { ok: false, error: `cannot read ${path}: ${errorMessage(error)}` }
  }
}

function isOption(token: string): boolean {
  return token.startsWith("--")
}

export function parseArgs(
  definition: CliDefinition,
  argv: readonly string[],
  readFile: ReadFile,
): ParsedArgs {
  const global: GlobalOptions = { output: "json", debug: false }
  const words: string[] = []
  const optionTokens: string[] = []
  let help = false
  let misplaced: string | undefined

  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token === "--version") {
      return { kind: "version" }
    }
    if (token === "--help") {
      help = true
      continue
    }
    if (token === "--debug") {
      global.debug = true
      continue
    }
    if (token === "--output") {
      const value = argv[index + 1]
      if (!isOutputFormat(value)) {
        return { kind: "error", message: `--output must be one of ${outputFormats.join(", ")}` }
      }
      global.output = value
      index++
      continue
    }
    if (isOption(token)) {
      if (words.length < 2) {
        misplaced ??= token
      }
      optionTokens.push(token)
      while (argv[index + 1] !== undefined && !isOption(argv[index + 1]!)) {
        optionTokens.push(argv[++index]!)
      }
      continue
    }
    words.push(token)
  }

  if (misplaced !== undefined && !help) {
    return {
      kind: "error",
      message: `unexpected ${misplaced} before the subcommand; use <command> <subcommand> --name value`,
    }
  }

  const [commandName, subcommandName, ...rest] = words
  if (commandName === undefined || commandName === "help") {
    return { kind: "help", path: [] }
  }
  const command = findCommand(definition, commandName)
  if (command === undefined) {
    return { kind: "error", message: `unknown command "${commandName}"` }
  }
  if (subcommandName === undefined || subcommandName === "help") {
    return { kind: "help", path: [command.name] }
  }
  const subcommand = findSubcommand(command, subcommandName)
  if (subcommand === undefined) {
    return {
      kind: "error",
      message: `unknown subcommand "${subcommandName}" for "${command.name}"`,
    }
  }
  if (help || rest[0] === "help") {
    return { kind: "help", path: [command.name, subcommand.name] }
  }
  if (rest.length > 0) {
    return {
      kind: "error",
      message: `unexpected positional argument "${rest[0]}"; use --name value`,
    }
  }

  const parsed = parseParameters(subcommand.parameters, optionTokens, readFile)
  if (!parsed.ok) {
    return { kind: "error", message: parsed.error }
  }
  return {
    kind: "run",
    command: command.name,
    subcommand: subcommand.name,
    parameters: parsed.value,
    global,
  }
}

function parseParameters(
  definitions: readonly ParameterDefinition[],
  tokens: readonly string[],
  readFile: ReadFile,
): { ok: true; value: Record<string, ParameterValue> } | { ok: false; error: string } {
  const value: Record<string, ParameterValue> = {}
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    const values: string[] = []
    while (tokens[index + 1] !== undefined && !isOption(tokens[index + 1]!)) {
      values.push(tokens[++index]!)
    }
    const name = token.slice(2)
    const negated = name.startsWith("no-") ? name.slice(3) : undefined
    const parameter = definitions.find((definition) => definition.name === (negated ?? name))
    if (parameter === undefined || (negated !== undefined && parameter.kind !== "boolean")) {
      return { ok: false, error: `unknown parameter ${token}` }
    }
    if (parameter.name in value) {
      return { ok: false, error: `--${parameter.name} is given more than once` }
    }
    switch (parameter.kind) {
      case "boolean": {
        if (values.length > 0) {
          return { ok: false, error: `${token} takes no value` }
        }
        value[parameter.name] = negated === undefined
        break
      }
      case "string": {
        if (values.length !== 1) {
          return { ok: false, error: `--${parameter.name} takes exactly one value` }
        }
        const read = readValue(values[0]!, readFile)
        if (!read.ok) {
          return read
        }
        value[parameter.name] = read.value
        break
      }
      case "structure-list": {
        if (values.length === 0) {
          return { ok: false, error: `--${parameter.name} needs at least one value` }
        }
        const structures: Record<string, unknown>[] = []
        for (const raw of values) {
          const read = readValue(raw, readFile)
          if (!read.ok) {
            return read
          }
          const structure = parseStructure(read.value)
          if (!structure.ok) {
            return { ok: false, error: `--${parameter.name}: ${structure.error}` }
          }
          structures.push(structure.value)
        }
        value[parameter.name] = structures
        break
      }
    }
  }
  for (const parameter of definitions) {
    if (parameter.required && !(parameter.name in value)) {
      return { ok: false, error: `--${parameter.name} is required` }
    }
  }
  return { ok: true, value }
}
