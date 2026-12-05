import type { Readable } from "node:stream"

// A narrow view of the local bucket proxy that the test harness uses to seed,
// inspect, and tamper with stored objects outside the Worker under test.
type LocalBucket = {
  list(options: {
    prefix?: string
    cursor?: string
  }): Promise<{ objects: { key: string; size: number }[]; truncated: boolean; cursor?: string }>
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>
  put(key: string, value: Uint8Array | string): Promise<unknown>
  delete(key: string): Promise<void>
}

// The pinned Miniflare package ships declarations with unresolved internal imports.
// This probe uses only these public options and runtime lifecycle methods.
export class Miniflare {
  constructor(options: {
    modules: true
    script: string
    compatibilityDate: string
    host: string
    port?: number
    r2Buckets: string[]
    r2Persist?: string
    bindings?: Record<string, string>
    handleRuntimeStdio?: (stdout: Readable, stderr: Readable) => void
  })
  readonly ready: Promise<URL>
  getR2Bucket(bindingName: string): Promise<LocalBucket>
  dispose(): Promise<void>
}
