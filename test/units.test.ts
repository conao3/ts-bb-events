import { describe, expect, test } from "vite-plus/test"
import { formatRecord, pascalCaseKeys } from "../src/output.ts"
import { parseServerMessage } from "../src/protocol.ts"
import { defaultServerUrl, resolveServerUrl, toWebSocketUrl } from "../src/server-url.ts"
import { parseTargets } from "../src/targets.ts"

describe("parseTargets", () => {
  test("defaults to the thread list", () => {
    expect(parseTargets(undefined)).toEqual({ ok: true, value: [{ kind: "thread-list" }] })
  })

  test("maps shorthand keys to the server's target shape", () => {
    expect(
      parseTargets([
        { Kind: "thread-detail", ThreadId: "thr_1" },
        { Kind: "host-detail", HostId: "host_1" },
        { Kind: "system" },
      ]),
    ).toEqual({
      ok: true,
      value: [
        { kind: "thread-detail", threadId: "thr_1" },
        { kind: "host-detail", hostId: "host_1" },
        { kind: "system" },
      ],
    })
  })

  test("rejects unknown kinds, missing ids and extra keys", () => {
    expect(parseTargets([{ Kind: "thread-timeline", ThreadId: "thr_1" }]).ok).toBe(false)
    expect(parseTargets([{ Kind: "thread-detail" }]).ok).toBe(false)
    expect(parseTargets([{ Kind: "thread-list", ThreadId: "thr_1" }]).ok).toBe(false)
  })
})

const config = (): string => '{"serverUrl":"https://config.example.test:38443"}'

describe("resolveServerUrl", () => {
  test("prefers the parameter, then BB_SERVER_URL, then the config file", () => {
    expect(
      resolveServerUrl({
        parameter: "http://p.example.test",
        environment: "http://e.example.test",
        readConfig: config,
      }),
    ).toBe("http://p.example.test")
    expect(
      resolveServerUrl({
        parameter: undefined,
        environment: "http://e.example.test",
        readConfig: config,
      }),
    ).toBe("http://e.example.test")
    expect(
      resolveServerUrl({ parameter: undefined, environment: undefined, readConfig: config }),
    ).toBe("https://config.example.test:38443")
  })

  test("falls back to the local server when the config is missing or broken", () => {
    expect(
      resolveServerUrl({ parameter: undefined, environment: "", readConfig: () => undefined }),
    ).toBe(defaultServerUrl)
    expect(
      resolveServerUrl({ parameter: undefined, environment: undefined, readConfig: () => "{" }),
    ).toBe(defaultServerUrl)
  })
})

describe("toWebSocketUrl", () => {
  test("switches the scheme and appends /ws to the path", () => {
    expect(toWebSocketUrl("http://127.0.0.1:38886")).toEqual({
      ok: true,
      value: "ws://127.0.0.1:38886/ws",
    })
    expect(toWebSocketUrl("https://bb.example.test:38443/prefix/?a=1")).toEqual({
      ok: true,
      value: "wss://bb.example.test:38443/prefix/ws",
    })
  })

  test("rejects other schemes and invalid URLs", () => {
    expect(toWebSocketUrl("ftp://bb.example.test").ok).toBe(false)
    expect(toWebSocketUrl("not a url").ok).toBe(false)
  })
})

describe("pascalCaseKeys", () => {
  test("converts keys at every depth and keeps values", () => {
    expect(
      pascalCaseKeys({
        type: "changed",
        metadata: {
          eventTypes: ["item/started"],
          statusChange: { runtime: { displayStatus: "active" } },
        },
        changes: ["events-appended"],
      }),
    ).toEqual({
      Type: "changed",
      Metadata: {
        EventTypes: ["item/started"],
        StatusChange: { Runtime: { DisplayStatus: "active" } },
      },
      Changes: ["events-appended"],
    })
  })
})

describe("formatRecord", () => {
  const record = {
    Type: "changed",
    Entity: "thread",
    Id: "thr_1",
    Changes: ["events-appended"],
    Metadata: { TimelineSequence: 3 },
  }

  test("prints one JSON object for json", () => {
    expect(formatRecord(record, "json")).toBe(JSON.stringify(record))
  })

  test("prints tab-separated fields for text", () => {
    expect(formatRecord(record, "text")).toBe(
      'changed\tthread\tthr_1\tevents-appended\t{"Metadata":{"TimelineSequence":3}}',
    )
  })
})

describe("parseServerMessage", () => {
  test("drops pong and keeps other messages with unknown fields", () => {
    expect(parseServerMessage('{"type":"pong"}')).toEqual({ kind: "pong" })
    expect(parseServerMessage('{"type":"future","extra":1}')).toEqual({
      kind: "message",
      message: { type: "future", extra: 1 },
    })
  })

  test("reports frames that are not typed JSON", () => {
    expect(parseServerMessage("{").kind).toBe("invalid")
    expect(parseServerMessage('{"no":"type"}').kind).toBe("invalid")
    expect(parseServerMessage(new ArrayBuffer(1)).kind).toBe("invalid")
  })
})
