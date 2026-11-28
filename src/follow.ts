import type { OutputRecord } from "./output.ts"
import { pascalCaseKeys, pascalCaseRecord } from "./output.ts"
import { parseServerMessage, pingMessage, subscribeMessage } from "./protocol.ts"
import type { ServerTarget } from "./targets.ts"

export const initialReconnectDelayMs = 1000
export const maxReconnectDelayMs = 30_000
export const reconnectDelayMultiplier = 1.5
export const pingIntervalMs = 30_000

export type FollowOptions = {
  serverUrl: string
  websocketUrl: string
  targets: readonly ServerTarget[]
  reconnect: boolean
  createSocket: (url: string) => WebSocket
  write: (record: OutputRecord) => void
  log: (message: string) => void
  signal: AbortSignal
}

export const exitSuccess = 0
export const exitServerError = 254

export function nextReconnectDelay(delayMs: number): number {
  return Math.min(delayMs * reconnectDelayMultiplier, maxReconnectDelayMs)
}

export function followChanges(options: FollowOptions): Promise<number> {
  return new Promise((resolve) => {
    let socket: WebSocket | null = null
    let pingTimer: ReturnType<typeof setInterval> | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let reconnectDelayMs = initialReconnectDelayMs
    let connectedOnce = false
    let finished = false

    const stopPing = () => {
      if (pingTimer !== null) {
        clearInterval(pingTimer)
        pingTimer = null
      }
    }

    const finish = (code: number) => {
      if (finished) {
        return
      }
      finished = true
      stopPing()
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      const current = socket
      socket = null
      current?.close()
      resolve(code)
    }

    const connect = () => {
      reconnectTimer = null
      options.log(`connecting to ${options.websocketUrl}`)
      const current = options.createSocket(options.websocketUrl)
      socket = current

      current.addEventListener("open", () => {
        if (socket !== current) {
          return
        }
        current.send(subscribeMessage(options.targets))
        options.write({
          Type: "connected",
          ServerUrl: options.serverUrl,
          Targets: pascalCaseKeys(options.targets),
          Reconnected: connectedOnce,
        })
        connectedOnce = true
        reconnectDelayMs = initialReconnectDelayMs
        pingTimer = setInterval(() => current.send(pingMessage), pingIntervalMs)
      })

      current.addEventListener("message", (event) => {
        if (socket !== current) {
          return
        }
        const parsed = parseServerMessage(event.data)
        switch (parsed.kind) {
          case "pong":
            return
          case "invalid":
            options.log(`ignored a server frame: ${parsed.error}`)
            return
          case "message":
            options.write(pascalCaseRecord(parsed.message))
        }
      })

      current.addEventListener("error", () => {
        options.log("socket error")
      })

      current.addEventListener("close", (event) => {
        if (socket !== current) {
          return
        }
        socket = null
        stopPing()
        if (options.signal.aborted) {
          finish(exitSuccess)
          return
        }
        const delayMs = options.reconnect ? reconnectDelayMs : null
        options.write({
          Type: "disconnected",
          Code: event.code,
          Reason: event.reason,
          ReconnectDelayMs: delayMs,
        })
        if (delayMs === null) {
          finish(exitServerError)
          return
        }
        reconnectDelayMs = nextReconnectDelay(delayMs)
        reconnectTimer = setTimeout(connect, delayMs)
      })
    }

    if (options.signal.aborted) {
      finish(exitSuccess)
      return
    }
    options.signal.addEventListener("abort", () => finish(exitSuccess), { once: true })
    connect()
  })
}
