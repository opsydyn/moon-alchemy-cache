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
