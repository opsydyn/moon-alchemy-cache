import type * as Cloudflare from "@alchemy.run/cloudflare"

import type { cacheWorker } from "./alchemy.run.ts"

type Bindings = Cloudflare.InferEnv<typeof cacheWorker>

export default {
  async fetch(request: Request, { CACHE, PROBE_SECRET }: Bindings): Promise<Response> {
    const secret: string = PROBE_SECRET
    if (request.headers.get("authorization") !== `Bearer ${secret}`) {
      return new Response(null, { status: 401 })
    }

    const key = new URL(request.url).pathname.slice(1)
    if (request.method === "PUT") {
      await CACHE.put(key, "local binding")
      return new Response(null, { status: 201 })
    }

    const result = await CACHE.get(key)
    return result ? new Response(result.body) : new Response(null, { status: 404 })
  },
}
