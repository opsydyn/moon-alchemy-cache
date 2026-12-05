import * as Effect from "effect/Effect"

import type { CacheStorePort, StorageFailure } from "./cache.ts"

export type MemoryOperation = "get" | "head" | "put" | "publish"

export type MemoryStoreOptions = {
  // Return a failure to inject it before the named step. "publish" fires after
  // the upload was read and verified, immediately before it becomes readable.
  fault?: (operation: MemoryOperation, key: string) => StorageFailure | undefined
}

const unavailable: StorageFailure = { _tag: "StorageUnavailable" }

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")

// Reads exactly the declared length. A stream that ends early, runs long, or
// errors is a framing failure, which a Worker runtime reports before the store.
const collect = async (
  body: ReadableStream | null,
  length: number,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const bytes = new Uint8Array(length)
  if (body === null) return length === 0 ? bytes : undefined

  const reader = body.getReader()
  let offset = 0
  try {
    for (;;) {
      const chunk: { done: boolean; value?: unknown } = await reader.read()
      if (chunk.done) return offset === length ? bytes : undefined
      if (!(chunk.value instanceof Uint8Array) || offset + chunk.value.length > length) {
        await reader.cancel()
        return undefined
      }
      bytes.set(chunk.value, offset)
      offset += chunk.value.length
    }
  } catch {
    return undefined
  }
}

export const makeMemoryStore = (options: MemoryStoreOptions = {}): CacheStorePort => {
  const entries = new Map<string, Uint8Array<ArrayBuffer>>()

  const guarded = <A>(
    operation: MemoryOperation,
    key: string,
    effect: Effect.Effect<A, StorageFailure>,
  ): Effect.Effect<A, StorageFailure> =>
    Effect.suspend(() => {
      const failure = options.fault?.(operation, key)
      return failure === undefined ? effect : Effect.fail(failure)
    })

  const publish = async (
    key: string,
    digest: string | undefined,
    body: ReadableStream | null,
    length: number,
  ): Promise<StorageFailure | undefined> => {
    const bytes = await collect(body, length)
    if (bytes === undefined) return unavailable
    if (digest !== undefined && hex(await crypto.subtle.digest("SHA-256", bytes)) !== digest) {
      return { _tag: "IntegrityMismatch" }
    }
    const failure = options.fault?.("publish", key)
    if (failure !== undefined) return failure
    entries.set(key, bytes)
    return undefined
  }

  return {
    get: (key) =>
      guarded(
        "get",
        key,
        Effect.sync(() => {
          const bytes = entries.get(key)
          return bytes === undefined
            ? null
            : { body: new Blob([bytes]).stream(), size: bytes.length }
        }),
      ),
    head: (key) =>
      guarded(
        "head",
        key,
        Effect.sync(() => {
          const bytes = entries.get(key)
          return bytes === undefined ? null : { size: bytes.length }
        }),
      ),
    put: (key, artifact, body, length) =>
      guarded(
        "put",
        key,
        Effect.promise(() =>
          publish(key, artifact.kind === "cas" ? artifact.digest : undefined, body, length),
        ).pipe(
          Effect.flatMap((failure) => (failure === undefined ? Effect.void : Effect.fail(failure))),
        ),
      ),
  }
}
