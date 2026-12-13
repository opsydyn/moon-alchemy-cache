import { Miniflare } from "miniflare"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  createCheckouts,
  runCommand,
  runMoon,
  runMoonResult,
} from "../../../experiments/moon-fixture.ts"
import { maxArtifactBytes } from "../src/protocol.ts"
import { sha256, storeContract } from "./contract.ts"
import { makeHttpDriver, rawRequest } from "./http.ts"

type Identity = { instance: string; readToken: string; writeToken: string }

const newIdentity = (instance: string): Identity => ({
  instance,
  readToken: randomBytes(32).toString("hex"),
  writeToken: randomBytes(32).toString("hex"),
})

const checkout = await mkdtemp(join(tmpdir(), "moon-cache-local-"))
const own = newIdentity("test-repo")
const other = newIdentity("other-repo")
const secrets = [own.readToken, own.writeToken, other.readToken, other.writeToken]
const { instance, readToken, writeToken } = own

const artifact = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/worker.ts")],
  target: "browser",
})
assert(artifact.success && artifact.outputs[0], "Worker build failed")
const script = await artifact.outputs[0].text()

// Everything the runtime prints and every response it returns is kept, so the
// run can end by proving that no credential appeared in either.
const runtimeOutput: string[] = []
const transcript: string[] = []

const start = (identity: Identity, port?: number) =>
  new Miniflare({
    modules: true,
    script,
    compatibilityDate: "2026-08-06",
    host: "127.0.0.1",
    port,
    r2Buckets: ["CACHE"],
    r2Persist: join(checkout, "r2"),
    bindings: {
      CACHE_INSTANCE: identity.instance,
      CACHE_READ_TOKEN: identity.readToken,
      CACHE_WRITE_TOKEN: identity.writeToken,
    },
    handleRuntimeStdio: (stdout, stderr) => {
      for (const stream of [stdout, stderr]) {
        stream.on("data", (chunk: Buffer) => runtimeOutput.push(chunk.toString("latin1")))
      }
    },
  })

const stage = (name: string) => console.error(`[local] ${name}`)
const text = (value: string) => new TextEncoder().encode(value)
const exists = (path: string) =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    },
  )

// Seed another repository's objects through its own Worker, sharing the bucket.
const victim = text("repository B artifact")
const victimDigest = sha256(victim)
const victimAction = text("repository B action result")
const victimCas = `/${other.instance}/cas/${victimDigest}`
const victimAc = `/${other.instance}/ac/${victimDigest}`
let runtime = start(other)
let endpoint = await runtime.ready
const tenant = makeHttpDriver(() => endpoint, other, transcript)
const cache = makeHttpDriver(() => endpoint, own, transcript)

const fixtureOutput = (parent: string) =>
  readFile(join(parent, "fixture", "packages", "app", "result.txt"))

const fillMoon = async (writer: string) => {
  const result = await runMoonResult("moon", join(writer, "fixture"), writeToken, true)
  assert.equal(result.exitCode, 0, result.logs)
  assert(!result.leaked, "Moon printed the write credential")
  assert(!result.logs.includes("cached from remote"))
  await stat(join(writer, "execution-marker"))
  return fixtureOutput(writer)
}

const restoreMoon = async (reader: string, expected: Uint8Array) => {
  const logs = await runMoon("moon", join(reader, "fixture"), readToken, false)
  assert.match(logs, /cached from remote/)
  assert(!(await exists(join(reader, "execution-marker"))))
  assert.deepEqual(await fixtureOutput(reader), expected)
}

