export type ParameterKind = "string" | "boolean" | "structure-list"

export type ParameterDefinition = {
  name: string
  kind: ParameterKind
  description: string
  required: boolean
}

export type SubcommandDefinition = {
  name: string
  description: string
  parameters: readonly ParameterDefinition[]
}

export type CommandDefinition = {
  name: string
  description: string
  subcommands: readonly SubcommandDefinition[]
}

export type CliDefinition = {
  name: string
  description: string
  commands: readonly CommandDefinition[]
}

export const globalOptionsHelp: readonly string[] = [
  "--output json|text|table  Output format of each line (default: json)",
  "--debug                   Log connection details to stderr",
  "--version                 Print the version and exit",
  "--help                    Print help for the command and exit",
]

export const cliDefinition: CliDefinition = {
  name: "bb-events",
  description:
    "Stream bb server change notifications as NDJSON, so that any frontend can follow bb without polling.",
  commands: [
    {
      name: "changes",
      description: "Change notifications that the bb server pushes on its realtime socket.",
      subcommands: [
        {
          name: "follow-changes",
          description:
            "Subscribe to the targets and print one line per notification until interrupted. A connected line with Reconnected true means the client should fetch its state again.",
          parameters: [
            {
              name: "targets",
              kind: "structure-list",
              description:
                "Subscription targets in shorthand, separated by spaces (default: Kind=thread-list). Kinds: thread-list, thread-detail (ThreadId), project-list, project-detail (ProjectId), environment-list, environment-detail (EnvironmentId), host-list, host-detail (HostId), system.",
              required: false,
            },
            {
              name: "server-url",
              kind: "string",
              description:
                "bb server URL (default: BB_SERVER_URL, then serverUrl in ~/.bb/config.json, then http://127.0.0.1:38886).",
              required: false,
            },
            {
              name: "reconnect",
              kind: "boolean",
              description:
                "Reconnect after the connection drops (default: --reconnect). With --no-reconnect the command exits with 254 when the connection closes.",
              required: false,
            },
            {
              name: "max-events",
              kind: "string",
              description:
                "Exit successfully after this many server notifications (not connection status lines).",
              required: false,
            },
          ],
        },
      ],
    },
    {
      name: "interactions",
      description: "Pending approvals of a thread.",
      subcommands: [
        {
          name: "resolve-interaction",
          description:
            "Answer a pending approval with allow_once, allow_for_session or deny, granting the same permissions as the bb GUI. The bb CLI has no allow_for_session for command and file-change approvals.",
          parameters: [
            {
              name: "thread-id",
              kind: "string",
              description: "Thread of the interaction (thr_...).",
              required: true,
            },
            {
              name: "interaction-id",
              kind: "string",
              description: "Pending interaction (pint_...).",
              required: true,
            },
            {
              name: "decision",
              kind: "string",
              description: "allow_once, allow_for_session or deny.",
              required: true,
            },
            {
              name: "server-url",
              kind: "string",
              description:
                "bb server URL (default: BB_SERVER_URL, then serverUrl in ~/.bb/config.json, then http://127.0.0.1:38886).",
              required: false,
            },
          ],
        },
      ],
    },
    {
      name: "threads",
      description: "The events of one thread, pushed as they are appended.",
      subcommands: [
        {
          name: "follow-events",
          description:
            "Print every event of a thread after --after-seq, then each new event as it is appended, until interrupted. Event lines carry the server's event unchanged under Event. Other changes of the thread (status, interactions, title) are printed as changed lines.",
          parameters: [
            {
              name: "thread-id",
              kind: "string",
              description: "Thread to follow (thr_...).",
              required: true,
            },
            {
              name: "after-seq",
              kind: "string",
              description:
                "Print events after this sequence number (default: 0, the whole thread).",
              required: false,
            },
            {
              name: "server-url",
              kind: "string",
              description:
                "bb server URL (default: BB_SERVER_URL, then serverUrl in ~/.bb/config.json, then http://127.0.0.1:38886).",
              required: false,
            },
            {
              name: "reconnect",
              kind: "boolean",
              description:
                "Reconnect after the connection drops (default: --reconnect). Events appended while disconnected are printed after reconnecting. With --no-reconnect the command exits with 254 when the connection closes.",
              required: false,
            },
            {
              name: "max-events",
              kind: "string",
              description:
                "Exit successfully after printing this many thread events (not change or connection status lines).",
              required: false,
            },
          ],
        },
      ],
    },
  ],
}

export function findCommand(
  definition: CliDefinition,
  name: string,
): CommandDefinition | undefined {
  return definition.commands.find((command) => command.name === name)
}

export function findSubcommand(
  command: CommandDefinition,
  name: string,
): SubcommandDefinition | undefined {
  return command.subcommands.find((subcommand) => subcommand.name === name)
}
