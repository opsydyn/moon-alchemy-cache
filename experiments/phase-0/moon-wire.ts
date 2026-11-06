import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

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
const allowedEnvironment = ["PATH", "HOME", "TMPDIR", "SYSTEMROOT"]
const inherited = Object.fromEntries(
  allowedEnvironment.flatMap((key) => {
    const value = process.env[key]
    return value === undefined ? [] : [[key, value]]
  }),
)

const command = (cwd: string, executable: string, args: string[], env = inherited) => {
  const child = spawnSync(executable, args, { cwd, env, encoding: "utf8" })
  if (child.error || child.status !== 0) {
    const message = (child.error?.message ?? child.stderr + child.stdout).replaceAll(
      credential,
      "[redacted]",
    )
    throw new Error(`${executable} failed in ${cwd}: ${message}`)
  }
  return child.stdout.trim()
}

const run = async (cwd: string, writer: boolean) => {
  const child = Bun.spawn([moon, "run", "app:build"], {
    cwd,
    env: { ...inherited, ...(writer ? { CI: "true" } : {}), MOON_PROBE_TOKEN: credential },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  const logs = (stdout + stderr).replaceAll(credential, "[redacted]")
  if (exitCode !== 0) throw new Error(`Moon failed in ${cwd}: ${logs}`)
  return logs
}

const checkouts = async (source: string) => {
  const app = join(source, "packages", "app")
  const shared = join(source, "packages", "shared")
  await mkdir(join(source, ".moon"), { recursive: true })
  await mkdir(app, { recursive: true })
  await mkdir(shared, { recursive: true })
  await writeFile(
    join(source, ".gitignore"),
    ".moon/cache/\n.moon/docker/\nnode_modules/\nresult.txt\n",
  )
  await writeFile(
    join(source, "package.json"),
    JSON.stringify({
      name: "moon-cache-fixture",
      private: true,
      workspaces: ["packages/*"],
    }),
  )
  await writeFile(
    join(app, "package.json"),
    JSON.stringify({
      name: "@fixture/app",
      private: true,
      dependencies: { "@fixture/shared": "workspace:*" },
    }),
  )
  await writeFile(
    join(shared, "package.json"),
    JSON.stringify({
      name: "@fixture/shared",
      private: true,
      exports: "./index.ts",
    }),
  )
  await writeFile(
    join(shared, "index.ts"),
    'export const output = "synthetic Bun workspace output\\n"\n',
  )
  await writeFile(
    join(app, "build.ts"),
    'import { output } from "@fixture/shared"\n\nawait Bun.write("result.txt", output)\nawait Bun.write("../../../execution-marker", "executed")\n',
  )
  await writeFile(
    join(source, ".moon", "workspace.yml"),
    `projects:\n  app: packages/app\n  shared: packages/shared\nremote:\n  api: http\n  host: '${server.url.origin}'\n  auth:\n    token: MOON_PROBE_TOKEN\n  cache:\n    instanceName: ${instance}\n    localReadOnly: true\n    verifyIntegrity: true\n    retryCount: 1\n`,
  )
  await writeFile(
    join(app, "moon.yml"),
    "dependsOn: [shared]\ntasks:\n  build:\n    command: bun build.ts\n    inputs:\n      - build.ts\n      - /packages/shared/index.ts\n    outputs:\n      - result.txt\n",
  )
  command(source, process.execPath, ["install", "--offline", "--ignore-scripts"])
  command(source, "git", ["init", "-q", "-b", "master"])
  command(source, "git", ["add", "."])
  command(source, "git", [
    "-c",
    "user.name=Moon Probe",
    "-c",
    "user.email=probe@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Synthetic Moon fixture",
  ])

  const writerParent = join(root, "writer")
  const readerParent = join(root, "reader")
  await mkdir(writerParent)
  await mkdir(readerParent)
  command(root, "git", ["clone", "-q", source, join(writerParent, "fixture")])
  command(root, "git", ["clone", "-q", source, join(readerParent, "fixture")])
  for (const checkout of [writerParent, readerParent]) {
    command(join(checkout, "fixture"), process.execPath, [
      "install",
      "--frozen-lockfile",
      "--offline",
      "--ignore-scripts",
    ])
  }
  return { writerParent, readerParent }
}

try {
  const version = command(root, moon, ["--version"])
  const { writerParent, readerParent } = await checkouts(join(root, "source"))
  const writer = join(writerParent, "fixture")
  const reader = join(readerParent, "fixture")
  const writeLog = await run(writer, true)
  const writes = transcript.splice(0)
  failNextCasRead = true
  const readLog = await run(reader, false)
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
