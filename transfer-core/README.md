# FluxDesk transfer core

The `flux-transfer` library owns job state, HTTP transfers, local file access,
priorities, queues and bandwidth controls. It has no GUI dependency. It uses
the same job model as the Tauri bridge; folder choice and user-initiated file
opening remain in the Windows host application.

## Exercise locally

From the project root:

```sh
cargo test --locked --manifest-path transfer-core/Cargo.toml
cargo clippy --locked --manifest-path transfer-core/Cargo.toml --all-targets -- -D warnings
```

The network integration tests use loopback endpoints only. See
[transfer verification](../docs/transfer-verification.md) for the throughput
fixture and Windows execution boundary.

## Behavior

- A successful probe establishes whether the server can provide safe bounded
  ranges. Eligible files use a dynamic work queue, with window sizes adjusted
  from observed transfer rate. Origins that do not support safe ranges use
  a single stream. The same HTTP client is reused across requests; the number
  of concurrent requests is not a guarantee of the same number of TCP sockets.
- Server ranges, object length, validators and identity encoding must agree.
  The checkpoint tracks verified byte intervals, not the length of a sparse
  temporary file. A partial file or source that cannot be validated may restart
  from a clean copy. Unfinished downloads reopen paused for an explicit resume.
  An unfinished 0.1 download does not have the 0.2 interval hashes and is
  downloaded again when resumed; completed history entries are kept.
- Where present, supported HTTP digest fields are checked with the scope defined
  by [RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html); the engine checks
  checkpointed bytes and calculates an end-to-end SHA-256. A user-entered expected
  digest must be trusted separately. Mirrors require that digest, are tried
  separately, and do not receive the primary source's login.
- The engine retries transient errors with bounded delay and honors short
  server-supplied retry delays. The global speed setting is now an aggregate
  limit rather than a per-job default. Per-file caps apply to all of that
  file's parallel parts together.
- Optional Basic authentication requires HTTPS and credentials are kept in
  memory. Download and mirror URLs, including query strings, descriptions and
  local paths **are persisted**. Treat the history as private.
- Partial files live in an approved output directory. The final move is
  non-overwriting and occurs only after verification. The app retains Mark of
  the Web on Windows where the file system supports alternate data streams.
  Opening executable and other high-risk types is user-mediated via Open Folder.
- Scheduled queues are processed while the application is open, not after exit.
  FluxDesk does not replace the IDM browser extension or run a Windows service.

See [RFC 9110: If-Range](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.5)
and [Tauri's command API](https://v2.tauri.app/develop/calling-rust/).
