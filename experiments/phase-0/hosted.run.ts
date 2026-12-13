import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"

import { MoonCache } from "../../packages/cartridge/src/index.ts"

// Disposable hosted stage. State stays in the local Alchemy directory.
// Tokens come from the environment and are not stack outputs.
export default Alchemy.Stack(
  "MoonCacheDisposable",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const cache = yield* MoonCache("BuildCache", {
      instanceName: "opsydyn-moon-cache",
      retentionDays: 7,
      readToken: Config.Redacted("MOON_CACHE_READ_TOKEN"),
      writeToken: Config.Redacted("MOON_CACHE_WRITE_TOKEN"),
    })

    return {
      url: cache.url,
      instanceName: cache.instanceName,
      retentionDays: cache.retentionDays,
    }
  }),
)
