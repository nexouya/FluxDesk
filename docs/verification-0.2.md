# FluxDesk 0.2.0 verification

The production Windows x64 app was cross-built from the source listed in
`release-build-inputs.sha256`. The data below separates native-engine,
browser, and static package evidence. Repetitions are not counts of distinct
features.

| Test area | Environment | Result |
|---|---|---|
| Official IDM REA structural reference | Static Windows PE input inspected on Linux | 40/40; 437 payloads, 106 main dialog templates, 1,061 controls |
| Rust engine | Linux x86_64; local HTTP and real files | 40/40 × 41 tests; includes abrupt process exit, restart recovery, selective retransmission and final bytes |
| General renderer and queue regression | Chromium with the packaged content security policy | 40/40; 15 renderer groups per run plus queue checks |
| New UI, design and Atlas | Chromium; renderer and controlled IPC | Each focused suite passed 40/40; Atlas exercises all 106 diagrams and 49 live or related workflow links |
| Renderer connected to the Rust engine | Chromium plus a test-only Rust bridge on Linux; actual HTTP and disk writes | 40/40; each run showed four active range workers, paused and resumed with new nonzero ranges, and verified all 8,388,921 bytes plus SHA-256 |
| Windows x64 GUI and NSIS installer structure | Linux cross-build and fresh static unpack/compare | 40/40; identical loader and app bytes except for Tauri's three-byte installer marker |
| Windows install / WebView2 execution | No Windows host available | Not run; the Windows test binaries were compiled, not executed |

The live fixture output SHA-256 was
`baf9b0b325671553c3388c59c74d15e598952fb6e428df6915d94963194a8e48`.
Its bridge is a test example, not installed with the desktop program.
The [controlled benchmark](transfer-verification.md) is a Linux loopback
measurement, not an internet performance guarantee or a comparison to IDM.

The released portable executable and setup carry no publisher signature.
See the [Windows checklist](windows-smoke.md) for launching these exact
binaries on Windows and a separate optional Windows source-build test.

See [the machine-readable test record](qa-runs-0.2.json).
