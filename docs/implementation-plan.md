# OPSYDYN Moon Cache implementation plan

**Status** — Phase 0, Phase 1A, and Phase 1B passed locally, including the packed consumer. Phase 1C has local docs, operations, a threat model, a credential-free workflow, a synthetic-fixture benchmark, and a local pilot that restores this repository's Worker bundle. GitHub Actions passed that workflow on `f9a5dd4`. [Verification](verification.md#phase-1c--local-docs-and-credential-free-checks) records the commands. [CODEX_HANDOFF.md](../CODEX_HANDOFF.md) remains the product and engineering specification.

## Change contract

Enable a fresh Moon checkout to restore exact build outputs from a private cache populated by protected CI, with evidence that the build task did not run in the restoring checkout. The minimum complete local MVP is an original, authenticated HTTP cache for one repository per deployment, a private Worker/R2 binding, and one installable Alchemy cartridge with a separately built consumer. Keep the shared storage contract, property tests, and real Moon acceptance from handoff §9.

The public contracts are the observed Moon HTTP requests and responses, repository and credential scope, byte and expiry policies, and the cartridge's package entrypoint, configuration, and safe outputs. Use the stack in `AGENTS.md` and pin a compatible set. Prove the wire contract, dependency compatibility, and bounded CAS publication in Phase 0 before building out the product. Work through local Phase 1 only after that gate passes. Treat hosted qualification, publication, and Domain management as separate work. Deployment, spend, pushing, publishing, and persistent production credentials require explicit authorization.

## Decision challenge

**Proposal and trigger** — Build an original private Moon cache and Alchemy cartridge. This introduces a public protocol, a package contract, an authorization boundary, persistent state, and a deployment surface.

Moon owns task identity, cache lookup, and restoration. Cloudflare owns Worker execution, private object storage, and hosted lifecycle behaviour. Alchemy owns infrastructure orchestration. The proposed value of this repository is the combination of verified Moon interoperability, scoped access, and a single declaration a consumer can install to provision and operate its cache.

The strongest counterargument is that an existing compatible cache may already cover the build workflow at lower maintenance cost. This project must earn its upkeep through easier operation of a private cache and useful restore performance on a real repository. Demand and savings are open questions.

| Claim | Current evidence | Evidence needed |
| --- | --- | --- |
| Moon can use the intended HTTP contract | Moon documents HTTP mode and token configuration. The host has Moon 2.5.4. | Redacted request and response trace from a pinned client, followed by a restore in a fresh checkout. |
| CAS publication can stay bounded and integrity checked | The R2 binding documents a checksum option and requires known lengths for streaming writes. | Observe rejected, in-flight, and concurrent writes through a local Worker and simulated R2. Verify hosted behaviour separately. |
| The cartridge can provide a single declaration | Alchemy documents Worker and R2 resources and typed bindings. | Compile a pinned stack probe, then pack and install the cartridge in an isolated consumer that typechecks and bundles. |
| Teams benefit from sharing this cache | The handoff gives plausible workflows. | Measure a representative repository's uncached, local-cache, and remote-cache builds, along with transfer and operating effort. |

**Verdict — `proceed` for Phase 0.** The minimum credible slice is a real Moon fixture, a local R2 probe, and an Alchemy compile and bundle probe. Use a proposed two-development-day timebox. Stop before Phase 1 if the client cannot save and retrieve through the intended HTTP surface, if the stack cannot be pinned and built, or if no bounded write strategy preserves the publication invariant for observed request framing. Record the failed check and reproduction command when the timebox expires.

## Domain ownership and proposed architecture decision

**Status — proposed.** Choose the final storage strategy at the Phase 0 gate and record the decision in `docs/decisions.md` with the tested versions and trade-offs.

| Boundary | Owns | Depends on |
| --- | --- | --- |
| Moon client | Action identity, result format, task execution and restoration | Scoped HTTP cache contract |
| Protocol and cache core | Canonical IDs, request interpretation, authorization decisions, storage port, and typed errors | Pure logic and Effect service contracts |
| Worker and storage adapters | HTTP ingress, credential verification and secret binding, object storage implementation, and request telemetry | Core contracts, plus Worker and R2 APIs at the edge |
| Alchemy cartridge | Resource declarations, private bindings, stage configuration, and safe outputs | Alchemy provider exports and the packaged Worker entrypoint |

An authenticated principal owns the repository and permitted operations. Check authorization and the asserted instance before looking up storage or consuming upload bytes. Derive keys from that repository and a validated AC or CAS key. Keep R2 and Alchemy types at their adapters. The data plane has no request-time dependency on Domain or Durable Objects.

