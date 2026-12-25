<p align="center">
  <img src="docs/assets/banner.png" alt="bb-events: streams a bb server's change notifications as NDJSON, one JSON object per line" width="880">
</p>

<p align="center"><strong>Stream bb server changes as NDJSON for headless frontends</strong></p>

<p align="center">
  <a href="https://github.com/conao3/ts-bb-events/actions/workflows/ci.yml"><img src="https://github.com/conao3/ts-bb-events/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/conao3/ts-bb-events" alt="License: Apache-2.0"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node-%3E%3D26.12.0-blue" alt="Node >=26.12.0"></a>
  <a href="https://github.com/conao3/ts-bb-events/stargazers"><img src="https://img.shields.io/github/stars/conao3/ts-bb-events?style=flat" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#usage">Usage</a> |
  <a href="#thread-events">Thread events</a> |
  <a href="#approvals">Approvals</a> |
  <a href="#targets">Targets</a> |
  <a href="#options-and-exit-codes">Options and exit codes</a> |
  <a href="#development">Development</a>
</p>

# bb-events

`bb-events` streams the change notifications and thread events of a [bb](https://github.com/get-bb/bb) server as NDJSON (one JSON object per line). It turns bb into a headless component: an editor, a script, or any other frontend starts one long-lived process, reads its stdout the way an LSP client reads notifications, and fetches details with the `bb` CLI.

This is an unofficial tool. It speaks bb's realtime socket (`/ws`), which bb uses internally and does not document, so a bb release can change it. [get-bb/bb#8300](https://github.com/get-bb/bb/issues/8300) proposes the change notifications as a command of the `bb` CLI itself.

Targets Linux and macOS with Node 26; tested on Linux.

## Installation

```sh
npm install @conao3/bb-events
npx bb-events --help
```

## Usage

```sh
npx bb-events changes follow-changes
```

```text
{"Type":"connected","ServerUrl":"http://127.0.0.1:38886","Targets":[{"Kind":"thread-list"}],"Reconnected":false}
{"Type":"changed","Entity":"thread","Id":"thr_…","Metadata":{"EventTypes":["item/started"],"TimelineSequence":28},"Changes":["events-appended"]}
{"Type":"changed","Entity":"thread","Id":"thr_…","Metadata":{"HasPendingInteraction":true,"ProjectId":"proj_…"},"Changes":["interactions-changed"]}
```

A frontend reacts to the lines like this:

| Line                                                              | What to do                                                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `connected` with `Reconnected: true`                              | Fetch the state again; notifications may have been missed while disconnected                     |
| `changed`, `Changes` has `events-appended`                        | `bb thread log <Id> --json --after-seq <last seq>`                                               |
| `changed`, `Changes` has `interactions-changed`                   | `bb thread interactions list <Id> --json` (`HasPendingInteraction` tells whether one is waiting) |
| `changed`, other `Changes` (`status-changed`, `title-changed`, …) | `bb thread show <Id> --json`                                                                     |
| `disconnected`                                                    | Nothing; with the default `--reconnect` the command reconnects after `ReconnectDelayMs`          |

The `changed` lines are the server's messages with every key converted to PascalCase, so fields that bb adds later pass through.

### Thread events

`threads follow-events` pushes the content, not only the notification. It prints every event of one thread after `--after-seq` (default 0), then each new event as the agent appends it: message and reasoning deltas, command output, file changes, approvals.

```sh
bb-events threads follow-events --thread-id thr_abc --after-seq 120
```

```text
{"Type":"connected","ServerUrl":"…","Targets":[{"Kind":"thread-detail","ThreadId":"thr_abc"}],"Reconnected":false}
{"Type":"event","Event":{"id":"evt_…","seq":121,"type":"item/agentMessage/delta","threadId":"thr_abc","scope":{…},"data":{…}}}
{"Type":"changed","Entity":"thread","Id":"thr_abc","Metadata":{"HasPendingInteraction":true,…},"Changes":["interactions-changed"]}
```

- `Event` is the server's event as `bb thread log --json` returns it, with its keys unchanged.
- Other changes of the thread (status, interactions, title) are printed as `changed` lines; `events-appended` itself is not printed, since the events follow.
- After a reconnect it fetches from the last processed `seq`, recovering missed events without reprinting already processed sequences.
- It fetches events from the server's `GET /api/v1/threads/:id/events` (the route the `bb` CLI uses), at most 100 per request. Dense sequences are fetched up to 8 pages at a time and printed in `seq` order. If a gap makes a prefetched cursor unusable, it resumes from the last confirmed sequence.
- A fetch that fails or takes longer than 30 s is retried after 0.5 s, doubling up to 10 s, without waiting for another notification.
- `provider.env-resolved` events are not printed, since their data holds environment variable values.
- A missing thread prints `{"Type":"error","Status":404,…}` and exits with 254.

### Approvals

`interactions resolve-interaction` answers a pending approval with `allow_once`, `allow_for_session` or `deny`. It sends the same resolution as the bb GUI: `allow_for_session` grants the approval's session grant, and a permission request grants the requested permissions. The `bb` CLI covers `allow_once` (`approve`) and `deny`, but has no `allow_for_session` for command and file-change approvals.

```sh
bb-events interactions resolve-interaction --thread-id thr_abc --interaction-id pint_xyz --decision allow_for_session
```

```text
{"Id":"pint_xyz","ThreadId":"thr_abc","Status":"resolving","Decision":"allow_for_session"}
```

A decision the approval does not offer, and interactions that are not approvals (questions), exit with 252.

### Targets

`--targets` takes shorthand structures separated by spaces (default `Kind=thread-list`):

```sh
bb-events changes follow-changes --targets Kind=thread-list Kind=thread-detail,ThreadId=thr_abc
```

| Kind                                                       | Notifications                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `thread-list`                                              | Every thread; `events-appended` is batched to about one line per second per thread |
| `thread-detail` (`ThreadId`)                               | One thread; every `events-appended` as it happens                                  |
| `project-list`, `project-detail` (`ProjectId`)             | Projects                                                                           |
| `environment-list`, `environment-detail` (`EnvironmentId`) | Environments                                                                       |
| `host-list`, `host-detail` (`HostId`)                      | Machines                                                                           |
| `system`                                                   | Server-wide changes (plugins, settings)                                            |

A structure can also be JSON or `file://<path>`.

### Server

The server URL comes from the first of `--server-url`, `BB_SERVER_URL`, `serverUrl` in `~/.bb/config.json` (the file the `bb` CLI writes), and `http://127.0.0.1:38886`. It accepts `http`, `https`, `ws` and `wss`; HTTP requests and the WebSocket each use the matching scheme. A URL with a user name or password is rejected with 252.

### Options and exit codes

`bb-events help`, `bb-events changes help` and `bb-events changes follow-changes help` print the parameters; `--help` does the same at each level. Parameters follow the subcommand; global options can stand anywhere. Global options: `--output json|text|table` (default `json`; `text` and `table` print tab-separated `Type`, `Entity`, `Id`, `Changes` and the rest as JSON), `--debug` (connection log on stderr), `--version`, `--help`.

Both follow commands accept `--max-events N` to exit with 0 after writing a fixed number of records. `changes follow-changes` counts server notifications, and `threads follow-events` counts only printed thread events. Connection status lines and pongs never count.

The WebSocket has 30 seconds to open. Once open, the CLI sends a ping every 30 seconds, allowing 10 seconds for the pong. An unresponsive socket emits `disconnected` and follows the normal reconnect policy. The CLI waits for stdout writes; if the WebSocket stream backs up beyond its queue limit, it reports an error and exits rather than silently dropping notifications.

| Exit code | Meaning                                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | Finished (help, version, an answered approval, `--max-events` reached), interrupted (SIGINT, SIGTERM, SIGHUP) or stdout closed                            |
| 252       | Invalid command or parameter                                                                                                                              |
| 254       | Server refused the request (missing thread, 400 or 404 on the events route), `resolve-interaction` failed, or the connection closed with `--no-reconnect` |
| 255       | Any other failure                                                                                                                                         |

## Development

```sh
nix develop
vp install
vp run check   # format, lint, type check, tests
node src/cli.ts changes follow-changes --debug
nix build      # the packaged command in ./result/bin/bb-events
```

## License

Apache-2.0

## Release

Run `gh workflow run release.yml --ref master -f version_bump=patch` from the repository root.
Choose `minor` or `major` for a larger bump. The workflow updates the CLI version, pushes the commit and tag, publishes to npm via OIDC, and creates a GitHub Release.
