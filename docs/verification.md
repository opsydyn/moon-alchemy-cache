# Moon Cache verification

- **result** — `complete`
- **claim** — Phase 0 established local feasibility for the pinned Moon/Bun workflow, R2 publication strategy, Alchemy stack, and TypeScript tooling.
- **evidence** — Host-executed checks below, with real Moon 2.6.5 and local Worker runtimes.
- **remaining uncertainty** — Production cache and packed consumer acceptance, hosted R2 semantics, lifecycle expiry, and the Alchemy probe's vendor declaration workaround.
- **next** — Build and qualify the Phase 1A cache against real Moon using persistent local R2.

## Reproduce

Run from the repository root with Bun 1.4.4. The loopback tasks require a local environment that permits binding ports. Alchemy dev uses its default local Worker port, 1337.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run moon run phase0:typecheck phase0:lint phase0:formatCheck phase0:probeAlchemy phase0:probeTooling
bun run moon run phase0:probeMoon phase0:probeR2 phase0:probeAlchemyLocal
```

The host reused the downloaded dependencies with `bun install --frozen-lockfile --ignore-scripts --offline --cache-dir /tmp/moon-cache-phase0-bun-cache`. The Bun workspace and Moon tasks at the root share one lockfile. All probes are under `experiments/phase-0`.

## Passing checks

| Moon task | Evidence |
| --- | --- |
| `phase0:probeMoon` | Real Moon 2.6.5 in two fresh checkouts of a Bun app and shared workspace. First build ran. Second reported remote cache, restored 31 identical bytes, left its execution marker absent, and made zero PUTs. |
| `phase0:probeR2` | Miniflare 4.20260730.0 and workerd 1.20260730.1, with simulated R2. Bad digest rejected before publication. In-flight GET and HEAD missed, then the completed write returned exact bytes. Good and bad concurrent writes left good data intact. Interrupted and unknown-length uploads remained absent. The 8 MiB cap accepted one byte below and exactly at the cap, then returned 413 for one byte above. |
| `phase0:probeAlchemy` and `phase0:probeAlchemyLocal` | Alchemy Bundle built one Worker output. Alchemy dev instantiated the local R2 and Worker providers, bound the synthetic secret, and served the expected 401, 404, 201, then 200 with exact fixture bytes. The local probe checked for the synthetic secret in captured logs. |
| `phase0:probeTooling` | Started the workspace Effect 0.67.4 language service on native TypeScript 7.0.2 and received the Effect-specific `yield*` quick fix. The Oxlint wrapper rejected a floating Effect and accepted the corrected fixture. Strict TypeScript passed on the corrected source. Oxfmt sorted imports, preserved side-effect order and function spacing, and passed a repeat format check. |
| `phase0:typecheck`, `phase0:lint`, `phase0:formatCheck` | Strict source checks, type-aware lint with warnings denied, and formatting passed. The isolated Alchemy source check uses the vendor declaration exception recorded in [decisions.md](decisions.md). |

## Sanitized Moon trace

Writer action hash began `dad1b86c`. The reader reported the same hash. The loopback server logged only authorization scheme, method, normalized path, framing, byte counts, and response status.

| Checkout | Request | Result |
| --- | --- | --- |
| Writer | GET `/status`, then GET instance AC | Both 404 |
| Writer | Two CAS PUTs with content lengths 386 and 31, then AC PUT with length 406 | 200 each |
| Reader | GET `/status`, then GET the same AC key | 404, then 200 |
| Reader | GET required CAS key, then retry | Injected 503, then 200 with 31 bytes |

## Qualification limits

The real Moon probe used a bounded loopback recorder with ephemeral storage. The R2 and Alchemy probes independently exercised local Worker and simulated R2 bindings. Real Moon restore against the production Worker and persistent R2, the full storage contracts, the packed consumer build, and hosted provisioning and acceptance are pending. Runtime resource limits and hosted expiry cannot be inferred from these local probes.

**Final recommendation — `needs follow-up`.** Use the local evidence to start Phase 1A.

## Phase 1A — Production Worker and Moon restore

- **result** — `complete`
- **claim** — The production cache Worker restored real Moon build outputs across clean Bun workspace checkouts with persisted local R2 data.
- **evidence** — Bun 1.4.4, Moon 2.6.5, TypeScript 7.0.2, Effect 4.1.2, Miniflare 4.20260730.0, and workerd 1.20260730.1. The HTTP contract went red with `501` at the unauthenticated-read assertion before the Worker was implemented.
- **remaining uncertainty** — Phase 1B recovery and security cases, shared storage-adapter contract, packed Alchemy consumer, and hosted behaviour.
- **next** — Qualify those failure and package paths before the local MVP claim.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run moon run cacheWorker:formatCheck cacheWorker:lint cacheWorker:typecheck cacheWorker:test phase0:lint phase0:typecheck
bun run moon run cacheWorker:testLocal phase0:probeMoon
```

