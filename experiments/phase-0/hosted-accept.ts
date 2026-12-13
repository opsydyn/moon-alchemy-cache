import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { request as httpsRequest } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createCheckouts, runMoonResult } from "../moon-fixture.ts"

const endpoint = new URL(
  "https://mooncachedisposable-buildcacheoy6immvcsxhxsm5rbl5gwm4j.opsydyn.workers.dev",
)
const instance = "opsydyn-moon-cache"
const envFile = new URL("./.env.hosted", import.meta.url)
const env = Object.fromEntries(
  (await readFile(envFile, "utf8"))
    .trim()
    .split("\n")
    .map((line) => {
      const split = line.indexOf("=")
      return [line.slice(0, split), line.slice(split + 1)]
    }),
)
const readToken = env.MOON_CACHE_READ_TOKEN
const writeToken = env.MOON_CACHE_WRITE_TOKEN
assert(readToken && writeToken && readToken !== writeToken)

const sha256 = (body: string) => createHash("sha256").update(body).digest("hex")

const send = async (
  method: string,
  path: string,
  token?: string,
  body?: string,
  headers?: HeadersInit,
) => {
  const requestHeaders = new Headers(headers)
  if (token) requestHeaders.set("authorization", `Bearer ${token}`)
  const response = await fetch(new URL(path, endpoint), {
    method,
    headers: requestHeaders,
    body,
  })
  return {
    status: response.status,
    text: await response.text(),
    cacheControl: response.headers.get("cache-control"),
    contentLength: response.headers.get("content-length"),
  }
}

const oversizedStatus = () =>
  new Promise<number | null>((resolve) => {
    const size = 8 * 1024 * 1024 + 1
    const upload = httpsRequest(new URL(`/${instance}/cas/${"cd".repeat(32)}`, endpoint), {
      method: "PUT",
      headers: {
        authorization: `Bearer ${writeToken}`,
        "content-length": String(size),
      },
    })
    const timer = setTimeout(() => {
      upload.destroy()
      resolve(null)
    }, 60000)
    upload.on("response", (response) => {
      clearTimeout(timer)
      response.resume()
      resolve(response.statusCode ?? null)
    })
    upload.on("error", () => {
      clearTimeout(timer)
      resolve(null)
    })
    const block = Buffer.alloc(64 * 1024, 65)
    let remaining = size
    const write = () => {
      while (remaining > 0) {
        const chunk = block.subarray(0, Math.min(remaining, block.length))
        remaining -= chunk.length
        if (!upload.write(chunk)) {
          upload.once("drain", write)
          return
        }
      }
      upload.end()
    }
    write()
  })

const body = `hosted cache ${Date.now()}\n`
const digest = sha256(body)
const route = `/${instance}/cas/${digest}`
const checkout = await mkdtemp(join(tmpdir(), "moon-cache-hosted-"))

try {
  const anonymous = await send("GET", route)
  assert.equal(anonymous.status, 401)
  assert.equal(anonymous.text, "")

  const missing = await send("GET", route, readToken)
  assert.equal(missing.status, 404)

  const forged = await send("PUT", route, writeToken, "bad content")
  assert.equal(forged.status, 422, "hosted R2 did not reject a bad digest")
  assert.equal((await send("GET", route, readToken)).status, 404)

  const readPut = await send("PUT", route, readToken, body)
  assert.equal(readPut.status, 403)
  assert.equal((await send("GET", route, readToken)).status, 404)

  const written = await send("PUT", route, writeToken, body)
  assert.equal(written.status, 201)
  const read = await send("GET", route, readToken)
  assert.equal(read.status, 200)
  assert.equal(read.text, body)
  assert.equal(read.cacheControl, "private, no-store")
  const head = await send("HEAD", route, readToken)
  assert.equal(head.status, 200)
  assert.equal(head.contentLength, String(body.length))
  assert.equal(head.text, "")

  const other = await send("GET", route.replace(instance, "other-repo"), readToken)
  assert.equal(other.status, 403)
  const again = await send("PUT", route, writeToken, "bad content")
  assert.equal(again.status, 422)
  assert.equal((await send("GET", route, readToken)).text, body)

  const capped = await oversizedStatus()
  assert.equal(capped, 413, "hosted ingress did not return 413 for an 8 MiB + 1 byte upload")
  assert.equal((await send("GET", `/${instance}/cas/${"cd".repeat(32)}`, readToken)).status, 404)

  const fixture = await createCheckouts(
    checkout,
    endpoint,
    instance,
    `hosted moon output ${Date.now()}\n`,
  )
  const filled = await runMoonResult(
    "moon",
    join(fixture.writerParent, "fixture"),
    writeToken,
    true,
  )
  assert.equal(filled.exitCode, 0, filled.logs)
  assert(!filled.leaked)
  assert(!filled.logs.includes("cached from remote"))
  await stat(join(fixture.writerParent, "execution-marker"))
  const produced = await readFile(
    join(fixture.writerParent, "fixture", "packages", "app", "result.txt"),
  )

  const restored = await runMoonResult(
    "moon",
    join(fixture.readerParent, "fixture"),
    readToken,
    false,
  )
  assert.equal(restored.exitCode, 0, restored.logs)
  assert(!restored.leaked)
  assert.match(restored.logs, /cached from remote/)
  await assert.rejects(stat(join(fixture.readerParent, "execution-marker")), { code: "ENOENT" })
  const restoredBytes = await readFile(
    join(fixture.readerParent, "fixture", "packages", "app", "result.txt"),
  )
  assert.deepEqual(restoredBytes, produced)

  console.log(
    JSON.stringify(
      {
        result: "Hosted Worker accepted a private bucket deploy and restored Moon output.",
        url: endpoint.origin,
        anonymous: anonymous.status,
        badDigest: forged.status,
        readOnlyPut: readPut.status,
        otherInstance: other.status,
        oversized: capped,
        moonExit: restored.exitCode,
        outputBytes: produced.byteLength,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(checkout, { recursive: true, force: true })
}
