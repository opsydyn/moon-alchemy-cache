# OPSYDYN Moon Cache — Codex Engineering Handoff

- **Working package name:** `@opsydyn/alchemy-moon-cache`
- **Project:** OPSYDYN Moon Cache (working title)
- **Status:** Build specification
- **Prepared:** 2026-11-05
- **Target:** Moon v2, Effect 4, Alchemy 2, Cloudflare Workers + R2, Bun

> **Mission:** Build a small, dependable, self-hosted Moon remote build cache. Make deployment feel like declaring one Alchemy resource. Add auditable, agent-friendly repository management through Alchemy Domain, without placing Domain on the artifact hot path.

## 0. Instructions to Codex

Implement this as an **original codebase**. Treat the external projects in §15 as architectural/protocol references only. **Do not fork, copy, transplant, or translate their implementation code.** Consult primary standards and current vendor docs, use a fresh design, and attribute ideas when appropriate.

Proceed autonomously in vertical slices. At each slice: write production code, tests, documentation, and evidence that it runs. Do not stop at scaffolding or TODOs. Use actual Moon v2 against a local/Cloudflare cache; mocked HTTP success is not proof of compatibility.

Before choosing exact library functions, check **installed versions and current API exports**. Alchemy 2 and Domain are evolving; do not import examples from legacy `v1.alchemy.run` into the Alchemy 2 codebase. Pin every related package version, including Effect, to a mutually compatible tested set. Document lockfile versions and any API discrepancies in `docs/decisions.md`.

**Do not deploy, create paid cloud resources, publish npm packages, mint persistent production tokens, or modify an external repository unless explicitly authorized.** Local builds and local Worker tests are allowed. Make production deployment commands available but separate from tests.

**Engineering preferences:** TypeScript strict; type aliases over interfaces; avoid enums and unnecessary classes; pure functions, immutable data, exhaustive matching, explicit error types, branded/refined IDs, dependency injection with Effect services and Layers; small modules; Bun instead of pnpm; Moon for tasks; Vitest or Effect's current recommended test integration; `fast-check` for properties; no blanket lint or type-check suppressions. Alchemy Domain may require class-based declarations in its public API: use those only where the framework requires them.

### TypeScript, Effect tooling, and code style

