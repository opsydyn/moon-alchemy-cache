import { Miniflare } from "miniflare"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"

import { runCommand, runMoonResult } from "../../../experiments/moon-fixture.ts"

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
  outputBytes: number
  http: Exchange[]
}

const runs = 3
const instance = "moon-cache"
const tokenName = "MOON_PROBE_TOKEN"
const readToken = randomBytes(32).toString("hex")
const writeToken = randomBytes(32).toString("hex")
const repo = fileURLToPath(new URL("../../..", import.meta.url))
const root = await mkdtemp(join(tmpdir(), "moon-cache-pilot-"))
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

const prepare = async (destination: string) => {
  runCommand(root, "git", ["clone", "--local", "--quiet", repo, destination])
  await mkdir(join(destination, "packages/cache-worker/scripts"), { recursive: true })
  await copyFile(
    join(repo, "packages/cache-worker/scripts/bundle.ts"),
    join(destination, "packages/cache-worker/scripts/bundle.ts"),
  )
  await copyFile(
    join(repo, "packages/cache-worker/moon.yml"),
    join(destination, "packages/cache-worker/moon.yml"),
  )
  const workspace = join(destination, ".moon/workspace.yml")
  const config = await readFile(workspace, "utf8")
  assert(!config.includes("\nremote:"), "the clone already declares a remote")
  await writeFile(
    workspace,
    `${config.trim()}\nvcs:\n  defaultBranch: main\nremote:\n  api: http\n  host: '${new URL(proxy.url).origin}'\n  auth:\n    token: ${tokenName}\n  cache:\n    instanceName: ${instance}\n    localReadOnly: true\n    verifyIntegrity: true\n    retryCount: 1\n`,
  )
  runCommand(destination, "bun", ["install", "--frozen-lockfile", "--ignore-scripts"])
}

const measure = async (
  checkout: string,
  token: string,
  writer: boolean,
  expected: Sample["mode"],
): Promise<Sample> => {
  current = []
  const result = await runMoonResult("moon", checkout, token, writer, "cacheWorker:bundle")
  assert.equal(result.exitCode, 0, result.logs)
  assert.equal(result.leaked, false)
  const text = plain(result.logs)
  const lines = text.split("\n").filter((line) => line.includes("cacheWorker:bundle"))
  const task = (
    lines.find((line) => line.includes("cached") || line.includes("ms,")) ??
    lines.at(-1) ??
    ""
  )
    .replace(/^.*cacheWorker:bundle/, "cacheWorker:bundle")
    .trim()
  const mode = task.includes("cached from remote")
    ? "remote"
    : task.includes("cached")
      ? "local"
      : "executed"
  assert.equal(mode, expected, text)
  const output = await readFile(join(checkout, "packages/cache-worker/build/worker.js"))
  return {
    mode,
    exitCode: result.exitCode,
    task,
    moonTime: /Time:\s+(\S+)/.exec(text)?.[1] ?? null,
    outputBytes: output.byteLength,
    http: current,
  }
}

const ran = (checkout: string) =>
  stat(join(checkout, ".pilot-ran")).then(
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
    const writer = join(root, `run-${run}`, "writer")
    const reader = join(root, `run-${run}`, "reader")
    await prepare(writer)
    await prepare(reader)
    const cold = await measure(writer, writeToken, true, "executed")
    assert.equal(await ran(writer), true)
    const local = await measure(writer, writeToken, true, "local")
    const remote = await measure(reader, readToken, false, "remote")
    assert.equal(await ran(reader), false)
    const restored = await readFile(join(reader, "packages/cache-worker/build/worker.js"))
    const produced = await readFile(join(writer, "packages/cache-worker/build/worker.js"))
    assert.deepEqual(restored, produced)
    samples.push({ run, cold, local, remote })
  }

  const report = {
    measuredAt: new Date().toISOString(),
    bun: Bun.version,
    moon: "2.6.5",
    task: "cacheWorker:bundle",
    runs: samples,
    note: "The task bundles this repository's Worker. HTTP timings are a loopback proxy, not hosted R2. moonTime is Moon's own pipeline line.",
  }
  await writeFile(join(repo, "docs/pilot.json"), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  proxy.stop(true)
  await runtime.dispose()
  await rm(root, { recursive: true, force: true })
}
