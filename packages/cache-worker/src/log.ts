export type AccessKind = "ac" | "cas" | "status"

export type AccessOutcome = "health" | "read" | "miss" | "write" | "integrity" | "error"

export type AccessEvent = {
  requestId: string
  method: string
  instance: string | null
  kind: AccessKind | null
  status: number
  bytes: number
  durationMs: number
  storageMs: number
  outcome: AccessOutcome
}

const digits = (value: string | null): number => {
  if (value === null || !/^\d+$/.test(value)) return 0
  const bytes = Number(value)
  return Number.isSafeInteger(bytes) ? bytes : 0
}

export const outcomeFor = (method: string, status: number): AccessOutcome => {
  if (status === 204) return "health"
  if (status === 422) return "integrity"
  if (method === "PUT" && status === 201) return "write"
  if ((method === "GET" || method === "HEAD") && status === 200) return "read"
  if ((method === "GET" || method === "HEAD") && status === 404) return "miss"
  return "error"
}

export const byteCount = (
  method: string,
  status: number,
  requestLength: string | null,
  responseLength: string | null,
): number => {
  if (status === 200 && (method === "GET" || method === "HEAD")) return digits(responseLength)
  if (method === "PUT") return digits(requestLength)
  return 0
}

export const accessLine = (event: AccessEvent): string => JSON.stringify(event)
