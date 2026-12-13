# Architecture

One deployment is one Cloudflare Worker and one private R2 bucket. The Worker serves one repository. Alchemy declares both. Alchemy Domain is not on the request path.

```
Moon v2
  HTTPS, bearer token
    Worker (packages/cache-worker)
      protocol parse, auth, access log
      R2 binding
        private bucket
          repositories/<instance>/ac/<key>
          repositories/<instance>/cas/<sha256>
```

## What each package owns

| Package | Owns | Does not own |
| --- | --- | --- |
| `packages/cache-worker` | Path and digest rules, the request handler, credential check, memory store, R2 adapter, access log | Infrastructure declarations |
| `packages/cartridge` | `MoonCache`: private bucket, age lifecycle rule, Worker entry, redacted token bindings, safe outputs | Request handling |
| `experiments/phase-0` | Pinned-stack probes | Production behaviour |

`prepare` copies `worker.ts`, `cache.ts`, `protocol.ts`, and `log.ts` into `packages/cartridge/dist/worker`. A local import that is not in that list fails that script. Protocol and cache code do not import Alchemy or Cloudflare types. The R2 types stay in `worker.ts`.

## Request path

1. Compare the bearer token with the read secret and the write secret. Missing, malformed, or identical secrets fail closed before storage.
2. Parse one instance segment and either `ac` or `cas` plus a 64-character lowercase digest. The authenticated instance is the one that is stored. A path that names another instance is forbidden.
3. Derive the object key from that instance, the kind, and the digest. The client never supplies the storage key.
4. GET and HEAD read the object. PUT of a CAS object passes the request stream to R2 with the digest from the path. PUT of an AC object stores the body as opaque bytes and may replace an older result.
5. Write one JSON access line. It carries the request id, method, instance, kind, status, byte count, duration, and outcome. It does not carry the token, the digest, or the body.

A storage failure is `503`. A missing object is `404`. Those two are not interchangeable.

## What is deliberately absent

There is no Domain command, Durable Object, or shared counter on this path. Cumulative totals are sums of access lines, once an operator has a place to collect them. Hosted lifecycle expiry has not been observed. Hosted edge path rewriting was not repeated. A hosted write-token rotation was observed on the disposable stage.
