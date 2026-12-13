# OPSYDYN Moon Cache

A private remote cache for Moon. One Cloudflare Worker and one private R2 bucket serve a single repository. Protected CI writes artifacts. Trusted developers read them. A checkout with no credential builds locally.

Install a reviewed commit in the repository that owns the cache. This package is not on the npm registry. Nothing in this repository deploys another repository's infrastructure.

## Run the local checks

Use Bun 1.4.4 and the workspace Moon 2.6.5 (`bun run moon`), not an older `moon` earlier on `PATH`.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run moon run cacheWorker:formatCheck cacheWorker:lint cacheWorker:typecheck cacheWorker:test
bun run moon run cartridge:formatCheck cartridge:lint cartridge:typecheck cartridge:test cartridge:packCheck
bun run moon run cacheWorker:testLocal phase0:probeMoon phase0:probeR2
```

`cacheWorker:testLocal` starts the production Worker on loopback with disk-backed R2. It fills the cache from one Moon checkout and restores it in another. The fixture is created by `experiments/moon-fixture.ts` under a temporary directory.

## Point Moon at a cache

`auth.token` is the name of an environment variable. It is not the token.

```yaml
remote:
  api: http
  host: https://<worker-host>
  auth:
    token: MOON_REMOTE_CACHE_TOKEN
  cache:
    instanceName: opsydyn-moon-cache
    localReadOnly: true
    verifyIntegrity: true
    retryCount: 1
```

Set `MOON_REMOTE_CACHE_TOKEN` to the write token only in protected CI. Give trusted developers the read token. Leave the variable unset for an untrusted fork. With `localReadOnly: true`, a read token does not upload.

The tested client is Moon 2.6.5. Paths are `/<instance>/ac/<action-key>` and `/<instance>/cas/<sha256>`.

## Install it in a repository

Each Moon repository installs this package and deploys its own stack. Bun runs `prepare` only for a trusted dependency. That script copies the Worker into the package. Without it, the stack has no Worker entry.

```sh
bun add github:opsydyn/moon-alchemy-cache#<reviewed-commit> --trust
```

Agents follow [skills/use-moon-cache/SKILL.md](skills/use-moon-cache/SKILL.md). The same skill is linked from `.cursor/skills`, `.claude/skills`, and `.codex/skills`.

Set `logSampleRate: 0.1` on `MoonCache` to sample about 10% of requests for structured Worker logs. Values must be finite and between 0 and 1. Sampling disables automatic invocation logs to avoid recording artifact paths. Omit the option to retain provider defaults. Count task restores from Moon output, since each task can generate many HTTP requests.

Supply one tested pair. Use Alchemy and @alchemy.run/cloudflare at `2.0.0-beta.85` with Effect `4.1.2`, or `2.0.0-beta.88` with Effect `4.2.1`. Match both `@effect/platform-bun` and `@effect/platform-node` to Effect. The peer ranges cannot enforce pairing across packages.

## Declare the cartridge

`@opsydyn/moon-cache` exports `MoonCache`. Tokens are `Config.Redacted` values, resolved from the environment when the stack runs. Create two different 32-byte hex tokens and keep them out of the stack output. Protected CI gets the write token. A trusted checkout gets the read token.

```ts
import * as Cloudflare from "@alchemy.run/cloudflare"
import { MoonCache } from "@opsydyn/moon-cache"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"

export default Alchemy.Stack(
  "MoonCacheConsumer",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    return yield* MoonCache("BuildCache", {
      instanceName: "opsydyn-moon-cache",
      retentionDays: 7,
      readToken: Config.Redacted("MOON_CACHE_READ_TOKEN"),
      writeToken: Config.Redacted("MOON_CACHE_WRITE_TOKEN"),
    })
  }),
)
```

`retentionDays` defaults to 7. The Worker rejects artifacts larger than 8 MiB. Moon 2.6.5 then builds that output locally and does not cache it.

The request path and package boundaries are in [docs/architecture.md](docs/architecture.md). Status codes are in [docs/protocol.md](docs/protocol.md). Operations, teardown, and the credential rules are in [docs/operations.md](docs/operations.md). The threat model is in [SECURITY.md](SECURITY.md).

A sample workspace is [examples/moon-v2](examples/moon-v2). Sample consumer workflows, which are not this repository's CI, are [examples/github](examples/github).
