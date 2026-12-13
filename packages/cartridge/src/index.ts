import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { fileURLToPath } from "node:url"

import { planMoonCache } from "./plan.ts"

export { isInstanceName, maxArtifactBytes, planMoonCache } from "./plan.ts"
export type { CachePlan } from "./plan.ts"

export const workerEntry = fileURLToPath(new URL("../dist/worker/worker.ts", import.meta.url))

export const compatibilityDate = "2026-08-06"

export type SecretConfig = ReturnType<typeof Config.Redacted>

export type MoonCacheConfig = {
  instanceName: string
  retentionDays?: number
  logSampleRate?: number
  readToken: SecretConfig
  writeToken: SecretConfig
}

export const MoonCache = (name: string, config: MoonCacheConfig) =>
  Effect.gen(function* () {
    const plan = planMoonCache(config)
    if (plan._tag !== "Ready") return yield* Effect.die(plan)

    const bucket = yield* Cloudflare.R2.Bucket(`${name}Bucket`, {
      publicAccess: false,
      lifecycleRules: [
        {
          id: "expire-cache",
          deleteObjectsTransition: { condition: { type: "Age", maxAge: plan.maxAge } },
        },
      ],
    })
    const worker = yield* Cloudflare.Worker(`${name}Worker`, {
      main: workerEntry,
      ...(plan.observability ? { observability: plan.observability } : {}),
      compatibility: { date: compatibilityDate },
      env: {
        CACHE: bucket,
        CACHE_INSTANCE: plan.instanceName,
        CACHE_READ_TOKEN: config.readToken,
        CACHE_WRITE_TOKEN: config.writeToken,
      },
    })

    return {
      url: worker.url,
      instanceName: plan.instanceName,
      retentionDays: plan.retentionDays,
      instructions: plan.instructions,
    }
  })
