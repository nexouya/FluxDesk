# FluxDesk 0.3

This is an in-place update of FluxDesk 0.2, not a new product. It retains the
same app identity and reads existing history and settings. The 0.2 release
archives are separate and unchanged. Windows x64 releases are unsigned.

## Windows interaction

- Add URL, Download File Info and progress are desktop windows in the native
  app. The standalone Chromium preview still renders them in-page because
  it has no access to the operating system's window manager.
- FluxDesk can run in the Windows notification area. Use the tray icon to
  show or hide the manager. Use its explicit Exit action to stop and close
  the application. Hidden Windows notification icons may be behind the taskbar
  overflow. [Tauri's tray guide](https://v2.tauri.app/learn/system-tray/)
  and [WebviewWindow reference](https://v2.tauri.app/reference/javascript/api/namespacewebviewwindow/)
  describe the native interfaces.
- A bounded dropdown remains anchored near its control. Test both sides of a
  narrow window, long lists, the edge of a modal, keyboard input and RTL.

## Engine and measurements

[aria2's manual](https://aria2.github.io/manual/en/html/aria2c.html) is a design
reference for split thresholds, connection limits, ordered piece selection
and retry/failover strategies. FluxDesk uses original Rust code for HTTP(S),
not the aria2 binary or added BitTorrent, FTP, SFTP or Metalink protocols.
Checksums, verified ranges and no-overwrite publication still apply. A single
stream remains necessary for origins that ignore safe ranges.

An alternate mirror can contribute a range only when an expected SHA-256
is supplied. Per-source validators and response bounds still apply. The
composite file is never published unless its final SHA-256 matches. A bad
mirror can trigger a clean retry from the primary rather than corrupt output.

There are two distinct speed comparisons: both engines with the same
connection limit, and each engine with its own fresh default. An existing
explicit setting carries over. Benchmarks use the exact same fixture bytes
and compare the resulting file; results from local test servers are not
internet bandwidth guarantees. The [benchmark report](benchmark-0.3.md)
includes exact conditions, all runs, and cases with little or no improvement.

## Upgrade verification

`tools/check-upgrade.py` starts a loopback server and runs the same
`transfer-core/examples/upgrade_fixture.rs` driver compiled against the
verified 0.2 archive and the 0.3 source. The 0.2 driver saves a completed job,
an interrupted job with byte-range proofs, and a four-connection setting in
an isolated profile. The 0.3 driver reopens the profile and resumes. The test
checks record IDs, bytes actually requested from the server, retention of the
explicit cap, and byte-for-byte equality of both output files. It does not
read or modify your FluxDesk history.

All five Linux runs passed. Each run verified a 25,165,867-byte output and
reused 1,058,251–1,105,694 confirmed bytes without asking for them again.
The previously completed file and four-connection cap were retained. See the
[raw migration results](migration-0.3.json).

## Verification boundary

The bounded dropdown was checked at 192 placements in Chromium (four device
scales; Persian and English), including long labels, keyboard input, and
small task-window dimensions. Separate simulated IPC tests cover Add, File
Info, two simultaneous progress windows, pause/resume and completion. The
Rust transport test suite passes 52 tests across the unit and
integration test groups on Linux. It tests mirroring, byte-range checkpoint
recovery, and rejection of corrupt output. See the [dropdown measurements](dropdowns-0.3.json)
and [test evidence](qa-runs-0.3.json).

The `x86_64-pc-windows-gnu` release binary and its NSIS setup passed five
static package checks, including installer extraction and confirmation that its
executable differs from the portable file only in Tauri's expected three-byte
installer marker.

Browser rendering and Linux file I/O are not Windows runtime tests. A Windows
x64 build and extracted NSIS installer can be checked without running them.
On a real Windows host, also test the visible tray in Explorer, click its menu,
move the separate windows, check focus and taskbar behavior, and confirm that
an actual running download survives hiding the main window.
The [Windows acceptance record](windows-0.3-acceptance.md) gives the separate
pass criteria for each check.
