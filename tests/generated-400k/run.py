#!/usr/bin/env python3
"""Run 400,000 deterministic input cases in a disposable copy of the Rust core.
No edits to the production checkout. Requires Python 3.10+, Cargo and rustc.
"""
import argparse
import hashlib
import json
import os
import pathlib
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time

Path = pathlib.Path
HERE = Path(__file__).resolve().parent
MAPPING = {"context": "lib", "files": "files", "model": "model", "schedule": "schedule",
           "http": "transfer/http", "plan": "transfer/plan", "integrity": "transfer/integrity"}
FAMILIES = {"adaptive_coverage", "saved_intervals", "content_range", "resume_validator",
            "representation_digest", "host_limits", "mirror_identity", "filename_policy",
            "overnight_calendar", "queue_choice"}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fingerprint(core):
    paths = [core / "Cargo.toml", core / "Cargo.lock"] + sorted((core / "src").rglob("*.rs"))
    return {x.relative_to(core).as_posix(): sha(x) for x in paths}


def generator_hashes():
    return {f.name: sha(f) for f in [HERE / "run.py"] + [HERE / (k + ".rs") for k in MAPPING]}


def compile_tests(app, env, offline):
    cmd = ["cargo", "test", "--locked", "--release", "--lib", "--no-run", "--message-format=json"]
    if offline:
        cmd.append("--offline")
    proc = subprocess.run(cmd, cwd=app, env=env, stdout=subprocess.PIPE, text=True)
    executables = []
    for line in proc.stdout.splitlines():
        item = json.loads(line)
        if item["reason"] == "compiler-message":
            print(item["message"]["rendered"], file=sys.stderr)
        if item.get("executable") and item["profile"]["test"] and item["target"]["name"] == "flux_transfer":
            executables.append(Path(item["executable"]).resolve())
    proc.check_returncode()
    assert len(executables) == 1, "Expected a single Rust test executable"
    return executables[0]


def runtime_arch(lib, binary, env):
    lib = lib.resolve()
    loader = lib / "ld-linux-x86-64.so.2"
    command = [str(loader), "--inhibit-cache", "--library-path", str(lib)]
    bound = subprocess.check_output(command + ["--list", str(binary)], env=env, text=True)
    hashes = {}
    for line in bound.strip().splitlines():
        if line.strip().startswith("linux-vdso."):
            continue
        match = re.search(r"=>\s+(/\S+)\s+\(", line)
        assert match, "Unverified loader line: " + line
        path = Path(match[1])
        assert path.resolve().is_relative_to(lib), "Unexpected host library: " + str(path)
        hashes[path.name] = sha(path)
    assert {"libc.so.6", "libgcc_s.so.1", loader.name} <= hashes.keys()
    version = subprocess.check_output([str(loader), "--version"], env=env, text=True).splitlines()[0]
    return command, {"scope": "Arch Linux userspace on host kernel; not a full guest OS or desktop",
                     "loader": version, "runtimeSha256": hashes}


