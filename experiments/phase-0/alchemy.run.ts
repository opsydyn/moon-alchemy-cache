import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { fileURLToPath, URL } from "node:url"

const cache = Cloudflare.R2.Bucket("ProbeCache", {
  publicAccess: false,
  lifecycleRules: [
    {
      id: "expire-cache",
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 7 * 24 * 60 * 60 } },
    },
  ],
})

export const cacheWorker = Cloudflare.Worker("ProbeWorker", {
  main: fileURLToPath(new URL("./alchemy-worker.ts", import.meta.url)),
  compatibility: { date: "2026-08-06" },
  env: { CACHE: cache, PROBE_SECRET: Config.Redacted("MOON_CACHE_PROBE_SECRET") },
})

export default Alchemy.Stack(
  "MoonCacheProbe",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* cacheWorker

    return { url: worker.url }
  }),
)
