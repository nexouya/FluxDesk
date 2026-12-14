#!/usr/bin/env python3
"""Repeat an actual FluxDesk test suite; change, failure or timeout invalidates this run."""
import argparse
import concurrent.futures
import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import threading
import time

BASE = Path(__file__).resolve().parents[1]
TESTS = BASE / 'tests'
CFG = BASE / 'src-tauri/tauri.conf.json'
LOCK = threading.Lock()

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def sources(phase, release, scripts):
    dependencies = ['tests/repeat.py']
    if phase in ('core','live'):
        dependencies += ['transfer-core/Cargo.toml', 'transfer-core/Cargo.lock', 'transfer-core/src', 'transfer-core/tests']
    if phase == 'live':
        dependencies += ['transfer-core/examples/ui_fixture.rs','tests/live-bridge.cjs']
    if phase in ('renderer','live'):
        dependencies += ['ui', 'src-tauri/tauri.conf.json', 'tests/package.json', 'tests/package-lock.json']
        if phase == 'renderer': dependencies += ['tests/' + name for name in scripts]
    if phase == 'package':
        dependencies += ['tests/verify-pe.py','tests/verify-installer.py','src-tauri/tauri.conf.json']
    files = {}
    for part in dependencies:
        p = BASE / part
        for f in sorted(x for x in p.rglob('*') if x.is_file()) if p.is_dir() else [p]:
            files[f.relative_to(BASE).as_posix()] = sha(f)
    if phase == 'package':
        for file in ['fluxdesk.exe', 'WebView2Loader.dll', 'bundle/nsis/' + bundle()]:
            files['release/' + file] = sha(release / file)
    return files

