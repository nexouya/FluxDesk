# FluxDesk 0.3.1 · Fixed eight-connection default

The default per-file connection limit is always **8** for new profiles and
profiles that have no saved value. That setting never auto-changes to 12 or
16. It is independent of the number of files allowed to download at once.
An existing saved setting, host override, history, or checkpoint is not
rewritten. To apply 8 to an existing profile, choose Settings → Connections
and limits → Maximum connections and save 8.

The connection setting is a limit, not a promise about the origin. On sufficiently
large, range-capable downloads the engine can open eight concurrent requests.
Small files, backoff and origins that do not support safe byte ranges may use
fewer. Manual per-file limits from 1 to 16 and per-host rules remain available.

This patch does not change retry counts or the on-disk checkpoint and integrity
code. See [the 0.3.0 upgrade notes](update-0.3.md) for that behavior. The old
benchmark reports in this archive compare **0.2.0 with 0.3.0**, not 0.3.1,
whose new default is 8. No benchmark figure is a guaranteed internet speed.

The setup is unsigned. Native Windows execution and Explorer interaction
are tracked separately from the release build and static installer checks.

The actual loopback HTTP server recorded eight simultaneous byte-range requests
in all five no-override trials. Each output's SHA-256 matched independently.
The core suite passed 52 tests, including preservation of existing per-file
settings. Chromium showed the eight-connection setting in both locales.
See [0.3.1 test results](default8-0.3.1.json).
