"""Test a cross-built GNU bundle's archive + payload. Requires 7-Zip."""
from pathlib import Path
import argparse
import subprocess
import tempfile
import hashlib
import json
import struct

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('release', type=Path, help='Folder containing the two portable files and bundle/nsis')
p.add_argument('--sevenzip', default='7z')
a = p.parse_args()
candidates = list((a.release/'bundle/nsis').glob('*-setup.exe'))
if len(candidates) != 1:
    raise SystemExit('Provide a clean release folder with one NSIS bundle')
installer = candidates[0]
cfg = json.loads((Path(__file__).resolve().parents[1]/'src-tauri'/'tauri.conf.json').read_text(encoding='utf-8'))
version = cfg['version']
if installer.name != f"FluxDesk_{version}_x64-setup.exe":
    raise ValueError('Unexpected installer name or version')
image = installer.read_bytes()
ms,ls = struct.unpack_from('<II', image, image.index(struct.pack('<I', 0xfeef04bd)) + 8)
major,minor,patch = (int(n) for n in version.split('.'))
if (ms,ls)!=(major<<16|minor,patch<<16):
    raise ValueError('Wrong NSIS version metadata')
with tempfile.TemporaryDirectory() as tmp:
    unpacked = Path(tmp)
    subprocess.run([a.sevenzip, 't', str(installer)], check=True, stdout=subprocess.DEVNULL)
    subprocess.run([a.sevenzip, 'x','-o'+tmp, str(installer), 'fluxdesk.exe','WebView2Loader.dll'], check=True, stdout=subprocess.DEVNULL)
    for name in ('fluxdesk.exe','WebView2Loader.dll'):
        expected = (a.release/name).read_bytes()
        actual = (unpacked/name).read_bytes()
        if expected!=actual and name=='fluxdesk.exe':
            # Tauri temporarily stamps this reserved three-byte bundle marker when packaging.
            before=b'__TAURI_BUNDLE_TYPE_VAR_UNK'
            after=b'__TAURI_BUNDLE_TYPE_VAR_NSS'
            if expected.count(before)!=1 or actual.count(after)!=expected.count(after)+1:
                raise ValueError('Unexpected Tauri bundle marker')
            expected=expected.replace(before,after,1)
        if actual != expected:
            raise ValueError('Installer payload mismatch: '+name)
        print('PASS',name,'payload +','SHA-256:',hashlib.sha256(actual).hexdigest())
    print('PASS', installer.name,'archive + SHA-256:',hashlib.sha256(installer.read_bytes()).hexdigest())
