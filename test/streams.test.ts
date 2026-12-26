import { http, HttpResponse, ws } from "msw"
import { describe, expect, test, vi } from "vite-plus/test"
import { runCli } from "../src/cli.ts"
import { fetchTimeoutMs, initialRetryDelayMs } from "../src/events.ts"
import { pingIntervalMs, pongTimeoutMs } from "../src/follow.ts"
import { maxQueuedRecords } from "../src/output.ts"
import {
  events,
  eventsUrl,
  followArgs,
  harness,
  recordSchema,
  serverUrl,
  socketServerUrl,
  socketUrl,
  waitUntil,
} from "./cli-harness.ts"
import { server } from "./msw.ts"

const threadArgs = ["threads", "follow-events", "--thread-id", "thr_1", "--server-url", serverUrl]

function createGate() {
  let resolve: (() => void) | undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve: () => resolve?.() }
}

describe("stream lifecycle", () => {
  test("counts only notifications and waits for the last stdout write before exiting", async () => {
    const bb = ws.link(socketUrl)
    server.use(
      bb.addEventListener("connection", ({ client }) => {
        client.addEventListener("message", () => {
          client.send('{"type":"pong"}')
          client.send("invalid")
          client.send('{"type":"changed","id":"thr_1"}')
          client.send('{"type":"future","extra":2}')
          client.send('{"type":"changed","id":"thr_3"}')
        })
      }),
    )
    const cli = harness([...followArgs, "--max-events", "2"])
    const blocked = createGate()
    const release = createGate()
    const stdout = cli.environment.stdout
    cli.environment.stdout = async (text) => {
      if (text.includes('"future"')) {
        blocked.resolve()
        await release.promise
      }
      await stdout(text)
    }

    let exited = false
    const exit = runCli(cli.environment).then((code) => {
      exited = true
      return code
    })
    await blocked.promise
    expect(exited).toBe(false)
    release.resolve()
    expect(await exit).toBe(0)
    expect(cli.lines().map((line) => line["Type"])).toEqual(["connected", "changed", "future"])
  })

  test("keeps a responsive socket open but disconnects when the next ping goes unanswered", async () => {
    vi.useFakeTimers()
    const cli = harness([...followArgs, "--no-reconnect"])
    try {
      const bb = ws.link(socketUrl)
      const subscribed = createGate()
      let pingCount = 0
      server.use(
        bb.addEventListener("connection", ({ client }) => {
          client.addEventListener("message", ({ data }) => {
            if (data === '{"type":"ping"}') {
              pingCount++
              if (pingCount === 1) {
                client.send('{"type":"pong"}')
              }
            } else {
              subscribed.resolve()
            }
          })
        }),
      )
      const exit = runCli(cli.environment)
      await subscribed.promise
      await vi.advanceTimersByTimeAsync(pingIntervalMs + pongTimeoutMs)
      expect(pingCount).toBe(1)
      expect(cli.lines().map((line) => line["Type"])).toEqual(["connected"])
      await vi.advanceTimersByTimeAsync(pingIntervalMs)
      expect(pingCount).toBe(2)
      expect(await exit).toBe(254)
      expect(cli.lines().at(-1)).toEqual({
        Type: "disconnected",
        Code: 1006,
        Reason: "WebSocket pong timed out",
        ReconnectDelayMs: null,
      })
    } finally {
      cli.controller.abort()
      vi.useRealTimers()
    }
  })

  test("fails rather than dropping notifications silently when stdout stops reading", async () => {
    const bb = ws.link(socketUrl)
    server.use(
      bb.addEventListener("connection", ({ client }) => {
        client.addEventListener("message", () => {
          for (let i = 0; i < maxQueuedRecords; i++) {
            client.send('{"type":"changed"}')
          }
        })
      }),
    )
    const cli = harness(followArgs)
    const release = createGate()
    cli.environment.stdout = () => release.promise
    try {
      await expect(runCli(cli.environment)).rejects.toThrow("stdout is too slow")
    } finally {
      release.resolve()
    }
  })

  test("rejects zero and unsafe integer options before opening a socket", async () => {
    for (const args of [
      [...followArgs, "--max-events", "0"],
      [...threadArgs, "--max-events", "9007199254740992"],
      [...threadArgs, "--after-seq", "9007199254740992"],
    ]) {
      const cli = harness(args)
      expect(await runCli(cli.environment)).toBe(252)
      expect(cli.stderr()).toContain("safe integer")
    }
  })
})

