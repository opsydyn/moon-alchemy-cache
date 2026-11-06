type Bindings = { CACHE: R2Bucket }

const maxBytes = 8 * 1024 * 1024

export default {
  async fetch(request: Request, { CACHE }: Bindings): Promise<Response> {
    const digest = new URL(request.url).pathname.slice(1)
    if (!/^[a-f0-9]{64}$/.test(digest)) return new Response(null, { status: 404 })

    if (request.method === "GET") {
      const object = await CACHE.get(digest)
      return object
        ? new Response(object.body, { headers: { "content-length": String(object.size) } })
        : new Response(null, { status: 404 })
    }

    if (request.method === "HEAD") {
      const object = await CACHE.head(digest)
      return object
        ? new Response(null, { headers: { "content-length": String(object.size) } })
        : new Response(null, { status: 404 })
    }

    if (request.method !== "PUT") return new Response(null, { status: 405 })

    const length = request.headers.get("content-length")
    if (length === null) return new Response(null, { status: 411 })
    if (!/^\d+$/.test(length)) return new Response(null, { status: 400 })
    if (Number(length) > maxBytes) return new Response(null, { status: 413 })

    try {
      // Retain the runtime's known-length request stream and delegate checksum validation to R2.
      await CACHE.put(digest, request.body, { sha256: digest })
      return new Response(null, { status: 201 })
    } catch {
      // Probe-only mapping. The production adapter must distinguish integrity and backend errors.
      return new Response(null, { status: 422 })
    }
  },
}
