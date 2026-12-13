import type {
  R2Bucket,
  ReadableStream as WorkerStream,
  SubtleCrypto as WorkerSubtleCrypto,
} from "@cloudflare/workers-types"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { CacheStore, CredentialVerifier, handle, unavailable } from "./cache.ts"
import type { CacheStorePort, StorageFailure } from "./cache.ts"
import { accessLine, byteCount, outcomeFor } from "./log.ts"
import type { AccessKind } from "./log.ts"
import { isDigest, isInstance, parseTarget } from "./protocol.ts"

type Bindings = {
  CACHE?: R2Bucket
  CACHE_INSTANCE?: string
  CACHE_READ_TOKEN?: string
  CACHE_WRITE_TOKEN?: string
}

const storeUnavailable = (): StorageFailure => ({ _tag: "StorageUnavailable" })

const isBadDigest = (error: unknown): boolean =>
  error instanceof Error && error.message.endsWith("(10037)")

// Both sides use the same native streams in workerd. The declaration packages
// disagree on the reader overloads, so keep this bridge at the R2 boundary.
const workerStream = (body: ReadableStream | null): WorkerStream | null =>
  body === null ? null : (body as ReadableStream & WorkerStream)

const webStream = (body: WorkerStream): ReadableStream => body as WorkerStream & ReadableStream

type Measure = <A>(operation: () => Promise<A>) => Promise<A>

const makeStore = (bucket: R2Bucket, measure: Measure): CacheStorePort => ({
  get: (key) =>
    Effect.tryPromise({
      try: async () => {
        const entry = await measure(() => bucket.get(key))
        return entry === null ? null : { body: webStream(entry.body), size: entry.size }
      },
      catch: storeUnavailable,
    }),
  head: (key) =>
    Effect.tryPromise({ try: () => measure(() => bucket.head(key)), catch: storeUnavailable }),
  put: (key, artifact, body) =>
    Effect.tryPromise({
      try: async () => {
        const result = await measure(() =>
          bucket.put(
            key,
            workerStream(body),
            artifact.kind === "cas" ? { sha256: artifact.digest } : undefined,
          ),
        )
        if (result === null) throw new Error("R2 did not publish the object")
      },
      catch: (error): StorageFailure =>
        artifact.kind === "cas" && isBadDigest(error)
          ? { _tag: "IntegrityMismatch" }
          : storeUnavailable(),
    }),
})

const tokenFrom = (header: string | null): string | undefined =>
  /^[Bb][Ee][Aa][Rr][Ee][Rr] ([a-f0-9]{64})$/.exec(header ?? "")?.[1]

const hasTimingSafeEqual = (
  subtle: SubtleCrypto,
): subtle is SubtleCrypto & Pick<WorkerSubtleCrypto, "timingSafeEqual"> =>
  "timingSafeEqual" in subtle && typeof subtle.timingSafeEqual === "function"

const makeCredentials = ({ CACHE_INSTANCE, CACHE_READ_TOKEN, CACHE_WRITE_TOKEN }: Bindings) => {
  if (
    typeof CACHE_INSTANCE !== "string" ||
    !isInstance(CACHE_INSTANCE) ||
    typeof CACHE_READ_TOKEN !== "string" ||
    !isDigest(CACHE_READ_TOKEN) ||
    typeof CACHE_WRITE_TOKEN !== "string" ||
    !isDigest(CACHE_WRITE_TOKEN)
  ) {
    return undefined
  }
  const encoder = new TextEncoder()
  const subtle = crypto.subtle
  if (!hasTimingSafeEqual(subtle)) return undefined
  const equal = (a: Uint8Array, b: Uint8Array) => subtle.timingSafeEqual(a, b)
  const read = encoder.encode(CACHE_READ_TOKEN)
  const write = encoder.encode(CACHE_WRITE_TOKEN)
  if (equal(read, write)) return undefined

  return Layer.succeed(CredentialVerifier, {
    verify: (header) =>
      Effect.suspend(() => {
        const token = tokenFrom(header)
        if (token === undefined) return Effect.fail({ _tag: "Unauthorized" } as const)
        const bytes = encoder.encode(token)
        const mayRead = equal(bytes, read)
        const mayWrite = equal(bytes, write)
        if (!mayRead && !mayWrite) return Effect.fail({ _tag: "Unauthorized" } as const)
        return Effect.succeed({ instance: CACHE_INSTANCE, scope: mayWrite ? "write" : "read" })
      }),
  })
}

const classified = (url: string): { instance: string | null; kind: AccessKind | null } => {
  const target = parseTarget(url)
  if (target._tag === "Status") return { instance: null, kind: "status" }
  if (target._tag === "Artifact") return { instance: target.instance, kind: target.artifact.kind }
  return { instance: null, kind: null }
}

export default {
  fetch(request: Request, bindings: Bindings): Promise<Response> {
    const started = performance.now()
    let storageMs = 0
    const measure: Measure = async (operation) => {
      const before = performance.now()
      try {
        return await operation()
      } finally {
        storageMs = Math.max(0, Math.round(performance.now() - before))
      }
    }
    const finish = (response: Response) => {
      const durationMs = Math.max(storageMs, Math.round(performance.now() - started))
      // GET measures time to headers, PUT includes consuming the request stream.
      if (response.ok || response.status === 404) {
        response.headers.set("server-timing", `storage;dur=${storageMs}, worker;dur=${durationMs}`)
      }
      const target = classified(request.url)
      // One console line is the local access log. It has no header, token, digest, or body.
      console.log(
        accessLine({
          requestId: crypto.randomUUID(),
          method: request.method,
          instance: target.instance,
          kind: target.kind,
          status: response.status,
          bytes: byteCount(
            request.method,
            response.status,
            request.headers.get("content-length"),
            response.headers.get("content-length"),
          ),
          durationMs,
          storageMs,
          outcome: outcomeFor(request.method, response.status),
        }),
      )
      return response
    }

    const credentials = makeCredentials(bindings)
    if (!credentials || !bindings.CACHE) return Promise.resolve(finish(unavailable()))
    const services = Layer.merge(
      credentials,
      Layer.succeed(CacheStore, makeStore(bindings.CACHE, measure)),
    )
    return Effect.runPromise(Effect.provide(handle(request), services))
      .then(finish)
      .catch(() => finish(unavailable()))
  },
}