CAS commit is the visibility boundary for a complete, SHA-256-verified object. AC stores opaque results under action keys and can overwrite them. AC and CAS are separate objects, so expiry or eviction can leave a readable AC pointing to a missing CAS. Exercise that state with real Moon before choosing any retention workaround. Keep AC opaque unless client evidence forces a change.

Prove the native checksum-checked write first. It may remove the staging namespace, promotion write, and cleanup path. A known-length stream must still enforce the configured limit and declared length. If the native path fails, qualify bounded staging or multipart publication. Preserve checksum validation, cancellation safety, and cleanup in either case. Reject unknown lengths only if the pinned client and supported ingress permit it. A conditional write that skips reading the body cannot turn a bad-digest request into a successful duplicate. Keep package boundaries logical during the probes and establish the public package surface in the consumer slice.

Use separate read and read/write credentials. Protected CI controls distribution of the write credential. Trusted developers can receive a read credential. Untrusted forks run without private credentials by default, with no write authority. Any optional read access for forks needs an explicit artifact-disclosure policy. This is the proposed interpretation of the handoff's read-only rule and `ci-only` pseudocode.

**Boundary review verdict — `safe with noted risk`.** Start with a scoped local probe. The risk is whether the binding and ingress support a commit that meets the core's size, digest, and visibility guarantees. Revisit the decision at the Phase 0 gate if the binding forces a broader storage design or changes the client's usable artifact limits.

## Implementation sequence

### Phase 0 — Qualify the stack and protocol

1. **Pin the toolchain.** Check actual package exports, peer dependencies, Worker compatibility date, and bindings in a minimal stack. Lock Bun, Moon, a single Effect 4 version, Alchemy 2, its Cloudflare provider, and the local Worker runner. Use Moon 2.6.0 or later if retaining `retryCount`. The installed 2.5.4 is the baseline for toolchain discovery. Keep the fixture repositories and caches in scratch space. Qualify the latest stable TypeScript and official Effect language service with the supported Oxlint, `oxlint-tsgolint`, and Oxfmt versions from the handoff.
2. **Record Moon traffic.** Start a loopback fixture server and run the pinned client in an isolated writer context, then a fresh reader context. Record the method, normalized and raw path where observable, operation order, body framing and sizes, response status, and authorization scheme. Capture enough known responses to establish successful fill and read, as well as missing and transient failure behaviour. Record only synthetic data and sanitized traces. Decide exact instance path and status handling from this evidence.
3. **Probe publication.** In local `workerd` with simulated R2, hold an upload open and query the final key via GET and HEAD. Verify a good upload produces exact bytes. Send wrong digests, truncation, cancellation, and oversize streams. Race valid and invalid writers against an absent key and a pre-existing valid object. Assert a miss or unchanged prior bytes during failures, and prove the bad request fails even if the target exists. Check length-known and unknown-length handling, the cap boundaries, and buffer bounds under concurrent load. Distinguish runtime ingress rejection from application rejection.
4. **Prove the Alchemy binding.** Compile and bundle a minimal stack using the pinned Worker, R2, and secret configuration APIs. Check whether lifecycle rules can be declared. If the provider lacks that support, identify the supported post-deploy step and how to verify it in the hosted gate. Record the selected options and all exact commands and outcomes in `docs/decisions.md` and `docs/verification.md`.

For the tooling check, verify the workspace language server starts and provides an Effect-specific quick fix. From a clean frozen install, show that `effect-tsgo oxlint --type-aware` rejects a deliberately floating Effect with the expected rule and accepts the corrected fixture. Separately verify strict type checking. Run Oxfmt on a fixture with unsorted imports and blank lines between top-level functions. Verify sorted import groups, unchanged side-effect import order, preserved function spacing, and an idempotent `oxfmt --check` after formatting. Record the commands, tool versions, and results. Expose format, lint, and type-check through Moon tasks shared with CI.

The Phase 0 gate passes when the recorded Moon exchange and the local publication checks are reproducible, the pinned stack probe builds, and the tooling checks pass. Keep the compatibility spike separate from the production implementation.

### Phase 1A — Deliver and prove one repository cache

Start with observable contract tests that fail because the cache behaviour is absent. Drive the Worker through HTTP with persistent local R2. Implement parsing, scoped authorization, GET/HEAD/PUT, explicit error mapping, and the qualified upload strategy. Wire core services through Effect Layers. Keep authenticated artifact responses out of shared HTTP caches. Make storage faults distinguishable from genuine misses.

