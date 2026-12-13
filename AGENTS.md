# AGENTS.md — OPSYDYN Moon Cache

Read `CODEX_HANDOFF.md` before modifying any code. Treat it as the authoritative product and engineering specification.

- Build original code. External reference repositories are for protocol and architecture understanding only: do not fork or copy code.
- Use TypeScript strict, Bun, Moon, Effect 4, Alchemy 2, Cloudflare Workers/R2. Pin mutually compatible dependency versions.
- Prefer types over interfaces, tagged unions over enums, pure functions and Effect Layers over classes or hidden global state.
- Keep cache artifact GET/PUT off Alchemy Domain and Durable Objects. Domain is for management only, after a working data plane exists.
- Never print, commit, or log tokens. No public bucket. CI writes; local and forked PRs read only by default.
- CAS SHA-256 must be verified before publication. Do not read entire unbounded upload bodies into memory.
- Real Moon v2 cross-checkout remote cache restore is mandatory acceptance. Do not claim compatibility based on mocks alone.
- Use property-based tests and a common contract test suite for storage adapters.
- Do not deploy Cloudflare infrastructure, spend money, push, or publish without explicit approval.
- Before each major slice, check current framework exports; record decisions and test evidence.
- Never claim a test was run if it was not. If blocked, leave clear local reproduction steps.
- To install this cache in another Moon repository, follow `skills/use-moon-cache/SKILL.md`. Do not point that repository at this repository's disposable stage.
