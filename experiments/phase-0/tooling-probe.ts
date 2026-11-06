import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const directory = await mkdtemp(join(import.meta.dir, ".tooling-"))
const source = join(directory, "fixture.ts")
const project = join(directory, "tsconfig.json")

const run = async (args: string[]) => {
  const child = Bun.spawn(args, { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" })
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { status, output: stdout + stderr }
}

const verifyLanguageServer = async () => {
  const executable = await run(["effect-tsgo", "get-exe-path"])
  assert.equal(executable.status, 0, executable.output)
  const child = Bun.spawn([executable.output.trim(), "--lsp", "--stdio"], {
    cwd: directory,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  const timeout = setTimeout(() => child.kill(), 15_000)
  const output = child.stdout.getReader()
  let pending = Buffer.alloc(0)

  const send = async (message: Record<string, unknown>) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message })
    await child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
    await child.stdin.flush()
  }

  const receive = async (): Promise<unknown> => {
    while (true) {
      const end = pending.indexOf("\r\n\r\n")
      if (end >= 0) {
        const header = pending.subarray(0, end).toString()
        const length = Number(/^content-length:\s*(\d+)/im.exec(header)?.[1])
        assert(Number.isSafeInteger(length), "missing LSP content length")
        if (pending.length >= end + 4 + length) {
          const value: unknown = JSON.parse(pending.subarray(end + 4, end + 4 + length).toString())
          pending = pending.subarray(end + 4 + length)
          return value
        }
      }
      const chunk = await output.read()
      if (chunk.done) throw new Error("Effect LSP exited or timed out")
      pending = Buffer.concat([pending, chunk.value])
    }
  }

  try {
    const rootUri = pathToFileURL(directory).href
    const uri = pathToFileURL(source).href
    const code =
      'import { Effect } from "effect"\n\nexport const task = Effect.gen(function* () {\n  return yield Effect.succeed(1)\n})\n'
    await writeFile(source, code)
    await writeFile(
      project,
      JSON.stringify({
        extends: "../tsconfig.json",
        compilerOptions: {
          plugins: [
            {
              name: "@effect/language-service",
              diagnostics: true,
              diagnosticSeverity: { missingStarInYieldEffectGen: "error" },
            },
          ],
        },
        include: ["fixture.ts"],
      }),
    )
    await send({
      id: 1,
      method: "initialize",
      params: {
        processId: process.pid,
        rootUri,
        capabilities: { textDocument: { diagnostic: { dynamicRegistration: false } } },
        workspaceFolders: [{ uri: rootUri, name: "probe" }],
      },
    })
    while (true) {
      const message = await receive()
      if (typeof message === "object" && message !== null && "id" in message && message.id === 1) {
        assert("result" in message, `Effect LSP initialize failed: ${JSON.stringify(message)}`)
        break
      }
    }
    await send({ method: "initialized", params: {} })
    await send({
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId: "typescript", version: 1, text: code } },
    })
    await send({
      id: 2,
      method: "textDocument/diagnostic",
      params: { textDocument: { uri } },
    })
    let diagnostics: unknown[]
    while (true) {
      const message = await receive()
      if (typeof message !== "object" || message === null) continue
      if ("id" in message && "method" in message) {
        await send({ id: message.id, result: null })
        continue
      }
      if (!("id" in message) || message.id !== 2) continue
      assert("result" in message && typeof message.result === "object" && message.result !== null)
      assert("items" in message.result && Array.isArray(message.result.items))
      diagnostics = message.result.items
      break
    }
    await send({
      id: 3,
      method: "textDocument/codeAction",
      params: {
        textDocument: { uri },
        range: { start: { line: 3, character: 9 }, end: { line: 3, character: 30 } },
        context: { diagnostics },
      },
    })
    while (true) {
      const message = await receive()
      if (typeof message === "object" && message !== null && "id" in message && message.id === 3) {
        assert("result" in message, `Effect LSP codeAction failed: ${JSON.stringify(message)}`)
        assert.match(JSON.stringify(message.result), /yield\*|missingStarInYieldEffectGen/i)
        break
      }
    }
  } finally {
    clearTimeout(timeout)
    child.kill()
    await child.exited
  }
}

try {
  await writeFile(project, JSON.stringify({ extends: "../tsconfig.json", include: ["fixture.ts"] }))
  await writeFile(source, 'import { Effect } from "effect"\n\nEffect.succeed(42)\n')
  const lint = ["effect-tsgo", "oxlint", "--type-aware", "--deny-warnings", source]
  const bad = await run(lint)
  assert.notEqual(bad.status, 0, "floating Effect passed lint")
  assert.match(bad.output, /effecttsgo\(floating-effect\)|effecttsgo\/floating-effect/i)

  await writeFile(
    source,
    'import { Effect } from "effect"\n\nexport const result = Effect.succeed(42)\n',
  )
  const good = await run(lint)
  assert.equal(good.status, 0, good.output)
  const compiled = await run(["tsc", "--noEmit", "-p", project])
  assert.equal(compiled.status, 0, compiled.output)

  await writeFile(
    source,
    'import { z } from "./z"\nimport { Effect } from "effect"\nimport { a } from "./a"\nimport "./side-z"\nimport "./side-a"\n\nexport const first = () => a\n\nexport const second = () => Effect.succeed(z)\n',
  )
  const formatted = await run(["oxfmt", source])
  assert.equal(formatted.status, 0, formatted.output)
  const formattedSource = await readFile(source, "utf8")
  assert.match(formattedSource, /from "effect"\n\nimport/)
  assert(formattedSource.indexOf('from "./a"') < formattedSource.indexOf('from "./z"'))
  assert.match(formattedSource, /import "\.\/side-z"\nimport "\.\/side-a"/)
  assert.match(formattedSource, /export const first[^\n]*\n\nexport const second/)
  const unchanged = await run(["oxfmt", "--check", source])
  assert.equal(unchanged.status, 0, unchanged.output)

  await verifyLanguageServer()
  console.log(
    "Effect LSP quick fix, type-aware Oxlint, strict TypeScript, and Oxfmt spacing and import checks passed.",
  )
} finally {
  await rm(directory, { recursive: true, force: true })
}
