// The pinned Miniflare package ships declarations with unresolved internal imports.
// This probe uses only these public options and runtime lifecycle methods.
export class Miniflare {
  constructor(options: {
    modules: true
    script: string
    compatibilityDate: string
    host: string
    r2Buckets: string[]
  })
  readonly ready: Promise<URL>
  dispose(): Promise<void>
}
