import {
  type CliDefinition,
  findCommand,
  findSubcommand,
  globalOptionsHelp,
} from "./definitions.ts"

function indent(lines: readonly string[]): string[] {
  return lines.map((line) => `  ${line}`)
}

export function renderHelp(definition: CliDefinition, path: readonly string[]): string {
  const [commandName, subcommandName] = path
  const command = commandName === undefined ? undefined : findCommand(definition, commandName)
  const subcommand =
    command === undefined || subcommandName === undefined
      ? undefined
      : findSubcommand(command, subcommandName)

  if (command !== undefined && subcommand !== undefined) {
    const lines = [
      `${definition.name} ${command.name} ${subcommand.name}`,
      "",
      subcommand.description,
      "",
      "Parameters:",
      ...indent(
        subcommand.parameters.map((parameter) => {
          const syntax =
            parameter.kind === "boolean"
              ? `--${parameter.name} | --no-${parameter.name}`
              : parameter.kind === "structure-list"
                ? `--${parameter.name} <Key=Value,...> ...`
                : `--${parameter.name} <value>`
          const required = parameter.required ? " (required)" : ""
          return `${syntax}${required}\n      ${parameter.description}`
        }),
      ),
      "",
      "Global options:",
      ...indent(globalOptionsHelp),
    ]
    return `${lines.join("\n")}\n`
  }

  if (command !== undefined) {
    const lines = [
      `${definition.name} ${command.name}`,
      "",
      command.description,
      "",
      "Subcommands:",
      ...indent(command.subcommands.map((entry) => `${entry.name}  ${entry.description}`)),
      "",
      `Run "${definition.name} ${command.name} <subcommand> help" for parameters.`,
    ]
    return `${lines.join("\n")}\n`
  }

  const lines = [
    `${definition.name} [global options] <command> <subcommand> [--parameter value ...]`,
    "",
    definition.description,
    "",
    "Commands:",
    ...indent(definition.commands.map((entry) => `${entry.name}  ${entry.description}`)),
    "",
    "Global options:",
    ...indent(globalOptionsHelp),
  ]
  return `${lines.join("\n")}\n`
}
