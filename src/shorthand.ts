import * as z from "zod"
import { errorMessage } from "./errors.ts"

const structureSchema = z.record(z.string(), z.unknown())

export type ShorthandResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string }

export function parseStructure(text: string): ShorthandResult {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) {
    return parseJsonStructure(trimmed)
  }
  return parseShorthand(trimmed)
}

function parseJsonStructure(text: string): ShorthandResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, error: `invalid JSON structure: ${errorMessage(error)}` }
  }
  const structure = structureSchema.safeParse(parsed)
  if (!structure.success || Array.isArray(parsed)) {
    return { ok: false, error: "a JSON structure must be an object" }
  }
  return { ok: true, value: structure.data }
}

function parseShorthand(text: string): ShorthandResult {
  if (text === "") {
    return { ok: false, error: "empty shorthand structure" }
  }
  const value = new Map<string, string>()
  for (const pair of text.split(",")) {
    const separator = pair.indexOf("=")
    if (separator <= 0) {
      return { ok: false, error: `expected Key=Value, got "${pair}"` }
    }
    const key = pair.slice(0, separator)
    if (value.has(key)) {
      return { ok: false, error: `duplicate key "${key}"` }
    }
    value.set(key, pair.slice(separator + 1))
  }
  return { ok: true, value: Object.fromEntries(value) }
}
