import * as z from "zod"

export const defaultServerUrl = "http://127.0.0.1:38886"

const bbConfigSchema = z.looseObject({ serverUrl: z.string().min(1).optional() })

export type ServerUrlSources = {
  parameter: string | undefined
  environment: string | undefined
  readConfig: () => string | undefined
}

export function resolveServerUrl(sources: ServerUrlSources): string {
  if (sources.parameter !== undefined && sources.parameter !== "") {
    return sources.parameter
  }
  if (sources.environment !== undefined && sources.environment !== "") {
    return sources.environment
  }
  const configText = sources.readConfig()
  if (configText !== undefined) {
    let json: unknown
    try {
      json = JSON.parse(configText)
    } catch {
      json = undefined
    }
    const config = bbConfigSchema.safeParse(json)
    if (config.success && config.data.serverUrl !== undefined) {
      return config.data.serverUrl
    }
  }
  return defaultServerUrl
}

export type WebSocketUrlResult = { ok: true; value: string } | { ok: false; error: string }

export function toWebSocketUrl(serverUrl: string): WebSocketUrlResult {
  let url: URL
  try {
    url = new URL(serverUrl)
  } catch {
    return { ok: false, error: `invalid server URL "${serverUrl}"` }
  }
  if (url.protocol === "http:") {
    url.protocol = "ws:"
  } else if (url.protocol === "https:") {
    url.protocol = "wss:"
  } else if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    return { ok: false, error: `unsupported server URL scheme "${url.protocol}"` }
  }
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/ws`
  url.search = ""
  url.hash = ""
  return { ok: true, value: url.href }
}
