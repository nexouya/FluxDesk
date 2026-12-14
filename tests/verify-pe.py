"""Validate the Windows release we built, without pretending we launched it."""
from pathlib import Path
import struct
import sys
import hashlib
import json

def checked_version(blob:bytes,version:str):
    parts = [int(x) for x in version.split('.')]
    major,minor,patch = parts
    expected = (major << 16 | minor, patch << 16)
    signature = struct.pack('<I',0xfeef04bd)
    index = blob.find(signature)
    if index < 0 or struct.unpack_from('<II',blob,index+8) != expected:
        raise ValueError('Inconsistent executable version: expected '+version)
    if version.encode('utf-16le') not in blob:
        raise ValueError('Expected UTF-16 version metadata')

def verify(exe:Path):
    image = exe.read_bytes()
    def u16(off): return struct.unpack_from('<H', image, off)[0]
    def u32(off): return struct.unpack_from('<I', image, off)[0]
    if image[:2] != b'MZ': raise ValueError('Expected Windows executable')
    pe = u32(0x3c)
    if image[pe:pe+4]!=b'PE\0\0' or u16(pe+4)!=0x8664:
        raise ValueError('Expected x86_64 PE image')
    opt = pe + 24
    if u16(opt)!=0x20b or u16(opt+68)!=2:
        raise ValueError('Expected Windows GUI subsystem PE32+')
    dirs = opt + 112
    section_pos = opt+u16(pe+20)
    def offset(rva):
        for n in range(u16(pe+6)):
            section=section_pos+40*n
            start=u32(section+12)
            if start<=rva<start+u32(section+16):
                return rva-start+u32(section+20)
        raise ValueError('Missing section with expected release data')
    resources = offset(u32(dirs+16))
    nres = u16(resources+12)+u16(resources+14)
    types = [u32(resources+16+i*8) for i in range(nres)]
    if not {3,14,16}.issubset(types):
        raise ValueError('Missing icon, icon group or version metadata')
    cfg = json.loads((Path(__file__).resolve().parents[1]/'src-tauri'/'tauri.conf.json').read_text(encoding='utf-8'))
    resource_size = u32(dirs+20)
    checked_version(image[resources:resources+resource_size],cfg['version'])
    print('PASS matching Windows resource version:',cfg['version'])
    imp = offset(u32(dirs+8))
    dlls = []
    shell_imports = set()
    while u32(imp+12):
        start=offset(u32(imp+12))
        dlls.append(image[start:image.index(b'\x00',start)].decode('ascii'))
        if dlls[-1].lower() == "shell32.dll":
            # Inspect PE32+ thunk entries, not a coincidental embedded string.
            entry=offset(u32(imp) or u32(imp+16))
            while True:
                thunk=struct.unpack_from('<Q',image,entry)[0]
                if not thunk: break
                if not (thunk >> 63):
                    key=offset(thunk)+2
                    shell_imports.add(image[key:image.index(b'\0',key)])
                entry+=8
        imp += 20
    if tuple(map(int, cfg['version'].split('.'))) >= (0, 3, 0):
        if b'Shell_NotifyIconW' not in shell_imports:
            raise ValueError("Missing native notification area import")
        expected=(b'fluxdesk-tray-show',b'fluxdesk-tray-hide',b'fluxdesk-tray-exit',
                  b'task-add-',b'task-progress-',b'open_task_window')
        if missing:=[key for key in expected if key not in image]:
            raise ValueError('Missing tray or task window markers: '+str(missing))
        print('PASS static PE import Shell_NotifyIconW, native menu and task window identifiers')
    if b'FluxDesk could not start' not in image:
        raise ValueError('Wrong release: no FluxDesk native entry point')
    for lib in dlls:
        if lib.lower().startswith(('webview2loader', 'libgcc_', 'libstdc++', 'libwinpthread')):
            if not (exe.parent/lib).is_file():
                raise ValueError(f'Portable runtime dependency not staged: {lib}')
        if lib.lower()=='webview2loader.dll':
            loader=(exe.parent/lib).read_bytes()
            pe_at=struct.unpack_from('<I',loader,0x3c)[0]
            if loader[:2]!=b'MZ' or loader[pe_at:pe_at+6]!=b'PE\0\0\x64\x86' or not (struct.unpack_from('<H',loader,pe_at+22)[0] & 0x2000):
                raise ValueError('WebView2 loader must be an x64 PE DLL')
            if b'CreateCoreWebView2EnvironmentWithOptions' not in loader:
                raise ValueError('Expected loader entry point not found')
            print('PASS native x64 WebView2 loader:',hashlib.sha256(loader).hexdigest())
    print('PASS x64 GUI, release entry point, icon and version')
    print('DLL dependencies:', ', '.join(dlls))
    print('SHA-256:',hashlib.sha256(image).hexdigest())
if __name__=='__main__': verify(Path(sys.argv[1]))
