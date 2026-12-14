# FluxDesk 0.1 baseline verification

This records the delivered 0.1 build, not the features or verification status
of a later build. The 0.1 Rust regression suite was also rerun 40 times against
that version's immutable source archive (12 tests per run, 40/40 rounds).

## Evidence and design

- Reference build: the publisher's official IDM 6.43 Build 20 installer and the seven supplied screenshots. The local Portable Build 18 directory was not available.
- Method: static PE resource inspection with REA 7.0.0. No IDM executable was run. See the inventory for resource coverage, and the app's independent Atlas for read-only template views.
- Semantic Material color roles: 19 dark and 19 light foreground/background pairs checked against 4.5:1 for normal text. Lowest ratio in the checked dark set: 6.89:1; light: 5.93:1.
- Browser QA concerns the renderer and interaction only. It does not substitute for WebView2/Windows native execution.

## Native transfer engine

The loopback HTTP integration suite checks that the real Rust transfer engine:

1. Pauses and resumes using a byte range after reopening persisted state; produces byte-for-byte correct output.
2. Safely restarts when a server advertises ranges but ignores a resume request, instead of appending the full response.
3. Does not replace a pre-existing file with the same name.
4. Exposes a failed transfer for a missing endpoint and does not create a completed file.

Unit tests also exercise strict Content-Range handling, and reject weak
validators for resumed transfers. This release uses one connection per file
and can run several different downloads concurrently.

```bash
cargo test --manifest-path transfer-core/Cargo.toml --locked
python3 tools/check-colors.py
```

See the [Windows smoke checklist](windows-smoke.md) for the native run that still needs a Windows host if no native-run evidence is supplied.

## Renderer regression run

A Chromium run passed fifteen groups: clean first launch, reference layout and
sample state, six menus, context and keyboard controls, filtering and sorting,
URL validation/confirm/queue, all nine settings tabs, scheduler, three progress
tabs and detail toggle, English/light theme, compact to Full-HD layout, the reference atlas, additional desktop commands, non-destructive cancellation,
and no unexpected resource requests or renderer errors.

The Rust test suite also checks queue validation/persistence, destination
validation, request authorization handling, and state settings. Windows test
executables were cross-compiled; this does not establish execution on Windows.

## Reference Atlas

Renderer checks exercised the Help menu entry, all 1,061 selectable controls
across the 106 extracted templates, filters, search, closing with Escape, and
Persian/English layouts. The atlas shows verified structure as read-only data;
it is not a claim that every original control's behavior was replicated.
