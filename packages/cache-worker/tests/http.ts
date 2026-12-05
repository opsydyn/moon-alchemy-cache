import { request } from "node:http"
import { connect } from "node:net"
import { setTimeout } from "node:timers/promises"

import type { Driver, Exchange } from "./contract.ts"

type Identity = { instance: string; readToken: string; writeToken: string }

// Drives a running Worker over loopback HTTP. Everything the Worker returns is
// appended to `transcript` so a later check can look for leaked secrets.
export const makeHttpDriver = (
  endpoint: () => URL,
  identity: Identity,
  transcript: string[],
): Driver => {
  const open = (method: string, path: string, headers: Record<string, string>) => {
    const { hostname, port } = endpoint()
    const upload = request({ host: hostname, port, method, path, headers, agent: false })
    const response = new Promise<Exchange | null>((resolve, reject) => {
      upload.on("response", (incoming) => {
        const chunks: Buffer[] = []
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk))
        incoming.on("error", reject)
        incoming.on("end", () => {
          const bytes = Buffer.concat(chunks)
          const header = (name: string) => {
            const value = incoming.headers[name]
            return value === undefined ? null : String(value)
          }
          transcript.push(
            `${incoming.statusCode} ${JSON.stringify(incoming.headers)} ${
              bytes.length <= 65536 ? bytes.toString("latin1") : ""
            }`,
          )
          resolve({ status: incoming.statusCode ?? 0, header, bytes })
        })
      })
      // A connection the server drops without answering has no status.
      upload.on("error", () => resolve(null))
    })
    return { upload, response }
  }

  const authorized = (
    token: string | undefined,
    headers?: Record<string, string>,
  ): Record<string, string> => ({
    ...headers,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  })

  return {
    ...identity,
    call: async (call) => {
      const headers = authorized(call.token, call.headers)
      if (typeof call.framing === "object") {
        headers["content-length"] = String(call.framing.declared)
        const { upload, response } = open(call.method, call.path, headers)
        upload.flushHeaders()
        const early = await response
        upload.destroy()
        if (early === null) throw new Error(`${call.method} ${call.path} got no response`)
        return early
      }
      if (call.body !== undefined) {
        if (call.framing === "unknown") headers["transfer-encoding"] = "chunked"
        else headers["content-length"] = String(call.body.length)
      }
      const { upload, response } = open(call.method, call.path, headers)
      upload.end(call.body)
      const result = await response
      if (result === null) throw new Error(`${call.method} ${call.path} got no response`)
      return result
    },
    interrupt: async (path, token, partial, declared) => {
      const headers = authorized(token, { "content-length": String(declared) })
      const { upload, response } = open("PUT", path, headers)
      upload.write(partial)
      await setTimeout(60)
      upload.destroy()
      return (await response)?.status ?? null
    },
  }
}

// Sends a request line exactly as written. HTTP clients normalize paths before
// sending them, which would hide how the runtime and Worker treat odd spellings.
export const rawRequest = (
  endpoint: URL,
  method: string,
  path: string,
  token: string | undefined,
  body?: Uint8Array,
): Promise<{ status: number; head: string; body: string }> =>
  new Promise((resolve, reject) => {
    const socket = connect(Number(endpoint.port), endpoint.hostname)
    const chunks: Buffer[] = []
    // Status 0 means the runtime closed or stalled the connection unanswered.
    const finish = () => {
      const text = Buffer.concat(chunks).toString("latin1")
      const split = text.indexOf("\r\n\r\n")
      const head = split < 0 ? text : text.slice(0, split)
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1] ?? 0)
      resolve({ status, head, body: split < 0 ? "" : text.slice(split + 4) })
    }
    socket.setTimeout(3000, () => socket.destroy())
    socket.on("error", reject)
    // The local runtime keeps the connection open, so stop once the declared
    // response body has arrived.
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
      const text = Buffer.concat(chunks).toString("latin1")
      const split = text.indexOf("\r\n\r\n")
      if (split < 0) return
      const declared = Number(/\r\ncontent-length: (\d+)/i.exec(text.slice(0, split))?.[1] ?? 0)
      if (method === "HEAD" || text.length - split - 4 >= declared) socket.destroy()
    })
    socket.on("close", finish)
    const lines = [
      `${method} ${path} HTTP/1.1`,
      `Host: ${endpoint.host}`,
      "Connection: close",
      ...(token === undefined ? [] : [`Authorization: Bearer ${token}`]),
      ...(body === undefined ? [] : [`Content-Length: ${body.length}`]),
      "",
      "",
    ]
    socket.write(lines.join("\r\n"))
    if (body !== undefined) socket.write(body)
  })
