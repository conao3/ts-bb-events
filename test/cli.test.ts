import { http, HttpResponse, ws } from "msw"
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
    fetch: globalThis.fetch,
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

const eventsUrl = `${serverUrl}/api/v1/threads/thr_1/events`

function events(from: number, to: number): Record<string, unknown>[] {
  const list: Record<string, unknown>[] = []
  for (let seq = from; seq <= to; seq++) {
    list.push({
      id: `evt_${seq}`,
      seq,
      type: "item/completed",
      threadId: "thr_1",
      data: { item: { type: "agentMessage", text: `m${seq}` } },
    })
  }
  return list
}

describe("bb-events threads follow-events", () => {
  test("prints the existing events, then new ones, and drops events-appended-only changes", async () => {
    const bb = ws.link(socketUrl)
    const subscriptions: unknown[] = []
    let total = 2
    server.use(
      http.get(eventsUrl, ({ request }) => {
        const after = Number(new URL(request.url).searchParams.get("afterSeq"))
        return HttpResponse.json(events(after + 1, total))
      }),
      bb.addEventListener("connection", ({ client }) => {
        client.addEventListener("message", (event) => {
          subscriptions.push(typeof event.data === "string" ? JSON.parse(event.data) : null)
          setTimeout(() => {
            total = 3
            client.send(
              JSON.stringify({
                type: "changed",
                entity: "thread",
                id: "thr_1",
                changes: ["events-appended"],
              }),
            )
            client.send(
              JSON.stringify({
                type: "changed",
                entity: "thread",
                id: "thr_1",
                metadata: { hasPendingInteraction: true },
                changes: ["interactions-changed"],
              }),
            )
          }, 50)
        })
      }),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      serverUrl,
    ])
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(5)
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(subscriptions).toEqual([
      { type: "subscribe", targets: [{ kind: "thread-detail", threadId: "thr_1" }] },
    ])
    expect(lines.map((line) => line["Type"])).toEqual([
      "connected",
      "event",
      "event",
      "changed",
      "event",
    ])
    expect(
      lines
        .filter((line) => line["Type"] === "event")
        .map((line) => recordSchema.parse(line["Event"])["seq"]),
    ).toEqual([1, 2, 3])
    expect(lines[3]).toMatchObject({
      Changes: ["interactions-changed"],
      Metadata: { HasPendingInteraction: true },
    })
    expect(recordSchema.parse(lines[1]?.["Event"])).toMatchObject({
      data: { item: { type: "agentMessage" } },
    })
  })

  test("pages through more than one page of events after --after-seq", async () => {
    const bb = ws.link(socketUrl)
    const requested: number[] = []
    server.use(
      http.get(eventsUrl, ({ request }) => {
        const after = Number(new URL(request.url).searchParams.get("afterSeq"))
        requested.push(after)
        return HttpResponse.json(events(after + 1, Math.min(after + 100, 160)))
      }),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--after-seq",
      "10",
      "--server-url",
      serverUrl,
    ])
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(151)
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(requested.slice(0, 2)).toEqual([10, 110])
    expect(recordSchema.parse(lines[1]?.["Event"])["seq"]).toBe(11)
    expect(recordSchema.parse(lines[150]?.["Event"])["seq"]).toBe(160)
  })

  test("writes pages in order when they are fetched at once and the sequence has gaps", async () => {
    const bb = ws.link(socketUrl)
    const present = events(1, 1000).filter((event) => Number(event["seq"]) % 7 !== 0)
    server.use(
      http.get(eventsUrl, async ({ request }) => {
        const after = Number(new URL(request.url).searchParams.get("afterSeq"))
        await new Promise((resolve) => setTimeout(resolve, after === 0 ? 1 : 1000 / (after + 1)))
        return HttpResponse.json(
          present.filter((event) => Number(event["seq"]) > after).slice(0, 100),
        )
      }),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      serverUrl,
    ])
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(present.length + 1)
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(
      lines
        .filter((line) => line["Type"] === "event")
        .map((line) => recordSchema.parse(line["Event"])["seq"]),
    ).toEqual(present.map((event) => event["seq"]))
  })

  test("exits with 254 and an error line when the thread does not exist", async () => {
    const bb = ws.link(socketUrl)
    server.use(
      http.get(eventsUrl, () => HttpResponse.json({ code: "thread_not_found" }, { status: 404 })),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      serverUrl,
    ])
    expect(await runCli(cli.environment)).toBe(254)
    expect(cli.lines().at(-1)).toMatchObject({ Type: "error", Status: 404 })
  })

  test("exits with 254 when the 404 body cannot be read", async () => {
    const bb = ws.link(socketUrl)
    server.use(bb.addEventListener("connection", () => {}))
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      serverUrl,
    ])
    cli.environment.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("connection reset"))
          },
        }),
        { status: 404 },
      )
    expect(await runCli(cli.environment)).toBe(254)
    expect(cli.lines().at(-1)).toMatchObject({ Type: "error", Status: 404, Message: "HTTP 404" })
  })

  test("rejects a missing or malformed thread id and after-seq", async () => {
    for (const argv of [
      ["threads", "follow-events"],
      ["threads", "follow-events", "--thread-id", "nope"],
      ["threads", "follow-events", "--thread-id", "thr_1", "--after-seq", "-1"],
    ]) {
      const cli = harness(argv)
      expect(await runCli(cli.environment)).toBe(252)
    }
  })
})

