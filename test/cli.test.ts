import { ws } from "msw"
import * as z from "zod"
import { describe, expect, test } from "vite-plus/test"
import { runCli, type CliEnvironment } from "../src/cli.ts"
import { server } from "./msw.ts"

const serverUrl = "http://bb.example.test"
const socketUrl = "ws://bb.example.test/ws"
const recordSchema = z.record(z.string(), z.unknown())

type Harness = {
  environment: CliEnvironment
  lines: () => Record<string, unknown>[]
  stderr: () => string
  controller: AbortController
  waitForLines: (count: number) => Promise<Record<string, unknown>[]>
}

function harness(argv: string[]): Harness {
  let out = ""
  let err = ""
  const controller = new AbortController()
  const lines = () =>
    out
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => recordSchema.parse(JSON.parse(line)))
  const environment: CliEnvironment = {
    argv,
    env: {},
    homeDir: "/nonexistent",
    readFile: () => {
      throw new Error("no file")
    },
    stdout: (text) => {
      out += text
    },
    stderr: (text) => {
      err += text
    },
    createSocket: (url) => new WebSocket(url),
    signal: controller.signal,
  }
  const waitForLines = async (count: number) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (lines().length >= count) {
        return lines()
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`expected ${count} lines, got ${JSON.stringify(lines())}`)
  }
  return { environment, lines, stderr: () => err, controller, waitForLines }
}

const followArgs = ["changes", "follow-changes", "--server-url", serverUrl]

describe("bb-events changes follow-changes", () => {
  test("subscribes, prints connected and changed lines, and drops pong", async () => {
    const bb = ws.link(socketUrl)
    const received: unknown[] = []
    server.use(
      bb.addEventListener("connection", ({ client }) => {
        client.addEventListener("message", (event) => {
          received.push(typeof event.data === "string" ? JSON.parse(event.data) : null)
          client.send(JSON.stringify({ type: "pong" }))
          client.send(
            JSON.stringify({
              type: "changed",
              entity: "thread",
              id: "thr_1",
              metadata: {
                eventTypes: ["item/started"],
                timelineSequence: 7,
                hasPendingInteraction: true,
              },
              changes: ["events-appended", "interactions-changed"],
            }),
          )
          client.send("not json")
        })
      }),
    )
    const cli = harness([
      ...followArgs,
      "--targets",
      "Kind=thread-list",
      "Kind=thread-detail,ThreadId=thr_1",
    ])
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(2)
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(received).toEqual([
      {
        type: "subscribe",
        targets: [{ kind: "thread-list" }, { kind: "thread-detail", threadId: "thr_1" }],
      },
    ])
    expect(lines).toEqual([
      {
        Type: "connected",
        ServerUrl: serverUrl,
        Targets: [{ Kind: "thread-list" }, { Kind: "thread-detail", ThreadId: "thr_1" }],
        Reconnected: false,
      },
      {
        Type: "changed",
        Entity: "thread",
        Id: "thr_1",
        Metadata: {
          EventTypes: ["item/started"],
          TimelineSequence: 7,
          HasPendingInteraction: true,
        },
        Changes: ["events-appended", "interactions-changed"],
      },
    ])
  })

  test("reconnects after the server closes and marks the new connection as reconnected", async () => {
    const bb = ws.link(socketUrl)
    let connections = 0
    server.use(
      bb.addEventListener("connection", ({ client }) => {
        connections++
        if (connections === 1) {
          client.addEventListener("message", () => client.close(1011, "restart"))
        }
      }),
    )
    const cli = harness(followArgs)
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(3)
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(lines.map((line) => line["Type"])).toEqual(["connected", "disconnected", "connected"])
    expect(lines[1]).toMatchObject({ Code: 1011, Reason: "restart", ReconnectDelayMs: 1000 })
    expect(lines[2]).toMatchObject({ Reconnected: true })
  }, 10_000)

  test("exits with 254 when the connection closes and --no-reconnect is given", async () => {
    const bb = ws.link(socketUrl)
    server.use(
      bb.addEventListener("connection", ({ client }) => {
        client.addEventListener("message", () => client.close(1000, "bye"))
      }),
    )
    const cli = harness([...followArgs, "--no-reconnect"])
    expect(await runCli(cli.environment)).toBe(254)
    expect(cli.lines()).toEqual([
      expect.objectContaining({ Type: "connected" }),
      { Type: "disconnected", Code: 1000, Reason: "bye", ReconnectDelayMs: null },
    ])
  })

  test("exits with 252 and a message for bad parameters", async () => {
    const cli = harness([...followArgs, "--targets", "Kind=thread-detail"])
    expect(await runCli(cli.environment)).toBe(252)
    expect(cli.stderr()).toContain("ThreadId")
    expect(cli.lines()).toEqual([])
  })

  test("prints help and the version", async () => {
    const help = harness(["changes", "follow-changes", "help"])
    expect(await runCli(help.environment)).toBe(0)
    const version = harness(["--version"])
    expect(await runCli(version.environment)).toBe(0)
  })
})
