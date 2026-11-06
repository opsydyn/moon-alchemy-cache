export const maxArtifactBytes = 8 * 1024 * 1024

export const isInstance = (value: string): boolean =>
  value.length <= 63 && /^[a-z0-9]/.test(value) && !/[^a-z0-9-]/.test(value)
export const isDigest = (value: string): boolean => value.length === 64 && !/[^a-f0-9]/.test(value)

export type Artifact = { kind: "ac" | "cas"; digest: string }
export type Target = { _tag: "Status" } | { _tag: "Artifact"; instance: string; artifact: Artifact }

export type RequestFailure =
  | { _tag: "Unauthorized" }
  | { _tag: "Forbidden" }
  | { _tag: "InvalidPath" }
  | { _tag: "InvalidDigest" }
  | { _tag: "InvalidLength" }
  | { _tag: "LengthRequired" }
  | { _tag: "SizeLimitExceeded" }
  | { _tag: "UnsupportedEncoding" }
  | { _tag: "MethodNotAllowed"; allow: string }
  | { _tag: "BlobNotFound" }

export const parseTarget = (
  url: string,
): Target | Extract<RequestFailure, { _tag: "InvalidPath" | "InvalidDigest" }> => {
  const path = /^https?:\/\/[^/?#]+(\/[^?#]*)$/.exec(url)?.[1]
  if (path === "/status") return { _tag: "Status" }

  const match = /^\/([^/]+)\/(ac|cas)\/([^/]+)$/.exec(path ?? "")
  const instance = match?.[1]
  const kind = match?.[2]
  const digest = match?.[3]

  if (!instance || !isInstance(instance) || (kind !== "ac" && kind !== "cas") || !digest) {
    return { _tag: "InvalidPath" }
  }
  if (!isDigest(digest)) return { _tag: "InvalidDigest" }

  return { _tag: "Artifact", instance, artifact: { kind, digest } }
}

export const artifactKey = (instance: string, { kind, digest }: Artifact): string =>
  `repositories/${instance}/${kind}/${digest}`

type UploadFailure = Extract<
  RequestFailure,
  {
    _tag: "InvalidLength" | "LengthRequired" | "SizeLimitExceeded" | "UnsupportedEncoding"
  }
>

export const uploadLength = (request: Request): number | UploadFailure => {
  const encoding = request.headers.get("content-encoding")
  if (encoding !== null && encoding.toLowerCase() !== "identity") {
    return { _tag: "UnsupportedEncoding" }
  }

  const length = request.headers.get("content-length")
  if (length === null) return { _tag: "LengthRequired" }
  if (!/^\d+$/.test(length)) return { _tag: "InvalidLength" }

  const bytes = Number(length)
  if (bytes > maxArtifactBytes) return { _tag: "SizeLimitExceeded" }
  if (bytes !== 0 && request.body === null) return { _tag: "InvalidLength" }
  return bytes
}
