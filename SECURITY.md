# Security

This cache stores build outputs for one repository. A caller who can write can replace an action result. A caller who can read can retrieve every artifact in that repository. Treat both tokens as secrets.

## Trust

| Caller | Credential | Expected behaviour |
| --- | --- | --- |
| Protected CI | Write token | May PUT and GET for the bound instance |
| Trusted developer | Read token | May GET and HEAD. PUT returns 403 and leaves the object unchanged |
| Untrusted fork or anonymous caller | None | Builds locally. Cache requests return 401 |

Each deployment binds one instance. A token for that instance cannot read or write another instance, including when the object exists in the same bucket. The Worker compares tokens with a timing-safe equality check and fails closed when the tokens are missing, malformed, or equal.

Anonymous responses for a stored key and a missing key use the same status, headers, and body. Artifact responses send `Cache-Control: private, no-store`.

## Integrity

CAS objects become readable only after R2 accepts the SHA-256 in the path. A mismatch returns 422 and does not replace a previous good object. AC objects are opaque and may be overwritten by the write token. An AC entry can outlive its CAS objects. Moon 2.6.5 rebuilt in that case during the local test. It did not report a remote restore.

Each request appends one JSON access line: request id, method, instance, kind, status, byte count, duration, and outcome. The line has no authorization header, token, digest, object key, or body. The local suite checks that the generated tokens are absent from those lines, from other responses, from runtime output, and from Moon's output.

## Limits of this model

Hosted R2, edge path normalization, lifecycle expiry, and secret rotation on a live Worker have not been tested. There is no revocation list. Replacing a Worker secret is the rotation mechanism, and it takes effect on the next Worker configuration. Domain management is not on the request path.

The disclosure contact is unset. Until one is published, report a vulnerability privately to the repository owner. Do not open a public issue that includes a token or an artifact.
