# FluxDesk 0.3 · Reproducible checks

Run commands from the project root using Rust, Python 3.11+ and Node 24.
Test transfers use synthetic data and ephemeral loopback ports. No download
account, API token or installed third-party download manager is needed.
Use a fresh test directory for each run; never copy local test profiles or
node_modules into a release.

## Prepare the test-only tools

```powershell
npm ci --prefix tests --ignore-scripts --no-audit --no-fund
.\tests\node_modules\.bin\playwright.cmd install chromium --only-shell
python tests/verify-desktop.py
npm test --prefix tests
cargo test --locked --manifest-path transfer-core/Cargo.toml --lib --tests
rustc --edition=2021 --test src-tauri/src/tray_lifecycle.rs -o "$env:TEMP\tray-policy.exe"
& "$env:TEMP\tray-policy.exe"
```

On Linux use `./tests/node_modules/.bin/playwright install chromium --only-shell`
and a temporary native test binary instead of the PowerShell commands. Set
`CHROMIUM_PATH` to a compatible executable if using an existing installation.

## Independent repeated gates

```powershell
python tests/repeat.py core --runs 5 --log-dir qa/core
python tests/repeat.py renderer --runs 3 --log-dir qa/renderer --renderer ui.cjs queue.cjs advanced-ui.cjs design.cjs atlas-links.cjs dropdowns.cjs window-bridge.cjs
python tests/repeat.py live --runs 3 --log-dir qa/live
python tests/repeat.py package --runs 5 --release PATH_TO_GNU_RELEASE --sevenzip 7z --log-dir qa/package
```

Each invocation requires a fresh log directory. The runner hashes the inputs
before and after every iteration, starts new processes and fails on a source
change, timeout or failed assertion. After a fix, begin again in a different
directory. Optional `--workers 2` runs two independent iterations concurrently.
`results.json` records host, duration, per-run metrics, and input and log
digests. For a longer stress run set `--runs 40`. To vary scaling and palettes
within one browser process set `FLUX_DROPDOWN_ROUNDS=4` or run
`node tests/design.cjs 20`. The package gate rechecks a single build; it does
not recompile the product or launch Windows.

| Gate | Checks |
| --- | --- |
| core | Native Rust unit and HTTP tests. Real file writes, strong validators, strict ranges, concurrency, shared limits, retry, mirrors, restart, corrupted partial recovery, publication and queue ownership. See `transfer-core/tests`. |
| renderer | The real bundled UI in local Chromium. Menus, forms, keyboard, layouts, palettes, chart, reference navigation and mocked IPC. `dropdowns.cjs` measures bounding rectangles, edges and anchoring. `window-bridge.cjs` uses separate pages, **not** native windows, for task routing, focus, pause, reopen and exit. |
| live | The real renderer drives the real Rust engine using a test-only stdin adapter. An 8 MiB + 313 byte HTTP fixture records parallel transfers, pause, nonzero resume ranges, final SHA-256 and queue controls. This is not native Tauri IPC. |
| package | Windows x64 GUI PE, version, application icon, tray shell import and task identifiers. NSIS archive integrity and extracted payload match. Not an installation or signing test. |

The package input is the **GNU** release directory containing
`fluxdesk.exe`, `WebView2Loader.dll` and
`bundle/nsis/FluxDesk_0.3.0_x64-setup.exe`. The only allowed difference
between the original and installer-copy executable is Tauri's bundle marker.
Static checks are not evidence of a working Explorer tray or WebView2 runtime.

## Test the exact executable on Windows

Use a **disposable Windows account or VM with no personal profile data**.
The test saves preferences and adds fixture downloads to its Downloads
folder. Close any previous instance. Preserve the executable's matching
loader. Install Evergreen WebView2 and the test tools above. Follow site
policy and do not disable protections to run an unsigned executable.

```powershell
$env:FLUX_DISPOSABLE_WINDOWS = '1'
node tests/windows-native.cjs 'C:\path\to\fluxdesk.exe' --interactive-tray
```

The script starts a local fixture and launches the supplied binary with
an isolated WebView2 profile and ephemeral loopback debugging port scoped
to that process. It checks that Add and File Info share a **real movable
HWND** outside the manager, that the picker fits both viewport and dialog,
and that Progress is a separate top-level window. It verifies the tray
registration API, main X-to-hide, continuing download, pause, restart and
a nonzero conditional Range resume downloading less than the complete file.
The final bytes must match the fixture's independently calculated SHA-256.

With `--interactive-tray`, follow the printed prompts: expose the icon
(including overflow if necessary), left-click to restore, open its menu,
then choose Hide, Show and Exit. Keep each menu open until prompted.
Windows PowerShell UI Automation observes the icon and the owned menu
without injecting system-wide input. The app's HWND visibility and process
exit are checked independently. If policy prevents the observer from running,
record the failure and perform [the manual checks](../docs/windows-0.3-acceptance.md).
A failed or unavailable automated check is not a pass.

Without that flag, the script tests the shared exit path during an active
transfer after the pause/resume check. Actual tray menu clicks are reported
as **not run**. In an isolated CI session entirely lacking Explorer,
`--no-explorer` also skips the tray registration and main-close assertions.
The final `WINDOWS_METRICS` JSON contains the tested binary SHA-256 and
explicit nulls for skipped checks.

For setup, upgrade, uninstall, recovery and display-scaling acceptance use [the 0.3 checklist](../docs/windows-0.3-acceptance.md)
and [earlier regression cases](../docs/windows-smoke.md).

Official references: [Microsoft WebView2 with Playwright](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/playwright),
[Playwright WebView2](https://playwright.dev/docs/webview2),
[EnumWindows](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-enumwindows),
[SetWindowPos](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowpos),
[UI Automation](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-overview),
[Tauri notification icons](https://v2.tauri.app/learn/system-tray/)
and [Windows packaging](https://v2.tauri.app/distribute/windows-installer/).
