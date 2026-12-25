import { describe, expect, test } from "vite-plus/test"
import { parseArgs } from "../src/args.ts"
import { cliDefinition } from "../src/definitions.ts"

const noFile = (path: string): string => {
  throw new Error(`no file ${path}`)
}

const readTargetFile = (path: string): string =>
  path === "/tmp/target.json" ? '{"Kind":"system"}' : noFile(path)

const parse = (argv: string[], readFile = noFile) => parseArgs(cliDefinition, argv, readFile)

describe("parseArgs", () => {
  test("shows top-level help with no arguments or help", () => {
    expect(parse([])).toEqual({ kind: "help", path: [] })
    expect(parse(["help"])).toEqual({ kind: "help", path: [] })
  })

  test("shows help at the command and subcommand levels", () => {
    expect(parse(["changes", "help"])).toEqual({ kind: "help", path: ["changes"] })
    expect(parse(["changes", "follow-changes", "help"])).toEqual({
      kind: "help",
      path: ["changes", "follow-changes"],
    })
  })

  test("shows help for --help at every level", () => {
    expect(parse(["--help"])).toEqual({ kind: "help", path: [] })
    expect(parse(["changes", "--help"])).toEqual({ kind: "help", path: ["changes"] })
    const path = ["changes", "follow-changes"]
    expect(parse([...path, "--help"])).toEqual({ kind: "help", path })
    expect(parse(["--help", ...path])).toEqual({ kind: "help", path })
    expect(parse([...path, "--server-url", "http://a.test", "--help"])).toEqual({
      kind: "help",
      path,
    })
    expect(parse(["nope", "--help"])).toMatchObject({ kind: "error" })
  })

  test("rejects a parameter before the subcommand instead of showing help", () => {
    for (const argv of [
      ["--nope"],
      ["--server-url", "http://a.test", "changes", "follow-changes"],
      ["changes", "--no-reconnect", "follow-changes"],
    ]) {
      expect(parse(argv)).toMatchObject({
        kind: "error",
        message: expect.stringContaining("before the subcommand"),
      })
    }
  })

  test("returns version for --version anywhere", () => {
    expect(parse(["changes", "--version"])).toEqual({ kind: "version" })
  })

  test("parses shorthand targets, a string and a negated boolean", () => {
    const result = parse([
      "--output",
      "text",
      "changes",
      "follow-changes",
      "--targets",
      "Kind=thread-list",
      "Kind=thread-detail,ThreadId=thr_1",
      "--server-url",
      "http://example.test",
      "--no-reconnect",
      "--debug",
    ])
    expect(result).toEqual({
      kind: "run",
      command: "changes",
      subcommand: "follow-changes",
      parameters: {
        targets: [{ Kind: "thread-list" }, { Kind: "thread-detail", ThreadId: "thr_1" }],
        "server-url": "http://example.test",
        reconnect: false,
      },
      global: { output: "text", debug: true },
    })
  })

  test("reads a JSON target from file://", () => {
    const result = parse(
      ["changes", "follow-changes", "--targets", "file:///tmp/target.json"],
      readTargetFile,
    )
    expect(result).toMatchObject({ kind: "run", parameters: { targets: [{ Kind: "system" }] } })
  })

  test("rejects unknown commands, subcommands and parameters", () => {
    expect(parse(["nope"])).toMatchObject({ kind: "error" })
    expect(parse(["changes", "nope"])).toMatchObject({ kind: "error" })
    expect(parse(["changes", "follow-changes", "--nope"])).toMatchObject({ kind: "error" })
    expect(parse(["changes", "follow-changes", "--no-server-url"])).toMatchObject({ kind: "error" })
  })

  test("rejects positional arguments, repeated parameters and bad values", () => {
    expect(parse(["changes", "follow-changes", "extra"])).toMatchObject({ kind: "error" })
    expect(
      parse([
        "changes",
        "follow-changes",
        "--server-url",
        "http://a.test",
        "--server-url",
        "http://b.test",
      ]),
    ).toMatchObject({ kind: "error" })
    expect(parse(["changes", "follow-changes", "--targets", "Kind"])).toMatchObject({
      kind: "error",
    })
    expect(parse(["changes", "follow-changes", "--targets"])).toMatchObject({ kind: "error" })
    expect(parse(["changes", "follow-changes", "--reconnect", "yes"])).toMatchObject({
      kind: "error",
    })
    expect(parse(["--output", "yaml", "changes", "follow-changes"])).toMatchObject({
      kind: "error",
    })
  })
})
