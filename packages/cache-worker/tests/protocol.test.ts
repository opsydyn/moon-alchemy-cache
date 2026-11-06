import { expect, test } from "bun:test"
import fc from "fast-check"

import { artifactKey, parseTarget } from "../src/protocol.ts"

const instance = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,62}$/)
const digest = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map((bytes) => Buffer.from(bytes).toString("hex"))
const kind = fc.constantFrom<"ac" | "cas">("ac", "cas")

test("canonical Moon paths round-trip without rewriting repository, kind, or key", () => {
  fc.assert(
    fc.property(instance, kind, digest, (name, kind, digest) => {
      expect(parseTarget(`https://cache.invalid/${name}/${kind}/${digest}`)).toEqual({
        _tag: "Artifact",
        instance: name,
        artifact: { kind, digest },
      })
    }),
  )
})

test("dangerous path spellings never parse as an artifact", () => {
  const alias = fc.constantFrom("%2f", "%252f", "%00", ".", "..", "%2e%2e", "\\", "")
  fc.assert(
    fc.property(instance, kind, digest, alias, (name, kind, digest, alias) => {
      const base = "https://cache.invalid"
      for (const path of [
        `/${alias}/${kind}/${digest}`,
        `/${name}/${alias}/${kind}/${digest}`,
        `/${name}/${kind}/${digest}${alias || "/"}`,
        `/${name}/${kind}/${digest}?secret=fixture`,
      ]) {
        expect(parseTarget(base + path)._tag).not.toBe("Artifact")
      }
    }),
  )
})

test("repository and kind partition the same digest", () => {
  fc.assert(
    fc.property(instance, instance, digest, (a, b, digest) => {
      fc.pre(a !== b)
      expect(artifactKey(a, { kind: "cas", digest })).not.toBe(
        artifactKey(b, { kind: "cas", digest }),
      )
      expect(artifactKey(a, { kind: "cas", digest })).not.toBe(
        artifactKey(a, { kind: "ac", digest }),
      )
    }),
  )
})
