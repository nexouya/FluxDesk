#!/usr/bin/env python3
"""Local-only deterministic range fixture; no network access beyond loopback."""
import argparse
import hashlib
import http.server
import re
import time
from urllib.parse import urlsplit

MIB = 1024 * 1024
CHUNK = bytes(range(256)) * 256
SIZE = 8 * MIB
ETAG = '"fluxdesk-fixture-v1"'
SHA = hashlib.sha256(CHUNK * (SIZE // len(CHUNK))).hexdigest()
RANGE = re.compile(r"^bytes=(\d+)-(\d*)$")

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_HEAD(self):
        self.serve_file(False)

    def do_GET(self):
        self.serve_file(True)

    def serve_file(self, include_body):
        path = urlsplit(self.path).path
        if path not in {"/fixture.bin", "/no-range.bin", "/slow.bin"}:
            self.send_error(404)
            return
        supports_range = path != "/no-range.bin"
        value = self.headers.get("Range")
        use_range = bool(supports_range and value and self.headers.get("If-Range", ETAG) == ETAG)
        first, last = 0, SIZE - 1
        if use_range:
            m = RANGE.fullmatch(value)
            if m:
                first = int(m[1])
                last = min(int(m[2]), last) if m[2] else last
            if not m or first > last:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{SIZE}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        self.send_response(206 if use_range else 200)
        if include_body and self.server.trace_ranges:
            # Validated offsets only; never print URLs, parameters or headers.
            print("GET", first, last, int(use_range and self.headers.get("If-Range") == ETAG), flush=True)
        self.send_header("ETag", ETAG)
        self.send_header("Content-Length", str(last - first + 1))
        self.send_header("Content-Type", "application/octet-stream")
        if supports_range:
            self.send_header("Accept-Ranges", "bytes")
        if use_range:
            self.send_header("Content-Range", f"bytes {first}-{last}/{SIZE}")
        self.end_headers()
        if include_body:
            pos = first
            try:
                while pos <= last:
                    off = pos % len(CHUNK)
                    n = min(last - pos + 1, len(CHUNK) - off)
                    self.wfile.write(CHUNK[off:off+n])
                    pos += n
                    if path == "/slow.bin":
                        time.sleep(0.07)
            except (BrokenPipeError, ConnectionResetError):
                pass

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--trace-ranges", action="store_true", help="Print requested offsets and a validator match bit")
    args = p.parse_args()
    with http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.trace_ranges = args.trace_ranges
        print(f"http://127.0.0.1:{server.server_port}/slow.bin SHA-256 {SHA}", flush=True)
        server.serve_forever()

if __name__ == "__main__":
    main()
