<div align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="XDM: FluxDesk desktop download manager">
  <p><strong>English</strong> · <a href="README.fa.md">فارسی</a></p>
</div>

FluxDesk is a desktop download manager for HTTP and HTTPS. Arch Linux x86_64 is the primary Linux target; Windows x64 is supported by the same Rust transfer engine. XDM is the repository name; the installed app and command are named FluxDesk and `fluxdesk`.

## What it does

| Feature | Behavior |
| --- | --- |
| Parallel downloads | Eight connections per file by default. Saved preferences are preserved; the server still has to support valid byte ranges. |
| Recovery | Checkpointed ranges survive a process restart. Short interruptions can retry automatically; after the retry budget runs out, click **Resume**. |
| Verification | Range validation and optional SHA-256 verification. An integrity failure does not publish a completed file. |
| Queue and desktop | Queues, scheduling while the app is running, global and per-file rate limits, independent progress windows, and an English/Persian interface. |

## Downloads

Get the Windows x64 installer, Arch Linux x86_64 package and checksums from [GitHub Releases](https://github.com/nexouya/XDM/releases). The binaries are unsigned.

## Build and install

### Arch Linux x86_64

Use an up-to-date Arch system with the `base-devel` tools. Run as a normal user:

```bash
bash packaging/arch/source.sh
cd build/arch
makepkg -si
```

Launch `fluxdesk` from the app menu or terminal. The [Arch desktop guide](docs/arch-desktop-fa.md) covers KDE, GNOME, Wayland/X11, tray behavior and the folder picker. Without a compatible tray host, **minimize** the main window to keep downloads running; closing it can quit the app.

### Windows x64

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Windows: Rust MSVC, Visual Studio C++ Build Tools, Windows SDK and WebView2. From the project root:

```powershell
cargo install tauri-cli --version 2.13.1 --locked
cargo tauri build --target x86_64-pc-windows-msvc --bundles nsis
```

For other Linux distributions, use [Tauri's Linux prerequisites](https://v2.tauri.app/start/prerequisites/) and build with `cargo build --release --locked --manifest-path src-tauri/Cargo.toml`. The Arch package is not a generic Linux installer.

## Tests

```bash
cargo test --locked --manifest-path transfer-core/Cargo.toml --lib --tests
python3 tests/generated-400k/run.py transfer-core fluxdesk-400k.json
```

The 0.3.2 engine passed [400,000 distinct generated inputs](docs/fluxdesk-400k.json) across ten test families. The same cases were replayed with Arch userspace libraries; this is not a count of live downloads or GUI tests. See the [test guide](tests/README.md) for the separate renderer, HTTP and desktop checks.

## Project layout

- `transfer-core/`: transfer planning, validation, checkpointing and queues.
- `src-tauri/`: native webview, window, picker and notification-area integration.
- `ui/`: bilingual, local desktop interface.
- `packaging/arch/`: reproducible local package recipe.

## License

FluxDesk's original source code is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). Bundled fonts, icons, and dependencies retain their respective licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

This project is independent of other download managers with similar names.
