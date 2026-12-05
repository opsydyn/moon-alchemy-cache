import { Miniflare } from "miniflare"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stripVTControlCharacters } from "node:util"

import { createCheckouts, runCommand, runMoonResult } from "../../../experiments/moon-fixture.ts"

type Exchange = {
  method: string
  path: string
  status: number
  requestBytes: number
  responseBytes: number
  durationMs: number
}

type Sample = {
  mode: "executed" | "local" | "remote"
  exitCode: number
  task: string
  moonTime: string | null
  http: Exchange[]
}

const runs = 3
const instance = "bench-repo"
const readToken = randomBytes(32).toString("hex")
const writeToken = randomBytes(32).toString("hex")
const root = await mkdtemp(join(tmpdir(), "moon-cache-bench-"))
const plain = (value: string) => stripVTControlCharacters(value)

const artifact = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/worker.ts")],
  target: "browser",
})
assert(artifact.success && artifact.outputs[0], "Worker build failed")
const runtime = new Miniflare({
  modules: true,
  script: await artifact.outputs[0].text(),
  compatibilityDate: "2026-08-06",
  host: "127.0.0.1",
  r2Buckets: ["CACHE"],
  r2Persist: join(root, "r2"),
  bindings: {
    CACHE_INSTANCE: instance,
    CACHE_READ_TOKEN: readToken,
    CACHE_WRITE_TOKEN: writeToken,
  },
})

const worker = await runtime.ready
let current: Exchange[] = []
const proxy = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const started = performance.now()
    const path = new URL(request.url).pathname
    const body = request.method === "PUT" ? await request.arrayBuffer() : undefined
    const headers = new Headers(request.headers)
    headers.delete("host")
    const response = await fetch(new URL(path, worker), {
      method: request.method,
      headers,
      body,
    })
    const bytes = new Uint8Array(await response.arrayBuffer())
    current.push({
      method: request.method,
      path,
      status: response.status,
      requestBytes: body?.byteLength ?? 0,
      responseBytes: bytes.byteLength,
      durationMs: Math.round(performance.now() - started),
    })
    return new Response(bytes, { status: response.status, headers: response.headers })
  },
})

const emptyBucket = async () => {
  const bucket = await runtime.getR2Bucket("CACHE")
  let cursor: string | undefined
  do {
    const page = await bucket.list({ cursor })
    for (const object of page.objects) await bucket.delete(object.key)
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor !== undefined)
}

const measure = async (
  checkout: string,
  token: string,
  writer: boolean,
  expected: Sample["mode"],
): Promise<Sample> => {
  current = []
  const result = await runMoonResult("moon", join(checkout, "fixture"), token, writer)
  assert.equal(result.exitCode, 0, result.logs)
  assert.equal(result.leaked, false)
  const text = plain(result.logs)
  const lines = text.split("\n").filter((line) => line.includes("app:build"))
  const task = (
    lines.find((line) => line.includes("cached") || line.includes("ms,")) ??
    lines.at(-1) ??
    ""
  )
    .replace(/^.*app:build/, "app:build")
    .trim()
  const mode = task.includes("cached from remote")
    ? "remote"
    : task.includes("cached")
      ? "local"
      : "executed"
  assert.equal(mode, expected, text)
  return {
    mode,
    exitCode: result.exitCode,
    task: task.trim(),
    moonTime: /Time:\s+(\S+)/.exec(text)?.[1] ?? null,
    http: current,
  }
}

const marker = (parent: string) =>
  stat(join(parent, "execution-marker")).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    },
  )

try {
  assert.equal(runCommand(root, "moon", ["--version"]), "moon 2.6.5")
  const samples = []
  for (let run = 1; run <= runs; run += 1) {
    await emptyBucket()
    const fixture = await createCheckouts(join(root, `run-${run}`), new URL(proxy.url), instance)
    const cold = await measure(fixture.writerParent, writeToken, true, "executed")
    assert.equal(await marker(fixture.writerParent), true)
    const local = await measure(fixture.writerParent, writeToken, true, "local")
    const remote = await measure(fixture.readerParent, readToken, false, "remote")
    assert.equal(await marker(fixture.readerParent), false)
    samples.push({ run, cold, local, remote })
  }

  const report = {
    measuredAt: new Date().toISOString(),
    bun: Bun.version,
    moon: "2.6.5",
    runs: samples,
    note: "HTTP timings are a loopback proxy in front of the local Worker. They are not hosted R2 latencies. moonTime is Moon's own pipeline line.",
  }
  await writeFile(
    join(import.meta.dir, "../../../docs/benchmark.json"),
    JSON.stringify(report, null, 2),
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  proxy.stop(true)
  await runtime.dispose()
  await rm(root, { recursive: true, force: true })
}
