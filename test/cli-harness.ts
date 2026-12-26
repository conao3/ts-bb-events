import * as z from "zod"
import type { CliEnvironment } from "../src/cli.ts"

export const serverUrl = "http://bb.example.test"
export const socketServerUrl = "ws://bb.example.test"
export const socketUrl = "ws://bb.example.test/ws"
export const recordSchema = z.record(z.string(), z.unknown())

type Harness = {
  environment: CliEnvironment
  lines: () => Record<string, unknown>[]
  stdout: () => string
  stderr: () => string
  controller: AbortController
  waitForLines: (count: number) => Promise<Record<string, unknown>[]>
}

export function harness(argv: string[]): Harness {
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
  return { environment, lines, stdout: () => out, stderr: () => err, controller, waitForLines }
}

// Polls without setTimeout, so it neither waits for nor advances faked timers.
export async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 2000
  while (!condition()) {
    if (performance.now() > deadline) {
      throw new Error("the condition did not become true in time")
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}

export const followArgs = ["changes", "follow-changes", "--server-url", serverUrl]

export const eventsUrl = `${serverUrl}/api/v1/threads/thr_1/events`

export function events(from: number, to: number): Record<string, unknown>[] {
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
