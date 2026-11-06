import { Miniflare } from "miniflare"
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createCheckouts, runCommand, runMoon } from "../../../experiments/moon-fixture.ts"

const checkout = await mkdtemp(join(tmpdir(), "moon-cache-local-"))
const readToken = randomBytes(32).toString("hex")
const writeToken = randomBytes(32).toString("hex")
const instance = "test-repo"
const body = "hello cache"
const digest = createHash("sha256").update(body).digest("hex")
const route = `/${instance}/cas/${digest}`
const artifact = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/worker.ts")],
  target: "browser",
})
assert(artifact.success && artifact.outputs[0], "Worker build failed")
const script = await artifact.outputs[0].text()
const start = (port?: number) =>
  new Miniflare({
    modules: true,
    script,
    compatibilityDate: "2026-08-06",
    host: "127.0.0.1",
    port,
    r2Buckets: ["CACHE"],
    r2Persist: join(checkout, "r2"),
    bindings: {
      CACHE_INSTANCE: instance,
      CACHE_READ_TOKEN: readToken,
      CACHE_WRITE_TOKEN: writeToken,
    },
  })

let runtime = start()
let endpoint = await runtime.ready
const send = (
  method: string,
  path: string,
  token?: string,
  payload?: string,
  extra?: HeadersInit,
) => {
  const headers = new Headers(extra)
  if (token) headers.set("authorization", `Bearer ${token}`)
  return fetch(new URL(path, endpoint), { method, headers, body: payload })
}

const fixtureOutput = (checkout: string) =>
  readFile(join(checkout, "fixture", "packages", "app", "result.txt"))

const fillMoon = async (writer: string) => {
  const logs = await runMoon("moon", join(writer, "fixture"), writeToken, true)
  assert(!logs.includes("cached from remote"))
  await stat(join(writer, "execution-marker"))
  return fixtureOutput(writer)
}

const restoreMoon = async (reader: string, expected: Uint8Array) => {
  const logs = await runMoon("moon", join(reader, "fixture"), readToken, false)
  assert.match(logs, /cached from remote/)
  await assert.rejects(stat(join(reader, "execution-marker")), { code: "ENOENT" })
  assert.deepEqual(await fixtureOutput(reader), expected)
}

try {
  assert.equal((await send("GET", route)).status, 401, "unauthenticated reads must be rejected")
  assert.equal((await send("GET", route, readToken)).status, 404)
  assert.equal((await send("PUT", route, readToken, body)).status, 403)
  assert.equal((await send("PUT", route, writeToken, "bad content")).status, 422)
  assert.equal((await send("HEAD", route, readToken)).status, 404)
  assert.equal((await send("PUT", route, writeToken, body)).status, 201)
  assert.equal((await send("PUT", route, writeToken, "bad content")).status, 422)
  assert.equal(await (await send("GET", route, readToken)).text(), body)
  assert.equal((await send("GET", route)).status, 401)
  assert.equal((await send("GET", route.replace(instance, "other-repo"), readToken)).status, 403)
  const head = await send("HEAD", route, readToken)
  assert.equal(head.status, 200)
  assert.equal(head.headers.get("content-length"), String(body.length))
  assert.equal(await head.text(), "")
  assert.equal(
    (await send("GET", route, readToken)).headers.get("cache-control"),
    "private, no-store",
  )
  assert.equal(
    (await send("PUT", route, writeToken, body, { "content-encoding": "gzip" })).status,
    415,
  )

  const action = `/${instance}/ac/${digest}`
  assert.equal((await send("PUT", action, writeToken, "first opaque result")).status, 201)
  assert.equal((await send("PUT", action, writeToken, "replacement")).status, 201)
  assert.equal(await (await send("GET", action, readToken)).text(), "replacement")

  const emptyCas = `/${instance}/cas/${createHash("sha256").digest("hex")}`
  assert.equal((await send("PUT", emptyCas, writeToken, "", { "content-length": "0" })).status, 201)
  assert.equal((await send("GET", emptyCas, readToken)).headers.get("content-length"), "0")

  assert.equal(runCommand(checkout, "moon", ["--version"]), "moon 2.6.5")
  const fixture = await createCheckouts(join(checkout, "moon"), endpoint, instance)
  const produced = await fillMoon(fixture.writerParent)

  const port = Number(endpoint.port)
  await runtime.dispose()
  runtime = start(port)
  endpoint = await runtime.ready
  assert.equal(await (await send("GET", route, readToken)).text(), body)
  assert.equal(await (await send("GET", action, readToken)).text(), "replacement")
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
  console.log(
    "Worker HTTP contract passed. Real Moon restored from persistent R2 after restart and re-cached a changed workspace input.",
  )
} finally {
  await runtime.dispose()
  await rm(checkout, { recursive: true, force: true })
}
