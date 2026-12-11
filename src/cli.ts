#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import packageJson from "../package.json" with { type: "json" }
import { parseArgs, type ParameterValue } from "./args.ts"
import { cliDefinition } from "./definitions.ts"
import { errorMessage } from "./errors.ts"
import { followThreadEvents } from "./events.ts"
import { isDecision, resolveInteraction } from "./interactions.ts"
import { exitServerError, followChanges } from "./follow.ts"
import { renderHelp } from "./help.ts"
import { formatRecord, type OutputRecord } from "./output.ts"
import { resolveServerUrl, toWebSocketUrl } from "./server-url.ts"
import { parseTargets } from "./targets.ts"

export const exitUsageError = 252
export const exitOtherError = 255

export type CliEnvironment = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  homeDir: string
  readFile: (path: string) => string
  stdout: (text: string) => void
  stderr: (text: string) => void
  createSocket: (url: string) => WebSocket
  fetch: typeof fetch
  signal: AbortSignal
}

function readConfig(environment: CliEnvironment): string | undefined {
  try {
    return environment.readFile(join(environment.homeDir, ".bb", "config.json"))
  } catch {
    return undefined
  }
}

function asStructures(value: ParameterValue | undefined): Record<string, unknown>[] | undefined {
  return Array.isArray(value) ? value : undefined
}

export async function runCli(environment: CliEnvironment): Promise<number> {
  const parsed = parseArgs(cliDefinition, environment.argv, environment.readFile)
  switch (parsed.kind) {
    case "version":
      environment.stdout(`${packageJson.version}\n`)
      return 0
    case "help":
      environment.stdout(renderHelp(cliDefinition, parsed.path))
      return 0
    case "error":
      environment.stderr(`${cliDefinition.name}: ${parsed.message}\n`)
      environment.stderr(`Run "${cliDefinition.name} help" for usage.\n`)
      return exitUsageError
    case "run":
      break
  }

  const serverUrlParameter = parsed.parameters["server-url"]
  const serverUrl = resolveServerUrl({
    parameter: typeof serverUrlParameter === "string" ? serverUrlParameter : undefined,
    environment: environment.env["BB_SERVER_URL"],
    readConfig: () => readConfig(environment),
  })
  const websocketUrl = toWebSocketUrl(serverUrl)
  if (!websocketUrl.ok) {
    environment.stderr(`${cliDefinition.name}: ${websocketUrl.error}\n`)
    return exitUsageError
  }

  const { output, debug } = parsed.global
  if (parsed.command === "interactions") {
    const threadId = parsed.parameters["thread-id"]
    const interactionId = parsed.parameters["interaction-id"]
    const decision = parsed.parameters["decision"]
    if (typeof threadId !== "string" || !/^thr_[A-Za-z0-9]+$/u.test(threadId)) {
      environment.stderr(`${cliDefinition.name}: --thread-id must look like thr_...\n`)
      return exitUsageError
    }
    if (typeof interactionId !== "string" || !/^pint_[A-Za-z0-9]+$/u.test(interactionId)) {
      environment.stderr(`${cliDefinition.name}: --interaction-id must look like pint_...\n`)
      return exitUsageError
    }
    if (!isDecision(decision)) {
      environment.stderr(
        `${cliDefinition.name}: --decision must be allow_once, allow_for_session or deny\n`,
      )
      return exitUsageError
    }
    const result = await resolveInteraction({
      serverUrl,
      threadId,
      interactionId,
      decision,
      fetch: environment.fetch,
      signal: environment.signal,
    })
    if (!result.ok) {
      if (result.aborted) {
        return 0
      }
      environment.stderr(`${cliDefinition.name}: ${result.message}\n`)
      return result.usage ? exitUsageError : exitServerError
    }
    environment.stdout(`${formatRecord(result.record, output)}\n`)
    return 0
  }

  const common = {
    serverUrl,
    websocketUrl: websocketUrl.value,
    reconnect: parsed.parameters["reconnect"] !== false,
    createSocket: environment.createSocket,
    write: (record: OutputRecord) => environment.stdout(`${formatRecord(record, output)}\n`),
    log: (message: string) => {
      if (debug) {
        environment.stderr(`${cliDefinition.name}: ${message}\n`)
      }
    },
    signal: environment.signal,
  }

  if (parsed.command === "threads") {
    const threadId = parsed.parameters["thread-id"]
    const afterSeq = parsed.parameters["after-seq"] ?? "0"
    if (typeof threadId !== "string" || !/^thr_[A-Za-z0-9]+$/u.test(threadId)) {
      environment.stderr(`${cliDefinition.name}: --thread-id must look like thr_...\n`)
      return exitUsageError
    }
    if (typeof afterSeq !== "string" || !/^\d+$/u.test(afterSeq)) {
      environment.stderr(`${cliDefinition.name}: --after-seq must be a non-negative integer\n`)
      return exitUsageError
    }
    return followThreadEvents({
      ...common,
      threadId,
      afterSeq: Number(afterSeq),
      fetch: environment.fetch,
    })
  }

  const targets = parseTargets(asStructures(parsed.parameters["targets"]))
  if (!targets.ok) {
    environment.stderr(`${cliDefinition.name}: ${targets.error}\n`)
    return exitUsageError
  }
  return followChanges({ ...common, targets: targets.value })
}

function isMain(): boolean {
  const entry = process.argv[1]
  if (entry === undefined) {
    return false
  }
  try {
    return realpathSync(entry) === realpathSync(import.meta.filename)
  } catch {
    return false
  }
}

if (isMain()) {
  const controller = new AbortController()
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => controller.abort())
  }
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") {
      process.exit(0)
    }
    process.exit(exitOtherError)
  })
  runCli({
    argv: process.argv.slice(2),
    env: process.env,
    homeDir: homedir(),
    readFile: (path) => readFileSync(path, "utf8"),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    createSocket: (url) => new WebSocket(url),
    fetch: globalThis.fetch,
    signal: controller.signal,
  }).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(
        `${cliDefinition.name}: ${error instanceof Error ? (error.stack ?? error.message) : errorMessage(error)}\n`,
      )
      process.exit(exitOtherError)
    },
  )
}
