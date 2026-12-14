#!/usr/bin/env python3
"""Validate desktop configuration consistency. Does not start a native Windows app."""
import json
import re
import tomllib
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT / "src-tauri"

def load(p):
    return json.loads(p.read_text(encoding="utf-8"))

def check(cond, detail):
    if not cond:
        raise ValueError(detail)

def main():
    cfg = load(ROOT / "tauri.conf.json")
    manifests = [tomllib.loads((d / "Cargo.toml").read_text(encoding="utf-8"))
                 for d in (ROOT, PROJECT / "transfer-core")]
    check(all(m["package"]["version"] == cfg["version"] for m in manifests),
          "App, configuration and engine versions must agree")
    check("tray-icon" in manifests[0]["dependencies"]["tauri"]["features"],
          "Tauri tray icon feature disabled")
    check(cfg["build"]["frontendDist"] == "../ui", "Wrong embedded UI")
    check({w["label"] for w in cfg["app"]["windows"]} == {"main"},
          "Expected only main at startup")
    security = cfg["app"]["security"]
    check("script-src 'self'" in security["csp"], "Check the local script policy")
    tabs = {c["identifier"]: c for c in
            (load(path) for path in (ROOT / "capabilities").glob("*.json"))}
    check(set(security["capabilities"]) == set(tabs) == {"main-local", "task-local"},
          "Only the main and detached task window scopes are expected")
    granted = {}
    for tab, labels in (("main-local", ["main"]), ("task-local", ["task-*"])):
        acl = tabs[tab]
        check(acl["windows"] == labels and "remote" not in acl, "Unexpected window scope: "+tab)
        check(all(isinstance(x, str) for x in acl["permissions"]), "Inspect new permission schema")
        granted[tab] = {x[6:].replace("-", "_") for x in acl["permissions"] if x.startswith("allow-")}
    rust = (ROOT / "src/main.rs").read_text(encoding="utf-8")
    build = (ROOT / "build.rs").read_text(encoding="utf-8")
    registry = re.search(r"generate_handler!\[(.*?)\]", rust, re.S)
    check(registry, "No generated Rust command handler")
    registered = {v.strip().split("::")[-1] for v in registry[1].split(",") if v.strip()}
    declared = set(re.findall(r'"([a-z]+(?:_[a-z]+)+)"', build))
    check(registered == declared == set.union(*granted.values()),
          f"Command registry/ACL mismatch: {registered}, {declared}, {granted}")
    check({"open_task_window", "quit_app"}.issubset(granted["main-local"]),
          "No detached window or explicit exit command")
    check({"task_context", "set_task_stage"}.issubset(granted["task-local"]),
          "Detached windows need context and sizing commands")
    check("quit_app" not in granted["task-local"], "Only main can request application exit")
    check({"list_jobs", "get_settings", "add_job", "job_action"}.issubset(granted["task-local"]),
          "Required desktop operations missing from task windows")
    check(cfg["bundle"]["windows"]["nsis"]["installMode"] == "currentUser",
          "Expected a per-user installation")
    check(cfg["bundle"]["windows"]["webviewInstallMode"]["type"] == "downloadBootstrapper",
          "Expected WebView2 bootstrapper")
    for asset in cfg["bundle"]["icon"]:
        check((ROOT / asset).is_file(), "Missing icon: "+asset)
    forbidden = {".exe",".dll",".sys",".lng",".chm",".msi",".pem",".key"}
    check(not any(path.suffix.lower() in forbidden for path in (PROJECT / "ui").rglob("*")),
          "Non-renderer file in embedded UI")
    print("PASS local shell and task scopes, configured tray, versions, icons and package settings")
    print("IPC commands registered:", len(registered), "main:", len(granted["main-local"]),
          "detached:", len(granted["task-local"]))
    print("Static consistency only; not a native Windows launch.")

if __name__ == "__main__":
    main()
