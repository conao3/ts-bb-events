import * as z from "zod"
import { errorMessage } from "./errors.ts"
import { exitServerError, exitSuccess, followChanges } from "./follow.ts"
import type { OutputRecord } from "./output.ts"

export const eventPageSize = 100
export const pageConcurrency = 8
export const initialRetryDelayMs = 500
export const maxRetryDelayMs = 10_000

// Events whose data holds secrets, such as the provider environment variables.
export const hiddenEventTypes: ReadonlySet<string> = new Set(["provider.env-resolved"])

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
    let message: string
    try {
      message = await response.text()
    } catch {
      message = `HTTP ${response.status}`
    }
    return { kind: "fatal", status: response.status, message }
  }
  if (!response.ok) {
    return { kind: "retry", message: `HTTP ${response.status}` }
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    return { kind: "retry", message: `invalid JSON: ${errorMessage(error)}` }
  }
  const parsed = eventPageSchema.safeParse(body)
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
  let retryDelayMs = initialRetryDelayMs
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let exitCode = exitSuccess
  controller.signal.addEventListener("abort", () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
    }
  })

  const drain = async (): Promise<FetchOutcome> => {
    const pending: { start: number; page: ReturnType<typeof fetchPage> }[] = []
    let nextStart = lastSeq
    const request = () => {
      const start = nextStart
      pending.push({ start, page: fetchPage({ ...options, signal: controller.signal }, start) })
      nextStart += eventPageSize
    }
    const dropRest = () => {
      pending.splice(0)
    }
    request()
    for (;;) {
      const current = pending.shift()
      if (current === undefined) {
        return { kind: "ok" }
      }
      const page = await current.page
      if (page.kind !== "page") {
        dropRest()
        return page
      }
      const full = page.events.length >= eventPageSize
      for (const event of page.events) {
        if (full && event.seq > current.start + eventPageSize) {
          break
        }
        if (event.seq > lastSeq) {
          if (!hiddenEventTypes.has(event.type)) {
            options.write({ Type: "event", Event: event })
          }
          lastSeq = event.seq
        }
      }
      if (!full) {
        dropRest()
        return { kind: "ok" }
      }
      while (pending.length < pageConcurrency) {
        request()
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
    void drain()
      .catch((error: unknown): FetchOutcome => ({ kind: "retry", message: errorMessage(error) }))
      .then((outcome) => {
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
            options.log(
              `fetching events failed: ${outcome.message}; retrying in ${retryDelayMs} ms`,
            )
            if (retryTimer === null) {
              retryTimer = setTimeout(() => {
                retryTimer = null
                fetchEvents()
              }, retryDelayMs)
              retryDelayMs = Math.min(retryDelayMs * 2, maxRetryDelayMs)
            }
            return
          case "ok":
            retryDelayMs = initialRetryDelayMs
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
