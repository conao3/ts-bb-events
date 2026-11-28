import * as z from "zod"
import { errorMessage } from "./errors.ts"
import { exitServerError, exitSuccess, followChanges } from "./follow.ts"
import type { OutputRecord } from "./output.ts"

export const eventPageSize = 100

const eventSchema = z.looseObject({ seq: z.number().int().nonnegative(), type: z.string() })
const eventPageSchema = z.array(eventSchema)

export type ThreadEvent = z.infer<typeof eventSchema>

export type FollowEventsOptions = {
  serverUrl: string
  websocketUrl: string
  threadId: string
  afterSeq: number
  reconnect: boolean
  createSocket: (url: string) => WebSocket
  fetch: typeof fetch
  write: (record: OutputRecord) => void
  log: (message: string) => void
  signal: AbortSignal
}

export function eventsUrl(serverUrl: string, threadId: string, afterSeq: number): string {
  const url = new URL(serverUrl)
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/api/v1/threads/${encodeURIComponent(threadId)}/events`
  url.search = new URLSearchParams({
    afterSeq: String(afterSeq),
    limit: String(eventPageSize),
    order: "asc",
  }).toString()
  url.hash = ""
  return url.href
}

type FetchOutcome =
  | { kind: "ok" }
  | { kind: "retry"; message: string }
  | { kind: "fatal"; status: number; message: string }

async function fetchPage(
  options: FollowEventsOptions,
  afterSeq: number,
): Promise<{ kind: "page"; events: ThreadEvent[] } | Exclude<FetchOutcome, { kind: "ok" }>> {
  let response: Response
  try {
    response = await options.fetch(eventsUrl(options.serverUrl, options.threadId, afterSeq), {
      signal: options.signal,
    })
  } catch (error) {
    return { kind: "retry", message: errorMessage(error) }
  }
  if (response.status === 404 || response.status === 400) {
    return { kind: "fatal", status: response.status, message: await response.text() }
  }
  if (!response.ok) {
    return { kind: "retry", message: `HTTP ${response.status}` }
  }
  const parsed = eventPageSchema.safeParse(await response.json())
  if (!parsed.success) {
    return { kind: "retry", message: z.prettifyError(parsed.error) }
  }
  return { kind: "page", events: parsed.data }
}

export function followThreadEvents(options: FollowEventsOptions): Promise<number> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  options.signal.addEventListener("abort", abort, { once: true })

  let lastSeq = options.afterSeq
  let fetching = false
  let fetchAgain = false
  let exitCode = exitSuccess

  const drain = async (): Promise<FetchOutcome> => {
    for (;;) {
      const page = await fetchPage({ ...options, signal: controller.signal }, lastSeq)
      if (page.kind !== "page") {
        return page
      }
      for (const event of page.events) {
        if (event.seq > lastSeq) {
          options.write({ Type: "event", Event: event })
          lastSeq = event.seq
        }
      }
      if (page.events.length < eventPageSize) {
        return { kind: "ok" }
      }
    }
  }

  const fetchEvents = () => {
    if (fetching) {
      fetchAgain = true
      return
    }
    fetching = true
    fetchAgain = false
    void drain().then((outcome) => {
      fetching = false
      if (controller.signal.aborted) {
        return
      }
      switch (outcome.kind) {
        case "fatal":
          options.write({ Type: "error", Status: outcome.status, Message: outcome.message })
          exitCode = exitServerError
          controller.abort()
          return
        case "retry":
          options.log(`fetching events failed: ${outcome.message}`)
          break
        case "ok":
          break
      }
      if (fetchAgain) {
        fetchEvents()
      }
    })
  }

  const write = (record: OutputRecord) => {
    const changes = Array.isArray(record["Changes"]) ? record["Changes"] : []
    const onlyEvents = changes.length > 0 && changes.every((change) => change === "events-appended")
    if (record["Type"] === "connected") {
      options.write(record)
      fetchEvents()
      return
    }
    if (record["Type"] === "changed" && record["Id"] === options.threadId) {
      if (changes.includes("events-appended")) {
        fetchEvents()
      }
      if (onlyEvents) {
        return
      }
    }
    options.write(record)
  }

  return followChanges({
    serverUrl: options.serverUrl,
    websocketUrl: options.websocketUrl,
    targets: [{ kind: "thread-detail", threadId: options.threadId }],
    reconnect: options.reconnect,
    createSocket: options.createSocket,
    write,
    log: options.log,
    signal: controller.signal,
  }).then((code) => {
    options.signal.removeEventListener("abort", abort)
    return exitCode === exitSuccess ? code : exitCode
  })
}
