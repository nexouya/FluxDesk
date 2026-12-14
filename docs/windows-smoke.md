# FluxDesk 0.2 · Windows acceptance checklist

**A successful cross-build is not proof of a native launch.** Use a
disposable Windows profile with empty test folders for the exact artifacts.
Do not disable SmartScreen, Defender, browser protections or host policy
to run an unsigned preview.

## Record before starting

1. Record the Windows 10/11 x64 build, installed Evergreen WebView2 version,
   build target, and whether this is a portable or installed run. Record
   installer, executable and loader hashes with `Get-FileHash -Algorithm SHA256`.
   Check publisher status with `Get-AuthenticodeSignature`.
2. For the portable build, extract the **entire** ZIP before running.
   Keep the x64 WebView2 loader next to the executable. It is not the
   WebView2 Runtime. The per-user NSIS setup can use the online bootstrapper
   to fetch a missing runtime, so setup can need an internet connection.
   [Tauri installer options](https://v2.tauri.app/distribute/windows-installer/)
   and [Microsoft WebView2 distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution).
3. To build a separate MSVC version, install the x64 MSVC toolchain, Visual
   Studio C++ Build Tools, the Windows SDK and WebView2.
   [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
   A source rebuild is not a runtime test of the downloaded GNU executable.

## Desktop and data

- Open a release. Check native title bar, resize, minimize, taskbar progress,
  close, reopen and single-instance behavior. Check Persian/English text,
  high-DPI layout, light and dark themes and keyboard navigation. Open and
  dismiss the speed limiter with Escape while its input is disabled.
- Check all six main menus, right-click actions, settings, scheduler,
  table sorting, long mixed-direction paths and dialogs at the minimum
  supported logical size. Confirm Cancel leaves values untouched.
- For upgrade testing, create a **disposable** 0.1 history with one completed
  and one incomplete transfer. Back it up before upgrading. Preserve the
  completed file. A legacy partial with no interval checksums should restart
  rather than append unchecked bytes.
- For installed builds, confirm per-user setup, installed files, shortcuts,
  application launch, upgrades and uninstall behavior. Record any changed
  files. Existing completed downloads must not be removed.

## Transfer steps

1. From the source root, run `python tools/range-fixture.py --port 0`.
   It prints an ephemeral loopback URL and the SHA-256 for a deterministic
   8 MiB object. Use a fresh download folder. Choose four connections and
   a per-file cap of 1,024 KiB/s to make pause testing easier.
2. Enter the URL in Add and set the expected hash in Download File Info.
   Confirm the active range table and chart update. Pause midway; the final
   path must not exist yet. Close, reopen, resume, verify completion and
   compare the saved file to the printed SHA-256 using `Get-FileHash`.
3. Repeat after an interrupted transfer in a disposable VM. Observe recovery
   from a verified checkpoint rather than a percentage inferred from sparse
   file length. If the publisher or underlying representation changed,
   a clean restart can be necessary. Do not test with valuable files.
4. Repeat with path `/no-range.bin` on the same host: no corrupt concatenation.
   A wrong expected SHA-256, `/missing.bin`, or invalid address must not be
   reported as a valid completed file. Try a missing primary with the correct
   digest and the original URL as a mirror. Repeat with unrelated content
   at the mirror: no mismatching final file.
5. Add several files for later. Change priority, order and simultaneous slots,
   set global and per-file limits, verify refill and stop-all. Schedule
   a queue while the app is minimized, then reopen within the same minute
   and check that it does not fire twice. The scheduler is not an OS service.
6. Claim a target name from outside the app mid-download using a test file.
   The existing file must remain untouched when the transfer finishes.
   Confirm removal of a completed history row leaves the completed file.

## Reproducibility

The [test instructions](../tests/README.md) explain the automated 40-round
gates and the manual Windows CI workflow. The test-only Playwright profile
is isolated from personal sessions. See [Microsoft's Playwright guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/playwright)
and the [WebView2 guide](https://playwright.dev/docs/webview2).

Record the exact artifact, runtime, case, iteration and any unexpected
behavior. Restart the affected 40-round gate after a fix. If the binary
was not executed on Windows, state **Windows runtime not tested**.
