#!/usr/bin/env python3
"""Verify a release file is Windows x64 and package it with its checksum."""
from pathlib import Path
import argparse
import hashlib
import struct
import zipfile

def check_pe(data, nsis=False):
    assert data[:2] == b'MZ', 'missing DOS header'
    pe, = struct.unpack_from('<I', data, 0x3c)
    assert data[pe:pe+4] == b'PE\0\0', 'missing PE signature'
    machine, sections = struct.unpack_from('<HH', data, pe + 4)
    magic, = struct.unpack_from('<H', data, pe + 24)
    assert sections > 0, 'missing executable sections'
    if nsis:
        # NSIS may use an x86 self-extracting stub even for an x64 payload.
        # The payload architecture and installer contents are checked separately
        # by tests/verify-pe.py and tests/verify-installer.py.
        assert (machine, magic) in {(0x14c, 0x10b), (0x8664, 0x20b)}, 'not a Windows NSIS stub'
        assert b'\xef\xbe\xad\xdeNullsoftInst' in data, 'missing NSIS archive signature'
    else:
        assert (machine, magic) == (0x8664, 0x20b), 'not Windows x64 PE32+'
    subsystem, = struct.unpack_from('<H', data, pe + 24 + 68)
    assert subsystem == 2, 'not a Windows GUI executable'

def write(src, target, extra, nsis=False):
    contents = []
    for p in [src, *extra]:
        binary = p.read_bytes()
        if p == src:
            check_pe(binary, nsis)
        contents.append((p.name, binary))
    assert len(contents) == len({n for n, _ in contents}), 'duplicate name'
    digest = ''.join(f'{hashlib.sha256(data).hexdigest()}  {n}\n' for n, data in contents)
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=7) as z:
        for name, data in contents:
            z.writestr(name, data)
        z.writestr('SHA256SUMS.txt',digest)
    with zipfile.ZipFile(target) as z:
        assert not z.testzip()
        assert all(z.read(n)==data for n,data in contents)
    print(digest,end='')
    print(f'ZIP bytes: {target.stat().st_size}')

if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('exe', type=Path)
    p.add_argument('zip', type=Path)
    p.add_argument('--include', type=Path, action='append', default=[])
    p.add_argument('--nsis', action='store_true', help='Package a previously verified NSIS setup executable')
    a = p.parse_args()
    write(a.exe,a.zip,a.include,a.nsis)
