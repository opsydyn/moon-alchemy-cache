import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"

import { runCommand, runMoonResult } from "../moon-fixture.ts"

const repo = fileURLToPath(new URL("../..", import.meta.url))
const endpoint =
  "https://mooncachedisposable-buildcacheoy6immvcsxhxsm5rbl5gwm4j.opsydyn.workers.dev"
const instance = "opsydyn-moon-cache"
const env = Object.fromEntries(
  (await readFile(new URL("./.env.hosted", import.meta.url), "utf8"))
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

const plain = (value: string) => stripVTControlCharacters(value)
const root = await mkdtemp(join(tmpdir(), "moon-cache-hosted-pilot-"))

const prepare = async (destination: string, nonce: string) => {
  runCommand(root, "git", ["clone", "--local", "--quiet", repo, destination])
  const bundle = join(destination, "packages/cache-worker/scripts/bundle.ts")
  await writeFile(bundle, `${await readFile(bundle, "utf8")}\n// hosted pilot ${nonce}\n`)
  const workspace = join(destination, ".moon/workspace.yml")
  const config = await readFile(workspace, "utf8")
  assert(!config.includes("\nremote:"), "the clone already declares a remote")
  await writeFile(
    workspace,
    `${config.trim()}\nvcs:\n  defaultBranch: main\nremote:\n  api: http\n  host: '${endpoint}'\n  auth:\n    token: MOON_PROBE_TOKEN\n  cache:\n    instanceName: ${instance}\n    localReadOnly: true\n    verifyIntegrity: true\n    retryCount: 1\n`,
  )
  runCommand(destination, "bun", ["install", "--frozen-lockfile", "--ignore-scripts"])
}

const sample = async (checkout: string, token: string, writer: boolean) => {
  const result = await runMoonResult("moon", checkout, token, writer, "cacheWorker:bundle")
  assert.equal(result.exitCode, 0, result.logs)
  assert.equal(result.leaked, false)
  const text = plain(result.logs)
  const task = text
    .split("\n")
    .filter((line) => line.includes("cacheWorker:bundle"))
    .map((line) => line.replace(/^.*cacheWorker:bundle/, "cacheWorker:bundle").trim())
    .find((line) => line.includes("cached") || line.includes("ms,"))
  const output = await readFile(join(checkout, "packages/cache-worker/build/worker.js"))
  const marker = await stat(join(checkout, ".pilot-ran")).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    },
  )
  return {
    task: task ?? "",
    moonTime: /Time:\s+(\S+)/.exec(text)?.[1] ?? null,
    ran: marker,
    outputBytes: output.byteLength,
    outputSha256: createHash("sha256").update(output).digest("hex"),
  }
}

try {
  assert.equal(runCommand(root, "moon", ["--version"]), "moon 2.6.5")
  const runs = []
  for (const nonce of ["1", "2", "3"]) {
    const writer = join(root, nonce, "writer")
    const reader = join(root, nonce, "reader")
    await prepare(writer, nonce)
    await prepare(reader, nonce)
    const cold = await sample(writer, writeToken, true)
    assert.equal(cold.ran, true, cold.task)
    assert.equal(cold.task.includes("cached from remote"), false)
    const local = await sample(writer, writeToken, true)
    assert.equal(local.ran, true)
    const remote = await sample(reader, readToken, false)
    assert.equal(remote.ran, false, remote.task)
    assert.match(remote.task, /cached from remote/)
    assert.equal(remote.outputSha256, cold.outputSha256)
    runs.push({ nonce, cold, local, remote })
  }
  console.log(
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        host: endpoint,
        task: "cacheWorker:bundle",
        runs,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
