import * as z from "zod"
import { errorMessage } from "./errors.ts"
import { exitServerError, exitSuccess, followChanges } from "./follow.ts"
import type { OutputRecord, RecordWriter } from "./output.ts"
import { toApiUrl } from "./server-url.ts"

export const eventPageSize = 100
export const pageConcurrency = 8
export const initialRetryDelayMs = 500
export const maxRetryDelayMs = 10_000
export const fetchTimeoutMs = 30_000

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
  maxEvents?: number
  createSocket: (url: string) => WebSocket
  fetch: typeof fetch
  write: RecordWriter
  log: (message: string) => void
  signal: AbortSignal
}

export function eventsUrl(serverUrl: string, threadId: string, afterSeq: number): string {
  return toApiUrl(serverUrl, `/threads/${encodeURIComponent(threadId)}/events`, {
    afterSeq: String(afterSeq),
    limit: String(eventPageSize),
    order: "asc",
  })
}

type FetchOutcome =
  | { kind: "ok" }
  | { kind: "limit" }
  | { kind: "retry"; message: string }
  | { kind: "fatal"; status: number; message: string }

type PageOutcome =
  | { kind: "page"; events: ThreadEvent[] }
  | Exclude<FetchOutcome, { kind: "ok" | "limit" }>

async function fetchPage(
  options: FollowEventsOptions,
  afterSeq: number,
  signal: AbortSignal,
): Promise<PageOutcome> {
  const timeout = new AbortController()
  const timer = setTimeout(
    () => timeout.abort(new Error(`no complete response within ${fetchTimeoutMs} ms`)),
    fetchTimeoutMs,
  )
  try {
    return await requestPage(options, afterSeq, AbortSignal.any([signal, timeout.signal]))
  } finally {
    clearTimeout(timer)
  }
}

async function requestPage(
  options: FollowEventsOptions,
  afterSeq: number,
  signal: AbortSignal,
): Promise<PageOutcome> {
  let response: Response
  try {
    response = await options.fetch(eventsUrl(options.serverUrl, options.threadId, afterSeq), {
      signal,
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
    await response.body?.cancel().catch(() => {})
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

export async function followThreadEvents(options: FollowEventsOptions): Promise<number> {
  const controller = new AbortController()
  const signal = AbortSignal.any([options.signal, controller.signal])
  const fetchController = new AbortController()
  const fetchSignal = AbortSignal.any([signal, fetchController.signal])

  let lastSeq = options.afterSeq
  let emitted = 0
  let fetching = false
  let fetchAgain = false
  let retryDelayMs = initialRetryDelayMs
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let exitCode = exitSuccess
  let failure: { error: unknown } | undefined
  fetchSignal.addEventListener("abort", () => clearTimeout(retryTimer), { once: true })

  const drain = async (): Promise<FetchOutcome> => {
    let concurrency = 1
    while (!fetchSignal.aborted) {
      const batch = new AbortController()
      const batchSignal = AbortSignal.any([fetchSignal, batch.signal])
      const pending = Array.from(
        { length: concurrency },
        (_, index) => lastSeq + index * eventPageSize,
      )
        .filter(Number.isSafeInteger)
        .map((start) => ({ start, page: fetchPage(options, start, batchSignal) }))

      try {
        for (const { start, page } of pending) {
          // Speculation is useful for dense sequences, but only the last confirmed
          // sequence is authoritative. Discard guesses as soon as they diverge.
          if (fetchSignal.aborted || start !== lastSeq) {
            break
          }
          const result = await page
          if (fetchSignal.aborted) {
            return { kind: "ok" }
          }
          if (result.kind !== "page") {
            return result
          }

          for (const event of result.events.toSorted((a, b) => a.seq - b.seq)) {
            if (fetchSignal.aborted) {
              return { kind: "ok" }
            }
            if (event.seq <= lastSeq) {
              continue
            }
            if (!hiddenEventTypes.has(event.type)) {
              await options.write({ Type: "event", Event: event })
              emitted++
              if (emitted === options.maxEvents) {
                return { kind: "limit" }
              }
            }
            lastSeq = event.seq
          }

          if (result.events.length < eventPageSize) {
            return { kind: "ok" }
          }
          if (lastSeq === start) {
            return { kind: "retry", message: "event page did not advance the sequence" }
          }

          concurrency = lastSeq === start + eventPageSize ? pageConcurrency : 1
        }
      } finally {
        batch.abort()
      }
    }
    return { kind: "ok" }
  }

  const fetchEvents = () => {
    if (fetchSignal.aborted) {
      return
    }
    if (fetching || retryTimer !== undefined) {
      fetchAgain = true
      return
    }
    fetching = true
    fetchAgain = false
    void drain()
      .then(async (outcome) => {
        fetching = false
        if (fetchSignal.aborted) {
          return
        }
        switch (outcome.kind) {
          case "limit":
            controller.abort()
            return
          case "fatal":
            exitCode = exitServerError
            fetchController.abort()
            await options.write({ Type: "error", Status: outcome.status, Message: outcome.message })
            controller.abort()
            return
          case "retry":
            options.log(
              `fetching events failed: ${outcome.message}; retrying in ${retryDelayMs} ms`,
            )
            retryTimer = setTimeout(() => {
              retryTimer = undefined
              fetchEvents()
            }, retryDelayMs)
            retryDelayMs = Math.min(retryDelayMs * 2, maxRetryDelayMs)
            return
          case "ok":
            retryDelayMs = initialRetryDelayMs
            if (fetchAgain) {
              fetchEvents()
            }
        }
      })
      .catch((error: unknown) => {
        failure = { error }
        controller.abort()
      })
  }

  const write = async (record: OutputRecord) => {
    if (record["Type"] === "connected") {
      await options.write(record)
      fetchEvents()
      return
    }
    if (record["Type"] === "disconnected" && record["ReconnectDelayMs"] === null) {
      fetchController.abort()
    }
    if (record["Type"] === "changed" && record["Id"] === options.threadId) {
      const changes = record["Changes"]
      if (Array.isArray(changes) && changes.includes("events-appended")) {
        const otherChanges = changes.filter((change) => change !== "events-appended")
        if (otherChanges.length > 0) {
          await options.write({ ...record, Changes: otherChanges })
        }
        fetchEvents()
        return
      }
    }
    await options.write(record)
  }

  try {
    const code = await followChanges({
      serverUrl: options.serverUrl,
      websocketUrl: options.websocketUrl,
      targets: [{ kind: "thread-detail", threadId: options.threadId }],
      reconnect: options.reconnect,
      createSocket: options.createSocket,
      write,
      log: options.log,
      signal,
    })
    if (failure !== undefined) {
      throw failure.error
    }
    return exitCode === exitSuccess ? code : exitCode
  } finally {
    controller.abort()
  }
}
