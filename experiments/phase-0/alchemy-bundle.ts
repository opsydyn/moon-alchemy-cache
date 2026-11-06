import * as Bundle from "alchemy/Bundle"
import * as Effect from "effect/Effect"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"

const output = await Effect.runPromise(
  Bundle.build({
    input: fileURLToPath(new URL("./alchemy-worker.ts", import.meta.url)),
    platform: "neutral",
  }),
)

assert.match(String(output.files[0].content), /CACHE\.put\(/)
console.log(
  `Alchemy Bundle built the Worker entrypoint with ${output.files.length} output file(s).`,
)
