import { afterAll, afterEach, beforeAll, expect } from "vite-plus/test"
import { server } from "./msw.ts"

const unhandledFrames: unknown[] = []

beforeAll(() => {
  server.listen({
    onUnhandledFrame({ frame }) {
      unhandledFrames.push(frame)
      throw new Error("unhandled MSW frame")
    },
  })
})

afterEach(() => {
  server.resetHandlers()
  const count = unhandledFrames.length
  unhandledFrames.length = 0
  expect(count).toBe(0)
})

afterAll(() => {
  server.close()
})
