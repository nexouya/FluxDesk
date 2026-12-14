#!/usr/bin/env python3
"""Compare the released 0.2 engine and this tree with one identical Rust driver.

Python 3.10+, Rust stable. The benchmark runs locally; only Cargo dependency
resolution may need the network (pass --offline to prohibit that).
"""
import argparse
import base64
import hashlib
import http.server
import itertools
import json
import os
from pathlib import Path
import platform
import re
import shutil
import statistics
import subprocess
import tempfile
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DRIVER = ROOT / "transfer-core/examples/bench_v3.rs"
ARCHIVE = "943033aa13c47f5e6bf8cc2c24e3ae37a121f35ddfcc401784de65d14830f512"
MIB = 1_048_576
BLOCK = 65_536
SEED = b"FluxDesk-0.3-network-fixture-2026"
CASES = {
    "unpaced": {"mib": 96},
    "perResponse": {"mib": 32, "msPer64KiB": 10},
    "requestLatency": {"mib": 32, "msPerGet": 100},
    "shared": {"mib": 32, "globalMiBPerSec": 16},
}
RANGE = re.compile(r"bytes=(\d+)-(\d*)")
EXE = "bench_v3.exe" if os.name == "nt" else "bench_v3"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inputs(core):
    result = {}
    for p in sorted([core / "Cargo.toml", core / "Cargo.lock", *core.joinpath("src").rglob("*.rs")]):
        result[p.relative_to(core).as_posix()] = sha(p)
    return result


def baseline(archive, temp):
    """Only the pinned 0.2 source archive is accepted, never user history."""
    if sha(archive) != ARCHIVE:
        raise ValueError("expected the unmodified FluxDesk-0.2.0-Source.zip")
    with zipfile.ZipFile(archive) as z:
        manifest = z.read("FluxDesk/docs/release-build-inputs.sha256").decode().splitlines()
        for line in manifest:
            digest, name = line.split("  ", 1)
            if not name.startswith("transfer-core/"):
                continue
            data = z.read("FluxDesk/" + name)
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"baseline hash mismatch: {name}")
            target = temp / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    return temp / "transfer-core"


