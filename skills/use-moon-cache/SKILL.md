---
name: use-moon-cache
description: >-
  Install @opsydyn/moon-cache in one Moon repository and point Moon at that
  repository's own Worker. Use when adding a Moon remote cache, declaring
  MoonCache, editing .moon/workspace.yml remote cache settings, or placing
  MOON_CACHE_READ_TOKEN and MOON_CACHE_WRITE_TOKEN. Grok, Claude, and Codex
  use this skill.
---

# Use Moon Cache

Install this cache in the Moon repository you are editing. One declaration creates that repository's Worker, private R2 bucket, and instance. Do not point it at another repository's Worker, and do not reuse the disposable stage in `opsydyn/moon-alchemy-cache`.

Do not deploy, spend, or publish unless the user explicitly approves that deploy. Never print, log, commit, or paste a token. Never put a token in a stack output, a workflow file, or a prompt.

## Install

Pin a commit the user names. If they do not name one, fetch `main` of `opsydyn/moon-alchemy-cache`, pin that SHA, and tell them the SHA. Do not depend on a floating branch.

```sh
bun add github:opsydyn/moon-alchemy-cache#<reviewed-commit> --trust
```

`--trust` is required. Bun runs `prepare` only for a trusted dependency, and that script copies the Worker into the package.

Supply one tested pair. Use Alchemy and @alchemy.run/cloudflare at `2.0.0-beta.85` with Effect `4.1.2`, or `2.0.0-beta.88` with Effect `4.2.1`. Match both `@effect/platform-bun` and `@effect/platform-node` to Effect. The peer ranges cannot enforce pairing across packages. Keep trust scoped to `@opsydyn/moon-cache`. Check the resulting manifest for unrelated additions.

If the repository already uses other versions, stop and ask before changing them.

## Declare

Add `MoonCache` to the repository's existing Alchemy stack. Use the state store that stack already uses. A new stack uses `Alchemy.localState()`.

The instance name is one segment of lowercase letters, digits, and hyphens, at most 63 characters, starting with a letter or digit. Derive it from the repository name.

```ts
import * as Cloudflare from "@alchemy.run/cloudflare"
import { MoonCache } from "@opsydyn/moon-cache"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"

const cache = yield* MoonCache("BuildCache", {
  instanceName: "<repository-instance>",
  retentionDays: 7,
  readToken: Config.Redacted("MOON_CACHE_READ_TOKEN"),
  writeToken: Config.Redacted("MOON_CACHE_WRITE_TOKEN"),
})
```

Set `logSampleRate: 0.1` on `MoonCache` to sample about 10% of requests for structured Worker logs. Values must be finite and between 0 and 1. Sampling disables automatic invocation logs to avoid recording artifact paths. Omit the option to retain provider defaults. Count task restores from Moon output, since each task can generate many HTTP requests.

Create two different 32-byte hex tokens. Store them in a gitignored env file with mode `0600`. `Config.Redacted` reads those names when the stack runs. The stack returns `url`, `instanceName`, and `retentionDays`.

`retentionDays` defaults to 7. The Worker rejects an artifact larger than 8 MiB. Moon then builds that output locally, skips caching it, and can still exit zero.

Deploy only after an explicit approval, with the consuming repository's own Alchemy profile. Record the returned URL.

## Point Moon at it

In `.moon/workspace.yml`, `auth.token` is the environment variable name. It is not the token.

```yaml
remote:
  api: http
  host: https://<worker-host>
  auth:
    token: MOON_REMOTE_CACHE_TOKEN
  cache:
    instanceName: <repository-instance>
    localReadOnly: true
    verifyIntegrity: true
    retryCount: 1
```

The tested client is Moon 2.6.5. Protected CI exports `MOON_REMOTE_CACHE_TOKEN` as the write token and sets `CI=true`. A trusted checkout exports the read token. A fork job leaves the variable unset. An empty secret is not the same as omitting it. With `localReadOnly: true`, a read token does not upload.

Sample workflows live in `opsydyn/moon-alchemy-cache` at `examples/github`. Copy the shape into the consuming repository. Do not enable those workflows in the cache repository.
