import type { OutputFormat } from "./args.ts"

export type OutputRecord = Record<string, unknown>
export type RecordWriter = (record: OutputRecord) => Promise<void>

// One event loop turn can deliver many thousands of small frames before stdout gets to drain, so a
// low limit would mistake a burst for a slow reader.
export const maxQueuedRecords = 65_536

export function createRecordWriter(
  format: OutputFormat,
  stdout: (text: string) => void | Promise<void>,
  signal: AbortSignal,
): RecordWriter {
  let tail = Promise.resolve()
  let pending = 0
  let failed = false
  return (record) => {
    if (pending >= maxQueuedRecords) {
      failed = true
      return Promise.reject(new Error("stdout is too slow to keep up with the event stream"))
    }
    pending++
    const written = tail.then(async () => {
      if (!failed && !signal.aborted) {
        await stdout(`${formatRecord(record, format)}\n`)
      }
    })
    tail = written
      .catch(() => {
        failed = true
      })
      .finally(() => {
        pending--
      })
    return written
  }
}

function pascalCaseKey(key: string): string {
  return key.length === 0 ? key : key[0]!.toUpperCase() + key.slice(1)
}

export function pascalCaseRecord(record: Record<string, unknown>): OutputRecord {
  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [pascalCaseKey(key), pascalCaseKeys(entry)]),
  )
}

export function pascalCaseKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(pascalCaseKeys)
  }
  if (value !== null && typeof value === "object") {
    return pascalCaseRecord(Object.fromEntries(Object.entries(value)))
  }
  return value
}

function textField(value: unknown): string {
  if (value === undefined || value === null) {
    return ""
  }
  if (Array.isArray(value)) {
    return value.map(textField).join(",")
  }
  if (typeof value === "string") {
    return value
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value.toString()
  }
  return JSON.stringify(value) ?? ""
}

export function formatRecord(record: OutputRecord, format: OutputFormat): string {
  if (format === "json") {
    return JSON.stringify(record)
  }
  const { Type, Entity, Id, Changes, ...rest } = record
  const fields = [Type, Entity, Id, Changes].map(textField)
  const extra = Object.keys(rest).length > 0 ? JSON.stringify(rest) : ""
  return [...fields, extra].join("\t")
}
