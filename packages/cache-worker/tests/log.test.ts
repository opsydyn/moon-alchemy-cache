import { expect, test } from "bun:test"

import { accessLine, byteCount, outcomeFor } from "../src/log.ts"
import type { AccessEvent } from "../src/log.ts"

const event = (status: number, method = "GET"): AccessEvent => ({
  requestId: "5b0b8f0e-1c3a-4d2e-9f7a-6c5d4e3f2a1b",
  method,
  instance: "test-repo",
  kind: "cas",
  status,
  bytes: byteCount(method, status, "11", "11"),
  durationMs: 4,
  storageMs: 3,
  outcome: outcomeFor(method, status),
})

test("each response maps to one cache outcome", () => {
  expect(outcomeFor("GET", 204)).toBe("health")
  expect(outcomeFor("GET", 200)).toBe("read")
  expect(outcomeFor("HEAD", 200)).toBe("read")
  expect(outcomeFor("GET", 404)).toBe("miss")
  expect(outcomeFor("HEAD", 404)).toBe("miss")
  expect(outcomeFor("PUT", 201)).toBe("write")
  expect(outcomeFor("PUT", 422)).toBe("integrity")
  for (const status of [400, 401, 403, 405, 411, 413, 415, 503]) {
    expect(outcomeFor("PUT", status)).toBe("error")
    expect(outcomeFor("GET", status)).toBe("error")
  }
})

test("an access line names the request and omits the credential and the object key", () => {
  const token = "a".repeat(64)
  const line = accessLine(event(201, "PUT"))
  const parsed = JSON.parse(line) as Record<string, unknown>

  expect(Object.keys(parsed).sort()).toEqual([
    "bytes",
    "durationMs",
    "instance",
    "kind",
    "method",
    "outcome",
    "requestId",
    "status",
    "storageMs",
  ])
  expect(parsed).toEqual({
    requestId: "5b0b8f0e-1c3a-4d2e-9f7a-6c5d4e3f2a1b",
    method: "PUT",
    instance: "test-repo",
    kind: "cas",
    status: 201,
    bytes: 11,
    durationMs: 4,
    storageMs: 3,
    outcome: "write",
  })
  expect(line.includes(token)).toBe(false)
  expect(line.includes("authorization")).toBe(false)
})

test("bytes follow the response on a read and the declared length on a write", () => {
  expect(byteCount("GET", 200, "99", "12")).toBe(12)
  expect(byteCount("HEAD", 200, null, "12")).toBe(12)
  expect(byteCount("PUT", 201, "12", null)).toBe(12)
  expect(byteCount("PUT", 413, "8388609", null)).toBe(8388609)
  expect(byteCount("GET", 404, "12", "0")).toBe(0)
  expect(byteCount("PUT", 401, "not-a-number", null)).toBe(0)
})
