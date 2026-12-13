import { expect, test } from "bun:test"
import fc from "fast-check"

import { isInstance, maxArtifactBytes as workerCap } from "../../cache-worker/src/protocol.ts"
import { isInstanceName, maxArtifactBytes, planMoonCache } from "../src/plan.ts"

const token = "a".repeat(64)

test("the cartridge instance rule matches the Worker", () => {
  fc.assert(
    fc.property(fc.string(), (value) => {
      expect(isInstanceName(value)).toBe(isInstance(value))
    }),
  )
})

test("the published artifact cap is the Worker cap", () => {
  expect(maxArtifactBytes).toBe(workerCap)
})

test("a ready plan describes expiry and scope without a token", () => {
  const plan = planMoonCache({ instanceName: "opsydyn-moon-cache" })
  expect(plan).toEqual({
    _tag: "Ready",
    instanceName: "opsydyn-moon-cache",
    retentionDays: 7,
    maxAge: 7 * 24 * 60 * 60,
    instructions: [
      "Point Moon at the returned cache URL for opsydyn-moon-cache.",
      "Objects expire 7 days after they are written.",
      `The Worker rejects artifacts larger than ${maxArtifactBytes} bytes.`,
      "Bind the read token and the write token as Worker secrets.",
      "Use the read token for restores and the write token from protected CI.",
    ].join(" "),
  })
  expect(plan._tag === "Ready" && plan.instructions.includes(token)).toBe(false)
})

test("invalid names and retention never become a plan", () => {
  expect(planMoonCache({ instanceName: "../other" })._tag).toBe("InvalidInstance")
  expect(planMoonCache({ instanceName: "opsydyn-moon-cache", retentionDays: 0 })._tag).toBe(
    "InvalidRetention",
  )
  const custom = planMoonCache({ instanceName: "opsydyn-moon-cache", retentionDays: 3 })
  expect(custom._tag === "Ready" && custom.maxAge).toBe(3 * 24 * 60 * 60)
})

test("log sampling is optional and validates the full probability range", () => {
  const instanceName = "mleko"
  for (const logSampleRate of [-1, 1.01, NaN, Infinity]) {
    expect(planMoonCache({ instanceName, logSampleRate })._tag).toBe("InvalidLogSampleRate")
  }
  for (const logSampleRate of [0, 0.1, 1]) {
    const plan = planMoonCache({ instanceName, logSampleRate })
    expect(plan._tag === "Ready" && plan.observability).toEqual({
      enabled: true,
      logs: { enabled: true, invocationLogs: false, headSamplingRate: logSampleRate },
    })
  }
})
