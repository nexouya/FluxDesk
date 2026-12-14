#!/usr/bin/env python3
"""Package only project code and sanitized design notes, not reference binaries."""
from pathlib import Path
import argparse
import hashlib
import zipfile

ROOT = Path(__file__).resolve().parent.parent
DIRS = ["ui", "src-tauri", "transfer-core", "crates", "tests", "tools", "packaging", "docs", ".github/workflows"]
TOP = ["Cargo.toml", "Cargo.lock", "package.json", "package-lock.json", "README.md", "README.fa.md", "LICENSE", "THIRD_PARTY_NOTICES.md", ".gitignore"]
OMIT = {"target", "node_modules", "__pycache__", ".git", ".cache", ".xwin", "tmp", "artifacts", "playwright-report", "test-results", "gen"}
DENIED_SUFFIXES = {".exe", ".msi", ".dll", ".ps1xml", ".zip", ".tgz", ".gz", ".log", ".pyc"}

def paths():
    for name in TOP:
        p = ROOT / name
        if p.is_file():
            yield p
    for folder in DIRS:
        root = ROOT / folder
        for p in sorted(root.rglob("*")):
            rel = p.relative_to(ROOT)
            if p.is_file() and not p.is_symlink() and not (set(rel.parts) & OMIT) and p.suffix.lower() not in DENIED_SUFFIXES:
                if p.name not in {".env", "desktop.ini"} and not p.name.startswith(".env."):
                    yield p

def build(dest):
    project = sorted(set(paths()))
    needed = ["ui/index.html", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json", "README.md"]
    names = {p.relative_to(ROOT).as_posix() for p in project}
    missing = set(needed) - names
    if missing:
        raise SystemExit(f"missing required files: {', '.join(sorted(missing))}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=8) as z:
        for p in project:
            rel = p.relative_to(ROOT).as_posix()
            info = zipfile.ZipInfo("FluxDesk/" + rel, (2026, 12, 14, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, p.read_bytes())
    with zipfile.ZipFile(dest) as z:
        assert z.testzip() is None
        assert all(name.startswith("FluxDesk/") for name in z.namelist())
        assert len(z.namelist()) == len(project)
    print(f"{len(project)} files; {dest.stat().st_size} bytes; SHA-256 {hashlib.sha256(dest.read_bytes()).hexdigest()}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    build(parser.parse_args().archive)
