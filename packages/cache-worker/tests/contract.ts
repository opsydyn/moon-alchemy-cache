import fc from "fast-check"
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"

import { maxArtifactBytes } from "../src/protocol.ts"

export type Exchange = {
  status: number
  header: (name: string) => string | null
  bytes: Uint8Array
}

export type Call = {
  method: string
  path: string
  token?: string
  body?: Uint8Array
  headers?: Record<string, string>
  // "unknown" sends the body without a declared length. A declared length sends
  // only the request head, so an early rejection can be observed.
  framing?: "unknown" | { declared: number }
}

export type Driver = {
  instance: string
  readToken: string
  writeToken: string
  call: (call: Call) => Promise<Exchange>
  // Declares `declared` bytes, delivers only `partial`, then aborts the upload.
  // Resolves to the response status, or null when the transport gave none.
  interrupt: (
    path: string,
    token: string,
    partial: Uint8Array,
    declared: number,
  ) => Promise<number | null>
}

// Expected digests come from node:crypto, independently of the store under test.
export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex")

const concat = (...parts: Uint8Array[]): Uint8Array => Buffer.concat(parts)

const flip = (bytes: Uint8Array, index: number): Uint8Array => {
  const copy = Uint8Array.from(bytes)
  copy[index % copy.length] = (copy[index % copy.length] ?? 0) ^ 0x01
  return copy
}

export const fixtureBytes = (salt: Uint8Array, sequence: number, bytes: Uint8Array) =>
  concat(salt, Buffer.from(String(sequence) + ":"), bytes)

const payload = fc.uint8Array({ maxLength: 2048 })

