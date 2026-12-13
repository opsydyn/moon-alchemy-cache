import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url))
const root = await mkdtemp(join(tmpdir(), "moon-cache-consumer-"))
const configurations = [
  { alchemy: "2.0.0-beta.85", effect: "4.1.2" },
  { alchemy: "2.0.0-beta.88", effect: "4.2.1" },
] as const

const run = (command: string, args: string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "inherit" })
    child.on("error", reject)
    child.on("exit", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`))
    })
  })

const outputOf = (command: string, args: string[], cwd: string) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "inherit"] })
    const chunks: Buffer[] = []
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.on("error", reject)
    child.on("exit", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"))
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`))
    })
  })

const source = join(root, "source")

try {
  await mkdir(source)
  await run(
    "rsync",
    [
      "-a",
      "--exclude",
      ".git",
      "--exclude",
      "node_modules",
      "--exclude",
      ".alchemy",
      "--exclude",
      ".env*",
      "--exclude",
      ".dev.vars*",
      "--exclude",
      "dist",
      "--exclude",
      "build",
      "--exclude",
      ".moon/cache",
      `${repoRoot}/`,
      `${source}/`,
    ],
    root,
  )
  await run("git", ["init", "-q", "-b", "main"], source)
  await run("git", ["add", "-A"], source)
  await run(
    "git",
    [
      "-c",
      "user.email=moon-cache@example.com",
      "-c",
      "user.name=moon-cache",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "install fixture",
    ],
    source,
  )
  for (const { alchemy, effect } of configurations) {
    const consumer = join(root, "consumer-" + effect)
    await mkdir(consumer)
    await writeFile(
      join(consumer, "package.json"),
      JSON.stringify(
        {
          name: "moon-cache-consumer",
          private: true,
          type: "module",
          trustedDependencies: ["@opsydyn/moon-cache"],
          dependencies: {
            "@alchemy.run/cloudflare": alchemy,
            "@effect/platform-bun": effect,
            "@effect/platform-node": effect,
            "@opsydyn/moon-cache": `git+file://${source}`,
            alchemy,
            effect,
          },
          devDependencies: { "@types/bun": "1.4.4", typescript: "7.0.2" },
        },
        null,
        2,
      ),
    )
    await writeFile(
      join(consumer, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2024",
            module: "preserve",
            moduleResolution: "bundler",
            allowImportingTsExtensions: true,
            strict: true,
            skipLibCheck: true,
            noEmit: true,
            types: ["bun"],
          },
          include: ["alchemy.run.ts"],
        },
        null,
        2,
      ),
    )
    await writeFile(
      join(consumer, "alchemy.run.ts"),
      `import * as Cloudflare from "@alchemy.run/cloudflare"
import { MoonCache } from "@opsydyn/moon-cache"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"

export default Alchemy.Stack(
  "MoonCacheConsumer",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const cache = yield* MoonCache("BuildCache", {
      instanceName: "opsydyn-moon-cache",
      retentionDays: 7,
      logSampleRate: 0.1,
      readToken: Config.Redacted("MOON_CACHE_READ_TOKEN"),
      writeToken: Config.Redacted("MOON_CACHE_WRITE_TOKEN"),
    })
    return {
      url: cache.url,
      instanceName: cache.instanceName,
      retentionDays: cache.retentionDays,
      instructions: cache.instructions,
    }
  }),
)
`,
    )
    await writeFile(
      join(consumer, "bundle.ts"),
      `import * as Bundle from "alchemy/Bundle"
import { workerEntry } from "@opsydyn/moon-cache"
import * as Effect from "effect/Effect"
import assert from "node:assert/strict"

const output = await Effect.runPromise(
  Bundle.build({ input: workerEntry, platform: "neutral" }),
)
const bundled = output.files.map((file) => String(file.content)).join("\\n")
assert(bundled.includes("10037"), "the bundle is not the production Worker")
assert(!bundled.includes("MOON_CACHE_READ_TOKEN"))
assert(!bundled.includes("MOON_CACHE_WRITE_TOKEN"))
console.log(\`bundled \${output.files.length}\`)
`,
    )

    await run("bun", ["install"], consumer)

    const installed = JSON.parse(
      await readFile(join(consumer, "node_modules/@opsydyn/moon-cache/package.json"), "utf8"),
    ) as {
      name?: string
      exports?: { "."?: string }
      peerDependencies?: Record<string, string>
      dependencies?: Record<string, string>
    }
    assert.equal(installed.name, "@opsydyn/moon-cache")
    assert.equal(installed.exports?.["."], "./packages/cartridge/src/index.ts")
    for (const [name, version] of Object.entries({
      alchemy,
      "@alchemy.run/cloudflare": alchemy,
      effect,
      "@effect/platform-bun": effect,
      "@effect/platform-node": effect,
    })) {
      const range = installed.peerDependencies?.[name]
      assert(range && Bun.semver.satisfies(version, range), name + " missing peer " + version)
    }
    const worker = await readFile(
      join(consumer, "node_modules/@opsydyn/moon-cache/packages/cartridge/dist/worker/worker.ts"),
      "utf8",
    )
    assert(worker.includes("10037"), "prepare did not stage the production Worker")
    for (const extra of ["@moonrepo", "miniflare"]) {
      const installedExtra = join(consumer, "node_modules", extra)
      const found = await access(installedExtra).then(
        () => true,
        () => false,
      )
      assert.equal(found, false, `${extra} was installed into the consumer`)
    }
    for (const specifier of [
      ...Object.values(installed.dependencies ?? {}),
      ...Object.values(installed.peerDependencies ?? {}),
    ]) {
      assert(!specifier.startsWith("workspace:"), specifier)
    }

    const listed = await outputOf("find", ["node_modules", "-name", "package.json"], consumer)
    const versions = new Set<string>()
    for (const path of listed.split("\n").filter((line) => line.endsWith("/effect/package.json"))) {
      const manifest = JSON.parse(await readFile(join(consumer, path), "utf8")) as {
        version: string
      }
      versions.add(manifest.version)
    }
    assert.deepEqual([...versions].sort(), [effect])

    await run("bunx", ["tsc", "--noEmit", "-p", "tsconfig.json"], consumer)
    const bundled = await outputOf("bun", ["bundle.ts"], consumer)
    assert(bundled.includes("bundled "), bundled)
    console.log("Consumer typechecked and bundled the production Worker", { alchemy, effect })
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