def bundle():
    return 'FluxDesk_' + json.loads(CFG.read_text(encoding='utf-8'))['version'] + '_x64-setup.exe'

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('phase', choices=['core','renderer','live','package'])
    p.add_argument('--runs', type=int, default=40)
    p.add_argument('--workers', type=int, default=1, help='Independent test processes, not simulated iterations')
    p.add_argument('--release', type=Path, help='Stage only the GNU app, loader and matching bundle/nsis installer')
    p.add_argument('--sevenzip', default='7z')
    p.add_argument('--log-dir', type=Path, required=True, help='Must not already exist')
    p.add_argument('--renderer', nargs='+', default=['ui.cjs','queue.cjs'])
    p.add_argument('--timeout', type=int, default=240, help='Per-command time budget in seconds')
    a = p.parse_args()
    if a.runs < 1 or not (1 <= a.workers <= 6):
        p.error('Need at least one run and 1..6 workers')
    if a.phase == 'package' and not a.release:
        p.error('Specify --release for the package tests')
    if any(not re.fullmatch(r'[a-zA-Z0-9_-]+\.cjs',r) or r == 'windows-native.cjs' for r in a.renderer):
        p.error('Renderer tests must be local test filenames')
    if a.release:
        a.release = a.release.resolve()
    log_dir = a.log_dir.resolve()
    if log_dir.is_relative_to(BASE / 'ui') or log_dir.is_relative_to(BASE / 'transfer-core'):
        p.error('Do not send logs to the renderer or engine')
    log_dir.mkdir(parents=True, exist_ok=False)
    started = time.monotonic()
    stop = threading.Event()
    host = platform.system() + ' ' + platform.machine()
    source = sources(a.phase,a.release,a.renderer)
    every = lambda: sources(a.phase,a.release,a.renderer) == source
    src_hash = hashlib.sha256(json.dumps(source,sort_keys=True).encode()).hexdigest()
    (log_dir / 'inputs.json').write_text(json.dumps(source,indent=2,sort_keys=True)+'\n',encoding='utf-8')
    data = dict(phase=a.phase, count=a.runs, host=host, workers=a.workers,
                started=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                inputSha256=src_hash, results=[], passed=0, complete=False)
    env = dict(os.environ)
    env.pop('FLUXDESK_SCREENSHOTS',None)
    env['CARGO_TERM_COLOR'] = 'never'
    if a.phase == 'core':
        cli = ['cargo','test','--locked','--lib','--tests','--manifest-path','transfer-core/Cargo.toml']
        pre = subprocess.run(cli + ['--no-run'], cwd=BASE, env=env, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, timeout=max(900,a.timeout))
        (log_dir/'compile.log').write_bytes(pre.stdout)
        if pre.returncode != 0:
            raise SystemExit(pre.stdout.decode('utf-8','replace')[-2500:])
        cmds = [cli + ['--','--nocapture']]
    elif a.phase == 'live':
        cli = ['cargo','build','--locked','--manifest-path','transfer-core/Cargo.toml','--example','ui_fixture','--message-format=json']
        pre = subprocess.run(cli,cwd=BASE,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=max(900,a.timeout))
        (log_dir/'compile.log').write_bytes(pre.stderr)
        if pre.returncode: raise SystemExit(pre.stderr.decode('utf-8','replace')[-2500:])
        fixture = [m['executable'] for m in map(json.loads,pre.stdout.splitlines())
                   if m.get('target',{}).get('name') == 'ui_fixture' and m.get('executable')]
        if len(fixture)!=1: raise SystemExit('Missing or ambiguous Rust ui_fixture executable')
        env['FLUXDESK_TEST_BRIDGE'] = fixture[0]
        data['fixtureSha256'] = sha(Path(fixture[0]))
        cmds = [['node',str(TESTS/'live-bridge.cjs')]]
    elif a.phase == 'renderer':
        data['suites'] = a.renderer
        # The design suite defaults to 40 standalone runs. Count one fresh
        # iteration per outer round here, just like the other renderer suites.
        cmds = [['node', str(TESTS / script)] + (['1'] if script == 'design.cjs' else [])
                for script in a.renderer]
    else:
        cmds = [[sys.executable,str(TESTS/'verify-pe.py'),str(a.release/'fluxdesk.exe')],
                [sys.executable,str(TESTS/'verify-installer.py'),str(a.release),'--sevenzip',a.sevenzip]]

    def attempt(i):
        if stop.is_set(): return
        begin = time.monotonic()
        log = log_dir / f'{i:02d}.log'
        result = {'run':i, 'ok':False}
        try:
            if not every(): raise AssertionError('Inputs changed before this run')
            with log.open('wb') as f:
                for cmd in cmds:
                    f.write(('*** ' + Path(cmd[0]).name + ' ' + Path(cmd[1]).name + '\n').encode())
                    f.flush()
                    r = subprocess.run(cmd, cwd=BASE, env=env, stdout=f, stderr=subprocess.STDOUT, timeout=a.timeout)
                    if r.returncode: raise AssertionError(f'exit {r.returncode} in {Path(cmd[1]).name}')
            output = log.read_text(encoding='utf-8',errors='replace')
            if a.phase == 'core':
                counts = re.findall(r'test result: ok\. (\d+) passed; 0 failed; (\d+) ignored;',output)
                result['tests'] = sum(int(n) for n,_ in counts)
                if not result['tests'] or any(int(n) for _,n in counts):
                    raise AssertionError('Missing test count or ignored Rust tests')
                stats = re.search(r'FLIGHT_METRICS (\{[^{}\r\n]+\})',output)
                if stats: result['flight'] = json.loads(stats.group(1))
            if a.phase == 'renderer' and 'ui.cjs' in a.renderer:
                checks = re.search(r'Renderer smoke passed, (\d+) checks\. Browser: (\S+)',output)
                if not checks: raise AssertionError('Browser report missing')
                result.update(checks=int(checks.group(1)),browser=checks.group(2))
            if a.phase == 'renderer' and 'dropdowns.cjs' in a.renderer:
                checks = re.findall(r'([0-9]+) measured placements', output)
                if not checks: raise AssertionError('No dropdown geometry report')
                result['placements'] = sum(map(int,checks))
            if a.phase == 'renderer' and 'window-bridge.cjs' in a.renderer:
                events = re.findall(r'PASS detached renderer contract: (fa|en), [^,]+, ([0-9]+) stage/focus calls',output)
                if {k for k,_ in events} != {'fa','en'}: raise AssertionError('Missing detached window language case')
                result['taskCalls'] = sum(int(v) for _,v in events)
            if a.phase == 'live':
                stats = re.search(r'BRIDGE_METRICS (\{[^{}\r\n]+\})',output)
                if not stats: raise AssertionError('No integrated bridge output')
                if sha(Path(env['FLUXDESK_TEST_BRIDGE'])) != data['fixtureSha256']:
                    raise AssertionError('Rust fixture changed during repeated run')
                result['bridge'] = json.loads(stats.group(1))
            if a.phase == 'package' and not ('PASS x64 GUI' in output and 'PASS '+bundle() in output):
                raise AssertionError('Unconfirmed app or installer')
            if not every(): raise AssertionError('Inputs changed while running')
            result['ok'] = True
        except Exception as e:
            stop.set()
            result['error'] = str(e)
        finally:
            if log.exists(): result['logSha256'] = sha(log)
            result['seconds'] = round(time.monotonic() - begin,3)
            with LOCK:
                data['results'].append(result)
                data['passed'] += int(result['ok'])
                print(a.phase, f"{data['passed']}/{a.runs}", f'run={i}', result.get('error','PASS'), flush=True)
                if not result['ok'] and log.exists():
                    print(log.read_text(encoding='utf-8',errors='replace')[-1600:],flush=True)

    with concurrent.futures.ThreadPoolExecutor(max_workers=a.workers) as pool:
        list(pool.map(attempt,range(1,a.runs+1)))
    data['results'].sort(key=lambda item:item['run'])
    data['seconds'] = round(time.monotonic() - started,3)
    data['complete'] = data['passed'] == a.runs and every()
    (log_dir/'results.json').write_text(json.dumps(data,indent=2,sort_keys=True)+'\n',encoding='utf-8')
    if not data['complete']: raise SystemExit('Gate failed; fix issue and start a new, clean run.')
    print(f"PASS {a.phase} {a.runs}/{a.runs} on {host} in {data['seconds']}s; input SHA-256 {src_hash}")
    if a.phase == 'package':
        print('Static package checks only. This is not a Windows launch test.')

if __name__ == '__main__':
    main()
