import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import { artifactKey, parseTarget, uploadLength } from "./protocol.ts"
import type { Artifact, RequestFailure } from "./protocol.ts"

export type Principal = { instance: string; scope: "read" | "write" }
export type StorageFailure = { _tag: "IntegrityMismatch" } | { _tag: "StorageUnavailable" }

export type CacheStorePort = {
  get: (key: string) => Effect.Effect<{ body: ReadableStream; size: number } | null, StorageFailure>
  head: (key: string) => Effect.Effect<{ size: number } | null, StorageFailure>
  put: (
    key: string,
    artifact: Artifact,
    body: ReadableStream | null,
    length: number,
  ) => Effect.Effect<void, StorageFailure>
}

export const CacheStore = Context.Service<CacheStorePort>("opsydyn/moon-cache/CacheStore")

type CredentialPort = {
  verify: (value: string | null) => Effect.Effect<Principal, { _tag: "Unauthorized" }>
}

export const CredentialVerifier = Context.Service<CredentialPort>(
  "opsydyn/moon-cache/CredentialVerifier",
)

const response = (status: number, body: BodyInit | null = null, headers?: HeadersInit) => {
  const result = new Headers(headers)
  result.set("cache-control", "private, no-store")
  return new Response(body, { status, headers: result })
}

const artifactHeaders = (size: number) => ({
  "content-type": "application/octet-stream",
  "content-length": String(size),
})

type Failure = RequestFailure | StorageFailure

const errorResponse = (failure: Failure): Response => {
  switch (failure._tag) {
    case "Unauthorized":
      return response(401, null, { "www-authenticate": "Bearer" })
    case "Forbidden":
      return response(403)
    case "InvalidPath":
    case "InvalidDigest":
    case "InvalidLength":
      return response(400)
    case "MethodNotAllowed":
      return response(405, null, { allow: failure.allow })
    case "BlobNotFound":
      return response(404)
    case "LengthRequired":
      return response(411)
    case "SizeLimitExceeded":
      return response(413)
    case "UnsupportedEncoding":
      return response(415)
    case "IntegrityMismatch":
      return response(422)
    case "StorageUnavailable":
      return response(503)
  }
}

const dispatch = (request: Request) =>
  Effect.gen(function* () {
    const credentials = yield* CredentialVerifier
    const principal = yield* credentials.verify(request.headers.get("authorization"))
    const target = parseTarget(request.url)
    if (target._tag === "InvalidPath" || target._tag === "InvalidDigest") {
      return yield* Effect.fail(target)
    }

    const method = request.method
    if (target._tag === "Status") {
      if (method !== "GET" && method !== "HEAD") {
        return yield* Effect.fail({ _tag: "MethodNotAllowed", allow: "GET, HEAD" } as const)
      }
      return response(204)
    }

    if (
      target.instance !== principal.instance ||
      (method === "PUT" && principal.scope !== "write")
    ) {
      return yield* Effect.fail({ _tag: "Forbidden" } as const)
    }

    const key = artifactKey(principal.instance, target.artifact)
    const store = yield* CacheStore

    switch (method) {
      case "GET": {
        const entry = yield* store.get(key)
        return entry
          ? response(200, entry.body, artifactHeaders(entry.size))
          : yield* Effect.fail({ _tag: "BlobNotFound" } as const)
      }
      case "HEAD": {
        const entry = yield* store.head(key)
        return entry
          ? response(200, null, artifactHeaders(entry.size))
          : yield* Effect.fail({ _tag: "BlobNotFound" } as const)
      }
      case "PUT": {
        const length = uploadLength(request)
        if (typeof length !== "number") return yield* Effect.fail(length)
        yield* store.put(key, target.artifact, request.body, length)
        return response(201)
      }
      default:
        return yield* Effect.fail({ _tag: "MethodNotAllowed", allow: "GET, HEAD, PUT" } as const)
    }
  })

export const handle = (request: Request) =>
  dispatch(request).pipe(Effect.catch((failure) => Effect.succeed(errorResponse(failure))))

export const unavailable = () => errorResponse({ _tag: "StorageUnavailable" })
