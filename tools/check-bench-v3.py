#!/usr/bin/env python3
"""Audit FluxDesk 0.3 benchmark input hashes, trial records and medians.

Checks internal consistency, not the authenticity of a report or the running
application. To actually measure your machine, run bench-v3.py instead.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = "943033aa13c47f5e6bf8cc2c24e3ae37a121f35ddfcc401784de65d14830f512"
PROFILES = {
    "v02Default": ("0.2.0", 4), "v03Default": ("0.3.0", 12),
    "v03Cap4": ("0.3.0", 4), "v02Cap12": ("0.2.0", 12),
}
SCENARIOS = {
    "unpaced": {"mib": 96},
    "perResponse": {"mib": 32, "msPer64KiB": 10},
    "requestLatency": {"mib": 32, "msPerGet": 100},
    "shared": {"mib": 32, "globalMiBPerSec": 16},
}


def check(ok, what):
    if not ok:
        raise SystemExit(f"Invalid result: {what}")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_inputs(report, archive):
    check(report["archiveSha256"] == ARCHIVE, "unexpected reference archive")
    check(report["profile"] == "release", "expected a release build")
    for name, path in (("driver", "transfer-core/examples/bench_v3.rs"), ("harness", "tools/bench-v3.py")):
        check(report[name + "Sha256"] == sha((ROOT / path).read_bytes()), name + " SHA-256")
    core = ROOT / "transfer-core"
    paths = [core / "Cargo.toml", core / "Cargo.lock", *(core / "src").rglob("*.rs")]
    current = {p.relative_to(core).as_posix(): sha(p.read_bytes()) for p in paths}
    check(current == report["candidate"]["inputs"], "candidate source SHA-256")
    if archive:
        check(sha(archive.read_bytes()) == ARCHIVE, "wrong baseline archive")
        with zipfile.ZipFile(archive) as z:
            base = "FluxDesk/transfer-core/"
            files = {n[len(base):] for n in z.namelist() if n.startswith(base)}
            paths = {"Cargo.lock", "Cargo.toml"} | {
                n for n in files if n.startswith("src/") and n.endswith(".rs")
            }
            expected = {p: sha(z.read(base + p)) for p in paths}
        check(expected == report["baseline"]["inputs"], "baseline source SHA-256")


def check_case(case, rounds, scenario):
    config = SCENARIOS[scenario]
    check(config == case["fixture"], "unexpected test configuration")
    size = config["mib"] * 1_048_576
    digest = sha(hashlib.shake_256(b"FluxDesk-0.3-network-fixture-2026").digest(size))
    check(case["sha256"] == digest, "fixture bytes")
    runs = case["runsIncludingWarmup"]
    check(set(runs) == set(case["summary"]) == set(PROFILES), "comparison groups")
    medians = []
    for k, (profile, (version, cap)) in enumerate(PROFILES.items()):
        samples = runs[profile]
        check(len(samples) == rounds + 1, "warmup plus measured sample count")
        for index, row in enumerate(samples):
            check(row["round"] == index and row["order"] == (k - index) % 4 + 1, "round rotation")
            check(row["engine"] == version and row["configuredCap"] == cap, "engine version or cap")
            check(row["sha256"] == digest and row["bytes"] == row["serverBytes"] == size, "payload")
            check(1 <= row["peakRequests"] <= min(cap, row["sockets"]), "observed concurrency")
            check(row["sockets"] <= row["getCount"] == row["responses206"], "Range/socket count")
            check(row["retries"] == 0, "unexpected transport retry")
            check(0 < row["seconds"] < 145 and math.isclose(
                row["mibSecond"], config["mib"] / row["seconds"], rel_tol=1e-12), "throughput")
        speeds = [r["mibSecond"] for r in samples[1:]]
        stats = {
            "measured": rounds, "mibSecondMedian": statistics.median(speeds),
            "mibSecondMin": min(speeds), "mibSecondMax": max(speeds),
        }
        for key, field in (("seconds", "seconds"), ("peakRequests", "peakRequests"),
                           ("getCount", "getCount"), ("connections", "sockets")):
            stats[key + "Median"] = statistics.median(r[field] for r in samples[1:])
        check(stats == case["summary"][profile], "aggregate statistics")
        medians.append(stats["mibSecondMedian"])
    old4, new12, new4, old12 = medians
    print(f"{scenario:15} defaults {old4:.2f} -> {new12:.2f} MiB/s ({new12/old4:.2f}x); "
          f"same 4 {old4:.2f} -> {new4:.2f} ({new4/old4:.2f}x); "
          f"same 12 {old12:.2f} -> {new12:.2f} ({new12/old12:.2f}x)")


def audit(path, archive, scenarios):
    result = json.loads(path.read_text(encoding="utf-8"))
    check_inputs(result, archive)
    rounds = result["rounds"]
    check(1 <= rounds <= 40 and result["warmups"] == 1, "round settings")
    check(set(result["cases"]) == set(scenarios), "unexpected set of scenarios")
    for name in scenarios:
        check_case(result["cases"][name], rounds, name)
    n = len(PROFILES) * len(scenarios)
    print(f'OK: {result["system"]} {result["arch"]}; {n*rounds} measured, {n} warmups; '
          f'baseline ZIP {"checked" if archive else "not supplied"}')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", nargs="?", type=Path, default=ROOT / "docs/benchmark-0.3.json")
    parser.add_argument("--archive", type=Path, help="also verify the 0.2 source ZIP and inputs")
    parser.add_argument("--confirmation", type=Path, help="also audit the perResponse + requestLatency repeat")
    args = parser.parse_args()
    full = audit(args.report, args.archive, SCENARIOS)
    if args.confirmation:
        repeat = audit(args.confirmation, args.archive, ["perResponse", "requestLatency"])
        for field in ("system", "arch", "rust", "python", "archiveSha256", "driverSha256", "harnessSha256"):
            check(full[field] == repeat[field], f"repeat mismatch: {field}")
        for engine in ("baseline", "candidate"):
            check(full[engine]["inputs"] == repeat[engine]["inputs"], f"repeat mismatch: {engine} source")
        print("Matching benchmark sources and build tool versions across both series.")


if __name__ == "__main__":
    main()