def build(core, temp, build_dir, label, offline):
    work = temp / label / "transfer-core"
    sources = inputs(core)
    for relative in sources:
        (work / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(core / relative, work / relative)
    if inputs(work) != sources:
        raise RuntimeError("source changed while staging")
    (work / "examples").mkdir()
    shutil.copyfile(DRIVER, work / "examples/bench_v3.rs")
    args = ["cargo", "build", "--locked", "--release", "--target-dir", str(build_dir),
            "--manifest-path", str(work / "Cargo.toml"), "--example", "bench_v3"]
    if offline:
        args.append("--offline")
    subprocess.run(args, check=True)
    binary = temp / label / EXE
    shutil.copy2(build_dir / "release/examples" / EXE, binary)
    return binary, {"binarySha256": sha(binary), "inputs": sources}


class Fixture(http.server.ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, case):
        self.case = case
        self.data = memoryview(hashlib.shake_256(SEED).digest(case["mib"] * MIB))
        digest = hashlib.sha256(self.data)
        self.sha256 = digest.hexdigest()
        self.tag = '"' + self.sha256 + '"'
        self.repr_digest = "sha-256=:" + base64.b64encode(digest.digest()).decode() + ":"
        self.lock = threading.Condition()
        self.ids = itertools.count()
        self.active = 0
        self.reset()
        super().__init__(("127.0.0.1", 0), Response)

    def reset(self):
        with self.lock:
            if not self.lock.wait_for(lambda: self.active == 0, timeout=2):
                raise RuntimeError("prior response still in progress")
            self.peak = self.active = self.sent = self.requests = self.ranges = 0
            self.sockets = set()
            self.next_block = 0.0

    def observed(self):
        with self.lock:
            if not self.lock.wait_for(lambda: self.active == 0, timeout=2):
                raise RuntimeError("incomplete server response")
            return {
                "peakRequests": self.peak, "getCount": self.requests,
                "sockets": len(self.sockets), "responses206": self.ranges,
                "serverBytes": self.sent,
            }

    def pace(self, size):
        if "msPer64KiB" in self.case:
            time.sleep(self.case["msPer64KiB"] / 1000 * size / BLOCK)
        if "globalMiBPerSec" in self.case:
            with self.lock:
                now = time.monotonic()
                self.next_block = max(self.next_block, now) + size / (self.case["globalMiBPerSec"] * MIB)
                wait = self.next_block - now
            time.sleep(wait)


class Response(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def setup(self):
        super().setup()
        with self.server.lock:
            self.socket_number = next(self.server.ids)

    def log_message(self, *_):
        pass

    def do_GET(self):
        s = self.server
        if self.path != "/fixture.bin":
            self.send_error(404)
            return
        size = len(s.data)
        span = RANGE.fullmatch(self.headers.get("Range", ""))
        ranged = span is not None and self.headers.get("If-Range", s.tag) == s.tag
        start, end = 0, size
        if ranged:
            start = int(span[1])
            end = min(size, int(span[2]) + 1) if span[2] else size
            if start >= end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        with s.lock:
            s.active += 1
            s.peak = max(s.peak, s.active)
            s.sockets.add(self.socket_number)
            s.requests += 1
            s.ranges += int(ranged)
        sent = 0
        try:
            if "msPerGet" in s.case:
                time.sleep(s.case["msPerGet"] / 1000)
            self.send_response(206 if ranged else 200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start))
            self.send_header("ETag", s.tag)
            self.send_header("Repr-Digest", s.repr_digest)
            if ranged:
                self.send_header("Content-Range", f"bytes {start}-{end-1}/{size}")
            self.end_headers()
            for i in range(start, end, BLOCK):
                chunk = s.data[i:min(end, i + BLOCK)]
                s.pace(len(chunk))
                self.wfile.write(chunk)
                sent += len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True
        finally:
            with s.lock:
                s.sent += sent
                s.active -= 1
                s.lock.notify_all()


def trial(fixture, binary, cap, version, expected_cap):
    fixture.reset()
    addr = f"http://127.0.0.1:{fixture.server_port}/fixture.bin"
    command = [str(binary), addr, fixture.sha256, str(len(fixture.data)), str(cap)]
    env = {**os.environ, "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
    raw = subprocess.run(command, stdout=subprocess.PIPE, timeout=145, check=True, env=env)
    result = json.loads(raw.stdout)
    result.update(fixture.observed())
    if (result["engine"], result["configuredCap"]) != (version, expected_cap):
        raise RuntimeError("wrong engine version or connection cap for this group")
    if result["sha256"] != fixture.sha256 or result["bytes"] != len(fixture.data):
        raise RuntimeError("incorrect final file")
    if (result["serverBytes"] != len(fixture.data) or result["getCount"] < 1
            or result["responses206"] != result["getCount"] or result["retries"]):
        raise RuntimeError("expected one clean Range transfer; investigate before comparing")
    if not 1 <= result["peakRequests"] <= expected_cap:
        raise RuntimeError("unexpected number of simultaneous requests")
    return result


def summarize(samples):
    values = [x["mibSecond"] for x in samples]
    return {
        "measured": len(values),
        "mibSecondMedian": statistics.median(values),
        "mibSecondMin": min(values), "mibSecondMax": max(values),
        "secondsMedian": statistics.median(x["seconds"] for x in samples),
        "peakRequestsMedian": statistics.median(x["peakRequests"] for x in samples),
        "getCountMedian": statistics.median(x["getCount"] for x in samples),
        "connectionsMedian": statistics.median(x["sockets"] for x in samples),
    }


def exercise(name, commands, rounds):
    case = CASES[name]
    results = {label: [] for label in commands}
    with Fixture(case) as fixture:
        worker = threading.Thread(target=fixture.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        try:
            for n in range(rounds + 1):
                # Complete blocks rotate through each of the four ordering positions.
                labels = list(commands)
                offset = n % len(labels)
                for pos, label in enumerate(labels[offset:] + labels[:offset]):
                    sample = trial(fixture, *commands[label])
                    sample.update(round=n, order=pos + 1)
                    results[label].append(sample)
                    print(f'{name} {n}/{rounds} {label}: {sample["mibSecond"]:.2f} MiB/s '
                          f'peak={sample["peakRequests"]} GETs={sample["getCount"]} '
                          f'sockets={sample["sockets"]}', flush=True)
        finally:
            fixture.shutdown()
            worker.join()
    return {
        "fixture": case, "sha256": fixture.sha256,
        "summary": {k: summarize(v[1:]) for k, v in results.items()},
        "runsIncludingWarmup": results,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="released FluxDesk-0.2.0-Source.zip")
    parser.add_argument("output", type=Path, help="new JSON report, must not exist")
    parser.add_argument("--rounds", type=int, default=4, help="measured rounds after one warmup; use a multiple of 4")
    parser.add_argument("--cases", nargs="+", choices=sorted(CASES), default=list(CASES))
    parser.add_argument("--target-dir", type=Path, help="optional persistent Cargo build cache")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    if args.output.exists() or not 1 <= args.rounds <= 40:
        parser.error("supply a new output path and 1–40 rounds")
    if len(args.cases) != len(set(args.cases)):
        parser.error("duplicate case")
    report = {
        "system": platform.system(), "arch": platform.machine(),
        "rust": subprocess.check_output(["rustc", "--version"], text=True).strip(),
        "python": platform.python_version(), "archiveSha256": ARCHIVE,
        "driverSha256": sha(DRIVER), "harnessSha256": sha(Path(__file__)),
        "rounds": args.rounds, "warmups": 1, "profile": "release", "cases": {},
    }
    with tempfile.TemporaryDirectory(prefix="flux-v3-") as work:
        temp = Path(work)
        build_dir = (args.target_dir or temp / "target").resolve()
        prior = baseline(args.archive, temp)
        engine = ROOT / "transfer-core"
        old, report["baseline"] = build(prior, temp, build_dir, "baseline", args.offline)
        new, report["candidate"] = build(engine, temp, build_dir, "candidate", args.offline)
        commands = {"v02Default": (old, 0, "0.2.0", 4), "v03Default": (new, 0, "0.3.0", 12),
                    "v03Cap4": (new, 4, "0.3.0", 4), "v02Cap12": (old, 12, "0.2.0", 12)}
        for name in args.cases:
            case = exercise(name, commands, args.rounds)
            report["cases"][name] = case
            print(json.dumps(case["summary"]), flush=True)
        if (inputs(engine) != report["candidate"]["inputs"]
                or sha(DRIVER) != report["driverSha256"]
                or sha(Path(__file__)) != report["harnessSha256"]
                or sha(old) != report["baseline"]["binarySha256"]
                or sha(new) != report["candidate"]["binarySha256"]):
            raise RuntimeError("inputs changed during measurement; rerun")
    with args.output.open("x", encoding="utf-8") as f:
        json.dump(report, f, indent=2, sort_keys=True)
        f.write("\n")


if __name__ == "__main__":
    main()
