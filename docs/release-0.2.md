# FluxDesk 0.2

FluxDesk is an independent Windows download manager. It retains the reference
window structure while rebuilding the controls, download engine and visuals
with Rust, Tauri and Material 3 Expressive.

## What changed

- The Rust engine can work on several validated byte ranges at once and adjusts
  the size of new ranges as speed changes. There is always a single-connection
  fallback. Mirrors are tried independently and require an expected SHA-256.
- Persisted interval checksums support recovery across pause, restart and an
  interrupted process. The final file is verified, then published atomically
  without replacing another file.
- Priorities, queue limits and shared/per-file bandwidth caps are enforced
  by Rust. The native scheduler uses Windows local time while the app runs.
- The download dialog plots live speed and shows the active byte ranges. There
  are four tonal palettes, light and dark themes, and reduced-motion support.
- The reference Atlas distinguishes structural templates from live controls;
  it is not a claim that every proprietary IDM feature was reimplemented.

If upgrading from 0.1, review the aggregate speed cap. A partly downloaded
file left by 0.1 has no interval checksums; it is downloaded again when resumed.
Completed history is kept. Start with test files and a disposable directory.

## Windows

Use the Setup ZIP or extract the full Portable ZIP. Keep `WebView2Loader.dll`
beside `fluxdesk.exe` in the Portable package. The Windows release is unsigned.
A verified x64 build and NSIS archive do not themselves prove native
Windows/WebView2 startup. The [Windows checklist](windows-smoke.md) and
manual CI workflow distinguish those operations.
