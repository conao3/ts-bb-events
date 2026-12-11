import * as z from "zod"
import { errorMessage } from "./errors.ts"
import type { OutputRecord } from "./output.ts"

export const decisions = ["allow_once", "allow_for_session", "deny"] as const
export type Decision = (typeof decisions)[number]

export function isDecision(value: unknown): value is Decision {
  return typeof value === "string" && (decisions as readonly string[]).includes(value)
}

const fileSystemSchema = z.looseObject({
  read: z.array(z.string()).optional(),
  write: z.array(z.string()).optional(),
})

const permissionProfileSchema = z.looseObject({
  network: z.looseObject({ enabled: z.boolean().optional() }).nullable().optional(),
  fileSystem: fileSystemSchema.nullable().optional(),
})

const interactionSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  payload: z.looseObject({
    kind: z.string(),
    subject: z
      .looseObject({
        kind: z.string(),
        sessionGrant: z.unknown().optional(),
        permissions: permissionProfileSchema.optional(),
      })
      .optional(),
    availableDecisions: z.array(z.string()).optional(),
  }),
})

export type Interaction = z.infer<typeof interactionSchema>

export type Resolution =
  | { decision: "deny" }
  | { decision: Exclude<Decision, "deny">; grantedPermissions: unknown }

// The same resolution the bb GUI builds (packages/core-ui/src/pending-interaction-formatting.ts).
export function buildResolution(interaction: Interaction, decision: Decision): Resolution {
  if (decision === "deny") {
    return { decision }
  }
  const subject = interaction.payload.subject
  if (subject?.kind === "permission_grant" && subject.permissions !== undefined) {
    const { network, fileSystem } = subject.permissions
    return {
      decision,
      grantedPermissions: {
        network: network?.enabled === true ? { enabled: true } : null,
        fileSystem: fileSystem
          ? { read: fileSystem.read ?? [], write: fileSystem.write ?? [] }
          : null,
      },
    }
  }
  if (
    decision === "allow_for_session" &&
    (subject?.kind === "command" || subject?.kind === "file_change")
  ) {
    return { decision, grantedPermissions: subject.sessionGrant ?? null }
  }
  return { decision, grantedPermissions: null }
}

export type ResolveOptions = {
  serverUrl: string
  threadId: string
  interactionId: string
  decision: Decision
  fetch: typeof fetch
  signal: AbortSignal
}

export type ResolveResult =
  | { ok: true; record: OutputRecord }
  | { ok: false; aborted: true }
  | { ok: false; aborted?: false; usage: boolean; message: string }

function interactionUrl(
  serverUrl: string,
  threadId: string,
  interactionId: string,
  suffix: string,
): string {
  const url = new URL(serverUrl)
  const base = url.pathname.replace(/\/+$/u, "")
  url.pathname = `${base}/api/v1/threads/${encodeURIComponent(threadId)}/interactions/${encodeURIComponent(interactionId)}${suffix}`
  url.search = ""
  url.hash = ""
  return url.href
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export async function resolveInteraction(options: ResolveOptions): Promise<ResolveResult> {
  let interaction: Interaction
  try {
    const response = await options.fetch(
      interactionUrl(options.serverUrl, options.threadId, options.interactionId, ""),
      { signal: options.signal },
    )
    if (!response.ok) {
      return {
        ok: false,
        usage: false,
        message: `reading the interaction failed: HTTP ${response.status}`,
      }
    }
    const parsed = interactionSchema.safeParse(await readJson(response))
    if (!parsed.success) {
      return { ok: false, usage: false, message: z.prettifyError(parsed.error) }
    }
    interaction = parsed.data
  } catch (error) {
    if (options.signal.aborted) {
      return { ok: false, aborted: true }
    }
    return { ok: false, usage: false, message: errorMessage(error) }
  }
  if (interaction.payload.kind !== "approval") {
    return {
      ok: false,
      usage: true,
      message: `interaction is ${interaction.payload.kind}, not an approval`,
    }
  }
  const available = interaction.payload.availableDecisions
  if (available !== undefined && !available.includes(options.decision)) {
    return {
      ok: false,
      usage: true,
      message: `decision ${options.decision} is not offered (${available.join(", ")})`,
    }
  }
  try {
    const response = await options.fetch(
      interactionUrl(options.serverUrl, options.threadId, options.interactionId, "/resolve"),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildResolution(interaction, options.decision)),
        signal: options.signal,
      },
    )
    const body = await readJson(response)
    if (!response.ok) {
      return {
        ok: false,
        usage: false,
        message: `resolving failed: HTTP ${response.status} ${JSON.stringify(body)}`,
      }
    }
    const resolved = interactionSchema.safeParse(body)
    return {
      ok: true,
      record: {
        Id: options.interactionId,
        ThreadId: options.threadId,
        Status: resolved.success ? resolved.data.status : null,
        Decision: options.decision,
      },
    }
  } catch (error) {
    if (options.signal.aborted) {
      return { ok: false, aborted: true }
    }
    return { ok: false, usage: false, message: errorMessage(error) }
  }
}
