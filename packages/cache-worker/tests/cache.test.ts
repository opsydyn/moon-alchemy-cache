import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { CacheStore, CredentialVerifier, handle } from "../src/cache.ts"

test("auth is checked before touching storage and storage outages remain distinguishable from misses", async () => {
  let lookups = 0
  const unavailable = Effect.fail({ _tag: "StorageUnavailable" } as const)
  const storage = Layer.succeed(CacheStore, {
    get: () =>
      Effect.suspend(() => {
        lookups += 1
        return unavailable
      }),
    head: () => unavailable,
    put: () => unavailable,
  })
  const credentials = Layer.succeed(CredentialVerifier, {
    verify: (header) =>
      header === null
        ? Effect.fail({ _tag: "Unauthorized" } as const)
        : Effect.succeed({ instance: "test-repo", scope: "read" }),
  })
  const services = Layer.merge(storage, credentials)
  const url = `https://cache.invalid/test-repo/cas/${"1".repeat(64)}`
  const run = (request: Request) => Effect.runPromise(Effect.provide(handle(request), services))

  const unauthenticated = await run(new Request(url))
  expect(unauthenticated.status).toBe(401)
  expect(lookups).toBe(0)
  expect(unauthenticated.headers.get("cache-control")).toBe("private, no-store")

  const outage = await run(new Request(url, { headers: { authorization: "fixture" } }))
  expect(outage.status).toBe(503)
  expect(lookups).toBe(1)
  expect(await outage.text()).toBe("")
})
