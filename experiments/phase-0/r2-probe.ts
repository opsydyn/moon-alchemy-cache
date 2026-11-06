import { Miniflare } from "miniflare"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { request } from "node:http"
import { setTimeout } from "node:timers/promises"

const maxBytes = 8 * 1024 * 1024
const sha256 = (body: Uint8Array) => createHash("sha256").update(body).digest("hex")
const worker = await Bun.build({
  entrypoints: [import.meta.dir + "/r2-worker.ts"],
  target: "browser",
})
if (!worker.success || !worker.outputs[0]) throw new Error("R2 probe Worker build failed")

const runtime = new Miniflare({
  modules: true,
  script: await worker.outputs[0].text(),
  compatibilityDate: "2026-08-06",
  host: "127.0.0.1",
  r2Buckets: ["CACHE"],
})

try {
  const url = await runtime.ready
  const endpoint = (key: string) => new URL(key, url)
  const head = (key: string) => fetch(endpoint(key), { method: "HEAD" })
  const read = async (key: string) => {
    const response = await fetch(endpoint(key))
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) }
  }

  const beginUpload = (key: string, length?: number) => {
    const upload = request(endpoint(key), {
      method: "PUT",
      headers:
        length === undefined
          ? { "transfer-encoding": "chunked" }
          : { "content-length": String(length) },
    })
    const status = new Promise<number | null>((resolve, reject) => {
      upload.on("response", (response) => {
        response.resume()
        resolve(response.statusCode ?? null)
      })
      upload.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNRESET") resolve(null)
        else reject(error)
      })
    })
    return { upload, status }
  }

  const put = (key: string, body: Uint8Array, length: number | undefined = body.length) => {
    const { upload, status } = beginUpload(key, length)
    upload.end(body)
    return status
  }

  const bytes = new TextEncoder().encode("complete artifact")
  const bad = new Uint8Array(bytes.length)
  const key = sha256(bytes)

  assert.equal(await put(key, bad), 422, "wrong digest was accepted")
  assert.equal((await head(key)).status, 404, "wrong digest was published")

  const paused = beginUpload(key, bytes.length)
  paused.upload.write(bytes.subarray(0, 5))
  await setTimeout(60)
  assert.equal((await read(key)).status, 404)
  assert.equal((await head(key)).status, 404)
  paused.upload.end(bytes.subarray(5))
  assert.equal(await paused.status, 201)
  assert.deepEqual((await read(key)).bytes, bytes)
  assert.equal((await head(key)).headers.get("content-length"), String(bytes.length))

  const racingBytes = new TextEncoder().encode("second artifact")
  const racingKey = sha256(racingBytes)
  for (const phase of ["absent", "existing"]) {
    if (phase === "absent") assert.equal((await head(racingKey)).status, 404)
    const race = await Promise.all([
      put(racingKey, racingBytes),
      put(racingKey, new Uint8Array(racingBytes.length)),
    ])
    assert.deepEqual(race, [201, 422])
    assert.deepEqual((await read(racingKey)).bytes, racingBytes)
  }

  const interruptedBytes = new TextEncoder().encode("interrupted artifact")
  const interruptedKey = sha256(interruptedBytes)
  const interrupted = beginUpload(interruptedKey, interruptedBytes.length)
  interrupted.upload.write(interruptedBytes.subarray(0, 5))
  await setTimeout(60)
  interrupted.upload.destroy()
  assert.equal(await interrupted.status, null)
  assert.equal((await head(interruptedKey)).status, 404)

  const unknown = beginUpload(interruptedKey)
  unknown.upload.end(interruptedBytes)
  assert.equal(await unknown.status, 411)
  assert.equal((await head(interruptedKey)).status, 404)

  for (const size of [maxBytes - 1, maxBytes, maxBytes + 1]) {
    const block = new Uint8Array(64 * 1024).fill(65)
    const chunks = function* () {
      for (let remaining = size; remaining > 0; remaining -= block.length) {
        yield block.subarray(0, Math.min(remaining, block.length))
      }
    }
    const hash = createHash("sha256")
    for (const chunk of chunks()) hash.update(chunk)
    const expected = hash.digest("hex")
    const { upload, status } = beginUpload(expected, size)
    if (size > maxBytes) {
      upload.flushHeaders()
      assert.equal(await status, 413)
      upload.end()
      assert.equal((await head(expected)).status, 404)
      continue
    }
    for (const chunk of chunks()) {
      await new Promise<void>((resolve, reject) => {
        upload.write(chunk, (error) => (error ? reject(error) : resolve()))
      })
    }
    upload.end()
    assert.equal(await status, 201)
    assert.equal((await head(expected)).headers.get("content-length"), String(size))
  }

  console.log(
    "Local workerd/R2 passed checksum, in-flight visibility, concurrent good/bad writes, interruption, unknown length, and 8 MiB cap boundaries.",
  )
} finally {
  await runtime.dispose()
}
