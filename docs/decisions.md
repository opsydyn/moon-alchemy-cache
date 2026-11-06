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

The root Bun lockfile pins TypeScript 7.0.2, Effect 4.1.2, and the published `@effect/tsgo` 0.67.4 discovered during qualification. Oxlint 1.91.0 with `oxlint-tsgolint` 7.0.2005 passed with the official preset and Bun wrapper. Oxfmt 0.76.0 sorts imports. A blank line between top-level functions remains a code convention verified for preservation in the format probe.

Miniflare 4.20260730.0 needs a Worker compatibility date no later than 2026-08-06 and ships unresolved declaration imports. The local R2 probe uses a narrow declaration of the public surface it calls. The two-file Alchemy probe uses `skipLibCheck` only in its own tsconfig to handle overlapping Bun and Cloudflare vendor declarations. Its source still receives strict checking. The shared tsconfig and R2 Worker do full declaration checks. Revisit the two vendor workarounds before publishing a consumer-facing type configuration.

## Phase 1A Worker

The Effect 4 core uses a typed storage port and credential verifier, supplied as Layers at the Worker entrypoint. The HTTP boundary passes native request and response streams through to preserve known lengths. The two platform stream assertions sit at the R2 adapter boundary and bridge differences between the DOM and Worker reader declarations. They preserve the runtime stream identity. The production and test TypeScript projects check declarations without `skipLibCheck`.

Each deployment binds one canonical instance and separate lowercase, 32-byte hexadecimal read and write secrets. The Worker compares both configured credentials using Cloudflare's timing-safe comparison. Missing, invalid, or duplicate secret configuration fails closed. Authenticated `/status` returns `204`. Other requests use the canonical instance and derive storage keys from the authenticated principal. Artifact responses use `Cache-Control: private, no-store`.

The simulated native R2 binding reported a bad SHA-256 as error code `10037`, which the adapter maps to `422`. Other R2 failures map to `503` without returning vendor error text. Verify the hosted binding exposes the same error form during hosted acceptance. [Cloudflare R2 error codes](https://developers.cloudflare.com/r2/api/error-codes/)
