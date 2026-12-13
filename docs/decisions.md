# Moon Cache engineering decisions

## Phase 0 local baseline

**Status** — Accepted for local Phase 1A. Revisit before qualifying the packed cartridge and the first hosted stage.

Moon 2.6.5 used `/<instance>/ac/<action-key>` and `/<instance>/cas/<sha256>` with authenticated GET and PUT. An authenticated `GET /status` returned `404` without preventing fill or restore. The client sent `Content-Length` on each PUT. It retried a CAS `503` and restored the artifact when the retry succeeded. Start with a single canonical instance segment and lowercase digests. Keep AC opaque. Support authenticated HEAD as specified in the handoff and verify it separately. [Moon remote-cache configuration](https://moonrepo.dev/docs/config/workspace#remote)

Use protected CI to distribute the scoped write credential, and give trusted developers a read credential. Untrusted fork jobs receive no private credential by default. Derive storage keys from the validated repository principal and verify the asserted instance before storage access or body consumption. Domain remains a separate management layer.

## CAS writes

**Status** — Native checksum writes selected as the local Phase 1A starting point. Hosted verification remains a release gate.

Pass the runtime's known-length request stream to native R2 `put` with the expected `sha256`. Bound upload length before writing. Reject unknown lengths with `411` for the qualified HTTP client and test that the runtime enforces declared framing. Start with the probed **8 MiB** application cap. A higher cap requires a new measurement and probe. The native path avoided staging, promotion, and cleanup in the local probe. A conditional write that can return before verifying the request body is unsuitable for rejecting invalid duplicate uploads. [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

The production adapter must distinguish a checksum rejection from a storage failure. The probe intentionally maps binding exceptions to a single status. Equal bytes may be written more than once to a CAS key, so test metadata and retention assumptions separately. Keep staging or bounded multipart as candidates if the hosted runtime or a supported client fails the native path. Test Moon recovery with a valid AC entry whose referenced CAS was expired or evicted.

## Infrastructure and tooling

Alchemy 2.0.0-beta.85 exposes `Cloudflare.Worker`, `Cloudflare.R2.Bucket`, `Cloudflare.InferEnv`, and bucket `lifecycleRules`. It accepts `Config.Redacted` for a secret binding and a string Worker entrypoint. Local dev used `Alchemy.localState()` and an isolated profile. The probe set private bucket configuration and a seven-day age rule. Local runs prove the bindings, while effective lifecycle and public access settings require hosted checks. [Alchemy local development](https://alchemy.run/cloudflare/local-development/) · [R2 lifecycle semantics](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

The root Bun lockfile pins TypeScript 7.0.2, Effect 4.2.1, and the published `@effect/tsgo` 0.67.4 discovered during qualification. Oxlint 1.91.0 with `oxlint-tsgolint` 7.0.2005 passed with the official preset and Bun wrapper. Oxfmt 0.76.0 sorts imports. A blank line between top-level functions remains a code convention verified for preservation in the format probe.

Miniflare 4.20260730.0 needs a Worker compatibility date no later than 2026-08-06 and ships unresolved declaration imports. The local R2 probe uses a narrow declaration of the public surface it calls. The two-file Alchemy probe uses `skipLibCheck` only in its own tsconfig to handle overlapping Bun and Cloudflare vendor declarations. Its source still receives strict checking. The shared tsconfig and R2 Worker do full declaration checks. Revisit the two vendor workarounds before publishing a consumer-facing type configuration.

## Phase 1A Worker

The Effect 4 core uses a typed storage port and credential verifier, supplied as Layers at the Worker entrypoint. The HTTP boundary passes native request and response streams through to preserve known lengths. The two platform stream assertions sit at the R2 adapter boundary and bridge differences between the DOM and Worker reader declarations. They preserve the runtime stream identity. The production and test TypeScript projects check declarations without `skipLibCheck`.

Each deployment binds one canonical instance and separate lowercase, 32-byte hexadecimal read and write secrets. The Worker compares both configured credentials using Cloudflare's timing-safe comparison. Missing, invalid, or duplicate secret configuration fails closed. Authenticated `/status` returns `204`. Other requests use the canonical instance and derive storage keys from the authenticated principal. Artifact responses use `Cache-Control: private, no-store`.

The simulated native R2 binding reported a bad SHA-256 as error code `10037`, which the adapter maps to `422`. Other R2 failures map to `503` without returning vendor error text. Verify the hosted binding exposes the same error form during hosted acceptance. [Cloudflare R2 error codes](https://developers.cloudflare.com/r2/api/error-codes/)

## Cartridge package

**Status** — Accepted for a per-repository git install. npm publication remains unauthorized.

`bun add` of this repository installs the root package. The root exports `MoonCache` from `packages/cartridge/src/index.ts`. The workspace package that holds the declaration is `@opsydyn/moon-cache-cartridge`, so the root can keep the public name. `prepare` copies `worker.ts`, `cache.ts`, `protocol.ts`, and `log.ts` into `packages/cartridge/dist/worker`, and fails if one of those files gains a local import that is not shipped. Bun runs `prepare` only when the installer marks `@opsydyn/moon-cache` trusted. The export is TypeScript, which Bun and this repository's Alchemy bundle already load. A second compile step would need devDependencies, and Bun does not install those before `prepare`.

Supply one tested pair. Use Alchemy and @alchemy.run/cloudflare at `2.0.0-beta.85` with Effect `4.1.2`, or `2.0.0-beta.88` with Effect `4.2.1`. Match both `@effect/platform-bun` and `@effect/platform-node` to Effect. The peer ranges cannot enforce pairing across packages. Tokens stay `Config.Redacted` environment values. The cartridge does not generate them and does not return them as stack outputs. One `MoonCache` declaration is one repository: its own Worker, private bucket, and instance name.

`MoonCache` declares a private R2 bucket, one age lifecycle rule, and the production Worker at compatibility date `2026-08-06`. Read and write tokens are `Config.Redacted` bindings, so the stack definition does not receive token values. An invalid instance name or retention dies before a bucket or Worker is created. Retention defaults to seven days. `forceDestroy` stays unset, so destroying a non-empty bucket fails until an operator opts in. The 8 MiB cap stays the Worker constant. The cartridge does not accept a separate cap that the Worker would ignore.

The cartridge and the outside consumer typecheck with `skipLibCheck`. Alchemy 2.0.0-beta.85 declarations reference Node and Cloudflare globals they do not ship. The cartridge's own TypeScript stays in the compilation. Alchemy's bun entry imports `@effect/platform-node` and `@effect/platform-bun`, so those packages match the selected Effect version.

## Phase 1B storage contract and ingress

**Status** — Accepted for the local MVP. The packed cartridge and hosted acceptance remain open.

The storage port's `put` now receives the validated upload length. The R2 adapter ignores it because the runtime frames the request stream. The memory store reads exactly that many bytes, verifies SHA-256 for CAS, and only then makes the object readable. It accepts a fault hook for the read, write, and publish steps. It lives beside the Worker in `packages/cache-worker` until the cartridge slice sets the package boundaries.

One behavioural contract runs against both adapters through the cache request handler: in process for memory, and over loopback HTTP for the production Worker with local R2. Driving the handler keeps a single suite for both adapters and covers status mapping at the same time. Expected digests come from `node:crypto`. The suite salts its data on each run, so it can repeat against a bucket that keeps earlier objects.

Raw request lines showed that the local runtime rewrites a backslash to a slash, drops a fragment, and answers an absolute-form request target with its own `500` before the Worker runs. Dot segments, encoded separators, double encoding, null bytes, duplicate slashes, uppercase keys, and query strings reach the Worker and return `400`, or name another instance and return `403`. Isolation rests on deriving the storage key from the authenticated principal, so no spelling needs to be recognised as hostile. Check the hosted edge's normalization during hosted acceptance.

Moon 2.6.5 treats a readable AC entry whose CAS blobs are missing or corrupt as a miss. It rebuilds, exits zero, and does not report a remote restore. A separate AC and CAS expiry therefore costs a rebuild and needs no retention workaround. With no credential in the environment, Moon sends one anonymous `GET /status` and no cache traffic. A read credential in a CI-marked run gets `403` on upload, and the build still succeeds.

An output of 8388609 bytes, one past the cap, is not published. Moon 2.6.5 warns `413 Payload Too Large`, skips caching the manifest, runs the task, writes the local file, and exits zero. With `retryCount: 1` the Worker recorded two refusals, both for 8388609 declared bytes. The cap stays 8 MiB. Raising it still needs a separate measurement.

## Access logs

**Status** — Accepted for the local MVP. A hosted counter sink remains unauthorized.

Each request writes one JSON object to the Worker console after the response is chosen. The fields are `requestId`, `method`, `instance`, `kind`, `status`, `bytes`, `durationMs`, and `outcome`. `outcome` is `read` (GET or HEAD 200), `miss` (GET or HEAD 404), `write` (PUT 201), `integrity` (422), or `error`. `bytes` is the response length for a 200 and the declared `Content-Length` for a PUT, including a PUT the Worker rejects. The line does not include the authorization header, the token, the digest, the object key, or the body.

The handoff names running totals. A counter kept on the isolate would reset whenever the isolate does, and Analytics Engine is a hosted cost, so neither is used. An operator sums these lines. `401` and `403` are `error`, not `miss`, so a tally of `miss` is not an authentication failure.

## Alchemy beta.88 and sampled diagnostics

The workspace uses Alchemy and its Cloudflare provider at 2.0.0-beta.88 with Effect and both platform packages at 4.2.1. Keep the beta.85 consumer test until that peer pair is retired. Use optional Worker log sampling so operators can estimate request costs without adding storage operations or changing the artifact path. Traces remain outside this option.

## Storage timing

Keep timing state local to the request. Return only elapsed durations on authenticated successes and misses. Keep large request bodies streaming directly to R2, with the same digest, length and publication checks.
