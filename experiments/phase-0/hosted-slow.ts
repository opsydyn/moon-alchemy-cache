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
const iterations = 12000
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

const slowSource = `import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

const iterations = ${iterations}
const block = Buffer.alloc(1024 * 1024, 7)
const hash = createHash("sha256")
for (let i = 0; i < iterations; i++) hash.update(block)
const directory = join(import.meta.dir, "../build")
await mkdir(directory, { recursive: true })
await Bun.write(join(directory, "slow.txt"), hash.digest("hex") + "\\n")
await Bun.write(join(import.meta.dir, "../../../.pilot-ran"), "ran\\n")
`

const plain = (value: string) => stripVTControlCharacters(value)
const root = await mkdtemp(join(tmpdir(), "moon-cache-hosted-slow-"))

const prepare = async (destination: string, nonce: string) => {
  runCommand(root, "git", ["clone", "--local", "--quiet", repo, destination])
  const script = join(destination, "packages/cache-worker/scripts/slow.ts")
  await writeFile(script, `${slowSource}\n// hosted slow ${nonce}\n`)
  const moon = join(destination, "packages/cache-worker/moon.yml")
  await writeFile(
    moon,
    `${await readFile(moon, "utf8")}  slow:\n    command: bun scripts/slow.ts\n    inputs:\n      - scripts/slow.ts\n    outputs:\n      - build/slow.txt\n`,
  )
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
  const started = performance.now()
  const result = await runMoonResult("moon", checkout, token, writer, "cacheWorker:slow")
  const wallMs = Math.round(performance.now() - started)
  assert.equal(result.exitCode, 0, result.logs)
  assert.equal(result.leaked, false)
  const text = plain(result.logs)
  const task = text
    .split("\n")
    .filter((line) => line.includes("cacheWorker:slow"))
    .map((line) => line.replace(/^.*cacheWorker:slow/, "cacheWorker:slow").trim())
    .find((line) => line.includes("cached") || line.includes("ms,"))
  const output = await readFile(join(checkout, "packages/cache-worker/build/slow.txt"))
  const ran = await stat(join(checkout, ".pilot-ran")).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    },
  )
  return {
    task: task ?? "",
    moonTime: /Time:\s+(\S+)/.exec(text)?.[1] ?? null,
    wallMs,
    ran,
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
        task: "cacheWorker:slow",
        iterations,
        runs,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