describe("thread pagination and shutdown", () => {
  test("uses the actual cursor across large gaps and ignores duplicate and hidden events", async () => {
    const bb = ws.link(socketUrl)
    const requested: number[] = []
    server.use(
      http.get(eventsUrl, ({ request }) => {
        const after = Number(new URL(request.url).searchParams.get("afterSeq"))
        requested.push(after)
        if (after === 0) {
          return HttpResponse.json(
            [...events(10_000, 10_098), ...events(10_020, 10_020)].toReversed(),
          )
        }
        return HttpResponse.json([
          ...events(10_098, 10_098),
          { seq: 10_099, type: "provider.env-resolved", data: { token: "secret" } },
          ...events(10_100, 10_101),
        ])
      }),
      bb.addEventListener("connection", () => {}),
    )

    const cli = harness([...threadArgs, "--max-events", "100"])
    expect(await runCli(cli.environment)).toBe(0)
    expect(requested).toEqual([0, 10_098])
    expect(
      cli
        .lines()
        .slice(1)
        .map((line) => recordSchema.parse(line["Event"])["seq"]),
    ).toEqual([...events(10_000, 10_098).map((event) => event["seq"]), 10_100])
  })

  test("aborts speculative requests after reaching the event limit", async () => {
    const bb = ws.link(socketUrl)
    const requests = new Map<number, AbortSignal | null | undefined>()
    server.use(
      http.get(eventsUrl, ({ request }) => {
        const after = Number(new URL(request.url).searchParams.get("afterSeq"))
        return HttpResponse.json(events(after + 1, after + 100))
      }),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([...threadArgs, "--max-events", "101"])
    cli.environment.fetch = (input, init) => {
      const after = Number(
        new URL(input instanceof Request ? input.url : input).searchParams.get("afterSeq"),
      )
      requests.set(after, init?.signal)
      return after > 100 ? new Promise<Response>(() => {}) : globalThis.fetch(input, init)
    }
    expect(await runCli(cli.environment)).toBe(0)
    expect(requests.get(200)?.aborted).toBe(true)
    expect(cli.lines()).toHaveLength(102)
  })

  test("cancels an active fetch on --no-reconnect disconnect", async () => {
    const bb = ws.link(socketUrl)
    const requestStarted = createGate()
    const cli = harness([...threadArgs, "--no-reconnect"])
    let fetchSignal: AbortSignal | null | undefined
    cli.environment.fetch = (_input, init) => {
      fetchSignal = init?.signal
      requestStarted.resolve()
      return new Promise<Response>(() => {})
    }
    server.use(
      bb.addEventListener("connection", ({ client }) => {
        client.addEventListener("message", () => {
          void requestStarted.promise.then(() => client.close(1000, "bye"))
        })
      }),
    )
    expect(await runCli(cli.environment)).toBe(254)
    expect(fetchSignal?.aborted).toBe(true)
    expect(cli.lines().map((line) => line["Type"])).toEqual(["connected", "disconnected"])
  })

  test("does not start a socket or fetch when already aborted", async () => {
    const cli = harness(threadArgs)
    cli.controller.abort()
    cli.environment.createSocket = vi.fn()
    cli.environment.fetch = vi.fn()
    expect(await runCli(cli.environment)).toBe(0)
    expect(cli.environment.createSocket).not.toHaveBeenCalled()
    expect(cli.environment.fetch).not.toHaveBeenCalled()
  })
})

describe("bb-events threads follow-events recovery", () => {
  test("fetches events over HTTP when the server URL has a ws scheme", async () => {
    const bb = ws.link(socketUrl)
    server.use(
      http.get(eventsUrl, () => HttpResponse.json(events(1, 1))),
      bb.addEventListener("connection", () => {}),
    )
    const cli = harness([
      "threads",
      "follow-events",
      "--thread-id",
      "thr_1",
      "--server-url",
      socketServerUrl,
      "--max-events",
      "1",
    ])
    expect(await runCli(cli.environment)).toBe(0)
    expect(cli.lines()).toMatchObject([
      { Type: "connected", ServerUrl: socketServerUrl },
      { Type: "event", Event: { seq: 1 } },
    ])
  })

  test("times out an unanswered fetch and retries it", async () => {
    vi.useFakeTimers()
    const cli = harness([...threadArgs, "--max-events", "1"])
    try {
      const bb = ws.link(socketUrl)
      server.use(bb.addEventListener("connection", () => {}))
      const started = createGate()
      let calls = 0
      cli.environment.fetch = (_input, init) => {
        calls++
        if (calls > 1) {
          return Promise.resolve(Response.json(events(1, 1)))
        }
        started.resolve()
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))
        })
      }
      const exit = runCli(cli.environment)
      await started.promise
      await vi.advanceTimersByTimeAsync(fetchTimeoutMs - 1)
      expect(calls).toBe(1)
      await vi.advanceTimersByTimeAsync(1 + initialRetryDelayMs)
      expect(calls).toBe(2)
      expect(await exit).toBe(0)
      expect(cli.lines().map((line) => line["Type"])).toEqual(["connected", "event"])
    } finally {
      cli.controller.abort()
      vi.useRealTimers()
    }
  })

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
    const cli = harness([...threadArgs, "--debug"])
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const exit = runCli(cli.environment)
      for (const [index, delayMs] of [initialRetryDelayMs, initialRetryDelayMs * 2].entries()) {
        await waitUntil(() => cli.stderr().includes(`retrying in ${delayMs} ms`))
        await vi.advanceTimersByTimeAsync(delayMs - 1)
        expect(calls).toBe(index + 1)
        await vi.advanceTimersByTimeAsync(1)
      }
      await waitUntil(() => cli.lines().length >= 3)
      cli.controller.abort()
      expect(await exit).toBe(0)
    } finally {
      cli.controller.abort()
      vi.useRealTimers()
    }
    expect(calls).toBe(3)
    expect(cli.lines().map((line) => line["Type"])).toEqual(["connected", "event", "event"])
  })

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