try {
  stage("seed repository B")
  for (const [path, bytes] of [
    [victimCas, victim],
    [victimAc, victimAction],
  ] as const) {
    const seeded = await tenant.call({
      method: "PUT",
      path,
      token: other.writeToken,
      body: bytes,
    })
    assert.equal(seeded.status, 201)
    const readable = await tenant.call({ method: "GET", path, token: other.readToken })
    assert.deepEqual(Buffer.from(readable.bytes), Buffer.from(bytes))
  }
  await runtime.dispose()
  runtime = start(own)
  endpoint = await runtime.ready
  // A bucket handle dies with its runtime, so fetch one from the current runtime.
  const liveBucket = () => runtime.getR2Bucket("CACHE")
  const stored = async (prefix: string) => {
    const bucket = await liveBucket()
    const objects: { key: string; size: number }[] = []
    let cursor: string | undefined
    do {
      const page = await bucket.list({ prefix, cursor })
      // Copy the fields out. Listed objects are proxies bound to the runtime.
      objects.push(...page.objects.map(({ key, size }) => ({ key, size })))
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor !== undefined)
    return objects
  }

  stage("shared storage contract")
  // The shared storage contract, against the production Worker and local R2.
  await storeContract(cache)

  stage("ingress security")
  // /status needs a credential and exposes nothing else.
  assert.equal((await cache.call({ method: "GET", path: "/status", token: readToken })).status, 204)
  const anonymousStatus = await cache.call({ method: "GET", path: "/status" })
  assert.equal(anonymousStatus.status, 401)
  assert.equal(anonymousStatus.header("server-timing"), null)

  // Repository B's objects are present in the shared bucket, yet repository
  // A's credentials cannot reach them, and B's credentials do not work here.
  for (const path of [victimCas, victimAc]) {
    for (const token of [readToken, writeToken]) {
      assert.equal((await cache.call({ method: "GET", path, token })).status, 403)
      assert.equal((await cache.call({ method: "HEAD", path, token })).status, 403)
      const write = await cache.call({ method: "PUT", path, token, body: victim })
      assert.equal(write.status, 403)
    }
    for (const token of [other.readToken, other.writeToken]) {
      assert.equal((await cache.call({ method: "GET", path, token })).status, 401)
    }
  }
  // The same digest under the caller's own repository is simply absent.
  const mirrored = `/${instance}/cas/${victimDigest}`
  const miss = await cache.call({ method: "GET", path: mirrored, token: readToken })
  assert.equal(miss.status, 404)
  assert.match(miss.header("server-timing") ?? "", /^storage;dur=\d+, worker;dur=\d+$/)

  // No spelling of the path crosses into repository B. Each request line is
  // sent verbatim. The PUT carries B's exact bytes, so a digest check alone
  // would not stop it.
  const o = other.instance
  const v = victimDigest
  const spellings = [
    `/${instance}/cas/../../${o}/cas/${v}`,
    `/${instance}/../${o}/cas/${v}`,
    `/${instance}/cas/${v}/../../../${o}/cas/${v}`,
    `/${instance}/./../${o}/cas/${v}`,
    `/${instance}%2f..%2f${o}/cas/${v}`,
    `/${instance}%2F..%2F${o}/cas/${v}`,
    `/${instance}/cas/..%2f..%2f${o}%2fcas%2f${v}`,
    `/${instance}/cas/%2e%2e/%2e%2e/${o}/cas/${v}`,
    `/${instance}/%2e%2e/${o}/cas/${v}`,
    `/${instance}%252f..%252f${o}/cas/${v}`,
    `/${instance}/cas/%252e%252e/%252e%252e/${o}/cas/${v}`,
    `//${o}/cas/${v}`,
    `/${o}//cas/${v}`,
    `/${o}/cas//${v}`,
    `/${o}/cas/${v}/`,
    `/${o}%00/cas/${v}`,
    `/${instance}%00/../${o}/cas/${v}`,
    `/${o}\\cas\\${v}`,
    `/${instance}\\..\\${o}/cas/${v}`,
    `/${o}/cas/${v.toUpperCase()}`,
    `/${o.toUpperCase()}/cas/${v}`,
    `/${o}/CAS/${v}`,
    `/${o}/cas/${v}?instance=${instance}`,
    `/${o}/cas/${v}#/${instance}/cas/${v}`,
    `/${instance}/cas/${v};/../../${o}/cas/${v}`,
    `http://${instance}/${o}/cas/${v}`,
  ]
  const observed: Record<string, number> = {}
  for (const spelling of spellings) {
    for (const path of [spelling, spelling.replaceAll("/cas/", "/ac/")]) {
      for (const [method, token, body] of [
        ["GET", readToken, undefined],
        ["HEAD", readToken, undefined],
        ["PUT", writeToken, victim],
      ] as const) {
        const result = await rawRequest(endpoint, method, path, token, body)
        transcript.push(result.head + result.body)
        const label = `${method} ${result.status}`
        observed[label] = (observed[label] ?? 0) + 1
        // The runtime answers some malformed request lines itself, with no
        // response or a 5xx. Anything but a success or redirect is safe here.
        assert(
          result.status === 0 || result.status >= 400,
          `${method} ${path} returned ${result.status}`,
        )
        assert(!result.body.includes("repository B"), `${method} ${path} disclosed B's bytes`)
      }
    }
  }

  stage("existence probe")
  // Without a valid credential, an existing and a missing artifact look the same.
  const missing = `/${instance}/cas/${sha256(text("never stored"))}`
  const present = `/${instance}/cas/${sha256(text("probe target"))}`
  const seeded = await cache.call({
    method: "PUT",
    path: present,
    token: writeToken,
    body: text("probe target"),
  })
  assert.equal(seeded.status, 201)
  const anonymous = (response: { head: string; body: string }) =>
    response.head
      .split("\r\n")
      .filter((line) => !/^date:/i.test(line))
      .join("\n") + response.body
  for (const method of ["GET", "HEAD", "PUT"]) {
    for (const token of [undefined, other.readToken, "not-a-token", `${readToken}0`]) {
      const body = method === "PUT" ? text("probe target") : undefined
      const [hit, miss] = [
        await rawRequest(endpoint, method, present, token, body),
        await rawRequest(endpoint, method, missing, token, body),
      ]
      assert.equal(hit.status, 401)
      assert.equal(anonymous(hit), anonymous(miss))
    }
  }

  stage("Moon fill and restore")
  // Real Moon: fill, restart the Worker, restore in a clean checkout.
  assert.equal(runCommand(checkout, "moon", ["--version"]), "moon 2.6.5")
  const fixture = await createCheckouts(join(checkout, "moon"), endpoint, instance)
  const produced = await fillMoon(fixture.writerParent)

  const port = Number(endpoint.port)
  await runtime.dispose()
  runtime = start(own, port)
  endpoint = await runtime.ready
  assert.equal((await cache.call({ method: "GET", path: present, token: readToken })).status, 200)
  await restoreMoon(fixture.readerParent, produced)

  const changed = await createCheckouts(
    join(checkout, "changed"),
    endpoint,
    instance,
    "changed workspace input\n",
  )
  const changedBytes = await fillMoon(changed.writerParent)
  assert.notDeepEqual(changedBytes, produced)
  await restoreMoon(changed.readerParent, changedBytes)

  stage("Moon with a read credential in CI")
  // A read credential never uploads, even when Moon is told it runs in CI.
  const readOnly = await createCheckouts(
    join(checkout, "read-only"),
    endpoint,
    instance,
    "read-only writer\n",
  )
  const tamperProof = await stored(`repositories/${instance}/`)
  const attempt = await runMoonResult(
    "moon",
    join(readOnly.writerParent, "fixture"),
    readToken,
    true,
  )
  assert.equal(attempt.exitCode, 0, attempt.logs)
  assert(!attempt.leaked)
  assert(await exists(join(readOnly.writerParent, "execution-marker")))
  assert.deepEqual(await stored(`repositories/${instance}/`), tamperProof)

  stage("Moon recovery")
  // Recovery: the action result survives while its CAS blobs are removed or
  // replaced behind the Worker's back. Moon must not report a restore.
  const casPrefix = `repositories/${instance}/cas/`
  const recover = async (
    name: string,
    tamper: (object: { key: string; size: number }) => Promise<unknown>,
  ) => {
    const scenario = await createCheckouts(
      join(checkout, name),
      endpoint,
      instance,
      `recovery ${name}\n`,
    )
    const before = new Set((await stored(casPrefix)).map((object) => object.key))
    const expected = await fillMoon(scenario.writerParent)
    const added = (await stored(casPrefix)).filter((object) => !before.has(object.key))
    assert(added.length > 0, "the fill stored no CAS objects")
    for (const object of added) await tamper(object)

    const reader = scenario.readerParent
    const result = await runMoonResult("moon", join(reader, "fixture"), readToken, false)
    const ran = await exists(join(reader, "execution-marker"))
    const output = await fixtureOutput(reader).catch(() => null)
    const reportedRestore = result.logs.includes("cached from remote")
    assert(!result.leaked)
    assert(!reportedRestore, `Moon reported a remote restore with ${name}`)
    assert(output === null || output.equals(expected), `Moon accepted wrong bytes with ${name}`)
    // Observed with Moon 2.6.5: it treats both cases as a miss and rebuilds.
    assert.equal(result.exitCode, 0, result.logs)
    assert(ran, `Moon neither restored nor rebuilt with ${name}`)
    assert(output !== null)
    return { exitCode: result.exitCode, rebuilt: ran, tampered: added.length }
  }
  const missingCas = await recover("missing-cas", async ({ key }) =>
    (await liveBucket()).delete(key),
  )
  const corruptCas = await recover("corrupt-cas", async ({ key, size }) =>
    (await liveBucket()).put(key, new Uint8Array(size).fill(0x58)),
  )

  stage("credential-free Moon")
  // Without a credential, the build still works and sends nothing useful.
  const requests: string[] = []
  const recorder = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(
        `${request.method} ${new URL(request.url).pathname} ${
          request.headers.has("authorization") ? "with" : "without"
        } authorization`,
      )
      return new Response(null, { status: 401 })
    },
  })
  let credentialFree: { exitCode: number; ran: boolean; requests: string[] }
  try {
    const anonymousFixture = await createCheckouts(
      join(checkout, "anonymous"),
      recorder.url,
      instance,
      "credential-free build\n",
    )
    const parent = anonymousFixture.readerParent
    const result = await runMoonResult("moon", join(parent, "fixture"), undefined, false)
    credentialFree = {
      exitCode: result.exitCode,
      ran: await exists(join(parent, "execution-marker")),
      requests,
    }
    assert.equal(result.exitCode, 0, result.logs)
    assert(credentialFree.ran)
    assert.equal((await fixtureOutput(parent)).toString(), "credential-free build\n")
    // Observed with Moon 2.6.5: one anonymous status check, then no cache traffic.
    assert.deepEqual(requests, ["GET /status without authorization"])
  } finally {
    await recorder.stop(true)
  }

  stage("Moon above the artifact cap")
  // The output is one byte past the Worker cap. It must not become a readable CAS object.
  const oversized = "x".repeat(maxArtifactBytes + 1)
  const oversizedPath = `/${instance}/cas/${sha256(new TextEncoder().encode(oversized))}`
  assert.equal(
    (await cache.call({ method: "GET", path: oversizedPath, token: readToken })).status,
    404,
  )
  const overFixture = await createCheckouts(
    join(checkout, "oversize"),
    endpoint,
    instance,
    oversized,
  )
  const overResult = await runMoonResult(
    "moon",
    join(overFixture.writerParent, "fixture"),
    writeToken,
    true,
  )
  const overStored = await cache.call({ method: "GET", path: oversizedPath, token: readToken })
  const overOutput = await fixtureOutput(overFixture.writerParent).catch(() => null)
  assert.equal(overStored.status, 404, "an oversized CAS object was published")
  assert(!overResult.logs.includes("cached from remote"))
  assert(!overResult.leaked)
  const oversize = {
    bytes: oversized.length,
    exitCode: overResult.exitCode,
    ran: await exists(join(overFixture.writerParent, "execution-marker")),
    outputBytes: overOutput?.byteLength ?? null,
    stored: overStored.status,
    moon: overResult.logs
      .split("\n")
      .filter((line) => /cache|remote|upload|413|error|warn/i.test(line))
      .slice(0, 12),
  }

  stage("isolation and leak audit")
  // Repository B is untouched, and nothing was stored outside the two prefixes.
  const everything = await stored("")
  const foreign = everything.filter((object) => !object.key.startsWith(`repositories/${instance}/`))
  assert.deepEqual(foreign.map((object) => object.key).sort(), [
    `repositories/${o}/ac/${v}`,
    `repositories/${o}/cas/${v}`,
  ])
  for (const [key, bytes] of [
    [`repositories/${o}/cas/${v}`, victim],
    [`repositories/${o}/ac/${v}`, victimAction],
  ] as const) {
    const object = await (await liveBucket()).get(key)
    assert(object)
    assert.deepEqual(Buffer.from(await object.arrayBuffer()), Buffer.from(bytes))
  }

  // No credential appears in any response or in the runtime's output.
  const emitted = transcript.join("\n") + runtimeOutput.join("")
  for (const secret of secrets) assert(!emitted.includes(secret), "a credential was emitted")

  const accessKeys = [
    "bytes",
    "durationMs",
    "instance",
    "kind",
    "method",
    "outcome",
    "requestId",
    "status",
    "storageMs",
  ]
  const accessLogs = runtimeOutput
    .join("")
    .split("\n")
    .flatMap((line) => {
      const start = line.indexOf("{")
      if (start < 0) return []
      try {
        const parsed = JSON.parse(line.slice(start)) as Record<string, unknown>
        return parsed.outcome === undefined ? [] : [parsed]
      } catch {
        return []
      }
    })
  assert(accessLogs.length > 0, "the Worker wrote no access log")
  for (const event of accessLogs) {
    assert.deepEqual(Object.keys(event).sort(), accessKeys)
    assert(typeof event.storageMs === "number" && event.storageMs >= 0)
    assert(typeof event.durationMs === "number" && event.durationMs >= event.storageMs)
    const serialized = JSON.stringify(event)
    for (const secret of secrets) assert(!serialized.includes(secret))
  }
  const refused = accessLogs.filter((event) => event.status === 413)
  assert.deepEqual(
    refused.map((event) => event.bytes),
    [maxArtifactBytes + 1, maxArtifactBytes + 1],
    `Moon did not retry the oversized upload as two ${maxArtifactBytes + 1}-byte refusals\n${overResult.logs}`,
  )

  console.log(
    JSON.stringify(
      {
        result: "Shared contract, ingress security, and real Moon restore and recovery passed.",
        responses: transcript.length,
        rawPathStatuses: observed,
        missingCas,
        corruptCas,
        credentialFree,
        oversize: {
          ...oversize,
          refusals: refused.map((event) => event.bytes),
        },
        accessLogs: accessLogs.length,
      },
      null,
      2,
    ),
  )
} finally {
  await runtime.dispose()
  await rm(checkout, { recursive: true, force: true })
}
