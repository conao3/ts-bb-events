import { errorMessage } from "./errors.ts"
import type { OutputRecord, RecordWriter } from "./output.ts"
import { pascalCaseKeys, pascalCaseRecord } from "./output.ts"
import { parseServerMessage, pingMessage, subscribeMessage } from "./protocol.ts"
import type { ServerTarget } from "./targets.ts"

export const initialReconnectDelayMs = 1000
export const maxReconnectDelayMs = 30_000
export const reconnectDelayMultiplier = 1.5
export const openTimeoutMs = 30_000
export const pingIntervalMs = 30_000
export const pongTimeoutMs = 10_000

export type FollowOptions = {
  serverUrl: string
  websocketUrl: string
  targets: readonly ServerTarget[]
  reconnect: boolean
  maxEvents?: number
  createSocket: (url: string) => WebSocket
  write: RecordWriter
  log: (message: string) => void
  signal: AbortSignal
}

export const exitSuccess = 0
export const exitServerError = 254

export function nextReconnectDelay(delayMs: number): number {
  return Math.min(delayMs * reconnectDelayMultiplier, maxReconnectDelayMs)
}

export function followChanges(options: FollowOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    let detachSocket: (() => void) | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let reconnectDelayMs = initialReconnectDelayMs
    let connectedOnce = false
    let events = 0

    const stop = () => {
      clearTimeout(reconnectTimer)
      detachSocket?.()
    }

    const abort = () => {
      stop()
      resolve(exitSuccess)
    }

    const fail = (error: unknown) => {
      stop()
      options.signal.removeEventListener("abort", abort)
      reject(error)
    }

    const write = (record: OutputRecord) => {
      const written = options.write(record)
      void written.catch(fail)
      return written
    }

    const finish = (code: number, written: Promise<void>) => {
      stop()
      void written.then(() => {
        options.signal.removeEventListener("abort", abort)
        resolve(code)
      }, fail)
    }

    const disconnect = (code: number, reason: string) => {
      detachSocket?.()
      const delayMs = options.reconnect ? reconnectDelayMs : null
      const written = write({
        Type: "disconnected",
        Code: code,
        Reason: reason,
        ReconnectDelayMs: delayMs,
      })
      if (delayMs === null) {
        finish(exitServerError, written)
        return
      }
      reconnectDelayMs = nextReconnectDelay(delayMs)
      reconnectTimer = setTimeout(connect, delayMs)
    }

    function connect() {
      options.log(`connecting to ${options.websocketUrl}`)
      let current: WebSocket
      try {
        current = options.createSocket(options.websocketUrl)
      } catch (error) {
        disconnect(1006, errorMessage(error))
        return
      }

      const listeners = new AbortController()
      const { signal } = listeners
      let timer = setTimeout(() => disconnect(1006, "WebSocket handshake timed out"), openTimeoutMs)
      let awaitingPong = false
      detachSocket = () => {
        detachSocket = undefined
        clearTimeout(timer)
        listeners.abort()
        current.close()
      }

      const send = (message: string): boolean => {
        try {
          current.send(message)
          return true
        } catch (error) {
          disconnect(1006, errorMessage(error))
          return false
        }
      }

      const schedulePing = () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (send(pingMessage)) {
            awaitingPong = true
            timer = setTimeout(() => disconnect(1006, "WebSocket pong timed out"), pongTimeoutMs)
          }
        }, pingIntervalMs)
      }

      current.addEventListener(
        "open",
        () => {
          if (!send(subscribeMessage(options.targets))) {
            return
          }
          void write({
            Type: "connected",
            ServerUrl: options.serverUrl,
            Targets: pascalCaseKeys(options.targets),
            Reconnected: connectedOnce,
          })
          connectedOnce = true
          schedulePing()
        },
        { signal },
      )

      current.addEventListener(
        "message",
        (event) => {
          const parsed = parseServerMessage(event.data)
          switch (parsed.kind) {
            case "pong":
              reconnectDelayMs = initialReconnectDelayMs
              if (awaitingPong) {
                awaitingPong = false
                schedulePing()
              }
              return
            case "invalid":
              options.log(`ignored a server frame: ${parsed.error}`)
              return
            case "message": {
              reconnectDelayMs = initialReconnectDelayMs
              const written = write(pascalCaseRecord(parsed.message))
              events++
              if (events === options.maxEvents) {
                finish(exitSuccess, written)
              }
            }
          }
        },
        { signal },
      )

      current.addEventListener(
        "error",
        () => {
          options.log("socket error")
        },
        { signal },
      )

      current.addEventListener(
        "close",
        (event) => {
          disconnect(event.code, event.reason)
        },
        { signal },
      )
    }

    if (options.signal.aborted) {
      resolve(exitSuccess)
      return
    }
    options.signal.addEventListener("abort", abort, { once: true })
    connect()
  })
}