def execute(command, binary, app, env, label):
    started = time.monotonic()
    proc = subprocess.run(command + [str(binary), "fd400_", "--nocapture", "--test-threads=1"],
                          cwd=app, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    lines = proc.stdout
    print(label + "\n" + lines[-5000:], flush=True)
    proc.check_returncode()
    done = re.findall(r"FD400_DONE (\w+) (\d+) (\d+) ([0-9a-f]{64})", lines)
    assert len(done) == len(FAMILIES) and {x[0] for x in done} == FAMILIES, "Unexpected families"
    assert re.search(r"test result: ok\. 10 passed; 0 failed; 0 ignored;", lines), "Missing Rust pass"
    data = {name: dict(distinctCases=int(count), elapsedMs=int(ms), orderedInputSha256=digest)
            for name, count, ms, digest in done}
    assert all(v["distinctCases"] == 40000 for v in data.values())
    assert len({v["orderedInputSha256"] for v in data.values()}) == len(data)
    total = sum(v["distinctCases"] for v in data.values())
    assert total == 400000
    return dict(distinctCases=total, failedCases=0, families=data,
                wallMs=round((time.monotonic()-started)*1000)), lines


def main():
    if not __debug__:
        raise RuntimeError("Assertions require Python without -O")
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument("core", type=Path, help="Path to the matching transfer-core crate")
    a.add_argument("report", type=Path, help="Fresh JSON result file")
    a.add_argument("--target-dir", type=Path, help="Optional separate Cargo build cache")
    a.add_argument("--offline", action="store_true", help="Use cached dependencies only")
    a.add_argument("--arch-lib", type=Path, help="Optional verified Arch x86_64 usr/lib for a second run")
    args = a.parse_args()
    core = args.core.resolve()
    report = args.report.resolve()
    logs = {"host": report.with_suffix(".host.log")}
    if args.arch_lib:
        logs["arch"] = report.with_suffix(".arch.log")
    if any(p.exists() for p in [report, *logs.values()]):
        a.error("Use fresh report and log filenames")
    if report.is_relative_to(core) or (args.target_dir and args.target_dir.resolve().is_relative_to(core)):
        a.error("Do not write into the production crate")
    before = fingerprint(core)
    generator = generator_hashes()
    print("Production inputs:", len(before), flush=True)
    start = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="flux-fd400-") as t:
        tmp = Path(t)
        app = tmp / "transfer-core"
        for rel in before:
            (app/rel).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(core/rel, app/rel)
        assert fingerprint(app) == before
        (app/"qa").mkdir()
        for test, module in MAPPING.items():
            shutil.copyfile(HERE/(test+".rs"), app/"qa"/(test+".rs"))
            assert sha(app/"qa"/(test+".rs")) == generator[test+".rs"]
            with (app/"src"/(module+".rs")).open("a", encoding="utf8") as f:
                f.write('\n#[cfg(test)]\ninclude!(concat!(env!("CARGO_MANIFEST_DIR"), "/qa/'+test+'.rs"));\n')
        env = dict(os.environ)
        env["CARGO_TARGET_DIR"] = str(args.target_dir.resolve() if args.target_dir else tmp/"target")
        env["CARGO_TERM_COLOR"] = "never"
        binary = compile_tests(app, env, args.offline)
        for key in ("LD_LIBRARY_PATH", "LD_PRELOAD", "LD_AUDIT"):
            env.pop(key, None)
        executable_sha = sha(binary)
        runs, transcripts = {}, {}
        runs["host"], transcripts["host"] = execute([], binary, app, env, "host")
        if args.arch_lib:
            cmd, details = runtime_arch(args.arch_lib, binary, env)
            runs["arch"], transcripts["arch"] = execute(cmd, binary, app, env, "Arch Linux userspace")
            runs["arch"].update(details)
            for name in FAMILIES:
                assert (runs["host"]["families"][name]["orderedInputSha256"] ==
                        runs["arch"]["families"][name]["orderedInputSha256"]), "Replay mismatch"
        assert sha(binary) == executable_sha
    assert fingerprint(core) == before, "Production input changed during run"
    assert generator_hashes() == generator, "Generator changed during run"
    version = re.search(r'(?m)^version\s*=\s*"([^"]+)"', (core/"Cargo.toml").read_text()).group(1)
    try:
        os_name = platform.freedesktop_os_release().get("PRETTY_NAME")
    except (OSError, AttributeError):
        os_name = platform.system()
    runs["host"]["system"] = os_name
    for label, log in logs.items():
        with log.open("x", encoding="utf8") as dest:
            dest.write(transcripts[label])
        runs[label]["transcriptSha256"] = sha(log)
    result = dict(status="pass", version=version, distinctCases=400000, failedCases=0, harnesses=10,
                  scope="10 Rust property tests x 40,000 distinct input cases. Replays do not add cases. No GUI or end-to-end downloads.",
                  architecture=platform.machine(), rustc=subprocess.check_output(["rustc", "--version"], text=True).strip(),
                  cargo=subprocess.check_output(["cargo", "--version"], text=True).strip(), profile="release",
                  executableSha256=executable_sha, runs=runs, wallMsIncludingBuild=round((time.monotonic()-start)*1000),
                  productionSha256=before, generatorSha256=generator, productionInputsUnchanged=True)
    with report.open("x", encoding="utf8") as dest:
        json.dump(result, dest, indent=2, sort_keys=True)
        dest.write("\n")
    print("PASS: 400000 distinct deterministic cases across 10 Rust property tests")
    return 0


if __name__ == "__main__":
    sys.exit(main())