- Start qualification with the latest stable TypeScript and the latest released Effect Language Service. Pin the exact compatible set for TypeScript, `@effect/tsgo`, Oxlint, `oxlint-tsgolint`, and Oxfmt alongside Effect and Alchemy. Recheck the published compatibility matrix before upgrading. See [Phase 0 decisions](docs/decisions.md#infrastructure-and-tooling) for the tested versions and constraints. [TypeScript registry](https://registry.npmjs.org/typescript/latest) · [Effect supported versions](https://github.com/Effect-TS/tsgo/blob/main/README.md#supported-package-versions)
- Use the workspace Effect language server for editor assistance and the official `effecttsgo` preset for type-aware Oxlint. Prefer the supported `effect-tsgo oxlint --type-aware` wrapper for repeatable CLI and CI runs. Verify the wrapper with Bun and a frozen install. Keep strict compiler checking as a separate check. Use Oxlint as the source of Effect diagnostics where both integrations are active to avoid duplicate messages. [Effect devtools](https://effect.website/docs/v4/getting-started/devtools#oxlint) · [Effect wrapper commands](https://github.com/Effect-TS/tsgo/blob/main/README.md#run-the-patched-tools-without-patching)
- Use Oxfmt as the sole formatter and import sorter. Sort imports within groups and separate groups with one blank line. Group built-ins and external packages, internal aliases, and relative imports. Preserve side-effect import order. Leave a blank line after the import block and between top-level functions, including arrow functions assigned to constants. Use those blank lines as a code review convention where the formatter has no rule for inserting them. [Oxfmt import sorting](https://oxc.rs/docs/guide/usage/formatter/sorting)

### Deliverables

1. Runnable source code, tests, documented architecture and minimal examples.
2. An installable **Alchemy cartridge**: one declared cache resource provisions its R2 bucket, Worker, secrets/configuration and cache expiry; outputs the URL and safe connection instructions.
3. A reproducible **local** Moon v2 cache save-and-restore demonstration.
4. A clean `README.md`, `AGENTS.md`, `SECURITY.md`, `docs/architecture.md`, `docs/protocol.md`, `docs/operations.md`, `docs/decisions.md`, `docs/verification.md`, and a sample Moon workspace.
5. An optional management Domain module delivered **after** the cache works and has passed all mandatory tests.
6. A final implementation report: completed features, exact commands run, evidence, known limits, remaining work, and costs/assumptions. Never claim a test passed without actually running it.

## 1. Product vision

### Problem

Moon already avoids unnecessary work on one machine, but teams, CI runners and isolated agent worktrees benefit from sharing task outputs across environments. Existing compatible cache servers solve the protocol but often add infrastructure management and authentication burden.

### Promise

> **One declaration, one cache URL, predictable shared Moon builds.** Private by default, cheap at small scale, testable locally, with optional governance as teams grow.

### Target users

- Independent maintainers and small engineering teams running Moon v2.
- GitHub Actions pipelines with short-lived runners.
- Automated coding agents and separate worktrees that reuse approved artifacts.
- Platform engineers who want Cloudflare-owned infrastructure rather than a separate permanent server.

### Primary outcomes

- A fresh machine can restore an output generated on another machine without running its build step.
- Cache hits return **byte-exact** artifacts; malformed or corrupted blobs are never promoted to the trusted CAS.
- Writes require authorization; CI can be the only writer; developer sessions can be read-only.
- Provision, develop and tear down cleanly through Alchemy.
- A clear metrics story reports artifact hit/miss/transfer data **without falsely equating HTTP hits to Moon task hits**.

### Non-goals for MVP

- Remote execution, distributed task scheduling, Bazel gRPC Remote Execution API, or a custom Moon plugin.
- A SaaS billing system, hosted dashboard, arbitrary multi-cloud deployment, or a native Rust CLI.
- Supporting Turborepo's unrelated cache API.
- Serving build outputs directly to the public internet.
- Building MCP, web dashboards or Domain before remote cache correctness is proven.

## 2. Architecture: keep the hot path thin

```
       Moon v2 (local, CI, agents)
                  |
        HTTPS + Bearer token
                  |
           CACHE DATA PLANE
           Cloudflare Worker
       Effect HTTP + auth + storage
                  |
                R2
         AC keys / CAS blobs

       MANAGEMENT CONTROL PLANE (Phase 2)
       HTTP / CLI / future MCP
                  |
            Alchemy Domain
          Durable Objects
        repositories / credentials
        policies / audit events

           INFRASTRUCTURE
         Alchemy 2 / Effect
     Worker + R2 + bindings + expiry
```

**Hard boundary:** GET/HEAD/PUT of cache artifacts must not dispatch a Domain command, append a Domain event, or synchronously update a Durable Object for every request. Domain manages repository lifecycle and policies; high-volume cache traffic uses the direct Worker/R2 path.

### Packages and source layout

```
moon-cache/
├── AGENTS.md
├── README.md
├── SECURITY.md
├── package.json
├── bun.lock
├── tsconfig.json
├── alchemy.run.ts
├── .moon/
│   ├── workspace.yml
│   └── tasks.yml
├── packages/
│   ├── protocol/           # Pure request parsing, validated IDs, keys, errors
│   ├── core/               # Cache use cases, Effect services, auth decisions
│   ├── storage-r2/         # R2 implementation of storage capability
│   ├── storage-memory/     # Exact test implementation, supports fault injection
│   ├── worker/             # Effect HTTP routes / Cloudflare entrypoint
│   ├── alchemy/            # Reusable public cartridge and resource outputs
│   └── domain/             # Phase 2: Alchemy Domain model and admin API
├── examples/
│   └── moon-v2/
├── tests/
│   ├── contract/
│   ├── properties/
│   ├── integration/
│   └── e2e/
└── docs/
    ├── architecture.md
    ├── protocol.md
    ├── operations.md
    ├── decisions.md
    └── verification.md
```

Keep the protocol/core packages independent of Cloudflare and Alchemy. Packaging should make a future filesystem/S3 adapter possible without a rewrite; do **not** implement unneeded adapters now.

## 3. Protocol contract (highest priority)

Moon v2 supports the **Bazel HTTP caching protocol**, not just the gRPC Remote Execution API. Confirm exact requests from a pinned real Moon v2 client before fixing endpoint assumptions.

Support HTTP/1.1 semantics over HTTPS:

| Method | Example path | Behaviour |
|---|---|---|
| `PUT` | `/<instance>/cas/<sha256>` | Store verified CAS bytes, never silently accept a digest mismatch |
| `GET` | `/<instance>/cas/<sha256>` | Return exact stored bytes, otherwise `404` |
| `HEAD` | `/<instance>/cas/<sha256>` | Existence/metadata only; no response body |
| `PUT` | `/<instance>/ac/<action-key>` | Store opaque action result bytes |
| `GET` | `/<instance>/ac/<action-key>` | Return opaque action result bytes, otherwise `404` |
| `HEAD` | `/<instance>/ac/<action-key>` | Existence/metadata only |

Also test any no-instance or extra-prefix variants **actually emitted by Moon**; provide compatibility only when needed and safe. Never guess that the instance-name URL layout exactly matches a specific reference server. The HTTP protocol is not the gRPC protocol; don't expose unsupported gRPC API claims.

### Key parsing and namespace rules

- Hashes: exactly 64 lowercase hexadecimal characters for both AC action keys and CAS SHA-256 digests. Decide whether accepting uppercase on the wire is needed based on client conformance tests; canonicalize only if proven safe.
- Instance IDs are validated against a narrow, documented format. For the initial example use `opsydyn-moon-cache` (single path segment). No `..`, empty paths, `%2f` trickery, duplicate slash, null byte, or double-decode ambiguity.
- **The authenticated identity is authoritative.** A user cannot access another repository by changing the URL path or sending another `instanceName`.
- Map verified instance + kind + key to a private R2 object key. The client must never supply a full storage key.
- Namespaces are canonical and cannot collide after encoding/normalization.
- Parse inputs once, return a typed `InvalidPath` / `InvalidDigest` / `ForbiddenNamespace` etc.
- Unsupported content encodings should return a clear 415 rather than silently corrupt artifacts. HTTP Moon compression differs from its gRPC zstd setting.

### Status and response behaviour

- Successful reads: `200`, binary response, correct media/length headers where available; no implicit decompression or data rewrite.
- Missing objects: `404` (cache miss), never `200` with an empty body.
- Successful writes: conventional success (`200`/`201`/`204`) accepted by the actual Moon client; prove with end-to-end tests.
- Missing/invalid credential: `401`; valid credential but wrong repo or scope: `403` (or an intentionally documented non-disclosing equivalent).
- Invalid payload/digest: `400`/`422`; oversized upload: `413`; unsupported encoding: `415`.
- Storage outage: `5xx`; ensure retry semantics are compatible with Moon. Avoid converting real failures into misleading cache misses.
- Disable caching of unauthorized responses at the edge and do not reveal artifact existence before auth.
- Do not log tokens, artifact bodies, or sensitive URLs/query strings.

### AC and CAS have different semantics

- **CAS:** key is derived from SHA-256 of body. Verify digest and length before making the entry readable. A verified CAS entry is immutable.
- **AC:** key is a hash of the *action*, not the AC payload. Treat payload as opaque and allow compatible overwrite behaviour, while supporting policy controls in future.
- Never use the action-key as if it were the SHA-256 hash of the AC body.
- Use content-length validation if provided; also enforce actual streamed byte limits.
- Concurrent valid writes to an identical CAS digest must be safe and idempotent.

### Streaming and safe promotion

Cloudflare Workers have a finite memory budget; **do not** call `arrayBuffer()` on arbitrarily large uploads. The [Phase 0 decision](docs/decisions.md#cas-writes) selects bounded native R2 checksum writes for known-length requests and an 8 MiB initial cap. Prove the invariant in the production adapter and qualify the hosted runtime separately. If that path fails, qualify this staging fallback:

1. Upload request to a private, random, short-lived staging key while computing SHA-256 incrementally and counting bytes.
2. Validate final digest, size and authorization; remove staging content on failure.
3. Stream from staging into the final CAS key using a storage-safe publish strategy; only expose it after the final write has succeeded. Clean up staging using `Effect.acquireRelease`/finalizers and scheduled expiry as a safety net.
4. Test failures at every stage and concurrent writers. Do not promise atomic move/copy operations that the installed R2 binding cannot guarantee. Consider conditional writes only if supported and proved by tests.

For small uploads, an explicitly capped in-memory route may later be benchmarked against staging, but **memory limits take priority over micro-optimisation**. Define and test `MAX_ARTIFACT_BYTES` and document that Cloudflare request-body limits depend on the Cloudflare plan (commonly 100 MB on Free/Pro domains). A client that exceeds the limit must receive a clear failure rather than a broken artifact.

## 4. Services and types

Use a functional core with explicit Effect services/Layers and refined identifiers:

- `RepositoryId`, `InstanceName`, `ActionKey`, `Sha256Digest`, `ArtifactBytes`, `CredentialFingerprint`, `RequestId`.
- `CacheRepository`: scoped identity, instance and allowed operations.
- `CacheOperation`: `ReadArtifact | WriteArtifact` as a discriminated union, **not an enum**.
- `CacheObject`: immutable metadata plus streamed body, known size and optional checksum.
- `CacheStore`: `get`, `head`, `putAction`, `putVerifiedContent`, `deleteStaging`, with explicit errors and no leaky Cloudflare types.
- `CredentialVerifier`: `verifyBearer` returns tenant/repository + scope or a typed auth error.
- `CachePolicy`: validate instance, max size, read/write mode, request rules.
- `CacheTelemetry`: logical counters and spans with bounded labels.

Prefer a separate pure function for parsing and validating request identity, path, digest, and policy. Layer wiring belongs at the edge. Avoid a giant 'CacheService' interface, classes for routine modules, or effect wrappers that merely hide synchronous functions.

### Typed errors

Explicitly model `Unauthorized`, `Forbidden`, `InvalidPath`, `InvalidDigest`, `SizeLimitExceeded`, `BlobNotFound`, `StorageUnavailable`, `IntegrityMismatch`, `UnexpectedStorageError`. Handle exhaustive mappings to HTTP responses. Test both error construction and response mappings.

## 5. Authentication and cache poisoning

**MVP:** one dedicated Cloudflare Worker per deployment/repository, with two logical scopes (`read`, `write`) and secrets stored as Worker secrets, never committed to code. The smallest safe initial implementation can use distinct read-only and read-write bearer tokens. Constant-time comparison where appropriate. No anonymous access or public R2 bucket.

**Default trust model:** protected CI writes; local developer machines and untrusted PRs only read. Moon supports `remote.cache.localReadOnly: true`. Fork PR workflows must not receive write credentials; GitHub Actions permissions must be minimal. Secrets are absent in untrusted contexts rather than silently falling back to write access.

**Phase 2:** Domain governs repositories and credential lifecycle. Keep token plaintext out of Domain event history, ordinary logs, metrics and responses. Store only secure verifier material and credential metadata. If introducing a short-lived local/KV auth cache, document maximum revocation delay and fail-closed behaviour. Never claim revocation is instant if cached.

**Security tests:** cross-namespace attempt, token replay after expiry/revocation (when supported), read-only PUT, invalid bearer, forged/invalid digest, encoded traversal, split paths, oversized uploads, concurrent writers, failed partial upload, token leak via exception/logs, unauthenticated existence probe.

## 6. Alchemy cartridge — required public experience

A consumer should declare something approximately like:

```ts
// DESIGN-INTENT PSEUDOCODE — verify installed Alchemy API and export names.
const cache = MoonCache("BuildCache", {
  instanceName: "opsydyn-moon-cache",
  retentionDays: 7,
  maxArtifactBytes: 8 * 1024 * 1024,
  writePolicy: "ci-only",
});

// Result is a typed resource descriptor with a cache URL.
```

The final **real** API must follow current Alchemy 2 conventions: `Alchemy.Stack`, `@alchemy.run/cloudflare`, `Cloudflare.Worker`, `Cloudflare.R2.Bucket`, and Effect construction/Layers as appropriate. Do not assume pseudocode matches existing API signatures.

The cartridge must:

1. Create/bind a **private** R2 bucket and Worker.
2. Use Cloudflare R2's typed native binding; do not require R2 S3 access keys for the Worker.
3. Configure object lifecycle expiry for normal and staging prefixes, or document the precise supported separate post-deploy step if Alchemy cannot yet express a lifecycle rule. Tests must verify whichever mechanism is used.
4. Accept stage/configuration without leaking secrets or binding sensitive values as ordinary strings.
5. Return its URL, effective instance name and safe connection instructions; never print bearer tokens as deploy outputs.
6. Support local development and safe teardown with explicit confirmation for destructive operations.
7. Prove the package can be **imported into a separate sample consumer Alchemy stack**, not just its own repository.

Pin versions and add a CI compatibility smoke test; new Alchemy beta versions are not automatically safe upgrades.

## 7. Consumer Moon configuration

Use a pinned **Moon v2** for the acceptance fixture. The following setting names are verified from Moon's current configuration documentation; any environment variables are secrets, not literal token values.

```yaml
# .moon/workspace.yml (excerpt)
remote:
  api: 'http'
  host: 'https://<deployed-worker-host>'
  auth:
    token: 'MOON_REMOTE_CACHE_TOKEN'
  cache:
    instanceName: 'opsydyn-moon-cache'
    verifyIntegrity: true
    localReadOnly: true
    retryCount: 3
```

`auth.token` is the **name of an environment variable** containing a bearer token; it is not the token itself. `localReadOnly: true` disables developer uploads while allowing CI uploads. CI must be scoped and authenticated explicitly. `compression: zstd` is not an HTTP-mode feature in Moon; do not configure it for this route.

Add GitHub Actions example using a protected write credential, another for untrusted read-only work, and a no-secret local fallback. Follow the actual Moon version's task/output schema.

## 8. Alchemy Domain — Phase 2 (after cache acceptance)

`@alchemy.run/domain` should model **business decisions**, not every file request.

### Proposed bounded contexts

**Repository aggregate**

- State: id, canonical instance, active/suspended status, retention configuration, max artifact size, created/updated metadata.
- Commands: `RegisterRepository`, `SuspendRepository`, `ResumeRepository`, `UpdateCachePolicy`, `RequestRepositoryPurge`.
- Events: `RepositoryRegistered`, `RepositorySuspended`, `RepositoryResumed`, `CachePolicyUpdated`, `RepositoryPurgeRequested`.
- Invariants: unique canonical instance per active repository; prohibited writes while suspended; retention within configured bounds. Unique name reservation may require a dedicated reservation pattern; don't assume cross-aggregate transactions.

**Credential aggregate**

- Metadata: credential id/fingerprint, repository id, scope, creation, expiry, status.
- Commands: `RegisterCredential`, `RevokeCredential`, `RotateCredential` (separate securely delivered secret issuance from event history).
- Events: `CredentialRegistered`, `CredentialRevoked`, `CredentialRotated` with **metadata only**, never raw tokens or reversible secret values.

**Purge workflow**

- Explicit, approved, idempotent command; durable workflow/job deletes only the authorised repository's R2 prefix.
- Provide dry-run size/count, request identity, audit record and clear execution status.
- Never route purge through an unrestricted worker endpoint or let the client provide arbitrary R2 prefixes.

**Read models/views**

- Repository summary, policy history, credential status, purge job history.
- Alchemy Domain Views/Policies only for state that benefits from ordered event history.

**Telemetry**

- Cache reads/writes and bytes are **not** Domain events. Use Cloudflare Analytics Engine or another low-cost metric sink. Tag at bounded cardinality: environment, repository id (if allowed), operation, AC/CAS, outcome and approximate size bucket.
- `HTTP GET 200 / (GET 200 + GET 404)` is an **artifact request hit ratio**, not the actual Moon task-cache hit ratio. For end-to-end build savings, read Moon task-level evidence from CI logs/profiles and compare baseline vs cached builds.

### API and future MCP

Expose authenticated admin commands and read views through Alchemy Domain's API facilities. A CLI/MCP adapter can be generated from the same contract in a future phase. Read-only inspection tools may be offered widely; destructive commands (`RevokeCredential`, `PurgeRepositoryCache`, `SuspendRepository`) must enforce role/scope, dry-run or explicit approval and audit the actor. An agent is never implicitly an administrator.

**Deployment:** separate control-plane Worker/Domain Durable Objects where possible, to avoid coupling deploy or availability of repository management to data-plane cache requests. The data-plane should retain safe verified policy/auth data according to a documented refresh/fail-closed model.

## 9. Testing programme (mandatory)

### Unit and property-based tests

- Path and digest decoder: valid inputs round-trip to one canonical form; malformed encoding and traversal never pass.
- Repository scoping: different repositories never produce the same key for the same client path.
- Blob preservation: arbitrary `Uint8Array` input returns byte-for-byte identical output through memory store.
- CAS integrity: body hash must equal key; one-byte corruption always fails validation.
- AC semantics: key independent from payload; overwritten result is read back as specified.
- Idempotency: repeated valid CAS PUT returns same data.
- Failure injection: interrupted read/write, R2 put failure, cleanup failure, bad length, timeout, concurrency collision.
- Effect Layers: memory and R2 adapter pass the **same contract suite**, where feasible.
- Domain Stories: given historical events, when command, then events/rejection/state; suspend, resume, revoke and invalid policy must be covered once Domain is added.

Use `fast-check` for adversarial path/digest payloads, sequences of cache operations, bytes, and namespace isolation. Keep test seeds in CI failure output to reproduce.

### Contract tests

Test a real HTTP Worker runtime (`workerd`/Miniflare or the verified Alchemy local developer runtime), not merely a mock `fetch` handler. Test HTTP GET/PUT/HEAD, missing, unauthorised, length mismatch, digest mismatch, unsupported encodings, read-only, large streaming, status codes and header correctness.

### Actual Moon end-to-end acceptance

1. Use `examples/moon-v2` with a deterministic build and declared outputs. Pin Moon version and dependencies.
2. Start a local Worker-backed cache and create an isolated writable CI-like credential.
3. In checkout A with an empty local cache, execute the task. Assert build executed, outputs correct, and remote AC/CAS entries were stored.
4. In checkout B with a **separate** empty local cache, execute the *same* task and input hash. Assert output bytes match and the underlying task **did not execute** (use a separate execution marker outside declared outputs, plus Moon logs as evidence).
5. Change task inputs. Assert a real miss and changed output; then prove subsequent cross-checkout hit.
6. Repeat with a read-only credential to prove local dev never uploads.
7. Prove a credential for repo A cannot read/write repo B even when requesting the known digest.
8. Kill/restart the Worker or reset runtime while keeping R2 data and prove persisted cache survives.
9. Introduce a bad blob and prove integrity failure is surfaced and not counted as a hit. If the client retries or rebuilds, record actual behaviour.
10. Run a small-size and near-size-limit streaming test; document actual bytes transferred and Cloudflare limitation.

A fully mocked PUT→GET sequence is **not** sufficient to declare MVP done. If provider-specific cloud tests require credentials, keep them separate and mark them `NOT RUN` rather than claiming success.

### Benchmark evidence

Capture cold vs local cache vs remote cache for at least one build and several runs. Report total wall-clock time, transfer bytes, HTTP hit/miss/latency and measured R2 operations. Do not invent savings. Supply a repeatable benchmark script and raw results (or mark not measured).

## 10. Observability and operations

- Structured logs with request id, method, namespace **id only**, cache kind, status, byte count and duration; redact sensitive artifact paths where necessary.
- Counters: `cache_reads_total`, `cache_misses_total`, `cache_writes_total`, `cache_errors_total`, `cache_bytes_in_total`, `cache_bytes_out_total`, `integrity_failures_total`.
- Histograms/distributions: request latency and artifact sizes if the selected backend supports them.
- Explain `404` (expected miss) vs auth/storage failures.
- Retention: configurable default seven days; short staging expiry; document whether expiry is from creation vs access and its effect on hit rate.
- Alerts for sustained error rate, failed integrity checks, storage growth and unusable credentials, where supported.
- Docs for deploying, rollback, verifying lifecycle, rotating tokens, inspecting size and emergency shutdown.
- Report Cloudflare Worker/R2/DO/Analytics costs by measured units; do not advertise unlimited free storage.
- Clarify Cloudflare's request body size and Worker memory constraints and how errors are presented to Moon.

## 11. MVP phases and stop/go gates

### Phase 0 — Compatibility and risk spike

- Record exact versions, APIs and constraints for Moon HTTP mode, Effect 4, Alchemy 2, R2 and Domain.
- Build a tiny Moon fixture and capture real Moon HTTP requests against a local recording server. Record path conventions, methods, response expectations, auth headers, AC/CAS sequence, request sizes and status handling. Do not store real credentials in recordings.
- Verify R2 streaming capability and an artifact size policy that works within Worker memory/ingress limits.
- Write one-page ADR deciding namespace format, credential model, streaming-promotion strategy and domain separation.

**Gate:** independently demonstrated wire contract and local Worker/runtime feasibility.

### Phase 1 — Secure runnable cache

- Pure protocol/core with typed services and errors.
- Memory and R2 implementations; stream integrity and staging cleanup.
- Effect HTTP Worker, scoped bearer auth, GET/HEAD/PUT, error mapping.
- Alchemy cartridge with local development and production deployment instructions.
- Actual Moon cross-checkout E2E plus property/contract tests.
- README, operations and security docs.

**Gate:** §9 actual Moon acceptance passes locally; no publicly accessible/unverified objects, no unbounded buffering, no secret leaks; package import proven from sample consumer.

### Phase 2 — Governed multi-repository control plane

- Revisit per-repo Worker isolation vs shared Worker economics; document trust tradeoffs.
- Alchemy Domain aggregates and Story tests; repository registration, policy changes, credential revocation, approved purge workflow.
- Typed admin API; explicit authorization and audit actor.
- Policy/auth distribution to hot path with clearly measured revocation bounds and safe failure behaviour.
- Metrics and operational read views.

**Gate:** cross-repo isolation, revocation, Domain replays and purge scoping proven; no Domain execution added to every artifact request.

### Phase 3 — Optional improvements (not MVP blockers)

- MCP read tools and explicitly approved admin tools using Domain's existing API.
- CLI UX/doctor command, cache metrics dashboard and cost estimator.
- Additional backends (S3, filesystem), if actual demand exists.
- Rust native checksum tool or CLI **only if measured need** justifies another language/runtime.

## 12. Release and project hygiene

- Publish nothing until product name, package name, project ownership and licenses are settled.
- CI: `bun install --frozen-lockfile`, Oxfmt check, type-aware Oxlint with Effect rules, strict compiler type-check, unit, property, contract, Moon E2E, dependency review; protected cloud integration job if available.
- Single tested Effect version across packages; no duplicate Effect runtimes.
- Conventional commits + Changesets if publishing multiple packages; no premature release pipelines.
- Keep public APIs minimal and favour semantic versioning after first usable release.
- Provide threat model in `SECURITY.md`, clear disclosure contact placeholder, and no keys in fixtures.
- Document Moon v2 compatibility matrix, version checked and limits. Test against new versions before broad compatibility claims.

## 13. Explicit decisions and tradeoffs

| Decision | Why |
|---|---|
| Effect 4 over Rust for v1 | Single language with Alchemy/Cloudflare; streaming/network-bound service; easier to test and ship |
| Alchemy 2 over raw Wrangler for resource declaration | One reproducible cartridge, typed bindings and cohesive provisioning |
| R2 private bucket | Commodity object store without managing a server; cross-run persistence |
| HTTP remote cache over gRPC | Moon v2 supports HTTP, works naturally on Workers; keep MVP small |
| Domain for management only | Events and aggregates are valuable for business rules, not every blob request |
| Repository write scope | Prevent cache poisoning by developers/fork PRs by default |
| Verify CAS hash before publication | A cache that returns bad bytes is worse than no cache |
| Memory store for tests | Fast, deterministic, portable contract testing |
| Real Moon e2e as release gate | Protocol compliance cannot be inferred from mocked handlers |
| No Rust in MVP | Avoid Wasm/build/deploy cost absent a measured bottleneck |

## 14. Codex working instructions / definition of done

Do **not** treat this as a planning-only task. Begin with Phase 0, then implement Phase 1, and continue into Phase 2 when Phase 1 is proven and time/permissions allow. Keep Phase 2 isolated so a functional MVP can ship even if Domain integration changes.

For each milestone:

1. Inspect repo files and current upstream docs; create/update `docs/decisions.md`.
2. Implement smallest working vertical slice with strict typing and complete error handling.
3. Write and run tests in the real intended runtime.
4. Update `docs/verification.md` with exact command, result, version and evidence; do not fabricate outcomes.
5. Commit coherent changes if local repository policy permits, but do not push or deploy without authorization.
6. Report blockers, unverified assumptions and external permissions needed.

**MVP is complete only when:** A fresh checkout restores a real Moon-generated output from the cache without running its task; verified CAS data round-trips; unauthorised and cross-repo access is rejected; the Alchemy cartridge successfully builds as a separate consumer; and docs show how to deploy safely.

Do not declare Phase 2 complete without tested token revocation, role permissions, cross-repository isolation and auditable purge behaviour.

## 15. Primary documentation and reference projects

**Normative / primary documentation:**

- Moon v2 remote caching: https://moonrepo.dev/docs/guides/remote-cache
- Moon v2 `remote` settings: https://moonrepo.dev/docs/config/workspace
- Bazel HTTP caching protocol: https://bazel.build/remote/caching
- Alchemy 2 overview: https://alchemy.run/what-is-alchemy/
- Alchemy Cloudflare R2 bindings: https://alchemy.run/cloudflare/data/r2/
- Alchemy Workers: https://alchemy.run/cloudflare/compute/workers/
- Alchemy Domain: https://alchemy.run/domain/
- Alchemy Domain on Cloudflare: https://alchemy.run/domain/cloudflare/
- Alchemy Domain MCP: https://alchemy.run/domain/mcp/
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare R2 uploads: https://developers.cloudflare.com/r2/objects/upload-objects/

**Reference-only repositories (no copied implementation code):**

- Joel Hooks' Alchemy Turbo Cache: https://github.com/joelhooks/alchemy-turbo-cache — product/deployment experience and cartridge idea.
- Remoshu: https://github.com/carere/remoshu — evidence that Moon HTTP + Workers + R2 is feasible; compare wire behaviour only.
- `bazel-remote`: https://github.com/buchgr/bazel-remote — independent HTTP cache interoperability model.

**IMPORTANT:** This document captures verified public documentation as of 2026-11-05; every library import, option, quota and compatibility assumption must be rechecked against the actual pinned version during implementation.

---

### First instruction to paste into Codex

> Implement the attached `CODEX_HANDOFF.md` as a new OPSYDYN Moon Cache repository. Start with the Moon v2 HTTP protocol capture, build the original Effect 4 cache data plane with local tests, then its Cloudflare R2 adapter and Alchemy 2 cartridge. Pass the real Moon cross-checkout restore gate before adding Alchemy Domain management. Respect the specified security rules, do not copy reference implementations, do not deploy/publish without permission, and provide exact test evidence plus a remaining-work report.
