import * as z from "zod"
import { errorMessage } from "./errors.ts"
import type { ServerTarget } from "./targets.ts"

export const serverMessageSchema = z.looseObject({ type: z.string() })

export type ServerMessage = z.infer<typeof serverMessageSchema>

export type ParsedServerMessage =
  | { kind: "pong" }
  | { kind: "message"; message: ServerMessage }
  | { kind: "invalid"; error: string }

export function parseServerMessage(raw: unknown): ParsedServerMessage {
  if (typeof raw !== "string") {
    return { kind: "invalid", error: "binary frame" }
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (error) {
    return { kind: "invalid", error: `invalid JSON: ${errorMessage(error)}` }
  }
  const parsed = serverMessageSchema.safeParse(json)
  if (!parsed.success) {
    return { kind: "invalid", error: z.prettifyError(parsed.error) }
  }
  if (parsed.data.type === "pong") {
    return { kind: "pong" }
  }
  return { kind: "message", message: parsed.data }
}

export function subscribeMessage(targets: readonly ServerTarget[]): string {
  return JSON.stringify({ type: "subscribe", targets })
}

export const pingMessage: string = JSON.stringify({ type: "ping" })
