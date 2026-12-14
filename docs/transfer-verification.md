# Transfer verification and reference boundaries

FluxDesk implements its own HTTP download engine. The IDM executable serves as a
reference for window structure; the implementation is not inferred from proprietary
code. [IDM's published feature documentation](https://www.internetdownloadmanager.com/features2.html)
describes dynamic segmentation, connection reuse, resume and scheduling. These
are behavior references, not a claim of hidden implementation parity. None of the reference executables, language files or art ship with
FluxDesk.

## What to measure

- **Correctness:** final path is readable only after the complete representation
  is written and validated. Compare downloaded bytes to the fixture, including
  faults injected within a response; merely counting bytes is insufficient.
- **HTTP behavior:** verify range, response coordinates, total length and
  representation identity. A `200` after a resume request does not validate
  appending to old bytes. Use identity encoding for byte-offset checks and see
  [RFC 9110 §14](https://www.rfc-editor.org/rfc/rfc9110.html#section-14).
- **Digests:** a `Content-Digest` value covers the specific HTTP message
  content; `Repr-Digest` covers the full representation. Neither provides
  an independent signal of publisher authenticity unless the expected value
  is obtained separately from a trusted source. See
  [RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html).
- **Resume durability:** exercise pause, graceful restart, abrupt termination,
  missing/changed partial files, and a changed server representation. For a
  failed integrity check, confirm nothing was finalized.
- **Speed:** use a controlled fixture with optional per-response throttling,
  record simultaneous responses actually observed by the server, and compare
  medians across repeat runs. Do not extrapolate loopback results to internet
  downloads, compare them with IDM, or guarantee speedup on every server.
- **Native:** distinguish portability, cross-compilation, installer structure,
  actual WebView2 startup and a real download through the application. Only the
  latter two require a Windows runtime. See the
  [Windows smoke checklist](windows-smoke.md) and
  [Tauri's installer docs](https://v2.tauri.app/distribute/windows-installer/).

## Benchmark

From the project root, in a shell with Rust and Python 3.10 or later:

```sh
cargo build --locked --release --manifest-path transfer-core/Cargo.toml --example benchmark
python3 tools/benchmark-transfer.py transfer-core/target/release/examples/benchmark --rounds 3
```

On Windows add the `.exe` suffix to the example binary path. To compare an
older version, build the same Rust example against that version and give its
binary as `--baseline PATH`. Each run uses an isolated temporary state directory,
transfers an independently generated 16-MiB file over loopback and checks every
byte. `--delay-ms` controls the server delay per 64-KiB response block, not a
global network shaping rule. `--options` can pass a JSON object of job options.

### Controlled Linux comparison with 0.1

Both engines used optimized builds, default settings, the same loopback
fixture, and an independent byte-for-byte comparison. The source file was
16 MiB; SHA-256 was
`d38d6333cda15d46440c96455550f2bf0a70c8bf790d38576fd871150fd152b5`.

| Server delay per 64 KiB per response | Matched runs | 0.1 median | 0.2 median | 0.2 peak concurrent responses |
|---|---:|---:|---:|---:|
| 10 ms | 5 | 4.89 MiB/s | 12.39 MiB/s | 4 |
| 30 ms | 3 | 1.79 MiB/s | 6.06 MiB/s | 4 |

0.1 used one response at a time on this fixture. The numbers describe Linux
with this artificial per-response delay, not typical internet bandwidth or
the running speed of the Windows binary.