describe("bb-events threads follow-events recovery", () => {
  test("retries a failed or broken fetch without waiting for another notification", async () => {
    const bb = ws.link(socketUrl)
    let calls = 0
    server.use(
      http.get(eventsUrl, () => {
        calls++
        if (calls === 1) {
          return new HttpResponse("upstream down", { status: 502 })
        }
        if (calls === 2) {
          return new HttpResponse("{not json", {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        return HttpResponse.json(events(1, 2))
      }),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      serverUrl,
    ])
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(3)
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(calls).toBe(3)
    expect(lines.map((line) => line["Type"])).toEqual(["connected", "event", "event"])
  }, 10_000)

  test("does not print provider.env-resolved, whose data holds environment values", async () => {
    const bb = ws.link(socketUrl)
    server.use(
      http.get(eventsUrl, () =>
        HttpResponse.json([
          {
            id: "evt_1",
            seq: 1,
            type: "provider.env-resolved",
            threadId: "thr_1",
            data: { env: { TOKEN: "secret" } },
          },
          { id: "evt_2", seq: 2, type: "turn/started", threadId: "thr_1", data: {} },
        ]),
      ),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      serverUrl,
    ])
    const exit = runCli(cli.environment)
    const lines = await cli.waitForLines(2)
    await new Promise((resolve) => setTimeout(resolve, 100))
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(JSON.stringify(cli.lines())).not.toContain("secret")
    expect(lines.map((line) => recordSchema.parse(line["Event"] ?? {})["type"])).toEqual([
      undefined,
      "turn/started",
    ])
  })
})

describe("bb-events interactions resolve-interaction", () => {
  const interactionUrl = `${serverUrl}/api/v1/threads/thr_1/interactions/pint_1`
  const commandApproval = {
    id: "pint_1",
    status: "pending",
    payload: {
      kind: "approval",
      subject: {
        kind: "command",
        itemId: "i1",
        command: "curl -sI https://example.test",
        sessionGrant: { network: { enabled: true }, fileSystem: null },
      },
      availableDecisions: ["allow_once", "allow_for_session", "deny"],
    },
  }

  test("allows a command for the session with its session grant, as the GUI does", async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(interactionUrl, () => HttpResponse.json(commandApproval)),
      http.post(`${interactionUrl}/resolve`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ ...commandApproval, status: "resolving" })
      }),
    )
    const cli = harness([
      "interactions",
      "resolve-interaction",
      "--thread-id",
      "thr_1",
      "--interaction-id",
      "pint_1",
      "--decision",
      "allow_for_session",
      "--server-url",
      serverUrl,
    ])
    expect(await runCli(cli.environment)).toBe(0)
    expect(bodies).toEqual([
      {
        decision: "allow_for_session",
        grantedPermissions: { network: { enabled: true }, fileSystem: null },
      },
    ])
    expect(cli.lines()).toEqual([
      { Id: "pint_1", ThreadId: "thr_1", Status: "resolving", Decision: "allow_for_session" },
    ])
  })

  test("sends a bare deny and grants nothing for allow_once on a command", async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(interactionUrl, () => HttpResponse.json(commandApproval)),
      http.post(`${interactionUrl}/resolve`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ ...commandApproval, status: "resolving" })
      }),
    )
    for (const decision of ["deny", "allow_once"]) {
      const cli = harness([
        "interactions",
        "resolve-interaction",
        "--thread-id",
        "thr_1",
        "--interaction-id",
        "pint_1",
        "--decision",
        decision,
        "--server-url",
        serverUrl,
      ])
      expect(await runCli(cli.environment)).toBe(0)
    }
    expect(bodies).toEqual([
      { decision: "deny" },
      { decision: "allow_once", grantedPermissions: null },
    ])
  })

  test("refuses a decision the approval does not offer, and questions", async () => {
    server.use(
      http.get(interactionUrl, () =>
        HttpResponse.json({
          ...commandApproval,
          payload: { ...commandApproval.payload, availableDecisions: ["allow_once", "deny"] },
        }),
      ),
    )
    const cli = harness([
      "interactions",
      "resolve-interaction",
      "--thread-id",
      "thr_1",
      "--interaction-id",
      "pint_1",
      "--decision",
      "allow_for_session",
      "--server-url",
      serverUrl,
    ])
    expect(await runCli(cli.environment)).toBe(252)
    server.use(
      http.get(interactionUrl, () =>
        HttpResponse.json({ id: "pint_1", status: "pending", payload: { kind: "user_question" } }),
      ),
    )
    const question = harness([
      "interactions",
      "resolve-interaction",
      "--thread-id",
      "thr_1",
      "--interaction-id",
      "pint_1",
      "--decision",
      "deny",
      "--server-url",
      serverUrl,
    ])
    expect(await runCli(question.environment)).toBe(252)
    const bad = harness([
      "interactions",
      "resolve-interaction",
      "--thread-id",
      "thr_1",
      "--interaction-id",
      "pint_1",
      "--decision",
      "maybe",
    ])
    expect(await runCli(bad.environment)).toBe(252)
  })

  test("resolve-interaction exits 0 when interrupted during the request", async () => {
    let requestReceived: (() => void) | undefined
    const received = new Promise<void>((resolve) => {
      requestReceived = resolve
    })
    server.use(
      http.get(interactionUrl, () => {
        requestReceived?.()
        return new Promise<Response>(() => {})
      }),
    )
    const cli = harness([
      "interactions",
      "resolve-interaction",
      "--thread-id",
      "thr_1",
      "--interaction-id",
      "pint_1",
      "--decision",
      "deny",
      "--server-url",
      serverUrl,
    ])
    const exit = runCli(cli.environment)
    await received
    cli.controller.abort()
    expect(await exit).toBe(0)
    expect(cli.lines()).toEqual([])
    expect(cli.stderr()).toBe("")
  })
})