// One behavioural contract for every storage adapter, driven through the cache
// request handler. Each invocation salts its data, so it can run repeatedly
// against a store that keeps earlier objects.
export const storeContract = async (driver: Driver, numRuns = 20): Promise<void> => {
  const { instance, readToken, writeToken, call } = driver
  const salt = randomBytes(16)
  let sequence = 0
  const fresh = (bytes: Uint8Array) => fixtureBytes(salt, sequence++, bytes)
  const casPath = (bytes: Uint8Array) => `/${instance}/cas/${sha256(bytes)}`
  const acPath = (key: string) => `/${instance}/ac/${key}`
  const read = (path: string) => call({ method: "GET", path, token: readToken })
  const head = (path: string) => call({ method: "HEAD", path, token: readToken })
  const write = (path: string, body: Uint8Array) =>
    call({ method: "PUT", path, token: writeToken, body })

  const expectStored = async (path: string, bytes: Uint8Array) => {
    const got = await read(path)
    assert.equal(got.status, 200)
    assert.deepEqual(Buffer.from(got.bytes), Buffer.from(bytes))
    assert.equal(got.header("content-length"), String(bytes.length))
    assert.equal(got.header("content-type"), "application/octet-stream")
    assert.equal(got.header("cache-control"), "private, no-store")
    const meta = await head(path)
    assert.equal(meta.status, 200)
    assert.equal(meta.header("content-length"), String(bytes.length))
    assert.equal(meta.bytes.length, 0)
  }

  const expectAbsent = async (path: string) => {
    const got = await read(path)
    assert.equal(got.status, 404)
    assert.equal(got.bytes.length, 0, "a miss must not carry a body")
    assert.equal((await head(path)).status, 404)
  }

  // CAS preserves arbitrary bytes, is idempotent, and stays immutable.
  await fc.assert(
    fc.asyncProperty(payload, fc.nat(), async (arbitrary, index) => {
      const bytes = fresh(arbitrary)
      const path = casPath(bytes)
      await expectAbsent(path)
      assert.equal((await write(path, bytes)).status, 201)
      await expectStored(path, bytes)
      assert.equal((await write(path, bytes)).status, 201)
      assert.equal((await write(path, flip(bytes, index))).status, 422)
      await expectStored(path, bytes)
    }),
    { numRuns },
  )

  // A body that does not hash to its key is never published.
  await fc.assert(
    fc.asyncProperty(
      payload,
      fc.nat(),
      fc.constantFrom("flip", "truncate", "extend"),
      async (arbitrary, index, damage) => {
        const bytes = fresh(arbitrary)
        const path = casPath(bytes)
        const damaged =
          damage === "flip"
            ? flip(bytes, index)
            : damage === "truncate"
              ? bytes.subarray(0, bytes.length - 1)
              : concat(bytes, Uint8Array.of(index % 256))
        assert.equal((await write(path, damaged)).status, 422)
        await expectAbsent(path)
      },
    ),
    { numRuns },
  )

  // AC keys are independent of their payload and may be overwritten.
  await fc.assert(
    fc.asyncProperty(payload, payload, async (first, second) => {
      const key = sha256(fresh(Uint8Array.of()))
      const path = acPath(key)
      await expectAbsent(path)
      assert.equal((await write(path, first)).status, 201)
      await expectStored(path, first)
      assert.equal((await write(path, second)).status, 201)
      await expectStored(path, second)
      await expectAbsent(`/${instance}/cas/${key}`)
    }),
    { numRuns },
  )

  // Arbitrary operation sequences agree with a simple model.
  type Step =
    | { op: "putCas"; blob: number }
    | { op: "putBadCas"; blob: number }
    | { op: "putAc"; key: number; blob: number }
    | { op: "check" }
  const slot = fc.nat({ max: 2 })
  const step: fc.Arbitrary<Step> = fc.oneof(
    fc.record({ op: fc.constant("putCas" as const), blob: slot }),
    fc.record({ op: fc.constant("putBadCas" as const), blob: slot }),
    fc.record({ op: fc.constant("putAc" as const), key: slot, blob: slot }),
    fc.record({ op: fc.constant("check" as const) }),
  )
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 12 }), async (steps) => {
      const blobs = [0, 1, 2].map((index) => fresh(Uint8Array.of(index)))
      const actions = [0, 1, 2].map(() => sha256(fresh(Uint8Array.of())))
      const model = new Map<string, Uint8Array>()
      const paths = [
        ...blobs.map(casPath),
        ...actions.map(acPath),
        ...actions.map((key) => `/${instance}/cas/${key}`),
      ]
      const check = async () => {
        for (const path of paths) {
          const expected = model.get(path)
          await (expected ? expectStored(path, expected) : expectAbsent(path))
        }
      }
      for (const current of steps) {
        if (current.op === "check") {
          await check()
          continue
        }
        const blob = blobs[current.blob]
        assert(blob)
        if (current.op === "putAc") {
          const key = actions[current.key]
          assert(key)
          assert.equal((await write(acPath(key), blob)).status, 201)
          model.set(acPath(key), blob)
        } else if (current.op === "putCas") {
          assert.equal((await write(casPath(blob), blob)).status, 201)
          model.set(casPath(blob), blob)
        } else {
          assert.equal((await write(casPath(blob), flip(blob, 0))).status, 422)
        }
      }
      await check()
    }),
    { numRuns },
  )

  // The empty object is a valid CAS entry.
  const empty = Uint8Array.of()
  assert.equal((await write(casPath(empty), empty)).status, 201)
  await expectStored(casPath(empty), empty)

  // Concurrent writers to one digest: valid ones succeed, invalid ones fail,
  // and readers only ever see the valid bytes.
  for (const phase of ["absent", "existing"]) {
    const bytes = fresh(Buffer.from(`race ${phase}`))
    const path = casPath(bytes)
    if (phase === "existing") assert.equal((await write(path, bytes)).status, 201)
    const statuses = await Promise.all([
      write(path, bytes),
      write(path, flip(bytes, 3)),
      write(path, bytes),
      write(path, flip(bytes, 7)),
    ])
    assert.deepEqual(
      statuses.map((result) => result.status),
      [201, 422, 201, 422],
    )
    await expectStored(path, bytes)
  }

  // Scope: reads need a credential, writes need the write credential, and a
  // denied write leaves the store unchanged.
  const guarded = fresh(Buffer.from("guarded"))
  const guardedPath = casPath(guarded)
  const denied = await call({ method: "PUT", path: guardedPath, token: readToken, body: guarded })
  assert.equal(denied.status, 403)
  assert.equal((await call({ method: "PUT", path: guardedPath, body: guarded })).status, 401)
  await expectAbsent(guardedPath)
  const action = acPath(sha256(fresh(Uint8Array.of())))
  assert.equal((await write(action, Buffer.from("trusted"))).status, 201)
  const overwrite = { method: "PUT", path: action, body: Buffer.from("poisoned") }
  assert.equal((await call({ ...overwrite, token: readToken })).status, 403)
  assert.equal((await call(overwrite)).status, 401)
  await expectStored(action, Buffer.from("trusted"))
  assert.equal((await call({ method: "GET", path: action })).status, 401)
  assert.equal((await call({ method: "DELETE", path: action, token: writeToken })).status, 405)
  await expectStored(action, Buffer.from("trusted"))

  // A credential is bound to its repository, whatever instance the path names.
  const elsewhere = `/not-${instance}`.slice(0, 64) + `/ac/${sha256(guarded)}`
  for (const token of [readToken, writeToken]) {
    assert.equal((await call({ method: "GET", path: elsewhere, token })).status, 403)
    assert.equal((await call({ method: "HEAD", path: elsewhere, token })).status, 403)
    const crossed = await call({ method: "PUT", path: elsewhere, token, body: guarded })
    assert.equal(crossed.status, 403)
  }
  await expectAbsent(`/${instance}/ac/${sha256(guarded)}`)

  // Framing: unknown lengths and unsupported encodings are refused unpublished.
  const framed = fresh(Buffer.from("framed"))
  const framedPath = casPath(framed)
  const unknown = await call({
    method: "PUT",
    path: framedPath,
    token: writeToken,
    body: framed,
    framing: "unknown",
  })
  assert.equal(unknown.status, 411)
  const encoded = await call({
    method: "PUT",
    path: framedPath,
    token: writeToken,
    body: framed,
    headers: { "content-encoding": "gzip" },
  })
  assert.equal(encoded.status, 415)
  await expectAbsent(framedPath)

  // An upload that stops short of its declared length is never published.
  const cut = fresh(Buffer.from("interrupted artifact"))
  const cutStatus = await driver.interrupt(casPath(cut), writeToken, cut.subarray(0, 5), cut.length)
  assert(cutStatus === null || cutStatus >= 500, `interrupted upload returned ${cutStatus}`)
  await expectAbsent(casPath(cut))
  const cutAction = acPath(sha256(fresh(Uint8Array.of())))
  const cutActionStatus = await driver.interrupt(
    cutAction,
    writeToken,
    cut.subarray(0, 5),
    cut.length,
  )
  assert(cutActionStatus === null || cutActionStatus >= 500)
  await expectAbsent(cutAction)

  // Size cap: the limit itself is accepted, one byte more is refused up front.
  const largest = new Uint8Array(maxArtifactBytes).fill(65)
  largest.set(salt)
  assert.equal((await write(casPath(largest), largest)).status, 201)
  const stored = await head(casPath(largest))
  assert.equal(stored.header("content-length"), String(maxArtifactBytes))
  const fetched = await read(casPath(largest))
  assert.equal(sha256(fetched.bytes), sha256(largest))
  const oversize = `/${instance}/cas/${sha256(fresh(Buffer.from("oversize")))}`
  const refused = await call({
    method: "PUT",
    path: oversize,
    token: writeToken,
    framing: { declared: maxArtifactBytes + 1 },
  })
  assert.equal(refused.status, 413)
  await expectAbsent(oversize)
}
