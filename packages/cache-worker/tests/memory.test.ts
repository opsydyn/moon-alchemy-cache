import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { CacheStore, CredentialVerifier, handle } from "../src/cache.ts"
import type { StorageFailure } from "../src/cache.ts"
import { makeMemoryStore } from "../src/memory.ts"
import type { MemoryOperation, MemoryStoreOptions } from "../src/memory.ts"
import { fixtureBytes, sha256, storeContract } from "./contract.ts"
import type { Call, Driver, Exchange } from "./contract.ts"

const instance = "memory-repo"
const readToken = "fixture-read"
const writeToken = "fixture-write"

const credentials = Layer.succeed(CredentialVerifier, {
  verify: (header) =>
    header === `Bearer ${writeToken}`
      ? Effect.succeed({ instance, scope: "write" })
      : header === `Bearer ${readToken}`
        ? Effect.succeed({ instance, scope: "read" })
        : Effect.fail({ _tag: "Unauthorized" } as const),
})

const makeDriver = (options?: MemoryStoreOptions): Driver => {
  const services = Layer.merge(credentials, Layer.succeed(CacheStore, makeMemoryStore(options)))

  const run = async (request: Request): Promise<Exchange> => {
    const response = await Effect.runPromise(Effect.provide(handle(request), services))
    const bytes = new Uint8Array(await response.arrayBuffer())
    return { status: response.status, header: (name) => response.headers.get(name), bytes }
  }

  const headersFor = ({ token, headers }: Pick<Call, "token" | "headers">) => {
    const result = new Headers(headers)
    if (token) result.set("authorization", `Bearer ${token}`)
    return result
  }

  return {
    instance,
    readToken,
    writeToken,
    call: (call) => {
      const headers = headersFor(call)
      const url = `https://cache.invalid${call.path}`
      if (typeof call.framing === "object") {
        headers.set("content-length", String(call.framing.declared))
        return run(new Request(url, { method: call.method, headers, body: new Uint8Array(1) }))
      }
      if (call.body === undefined) return run(new Request(url, { method: call.method, headers }))
      if (call.framing !== "unknown") headers.set("content-length", String(call.body.length))
      const body = Uint8Array.from(call.body)
      return run(new Request(url, { method: call.method, headers, body }))
    },
    interrupt: async (path, token, partial, declared) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(partial)
          controller.error(new Error("connection reset"))
        },
      })
      const headers = headersFor({ token })
      headers.set("content-length", String(declared))
      const request = new Request(`https://cache.invalid${path}`, { method: "PUT", headers, body })
      return (await run(request)).status
    },
  }
}

test("fixture sequence digits cannot be confused with payload bytes", () => {
  const salt = new Uint8Array(16)
  expect(fixtureBytes(salt, 14, Uint8Array.of(49))).not.toEqual(
    fixtureBytes(salt, 141, Uint8Array.of()),
  )
})

test("the memory store satisfies the shared storage contract", async () => {
  await storeContract(makeDriver())
}, 60_000)

test("injected storage failures surface as 503 and never as a miss or a publication", async () => {
  const failing = new Set<MemoryOperation>()
  const outage: StorageFailure = { _tag: "StorageUnavailable" }
  const driver = makeDriver({ fault: (operation) => (failing.has(operation) ? outage : undefined) })
  const bytes = new TextEncoder().encode("fault injection")
  const paths = [`/${instance}/cas/${sha256(bytes)}`, `/${instance}/ac/${"a".repeat(64)}`]
  const put = (path: string) => driver.call({ method: "PUT", path, token: writeToken, body: bytes })
  const status = async (method: string, path: string) =>
    (await driver.call({ method, path, token: readToken })).status

  for (const path of paths) {
    // A failure before or after the upload is read publishes nothing.
    for (const operation of ["put", "publish"] as const) {
      failing.add(operation)
      const failed = await put(path)
      expect(failed.status).toBe(503)
      expect(failed.bytes.length).toBe(0)
      failing.delete(operation)
      expect(await status("GET", path)).toBe(404)
    }

    expect((await put(path)).status).toBe(201)

    // A failed overwrite keeps the earlier object, and read outages are not misses.
    failing.add("publish")
    expect((await put(path)).status).toBe(503)
    failing.delete("publish")
    failing.add("get")
    failing.add("head")
    expect(await status("GET", path)).toBe(503)
    expect(await status("HEAD", path)).toBe(503)
    failing.clear()
    const recovered = await driver.call({ method: "GET", path, token: readToken })
    expect(recovered.status).toBe(200)
    expect(recovered.bytes).toEqual(bytes)
  }
})

test("an upload whose body disagrees with its declared length is never published", async () => {
  const bytes = new TextEncoder().encode("declared length")
  const path = `/${instance}/cas/${sha256(bytes)}`
  for (const declared of [bytes.length - 1, bytes.length + 1]) {
    const store = makeMemoryStore()
    const artifact = { kind: "cas", digest: sha256(bytes) } as const
    const outcome = await Effect.runPromise(
      Effect.result(store.put(path, artifact, new Blob([bytes]).stream(), declared)),
    )
    expect(outcome._tag).toBe("Failure")
    expect(await Effect.runPromise(store.head(path))).toBeNull()
  }
})
