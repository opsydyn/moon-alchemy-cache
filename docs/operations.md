# Operations

Deployment, spending, and publishing need an explicit approval. The checks in the README stay on this machine and in credential-free CI.

Another repository installs a reviewed commit with `bun add github:opsydyn/moon-alchemy-cache#<reviewed-commit> --trust`, then declares `MoonCache` in its own Alchemy stack. That deploy belongs to the installing repository. This repository's checks do not deploy it.

## What one deployment binds

`MoonCache` creates a private R2 bucket and a Worker. The bucket's `publicAccess` is false. The Worker receives:

| Binding | Value |
| --- | --- |
| `CACHE` | The private bucket |
| `CACHE_INSTANCE` | The instance name, as plain text |
| `CACHE_READ_TOKEN` | `Config.Redacted`, stored as a Worker secret |
| `CACHE_WRITE_TOKEN` | `Config.Redacted`, stored as a Worker secret |

The instance name is one segment of lowercase letters, digits, and hyphens, at most 63 characters. Retention defaults to 7 days and must be a positive integer. The lifecycle rule `expire-cache` deletes objects after that many days of age. Local Alchemy runs declare the rule. Hosted expiry has not been observed, so do not treat the declaration as proof that objects disappear.

The Worker caps an upload at 8 MiB. Raising that cap needs a new measurement. The cartridge does not take a separate size setting.

On 13 December 2026, Moon 2.6.5 tried to store an output of 8388609 bytes. The Worker returned `413` twice (`retryCount` is 1). Moon warned `Failed to make HTTP request (413 Payload Too Large)`, skipped the manifest, ran the task, wrote the local file, and exited zero. The CAS object was absent afterwards. A too-large output is a local build, not a cached one.

## Logs

Set `logSampleRate: 0.1` on `MoonCache` to sample about 10% of requests for structured Worker logs. Values must be finite and between 0 and 1. Sampling disables automatic invocation logs to avoid recording artifact paths. Omit the option to retain provider defaults. Count task restores from Moon output, since each task can generate many HTTP requests.

The Worker writes one JSON object per request to its console. The fields are `requestId`, `method`, `instance`, `kind`, `status`, `bytes`, `durationMs`, `storageMs`, and `outcome`. `outcome` is `read`, `miss`, `write`, `health`, `integrity`, or `error`. The line has no token, digest, or body. `miss` is a GET or HEAD `404`. Authentication and storage failures are `error`.

Successful and missing-object responses carry `Server-Timing` values for `storage` and inclusive `worker` duration in milliseconds. Storage measures one R2 binding call. PUT includes the incoming stream and GET stops at response headers. Subtraction gives elapsed time outside the call, not CPU time. Worker clocks can report zero between I/O operations. Failed authentication returns no timing header.

There is no running total in the Worker. Sum the lines where you collect them. A `404` is a cache miss. A `503` is a storage failure. Do not add those together and call the result a Moon task hit rate. Task restores are the lines Moon prints, such as `cached from remote`.

## Credentials

Generate two different 32-byte values and hex-encode them. Put the write token in protected CI. Put the read token on trusted developer machines. Do not give either token to a fork, and do not commit either value.

Moon reads the token from the environment variable named by `remote.auth.token`. For a fork workflow, omit that variable. The local credential-free fixture sent one anonymous `GET /status` and then built from source.

## Rollback

Point Moon back at a local-only workspace by removing the `remote` block, or by clearing the token variable. Builds then run in the checkout. Leave the bucket in place. Rollback does not delete artifacts.

## Teardown

The cartridge does not set `forceDestroy`. Alchemy's R2 bucket refuses to delete itself while it still holds objects, and those objects remain. Deleting the artifacts is a separate, explicit operator action. Do not empty the bucket as part of a routine deploy or rollback.

Replacing a token means updating the Worker secret and the environment that holds it. The old value stops matching when the new Worker configuration is serving. On the disposable stage, a write-token change whose plan updated the binding did that: the previous write token was rejected, the new write token authenticated, and the read token still could not PUT.

## CI shapes

This repository's [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs the local checks with no cache token.

A consumer's protected CI job exports the write token and runs Moon with `CI=true`. A trusted read-only job exports the read token and keeps `localReadOnly: true`. A fork job exports neither. Those jobs belong in the consumer repository, where the tokens are stored, and they are not enabled here.

## Measurements

`bun run moon run cacheWorker:benchmark` runs the synthetic fixture three times against the local Worker. The raw exchanges are in [benchmark.json](benchmark.json). The fixture writes 31 bytes of output. These times do not predict a real repository.

On 5 December 2026 at 15:32 GMT, Moon's pipeline time was 163ms, 78ms, and 73ms for the cold build, 24ms, 26ms, and 24ms for the second run in the same checkout, and 28ms, 29ms, and 26ms for a fresh checkout restored from the Worker. The second run sent only `GET /status`. The restore sent `GET /status`, then read 406 AC bytes and 31 CAS bytes. The cold build uploaded 31, 386, and 406 bytes. The HTTP times are from a loopback proxy in front of the Worker, not from hosted R2.

`bun run moon run cacheWorker:pilot` clones this repository and bundles the Worker three times against the same local Worker. The raw exchanges are in [pilot.json](pilot.json). The bundle is 90,666 bytes. The clone's workspace points at the loopback Worker and sets `vcs.defaultBranch: main`. The committed workspace has no `remote` block.

On 5 December 2026 at 17:13 GMT, Moon's pipeline time was 84ms, 87ms, and 127ms for the cold bundle, 22ms, 25ms, and 27ms for the second run in the same checkout, and 27ms, 27ms, and 30ms for a fresh checkout. The second run sent only `GET /status`. The restore sent `GET /status`, then read 423 AC bytes and the 90,666-byte CAS. The cold bundle uploaded 90,666, 746, and 423 bytes. The 746-byte CAS was not fetched on restore. The restored file matched the writer byte for byte, and the reader checkout did not run the bundle command. These times are this repository's Worker bundle through a loopback proxy, not hosted R2, and they do not predict another repository.
