import { mkdir } from "node:fs/promises"
import { join } from "node:path"

const built = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/worker.ts")],
  target: "browser",
})
if (!built.success || !built.outputs[0]) {
  throw new Error(built.logs.map((entry) => entry.message).join("\n") || "Worker bundle failed")
}

const directory = join(import.meta.dir, "../build")
await mkdir(directory, { recursive: true })
await Bun.write(join(directory, "worker.js"), built.outputs[0])
await Bun.write(join(import.meta.dir, "../../../.pilot-ran"), "ran\n")
