# AGENTS.md

`bb-events` streams bb server change notifications as NDJSON. The README covers usage, output lines and commands.

## Conventions

- TypeScript (strict), run directly by Node 26 (`node src/cli.ts`). No `class`: data is plain objects, behavior is functions.
- The CLI follows the AWS CLI grammar: `bb-events [global options] <command> <subcommand> --parameter value`, no positional arguments, PascalCase output keys, exit codes 0 / 252 / 254 / 255. Commands and parameters are defined once in `src/definitions.ts`; parsing (`src/args.ts`) and help (`src/help.ts`) come from that table.
- stdout carries only NDJSON lines. Logs go to stderr, and only with `--debug`.
- Server messages are parsed leniently (`z.looseObject`), so new fields and message types pass through instead of failing.
- The socket protocol mirrors bb's `apps/server/src/ws/client-protocol.ts`, `apps/server/src/ws/hub.ts` and `packages/domain/src/change-kinds.ts`; reconnect delays mirror `packages/sdk/src/realtime-client.ts` (1 s, x1.5, at most 30 s).
- Tests use MSW (`ws.link`) to intercept Node's built-in `WebSocket`; an unhandled frame fails the test. Test hosts use reserved domains (`example.test`). Do not put real host names, tailnet URLs or thread ids in the repo.
- From the Nix devShell, run `vp run check` before committing. When `pnpm-lock.yaml` changes, update the `fetchPnpmDeps` hash in `flake.nix` and run `nix build`.
- Commit messages, code comments, test names and documents are written in English.

## Installation

```sh
npm install @conao3/bb-events
npx bb-events --help
```

## Release

Run `gh workflow run release.yml --ref master -f version_bump=patch` from the repository root.
Choose `minor` or `major` for a larger bump. The workflow updates the CLI version, pushes the commit and tag, publishes to npm via OIDC, and creates a GitHub Release.
