import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout } from "node:timers/promises"

const profile = await mkdtemp(join(tmpdir(), "moon-cache-alchemy-"))
const secret = randomBytes(32).toString("hex")
const processEnv = {
  PATH: process.env.PATH,
  ALCHEMY_HOME: profile,
  MOON_CACHE_PROBE_SECRET: secret,
}
const child = Bun.spawn(
  ["bun", "run", "alchemy", "dev", "--no-input", "--stage", "moon-cache-probe"],
  {
    cwd: import.meta.dir,
    env: processEnv,
    stdout: "pipe",
    stderr: "pipe",
  },
)

let transcript = ""
const collect = async (stream: ReadableStream<Uint8Array>) => {
  const decoder = new TextDecoder()
  for await (const chunk of stream) transcript += decoder.decode(chunk, { stream: true })
}

const logs = Promise.all([collect(child.stdout), collect(child.stderr)])

try {
  let endpoint: URL | undefined
  for (let attempt = 0; attempt < 120; attempt++) {
    const match = /\[ProbeWorker\] ready at (http:\/\/localhost:\d+)/.exec(transcript)
    if (match?.[1]) {
      endpoint = new URL(randomUUID(), match[1])
      break
    }
    if (child.exitCode !== null) break
    await setTimeout(100)
  }

  assert(endpoint, transcript.replaceAll(secret, "[redacted]"))
  const headers = { authorization: `Bearer ${secret}` }
  assert.equal((await fetch(endpoint)).status, 401)
  assert.equal((await fetch(endpoint, { headers })).status, 404)
  assert.equal((await fetch(endpoint, { method: "PUT", headers })).status, 201)
  const result = await fetch(endpoint, { headers })
  assert.equal(result.status, 200)
  assert.equal(await result.text(), "local binding")
  assert(!transcript.includes(secret), "Alchemy exposed the synthetic secret in its logs")
  console.log(
    "Alchemy dev bound the synthetic secret and round-tripped bytes through its local R2 provider.",
  )
} finally {
  child.kill()
  await child.exited
  await logs
  await rm(profile, { recursive: true, force: true })
}
