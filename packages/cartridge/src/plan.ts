export const maxArtifactBytes = 8 * 1024 * 1024

const daySeconds = 24 * 60 * 60

export const isInstanceName = (value: string): boolean =>
  value.length <= 63 && /^[a-z0-9]/.test(value) && !/[^a-z0-9-]/.test(value)

export type CachePlan =
  | {
      _tag: "Ready"
      instanceName: string
      retentionDays: number
      maxAge: number
      instructions: string
    }
  | { _tag: "InvalidInstance" }
  | { _tag: "InvalidRetention" }

export const planMoonCache = (config: {
  instanceName: string
  retentionDays?: number
}): CachePlan => {
  if (!isInstanceName(config.instanceName)) return { _tag: "InvalidInstance" }

  const retentionDays = config.retentionDays ?? 7
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
    return { _tag: "InvalidRetention" }
  }

  return {
    _tag: "Ready",
    instanceName: config.instanceName,
    retentionDays,
    maxAge: retentionDays * daySeconds,
    instructions: [
      `Point Moon at the returned cache URL for ${config.instanceName}.`,
      `Objects expire ${retentionDays} days after they are written.`,
      `The Worker rejects artifacts larger than ${maxArtifactBytes} bytes.`,
      "Bind the read token and the write token as Worker secrets.",
      "Use the read token for restores and the write token from protected CI.",
    ].join(" "),
  }
}
