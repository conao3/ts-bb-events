import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { text } from "node:stream/consumers"
import { expect, test } from "vite-plus/test"

// Runs the real process with a real socket and pipe, because they decide how many frames arrive
// before stdout can drain.
test("prints a burst of small notifications that arrives in one socket write", async () => {
  const count = 20_000
  const payload = Buffer.from('{"type":""}')
  const frame = Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  const server = createServer()
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64")
    socket.on("error", () => {})
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    socket.once("data", () => socket.write(Buffer.concat(Array(count).fill(frame))))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("expected a TCP address")
  }
  const cli = spawn(process.execPath, [
    "src/cli.ts",
    "changes",
    "follow-changes",
    "--server-url",
    `http://127.0.0.1:${address.port}`,
    "--max-events",
    String(count),
  ])
  try {
    const [stdout, stderr, [code]] = await Promise.all([
      text(cli.stdout),
      text(cli.stderr),
      once(cli, "exit"),
    ])
    expect(stderr).toBe("")
    expect(code).toBe(0)
    expect(stdout.trimEnd().split("\n")).toHaveLength(count + 1)
  } finally {
    cli.kill()
    server.closeAllConnections()
    server.close()
  }
})
