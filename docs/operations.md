# Operations

Deployment, spending, and publishing need an explicit approval. The checks in the README stay on this machine and in credential-free CI.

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

## Credentials

Generate two different 32-byte values and hex-encode them. Put the write token in protected CI. Put the read token on trusted developer machines. Do not give either token to a fork, and do not commit either value.

Moon reads the token from the environment variable named by `remote.auth.token`. For a fork workflow, omit that variable. The local credential-free fixture sent one anonymous `GET /status` and then built from source.

## Rollback

Point Moon back at a local-only workspace by removing the `remote` block, or by clearing the token variable. Builds then run in the checkout. Leave the bucket in place. Rollback does not delete artifacts.

## Teardown

The cartridge does not set `forceDestroy`. Alchemy's R2 bucket refuses to delete itself while it still holds objects, and those objects remain. Deleting the artifacts is a separate, explicit operator action. Do not empty the bucket as part of a routine deploy or rollback.

Replacing a token means updating the Worker secret and the environment that holds it. The old value stops matching when the new Worker configuration is serving. That rotation has not been exercised on a hosted Worker.

## CI shapes

This repository's [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs the local checks with no cache token.

A consumer's protected CI job exports the write token and runs Moon with `CI=true`. A trusted read-only job exports the read token and keeps `localReadOnly: true`. A fork job exports neither. Those jobs belong in the consumer repository, where the tokens are stored, and they are not enabled here.

## Measurements

Cold, local-cache, and remote-cache timings are not measured yet. [docs/verification.md](verification.md) records that gap. Do not quote a savings figure from this repository.
