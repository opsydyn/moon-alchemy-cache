import { spawnSync } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

const allowedEnvironment = ["PATH", "HOME", "TMPDIR", "SYSTEMROOT"]
const inherited = Object.fromEntries(
  allowedEnvironment.flatMap((key) => {
    const value = process.env[key]
    return value === undefined ? [] : [[key, value]]
  }),
)

export const runCommand = (cwd: string, executable: string, args: string[]) => {
  const child = spawnSync(executable, args, { cwd, env: inherited, encoding: "utf8" })
  if (child.error || child.status !== 0) {
    const message = child.error?.message ?? child.stderr + child.stdout
    throw new Error(`${executable} failed in ${cwd}: ${message}`)
  }
  return child.stdout.trim()
}

export const runMoonResult = async (
  moon: string,
  cwd: string,
  credential: string | undefined,
  writer: boolean,
  task = "app:build",
) => {
  const child = Bun.spawn([moon, "run", task], {
    cwd,
    env: {
      ...inherited,
      ...(writer ? { CI: "true" } : {}),
      ...(credential === undefined ? {} : { MOON_PROBE_TOKEN: credential }),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  const raw = stdout + stderr
  if (credential === undefined) return { exitCode, logs: raw, leaked: false }
  return {
    exitCode,
    logs: raw.replaceAll(credential, "[redacted]"),
    leaked: raw.includes(credential),
  }
}

export const runMoon = async (moon: string, cwd: string, credential: string, writer: boolean) => {
  const { exitCode, logs } = await runMoonResult(moon, cwd, credential, writer)
  if (exitCode !== 0) throw new Error(`Moon failed in ${cwd}: ${logs}`)
  return logs
}

export const createCheckouts = async (
  root: string,
  endpoint: URL,
  instance: string,
  output = "synthetic Bun workspace output\n",
) => {
  const source = join(root, "source")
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
  await writeFile(join(shared, "index.ts"), `export const output = ${JSON.stringify(output)}\n`)
  await writeFile(
    join(app, "build.ts"),
    'import { output } from "@fixture/shared"\n\nawait Bun.write("result.txt", output)\nawait Bun.write("../../../execution-marker", "executed")\n',
  )
  await writeFile(
    join(source, ".moon", "workspace.yml"),
    `projects:\n  app: packages/app\n  shared: packages/shared\nremote:\n  api: http\n  host: '${endpoint.origin}'\n  auth:\n    token: MOON_PROBE_TOKEN\n  cache:\n    instanceName: ${instance}\n    localReadOnly: true\n    verifyIntegrity: true\n    retryCount: 1\n`,
  )
  await writeFile(
    join(app, "moon.yml"),
    "dependsOn: [shared]\ntasks:\n  build:\n    command: bun build.ts\n    inputs:\n      - build.ts\n      - /packages/shared/index.ts\n    outputs:\n      - result.txt\n",
  )
  runCommand(source, process.execPath, ["install", "--offline", "--ignore-scripts"])
  runCommand(source, "git", ["init", "-q", "-b", "master"])
  runCommand(source, "git", ["add", "."])
  runCommand(source, "git", [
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
  runCommand(root, "git", ["clone", "-q", source, join(writerParent, "fixture")])
  runCommand(root, "git", ["clone", "-q", source, join(readerParent, "fixture")])
  for (const checkout of [writerParent, readerParent]) {
    runCommand(join(checkout, "fixture"), process.execPath, [
      "install",
      "--frozen-lockfile",
      "--offline",
      "--ignore-scripts",
    ])
  }
  return { writerParent, readerParent }
}
