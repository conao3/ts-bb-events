import * as z from "zod"

const idSchema = z.string().min(1)

export const targetInputSchema = z.discriminatedUnion("Kind", [
  z.strictObject({ Kind: z.literal("thread-list") }),
  z.strictObject({ Kind: z.literal("thread-detail"), ThreadId: idSchema }),
  z.strictObject({ Kind: z.literal("project-list") }),
  z.strictObject({ Kind: z.literal("project-detail"), ProjectId: idSchema }),
  z.strictObject({ Kind: z.literal("environment-list") }),
  z.strictObject({ Kind: z.literal("environment-detail"), EnvironmentId: idSchema }),
  z.strictObject({ Kind: z.literal("host-list") }),
  z.strictObject({ Kind: z.literal("host-detail"), HostId: idSchema }),
  z.strictObject({ Kind: z.literal("system") }),
])

export type TargetInput = z.infer<typeof targetInputSchema>

export type ServerTarget =
  | { kind: "thread-list" }
  | { kind: "thread-detail"; threadId: string }
  | { kind: "project-list" }
  | { kind: "project-detail"; projectId: string }
  | { kind: "environment-list" }
  | { kind: "environment-detail"; environmentId: string }
  | { kind: "host-list" }
  | { kind: "host-detail"; hostId: string }
  | { kind: "system" }

export const defaultTargets: readonly ServerTarget[] = [{ kind: "thread-list" }]

export function toServerTarget(input: TargetInput): ServerTarget {
  switch (input.Kind) {
    case "thread-detail":
      return { kind: input.Kind, threadId: input.ThreadId }
    case "project-detail":
      return { kind: input.Kind, projectId: input.ProjectId }
    case "environment-detail":
      return { kind: input.Kind, environmentId: input.EnvironmentId }
    case "host-detail":
      return { kind: input.Kind, hostId: input.HostId }
    default:
      return { kind: input.Kind }
  }
}

export type TargetsResult = { ok: true; value: ServerTarget[] } | { ok: false; error: string }

export function parseTargets(
  structures: readonly Record<string, unknown>[] | undefined,
): TargetsResult {
  if (structures === undefined) {
    return { ok: true, value: [...defaultTargets] }
  }
  const value: ServerTarget[] = []
  for (const structure of structures) {
    const parsed = targetInputSchema.safeParse(structure)
    if (!parsed.success) {
      return {
        ok: false,
        error: `--targets ${JSON.stringify(structure)}: ${z.prettifyError(parsed.error)}`,
      }
    }
    value.push(toServerTarget(parsed.data))
  }
  return { ok: true, value }
}