`cacheWorker:testLocal` starts workerd on loopback and uses a temporary, disk-backed R2 simulation. It verifies unauthorized reads, repository scope, read-only write rejection, AC overwrite, empty CAS, checksum rejection before and after a valid write, HEAD, cache headers, unsupported encoding, and restart persistence. A real Moon writer ran the task, then a clean reader using the read credential restored the exact bytes after restart without creating an execution marker. Changing the shared workspace source caused a build. A second clean reader restored the changed bytes. The original Phase 0 wire recorder passed again using the extracted fixture.

The property suite exercises canonical paths, ambiguous path rejection, and repository and kind separation. An injected store failure verifies that authentication precedes storage and that a storage outage returns `503` instead of `404`. Formatting, type-aware lint, strict Worker and test type checking, and the frozen install passed.

## Phase 1B — Storage contract, ingress security, and Moon recovery

- **result** — `complete`
- **claim** — The memory store and the production Worker with local R2 pass one storage contract. Repository isolation, credential scope, and anonymous responses hold at HTTP ingress. Real Moon rebuilds when cached blobs are missing or corrupt.
- **evidence** — Bun 1.4.4, Moon 2.6.5, TypeScript 7.0.2, Effect 4.1.2, fast-check 4.10.2, Miniflare 4.20260730.0. All ten tasks below passed on the host in one run.
- **remaining uncertainty** — Hosted R2 error forms, edge path normalization, lifecycle expiry, and resource limits are untested. Moon's behaviour with an artifact above the 8 MiB cap is unobserved. Storage faults are injected in the memory store only.
- **next** — Close Phase 1C. The packed consumer record is below.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run moon run cacheWorker:formatCheck cacheWorker:lint cacheWorker:typecheck cacheWorker:test phase0:formatCheck phase0:lint phase0:typecheck
bun run moon run cacheWorker:testLocal phase0:probeMoon phase0:probeR2
```

Run `testLocal` through Moon or `bun run`, so the pinned Moon 2.6.5 precedes any global install on `PATH`.

| Check | Evidence |
| --- | --- |
| Shared contract, `tests/contract.ts` | Runs in `cacheWorker:test` against the memory store and in `cacheWorker:testLocal` against workerd with disk-backed R2. Properties cover byte preservation, CAS idempotence and immutability, rejection of flipped, truncated, and extended bodies, opaque AC overwrite, AC and CAS separation, and operation sequences checked against a model. Fixed cases cover the empty object, concurrent valid and invalid writers on absent and existing keys, read and write scope, a path naming another instance, unknown length, unsupported encoding, interrupted uploads, and the cap at exactly 8 MiB and one byte above. fast-check prints the seed on failure. |
| Fault injection, `tests/memory.test.ts` | A storage failure before the write, after verification, and on read returns `503` with an empty body. It publishes nothing and keeps an earlier object. A body shorter or longer than its declared length is not published. |
| Cross-repository access | A second Worker seeded and read a CAS and an AC object for `other-repo` in the same bucket. The first repository's read and write credentials received `403` on GET, HEAD, and PUT for those paths, and `404` for the same digest in their own namespace. The other repository's credentials received `401`. |
| Path spellings | 26 spellings for each of AC and CAS, sent verbatim over a socket with GET, HEAD, and a PUT carrying the other repository's exact bytes: 156 requests. 90 returned `400`, 60 returned `403`, and 6 absolute-form targets returned the runtime's own `500`. None succeeded. Afterwards the bucket held exactly the two seeded `other-repo` objects with their original bytes. |
| Anonymous probe | GET, HEAD, and PUT with no credential, another repository's credential, a malformed token, and an overlong token returned `401` with identical headers and body for a stored and an absent key. |
| Secret handling | No read or write credential appeared in about 1,500 recorded responses, in the runtime's stdout and stderr, or in Moon's output. The Worker writes no logs yet, so repeat this once request logging exists. |
| Moon restore | As in Phase 1A: fill, Worker restart, restore in a clean checkout with the read credential, then a changed input. |
| Moon with a read credential in CI | The task ran, exited zero, and stored nothing. |
| Moon recovery | With the AC entry kept and both CAS blobs deleted, then replaced by equal-length wrong bytes, a clean reader rebuilt, produced the correct output, exited zero, and did not report a remote restore. |
| Moon without a credential | The build ran and exited zero. A recorder saw one anonymous `GET /status` and nothing else. |

Three deliberate defects confirmed that the suite can fail. Skipping the digest check in the memory store failed the contract on the first property run. Dropping the `sha256` option in the R2 adapter failed the contract against workerd. Removing the instance check in the core failed the ingress security stage. That last defect passed the unit tests at the time, so the shared contract gained a cross-instance case. Each change was reverted.

## Packed consumer

- **result** — `complete`
- **claim** — A Bun install of this repository from a git commit, outside the workspace, typechecks an Alchemy stack and bundles the production Worker.
- **evidence** — 13 December 2026, Bun 1.4.4, TypeScript 7.0.2, Effect 4.1.2, Alchemy 2.0.0-beta.85. `cartridge:packCheck` copied the working tree without `node_modules`, `.alchemy`, or `.env*` files, committed that copy, and installed it with `git+file` and `trustedDependencies`. `prepare` staged the Worker. The consumer did not install `@moonrepo` or `miniflare`. Its Effect installs resolved to 4.1.2 only. TypeScript accepted the stack, and Alchemy Bundle emitted the Worker. The bundle contains `10037` and neither token binding name.
- **remaining uncertainty** — The check used a local git commit, not `github:opsydyn/moon-alchemy-cache` after this change is pushed. `alchemy dev` of that install has not been run. The package is not on the npm registry.
- **next** — Install a pushed commit in one other Moon repository and deploy that repository's own stack when that deploy is approved.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run moon run cartridge:formatCheck cartridge:lint cartridge:typecheck cartridge:test cartridge:packCheck
```

