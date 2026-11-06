import { createHash, randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { createCheckouts, runCommand, runMoon } from "../moon-fixture"

const instance = "moon-cache-probe"
const credential = randomBytes(32).toString("hex")
const cap = 1024 * 1024

type Exchange = {
  method: string
  path: string
  auth: "Bearer" | "missing" | "rejected"
  length: string | null
  transferEncoding: string | null
  bytes: number
  status: number
}

const transcript: Exchange[] = []
const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
let failNextCasRead = false

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  maxRequestBodySize: cap,
  async fetch(request) {
    const path = new URL(request.url).pathname
    const authorization = request.headers.get("authorization")
    const auth =
      authorization === `Bearer ${credential}` ? "Bearer" : authorization ? "rejected" : "missing"
    const entry: Exchange = {
      method: request.method,
      path,
      auth,
      length: request.headers.get("content-length"),
      transferEncoding: request.headers.get("transfer-encoding"),
      bytes: 0,
      status: 500,
    }

    const respond = (status: number, bytes?: Uint8Array<ArrayBuffer>) => {
      entry.status = status
      transcript.push(entry)
      return new Response(bytes ?? null, { status })
    }

    if (auth !== "Bearer") return respond(401)

    const match = /^\/(?:moon-cache-probe\/)?(ac|cas)\/([a-f0-9]{64})$/.exec(path)
    if (!match) return respond(404)

    if (request.method === "PUT") {
      // This recorder uses synthetic data and enforces a small request cap in Bun.
      const bytes = new Uint8Array(await request.arrayBuffer())
      entry.bytes = bytes.length
      if (match[1] === "cas" && hash(bytes) !== match[2]) return respond(400)
      artifacts.set(path, bytes)
      return respond(200)
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const bytes = artifacts.get(path)
      if (!bytes) return respond(404)
      if (request.method === "GET" && match[1] === "cas" && failNextCasRead) {
        failNextCasRead = false
        return respond(503)
      }
      if (request.method === "HEAD") {
        entry.status = 200
        transcript.push(entry)
        return new Response(null, { headers: { "content-length": String(bytes.length) } })
      }
      entry.bytes = bytes.length
      return respond(200, bytes)
    }

    return respond(405)
  },
})

const root = await mkdtemp(join(tmpdir(), "moon-cache-wire-"))
const selected = process.argv[2] ?? "moon"
const moon = selected.includes("/") ? resolve(selected) : selected
try {
  const version = runCommand(root, moon, ["--version"])
  const { writerParent, readerParent } = await createCheckouts(root, server.url, instance)
  const writer = join(writerParent, "fixture")
  const reader = join(readerParent, "fixture")
  const writeLog = await runMoon(moon, writer, credential, true)
  const writes = transcript.splice(0)
  failNextCasRead = true
  const readLog = await runMoon(moon, reader, credential, false)
  const reads = transcript.splice(0)
  const produced = await readFile(join(writer, "packages", "app", "result.txt"))
  const restored = await readFile(join(reader, "packages", "app", "result.txt"))
  await stat(join(writerParent, "execution-marker"))
  const readerRan = await stat(join(readerParent, "execution-marker")).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false
      throw error
    },
  )

  const has = (events: Exchange[], method: string, kind: string) =>
    events.some(
      (event) =>
        event.method === method && event.status === 200 && event.path.includes(`/${kind}/`),
    )
  console.log(
    JSON.stringify(
      { version, writes, reads, readerRan, bytes: restored.length, writeLog, readLog },
      null,
      2,
    ),
  )
  if (
    readerRan ||
    !produced.equals(restored) ||
    !has(writes, "PUT", "ac") ||
    !has(writes, "PUT", "cas") ||
    !has(reads, "GET", "ac") ||
    !has(reads, "GET", "cas") ||
    !reads.some(
      (event) => event.method === "GET" && event.status === 503 && event.path.includes("/cas/"),
    ) ||
    reads.some((event) => event.method === "PUT")
  ) {
    throw new Error("The isolated restore did not demonstrate authenticated AC/CAS HTTP traffic")
  }
} finally {
  await server.stop(true)
  await rm(root, { recursive: true, force: true })
}
