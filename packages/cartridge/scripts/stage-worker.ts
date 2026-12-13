import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const sourceRoot = join(packageRoot, "../cache-worker/src")
const destination = join(packageRoot, "dist/worker")
const files = ["worker.ts", "cache.ts", "protocol.ts", "log.ts"] as const
const allowed = new Set(["./cache.ts", "./protocol.ts", "./log.ts"])

const localImports = (source: string): string[] => {
  const found: string[] = []
  for (const match of source.matchAll(/from "(\.[^"]+)"/g)) {
    const specifier = match[1]
    if (specifier !== undefined) found.push(specifier)
  }
  return found
}

await mkdir(destination, { recursive: true })

for (const file of files) {
  const source = await readFile(join(sourceRoot, file), "utf8")
  for (const specifier of localImports(source)) {
    if (!allowed.has(specifier)) {
      throw new Error(`${file} imports ${specifier}, which the cartridge does not ship`)
    }
  }
  const target = join(destination, file)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, source)
}