`cartridge:packCheck` installs the repository root from a local git commit into a fresh directory. The consumer marks `@opsydyn/moon-cache` trusted so Bun runs `prepare`. The script refuses a Worker file that imports anything outside `cache.ts`, `protocol.ts`, and `log.ts`. Dependency specifiers must not use `workspace:`. The consumer's TypeScript check includes the cartridge source and uses `skipLibCheck` for the reason in [decisions.md](decisions.md#cartridge-package). Alchemy Bundle then emits the staged Worker.

## Phase 1C — Local docs and credential-free checks

- **result** — `complete`
- **claim** — The repository documents how to run the cache, how credentials are scoped, and how rollback leaves the bucket in place. The same credential-free Moon tasks pass on this machine and on GitHub. The local probes that are not in that workflow are left out on purpose.
- **evidence** — Bun 1.4.4 and workspace Moon 2.6.5. Host run of the two `bun run moon` commands in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) on 5 December 2026. Format, lint, and typecheck completed. `cacheWorker:test` reported 7 passes. `cartridge:test` reported 4 passes. `cacheWorker:testLocal` restored real Moon output and rebuilt after missing and corrupt CAS. `cartridge:packCheck` typechecked an outside consumer. `phase0:probeMoon`, `phase0:probeR2`, and `phase0:probeAlchemy` passed. Moon reused cached results for some static tasks whose inputs had not changed. GitHub Actions run [47546901142](https://github.com/opsydyn/moon-alchemy-cache/actions/runs/47546901142) on `f9a5dd4` finished successfully at 17:17 GMT. The job took 33 seconds. `actions/checkout@v4` emitted a Node.js 20 deprecation notice and the run still passed. The tip commit `b7831d0` passed the same workflow in run [47553531605](https://github.com/opsydyn/moon-alchemy-cache/actions/runs/47553531605). That workflow does not run the benchmark or the pilot.
- **remaining uncertainty** — Hosted deploy remains unauthorized. The benchmark and the pilot both use a loopback Worker, so they do not predict hosted R2 or another repository.
- **next** — Hosted acceptance stays behind an explicit approval.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run moon run cacheWorker:formatCheck cacheWorker:lint cacheWorker:typecheck cacheWorker:test phase0:formatCheck phase0:lint phase0:typecheck cartridge:formatCheck cartridge:lint cartridge:typecheck cartridge:test
bun run moon run cacheWorker:testLocal cartridge:packCheck phase0:probeMoon phase0:probeR2 phase0:probeAlchemy
```

The fixture Moon uses is generated by `experiments/moon-fixture.ts`. Its tested remote block sets `retryCount: 1`. [README.md](../README.md) matches that value. [docs/operations.md](operations.md) and [SECURITY.md](../SECURITY.md) describe the credential split, the seven-day lifecycle declaration, and teardown that does not set `forceDestroy`.

`cacheWorker:benchmark` ran three repetitions on this host at 15:32 GMT. Cold pipeline times were 163ms, 78ms, and 73ms. The same checkout's second run was 24ms, 26ms, and 24ms and sent only `GET /status`. A fresh checkout restored from the Worker in 28ms, 29ms, and 26ms, reading 406 AC bytes and 31 CAS bytes. Each cold run uploaded 31, 386, and 406 bytes. The raw log is [benchmark.json](benchmark.json). No savings figure is claimed.

`cacheWorker:pilot` ran three repetitions on this host at 17:13 GMT. It cloned this repository and bundled `packages/cache-worker/src/worker.ts` to `build/worker.js`, 90,666 bytes. Moon's pipeline time was 84ms, 87ms, and 127ms for the cold bundle, 22ms, 25ms, and 27ms for the second run in the same checkout, and 27ms, 27ms, and 30ms for a fresh checkout. The second run sent only `GET /status`. The restore sent `GET /status`, then read 423 AC bytes and the 90,666-byte CAS. Each cold run uploaded 90,666, 746, and 423 bytes. The 746-byte CAS was not fetched on restore. The reader had no execution marker, and its `build/worker.js` matched the writer byte for byte. Moon restored that file even though `build/` is gitignored, because the task lists it as an output. The clone workspace sets `vcs.defaultBranch: main`; the committed workspace has no `remote` block. The raw log is [pilot.json](pilot.json). No savings figure is claimed.

## Local MVP close — access log, sample workspace, and the 8 MiB Moon run

- **result** — `complete`
- **claim** — The production Worker writes one access line per request and does not store an output one byte past 8 MiB. Moon 2.6.5 builds that output locally. The sample workspace and the three consumer workflow examples are in the repository. `phase0:probeAlchemyLocal` and `phase0:probeTooling` stay out of CI.
- **evidence** — Host run on 13 December 2026 of the two credential-free Moon commands in CI, plus this close. Format, lint, and typecheck passed for `cacheWorker`, `cartridge`, and `phase0`. `cacheWorker:test` reported 10 passes. `cartridge:test` reported 4 passes. `cacheWorker:testLocal` passed in 9.7 seconds. The oversized output was 8388609 bytes. Moon exited zero, created the execution marker, and wrote a local file of 8388609 bytes. A following GET of that digest returned 404. The Worker logged two `413` responses, both with `bytes` 8388609. Moon printed: `Failed to store blobs, will skip caching the manifest` with `expected_count=2`, `actual_count=0`, and `Failed to make HTTP request (413 Payload Too Large)`. The action hash in that warning began `69ece8fb`. That run recorded 1720 access lines, and none of the generated credentials appeared in them. `cartridge:packCheck`, `phase0:probeMoon`, `phase0:probeR2`, and `phase0:probeAlchemy` passed in the same Moon invocation.
- **remaining uncertainty** — The two `413`s match `retryCount: 1`. Moon's `expected_count=2` is its own count; this run did not explain that count beyond the warning text. CI on GitHub has not run commit `2d2eee4`. Hosted evidence is in the next section.
- **next** — Do not raise the 8 MiB cap without a new measurement.

`phase0:probeAlchemyLocal` stays local because it binds Alchemy's default port and repeats a dev smoke. The packed-consumer check already typechecks a separate stack and bundles the production Worker. `phase0:probeTooling` stays local because it starts the editor language service. CI already runs the type-aware Oxlint wrapper and strict `tsc`.

The sample workspace is [examples/moon-v2](../examples/moon-v2). It is not a root Moon project. The consumer workflow examples are [examples/github](../examples/github). They are not enabled in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). Dependency control for this repository remains the frozen lockfile and the pack check's assertion that Effect resolves to 4.1.2 only.

## Hosted disposable stage

- **result** — `complete`
- **claim** — A private R2 bucket and the production Worker are serving on Cloudflare. Moon 2.6.5 restored an output from that Worker. A bad digest is rejected, an 8 MiB + 1 byte upload is not stored, and replacing the write secret makes the previous write token fail.
- **evidence** — 13 December 2026, Alchemy 2.0.0-beta.85, profile `moon-cache`, stage `disposable`. `alchemy deploy --config experiments/phase-0/hosted.run.ts` created `BuildCacheBucket` and `BuildCacheWorker` in 15.2 seconds. The bucket attributes record lifecycle rule `expire-cache` enabled with `maxAge` 604800 seconds, and the stack requested `publicAccess: false`. The Worker URL is `https://mooncachedisposable-buildcacheoy6immvcsxhxsm5rbl5gwm4j.opsydyn.workers.dev`. `experiments/phase-0/hosted-accept.ts` then recorded anonymous `401`, bad digest `422`, read-token PUT `403`, another instance `403`, a full 8388609-byte PUT `413` with the object still absent, and a Moon reader exit 0 with `cached from remote` and no execution marker. The restored file was 33 bytes. A later deploy changed the write secret: the old write token received `401`, the new write token received `422` for a mismatched body, and the read token's PUT stayed `403`. Deploy output did not contain the tokens. Tokens are in the gitignored file `experiments/phase-0/.env.hosted`.
- **remaining uncertainty** — Objects have not been observed to expire. A PUT that declares 8388609 bytes and then sends no body was reset by the edge after about 15 seconds (`ECONNRESET`), so the `413` above is from a completed upload. Hosted path normalization was not repeated. `alchemy dev` of the packed tarball is still unrun. Alchemy state for this stage is local to this machine, under `experiments/phase-0/.alchemy`.
- **next** — Leave the stage up until teardown is requested. Destroy it with `alchemy destroy` for this config and stage. Emptying the bucket is a separate step if destroy refuses a non-empty bucket.

## Hosted pilot — this repository's Worker bundle

- **result** — `complete`
- **claim** — A fresh checkout restored this repository's Worker bundle from the disposable hosted stage. The bundle command did not run in the restoring checkout. The hosted restore was slower than building the bundle on this machine.
- **evidence** — 13 December 2026 at 16:31 GMT, Moon 2.6.5, Bun 1.4.4, task `cacheWorker:bundle`. Three input nonces each produced a 92,439-byte `build/worker.js` with the same SHA-256. Cold pipeline times were 1s, 293ms, and 230ms, and the bundle command ran. The same checkout's second run was 27ms, 25ms, and 27ms. A fresh checkout restored in 409ms, 437ms, and 566ms, reported `cached from remote`, and did not create `.pilot-ran`. The raw summary is [hosted-pilot.json](hosted-pilot.json). No savings figure is claimed.
- **remaining uncertainty** — One machine and one 92 KB artifact. The times include Moon's pipeline, not a separate accounting of R2 operations. A larger build could reverse the comparison.
- **next** — Keep the stage until a larger repository is measured or teardown is requested.

## Hosted slow task

- **result** — `complete`
- **claim** — When the task itself takes about 4 seconds and the output is one digest line, a fresh checkout restores it from the hosted stage without running the command, and that restore is faster than the cold run.
- **evidence** — 13 December 2026 at 16:46 GMT, Moon 2.6.5, Bun 1.4.4. The temporary task hashed a 1 MiB block 12,000 times. Cold task times were 4.377s, 4.218s, and 4.246s. Pipeline time was 4s. Wall time was 5484ms, 5115ms, and 5328ms. The same checkout's second run reported a local cache hit in 23ms, 24ms, and 23ms of pipeline time. A fresh checkout reported `cached from remote` in 706ms, 600ms, and 570ms of pipeline time, wall time 895ms, 887ms, and 871ms, and did not create `.pilot-ran`. The output digest matched. The raw summary is [hosted-slow.json](hosted-slow.json). The stage was left in place.
- **remaining uncertainty** — The work is a fixed hash loop, not a compiler. The 92 KB bundle measurement still shows a restore slower than its own build. A real repository can land on either side of that line.
- **next** — Use the hosted stage for a repository whose cold task takes seconds. Tear it down when that trial is finished or if it is no longer wanted.

## Mleko consumer qualification

The new consumer check rejected the previous peer range for Alchemy beta.88. With both version pairs declared, all 11 static and unit targets and all five local integration targets passed with Bun 1.4.4 on macOS arm64. Each fresh Git consumer checked peer satisfaction, one Effect version, TypeScript compilation and Worker bundling. The hosted probe now compiles in the Alchemy project so its dependency declarations do not weaken checks on the other probes. These checks do not measure hosted cache performance.

## Upgrade regression checks

The old test fixture encoded sequence 14 plus ASCII 1 identically to sequence 141 plus an empty payload. A separator now makes the encoding unambiguous. The deterministic regression and sampling checks failed before implementation. After the upgrade, all 11 static and unit targets and five integration targets passed locally with Bun 1.4.4. The Git consumers compiled with sampling configured on both supported pairs. These tests verify planned settings and local behavior, not hosted sampling frequency.

## Storage timing

The health classification regression failed before the change. All 16 local CI targets then passed, including the field allowlist, missing-object timing header, anonymous denial, integrity checks and Moon restore. Local timings do not establish hosted savings.
