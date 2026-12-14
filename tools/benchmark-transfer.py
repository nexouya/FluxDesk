#!/usr/bin/env python3
"""Controlled engine benchmark: capped bytes/s per HTTP response, loopback only."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import random
import re
import statistics
import subprocess
import tempfile
import threading
import time

SIZES = {"chunk": 64 * 1024, "file": 16 * 1024 * 1024}


def make_handler(dataset, delay):
    sha = hashlib.sha256(dataset).hexdigest()
    state = {"active": 0, "peak": 0, "requests": 0}
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_):
            pass

        def do_HEAD(self):
            self.send_file(False)

        def do_GET(self):
            self.send_file(True)

        def send_file(self, body):
            if self.path != "/fixture.bin":
                self.send_error(404)
                return
            start, end = 0, len(dataset) - 1
            etag = '"' + sha + '"'
            found = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
            ranged = found and self.headers.get("If-Range", etag) == etag
            if ranged:
                start = int(found[1])
                end = min(int(found[2]), end) if found[2] else end
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{len(dataset)}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
            self.send_response(206 if ranged else 200)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", etag)
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Content-Type", "application/octet-stream")
            if ranged:
                self.send_header("Content-Range", f"bytes {start}-{end}/{len(dataset)}")
            self.end_headers()
            if not body:
                return
            with lock:
                state["active"] += 1
                state["peak"] = max(state["peak"], state["active"])
                state["requests"] += 1
            try:
                for offset in range(start, end + 1, SIZES["chunk"]):
                    time.sleep(delay)
                    self.wfile.write(view[offset:min(end + 1, offset + SIZES["chunk"])])
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            finally:
                with lock:
                    state["active"] -= 1

    view = memoryview(dataset)
    return Handler, state, lock, sha


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("binary", type=Path)
    p.add_argument("--baseline", type=Path)
    p.add_argument("--options", default="{}", type=json.loads)
    p.add_argument("--rounds", type=int, default=3)
    p.add_argument("--delay-ms", type=float, default=10)
    args = p.parse_args()
    if not 1 <= args.rounds <= 40 or not 0 <= args.delay_ms <= 100:
        p.error("require 1–40 rounds and 0–100 ms delay")
    if not isinstance(args.options, dict):
        p.error("--options must be a JSON object")
    # Deterministic, nonrepeating contents with independently calculated digest.
    data = random.Random(162619).randbytes(SIZES["file"])
    handler, counters, lock, digest = make_handler(data, args.delay_ms / 1000)
    cmd = [("baseline", args.baseline, {})] if args.baseline else []
    cmd.append(("candidate", args.binary, args.options))
    samples = {label: [] for label, *_ in cmd}
    with (
        tempfile.TemporaryDirectory(prefix="flux-bench-") as temp,
        ThreadingHTTPServer(("127.0.0.1", 0), handler) as server,
        ThreadPoolExecutor(1) as worker,
    ):
        expected = Path(temp) / "expected.bin"
        expected.write_bytes(data)
        server.daemon_threads = True
        running = worker.submit(server.serve_forever)
        url = f"http://127.0.0.1:{server.server_port}/fixture.bin"
        try:
            for i in range(args.rounds):
                # Alternate order to reduce temperature/cache bias.
                for label, binary, options in (cmd if i % 2 == 0 else reversed(cmd)):
                    until = time.monotonic() + 2
                    while True:
                        with lock:
                            if counters["active"] == 0:
                                counters.update(peak=0, requests=0)
                                break
                        if time.monotonic() >= until:
                            raise RuntimeError("previous fixture request still active")
                        time.sleep(0.01)
                    result = subprocess.run(
                        [str(binary.resolve()), url, json.dumps(options), str(expected)],
                        capture_output=True, text=True, check=True, timeout=95,
                    )
                    sample = json.loads(result.stdout)
                    assert sample["bytes"] == len(data)
                    with lock:
                        sample.update(peakResponses=counters["peak"], requests=counters["requests"])
                    samples[label].append(sample)
                    print(json.dumps({"round": i + 1, "run": label, **sample}), flush=True)
        finally:
            server.shutdown()
            running.result()
    medians = {key: statistics.median(s["mebibytesPerSecond"] for s in values) for key, values in samples.items()}
    print(json.dumps({"sha256": digest, "medianMiBPerSecond": medians, "rounds": args.rounds,
                      "delayMillisecondsPerResponseChunk": args.delay_ms}))


if __name__ == "__main__":
    main()
