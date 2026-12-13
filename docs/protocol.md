# Protocol

The tested client is Moon 2.6.5 in HTTP mode. Paths observed from that client, and accepted by this Worker, are:

| Method | Path | Success | Miss |
| --- | --- | --- | --- |
| `GET`, `HEAD` | `/status` | `204` | — |
| `PUT` | `/<instance>/cas/<sha256>` | `201` | — |
| `GET`, `HEAD` | `/<instance>/cas/<sha256>` | `200` | `404` |
| `PUT` | `/<instance>/ac/<action-key>` | `201` | — |
| `GET`, `HEAD` | `/<instance>/ac/<action-key>` | `200` | `404` |

The instance is one segment, at most 63 characters, starting with a lowercase letter or digit, then lowercase letters, digits, or hyphens. The digest is 64 lowercase hex characters. Uppercase digests are `400`. AC and CAS keys are both that shape. An AC key is not the hash of the AC body.

`Authorization: Bearer <64 lowercase hex chars>` is required. No token is `401` with `WWW-Authenticate: Bearer`. A token for another deployment, or a path whose instance is not the bound instance, is `403`. A read token may GET and HEAD. Its PUT is `403` and does not change the object. Anonymous responses for a stored key and a missing key use the same status, headers, and body.

Other responses:

| Status | When |
| --- | --- |
| `400` | The path or the digest is not the canonical form, or the declared length is not a decimal integer |
| `405` | The method is not GET, HEAD, or PUT |
| `411` | A PUT has no `Content-Length` |
| `413` | `Content-Length` is greater than 8 MiB (`8388608`) |
| `415` | `Content-Encoding` is present and is not `identity` |
| `422` | A CAS body does not match the digest in the path |
| `503` | The binding is missing or the store fails |

Successful artifact responses use `Content-Type: application/octet-stream` and `Cache-Control: private, no-store`. A `404` is an empty miss, not an empty `200`. The body is not decompressed and not rewritten.

CAS bytes become readable only after R2 accepts the SHA-256 from the path. Repeating a valid CAS PUT is safe. An AC PUT may replace the previous opaque result. A known-length stream is required. The memory store reads exactly the declared length and does not publish a short or long body. The R2 adapter hands the runtime's framed stream to `put`.

Moon 2.6.5 sends `Content-Length` on each PUT. It retries a CAS `503` when `retryCount` is set. With no credential it sends one anonymous `GET /status` and then builds locally. An AC entry whose CAS objects are missing or corrupt is a miss: Moon rebuilds, exits zero, and does not report a remote restore.

An output of 8388609 bytes is not stored. The Worker answers that PUT with `413` and logs the declared length. Moon 2.6.5 still runs the task, writes the local file, and exits zero. The exact client lines from that run are in [verification.md](verification.md).
