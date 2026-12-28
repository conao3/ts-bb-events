<p align="center"><img src="docs/assets/banner.png" alt="bb-events: streams a bb server's change notifications as NDJSON, one JSON object per line" width="880"></p>
<p align="center"><strong>Stream bb server changes as NDJSON for headless frontends</strong></p>
<p align="center"><a href="https://github.com/conao3/ts-bb-events/actions/workflows/ci.yml"><img src="https://github.com/conao3/ts-bb-events/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/conao3/ts-bb-events" alt="License: Apache-2.0"></a> <a href="package.json"><img src="https://img.shields.io/badge/Node-%3E%3D26.12.0-blue" alt="Node >=26.12.0"></a> <a href="https://github.com/conao3/ts-bb-events/stargazers"><img src="https://img.shields.io/github/stars/conao3/ts-bb-events?style=flat" alt="GitHub stars"></a></p>
<p align="center"><a href="#quick-start">Quick start</a> | <a href="#commands">Commands</a> | <a href="#server-url">Server URL</a> | <a href="#license">License</a></p>
<h1>bb-events</h1>

Headless frontends such as Emacs packages and shell scripts have to poll `bb` repeatedly to detect thread updates or pending approval prompts. `bb-events` is an unofficial Node >=26.12 CLI (`@conao3/bb-events`, v0.4.1) that connects to a `bb` server's realtime WebSocket (`/ws`) and writes change notifications and thread events as NDJSON (one JSON object per line).

## Quick start

Install globally or run directly with `npx`:

```bash
npm install -g @conao3/bb-events
# or
npx @conao3/bb-events changes follow-changes
```

Stream realtime changes instead of polling `bb` in a loop:

```bash
bb-events changes follow-changes \
  --targets "Kind=thread-list Kind=thread-detail,ThreadId=thr_abc"
```

Sample NDJSON output (one JSON object per line):

```json
{"kind":"thread-list","event":"updated","timestamp":"2026-12-28T00:00:00.000Z"}
{"kind":"thread-detail","threadId":"thr_abc","seq":121,"event":"message"}
```

Pipe the stream into `jq`, an Emacs process filter, or any line-oriented consumer.

## Commands

| Command                                                                                                 | Description                                                                        |
| :------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------- |
| `bb-events changes follow-changes [--targets "..."]`                                                    | Stream realtime change notifications for the selected targets as NDJSON            |
| `bb-events threads follow-events --thread-id <id> [--after-seq <n>]`                                    | Follow events for a single thread, optionally resuming after a sequence number     |
| `bb-events interactions resolve-interaction --thread-id <id> --interaction-id <id> --decision <choice>` | Respond to a pending interaction with `allow_once`, `allow_for_session`, or `deny` |

Examples:

```bash
# Follow thread events after sequence 120
bb-events threads follow-events --thread-id thr_abc --after-seq 120

# Approve a pending interaction once
bb-events interactions resolve-interaction \
  --thread-id thr_abc \
  --interaction-id int_123 \
  --decision allow_once
```

## Server URL

`bb-events` resolves the target `bb` server URL in the following precedence order:

1. `--server-url` CLI flag
2. `BB_SERVER_URL` environment variable
3. `serverUrl` in `~/.bb/config.json`
4. Default local address (`http://127.0.0.1:...`)

Example override for a non-default port:

```bash
BB_SERVER_URL=http://127.0.0.1:4100 bb-events changes follow-changes
```

## License

Licensed under the Apache License 2.0. See [LICENSE](LICENSE) for details.
