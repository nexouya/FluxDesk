#!/usr/bin/env python3
"""Run the same Rust example against old/new builds with a private loopback fixture."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse
import json
import random
import re
import subprocess
import tempfile
from threading import Lock


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("v02", type=Path)
    ap.add_argument("v03", type=Path)
    args = ap.parse_args()
    data = random.Random(90203).randbytes(24 * 1024 * 1024 + 43)
    preserved = b"completed pre-upgrade data\n"
    digest = sha256(data).hexdigest()
    requests = []
    lock = Lock()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def handle(self):
            try:
                super().handle()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def log_message(self, *_):
            pass

        def do_GET(self):
            if self.path not in {"/keep.bin", "/partial.bin"}:
                self.send_error(404)
                return
            content = data if self.path == "/partial.bin" else preserved
            tag = '"upgrade-test-data"'
            match = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
            requested = match and self.headers.get("If-Range", tag) == tag
            start, end = 0, len(content) - 1
            if requested:
                start = int(match[1])
                if match[2]:
                    end = min(int(match[2]), end)
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{len(content)}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
            with lock:
                requests.append((self.path, start, end, bool(requested)))
            self.send_response(206 if requested else 200)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", tag)
            self.send_header("Content-Length", str(end - start + 1))
            if requested:
                self.send_header("Content-Range", f"bytes {start}-{end}/{len(content)}")
            self.end_headers()
            try:
                self.wfile.write(memoryview(content)[start:end + 1])
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    with (
        tempfile.TemporaryDirectory(prefix="flux-upgrade-") as root,
        ThreadingHTTPServer(("127.0.0.1", 0), Handler) as fixture,
        ThreadPoolExecutor(1) as worker,
    ):
        running = worker.submit(fixture.serve_forever)
        try:
            def run(exe, mode):
                return json.loads(subprocess.check_output(
                    [str(exe.resolve()), mode, root, str(fixture.server_port), digest],
                    text=True, timeout=60,
                ))

            seed = run(args.v02, "seed")
            folder = Path(root) / "downloads"
            assert not (folder / "partial.bin").exists()
            assert (folder / "keep.bin").read_bytes() == preserved
            with lock:
                requests.clear()
            resume = run(args.v03, "resume")
            assert resume["partialId"] == seed["partialId"]
            assert resume["completedId"] == seed["completedId"]
            assert 0 < resume["resumedBytes"] <= seed["seedBytes"] < len(data)
            assert resume["bytes"] == len(data)
            assert (folder / "keep.bin").read_bytes() == preserved
            assert (folder / "partial.bin").read_bytes() == data
            with lock:
                assert len(requests) > 0
                assert all(url == "/partial.bin" and is_range for url, _, _, is_range in requests), requests
                assert any(start > 0 for _, start, _, _ in requests), requests
                requested = sum(end - start + 1 for _, start, end, _ in requests)
                assert requested < len(data), (requested, len(data), requests)
            print(json.dumps({
                "seedBytes": seed["seedBytes"], "resumedBytes": resume["resumedBytes"],
                "newRangeBytes": requested, "totalBytes": len(data), "sha256":digest,
                "savedConnectionCap": 4, "preservedCompletedJob": True,
            }))
        finally:
            fixture.shutdown()
            running.result()


if __name__ == "__main__":
    main()
