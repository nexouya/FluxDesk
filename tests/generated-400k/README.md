# 400,000 deterministic cases for FluxDesk 0.3.2

From the project root:

    python3 tests/generated-400k/run.py transfer-core fluxdesk-400k.json

The runner adds test modules to a disposable copy of the engine, compiles
with the committed lockfile, and checks the production files are unchanged.
It runs 40,000 inputs per family: interval planning, saved intervals,
HTTP Content-Range, resume validators, representation digests, per-host
limits, mirror identity, filename safety, overnight queue schedules, and
queue ordering. The JSON records input digests and production source hashes.
This is not 400,000 network transfers and does not test the native desktop.

The release run replayed the same cases in Arch Linux userspace on the
same host kernel; those are not 400,000 additional inputs. To repeat that
comparison, add `--arch-lib /path/to/verified/arch-root/usr/lib` on x86_64.
With cached crates, optionally add `--offline`.
