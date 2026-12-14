# FluxDesk 0.3 · Windows acceptance record

Run on Windows 10 or 11 x64 in a desktop session with Explorer and Evergreen
WebView2. Use the exact delivered ZIP, not a source rebuild. Use a disposable
profile and an empty destination folder. Never disable SmartScreen, Defender or
local policy. If a check cannot be run, mark it **not run**, not pass.

Record the Windows build, WebView2 version, display scaling, ZIP and EXE SHA-256,
and whether the run used portable or installed FluxDesk. Start the test fixture
from the source archive with `python tools/range-fixture.py --port 0`. It prints
the loopback URL and checksum for a benign test file. Keep the server running.

| Case | What to do | Pass condition |
| --- | --- | --- |
| D1 · Dropdown | Open category, queue and settings selectors at minimum sizes. Test by the edges, with long lists, Persian and English, 100% and 150% scaling, arrows, Enter, Escape and Tab. | Popup stays in its window, stays anchored to the trigger, scrolls when needed and responds to the keyboard. |
| W1 · Add and File Info | Open Add URL and enter the fixture. Drag Add by its OS title bar. Advance to File Info and minimize the manager separately. | Both stages run in an independent desktop window. Hiding or moving the manager does not move, clip or hide the task. |
| W2 · Download status | Limit the fixture to 256 KiB/s. Start it, move its progress window, close just that window, then reopen it from the manager. | Closing the progress window does not stop the job. Reopened window shows the same job and its latest progress. |
| T1 · Notification area | Check the visible tray and hidden-icons flyout. While a fixture transfers, hide and show the manager from the tray menu. Also try the manager's X and a tray left-click. | There is one icon. The manager hides and restores without restarting or stopping the job; a task window can remain visible. |
| T2 · Explicit exit | Choose Exit from the tray during another throttled fixture transfer. Launch again and resume. | All app windows and the icon disappear. Next launch retains the partial job and safely resumes. Final SHA-256 matches the fixture. |
| M1 · Upgrade | In 0.2, complete one fixture and pause another. Choose an explicit four-connection cap. Exit and back up that disposable profile before launching the matching 0.3 edition. | Old history, completed file and explicit cap remain. Unfinished job resumes from validated bytes and yields the expected SHA-256. |
| P1 · Installer | Install the delivered per-user setup on a clean profile. Start its shortcut, verify displayed version and uninstall in that disposable profile. | Installed app launches with the expected version. Uninstall does not delete downloaded files in a separate folder. |

The [0.2 Windows checklist](windows-smoke.md) has additional regression cases
for schedules, file collisions and invalid ranges. Keep results from actual
Explorer clicks and native window interaction separate from the build and
Chromium results.
