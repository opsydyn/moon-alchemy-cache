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
  })
  readonly ready: Promise<URL>
  dispose(): Promise<void>
}