Run real Moon early. Dogfood the cache in a Bun monorepo fixture with separate app and shared workspaces and a genuine workspace dependency. Use independent checkout roots, clean local state and outputs, and an execution marker excluded from task inputs and outputs. An empty-remote control must execute. In checkout A, prove the task executed and the Worker accepted AC/CAS writes. In checkout B, verify the same action hash, exact output bytes, corresponding remote reads, and an absent execution marker. Assert zero reader PUTs. Change inputs and prove a miss and a subsequent restore. Restart the Worker while retaining local R2 and restore from another fresh checkout. Keep traces and markers sufficient to diagnose a false hit caused by shared local state.

### Phase 1B — Complete the failure, security, and packaging gates

- Run the same storage contract against memory and local Worker R2. Cover byte preservation, opaque AC overwrite, verified and idempotent CAS, interruption, concurrent writers, storage failures and cleanup if staging is used. Use `fast-check` for path and key isolation, payloads, and operation sequences. Report seeds on failure. Choose expected bytes and digests independently of the implementation.
- Exercise path and authorization checks through HTTP ingress. Try encoded separators, dot segments, double encoding, and runtime normalization cases. Seed a readable repo B object before checking that A cannot access it. Compare unauthenticated responses for existing and missing keys. Verify a direct read-token PUT is denied and the object is unchanged, independently of Moon's read-only configuration. Check that a credential-free fixture builds without remote traffic and that a synthetic canary secret is absent from logs and errors.
- From a legitimately populated cache, remove or corrupt required CAS bytes through the isolated fixture while preserving AC. Record how real Moon reports and recovers from each case, and assert it cannot report a successful restore or accept partial or corrupt outputs. Test rejection of invalid uploads through the public Worker separately.
- Package the cartridge as a tarball and install it into a fresh directory outside the monorepo. Import it from a separate Alchemy stack, then typecheck and bundle its Worker. Check package exports, declarations, bundled assets, dependency resolution, and a single compatible Effect version. Confirm the package can be used without workspace-only paths or hoisted dependencies.

### Phase 1C — Close the local MVP

Complete the documented fixture, GitHub Actions examples, operations and security instructions, and verification records in the handoff. Use credential-free CI for local checks, a frozen lockfile, and repeatable commands for formatting, lint, strict type checking, dependency review, property and contract suites, Moon E2E, and consumer build. Retain each command, version, result, and evidence location. Provide the benchmark script and raw runs for cold, local-cache, and remote-cache execution, or mark measurements pending as §9 permits. Distinguish artifact HTTP hits from task restores.

The local MVP gate requires all mandatory §9 cases to pass, the consumer to build from the packed package, and docs to describe supported lifecycle configuration and safe teardown. Stop here for the proposed MVP scope. A real repository pilot measures end-to-end build time, transfer and operating effort against its existing workflow before a wider rollout or a Domain investment.

### Hosted acceptance — Separate authorization

Once deployment is authorized, use a disposable private stage. Verify real provisioning, access isolation, R2 write guarantees, effective ingress and resource limits, lifecycle rule configuration and observed expiry, secret rotation, and the Moon cross-checkout restore against that deployment. Exercise rollback by disabling the remote endpoint in clients so builds can proceed locally. Preserve the bucket by default during rollback and verify scoped, confirmed teardown separately. Record hosted results independently of local Workerd and simulated R2 evidence.

### Later phases — Scope separately

Revisit Domain when operating the cache exposes a concrete need for repository policy, credential rotation or revocation, or audited purge across deployments. If that work proceeds, qualify role and repository isolation, replay, bounded revocation delay, and purge scope before enabling management commands. Domain stays outside the artifact request path. Evaluate MCP, dashboards, or additional storage backends against a demonstrated need after the core product is qualified.

## Planning evidence

| Field | Record |
| --- | --- |
| result | `complete` |
| claim | The local implementation sequence, contracts, and decision gates are documented. |
| evidence | Read the handoff and repository instructions. Host checks found Bun 1.4.4, Moon 2.5.4, and no Git repository. Independent architecture, delivery, and test reviews informed the gates. |
| remaining uncertainty | Pinned exports, actual Moon wire behaviour, bounded R2 publication, independent consumer build, and pilot value await execution. |
| next | Run Phase 0 and capture the evidence before opening Phase 1. |

This receipt records the planning pass. The later [Phase 0 verification](verification.md) records executed commands and the scope of the results.
