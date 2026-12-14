# FluxDesk 0.2 → 0.3 · Rust transfer benchmark

در ۸ دور آزمون محلی لینوکس با محدودیت جداگانه برای هر پاسخ، میانهٔ سرعت با
تنظیمات پیش‌فرض از **18.71 به 39.74 MiB/s** رسید (2.12 برابر).
تنظیمات پیش‌فرض از ۴ به ۱۲ اتصال تغییر کرده؛ در ارتقا اگر سقف ۴ ذخیره شده باشد،
همان ۴ می‌ماند. در همان آزمون با سقف ثابت ۴ اتصال، سرعت نسخهٔ جدید 16.54 MiB/s بود.

در آزمون تأخیر ۱۰۰ میلی‌ثانیه‌ای برای هر درخواست، با ۴ اتصال نتیجه از 31.17 به 64.75 MiB/s رسید (2.08 برابر).
بدون محدودیت مصنوعی، سرعت با تنظیمات پیش‌فرض از 170.12 به 222.06 MiB/s رسید.
با سقف مشترک ۱۶ MiB/s، نتیجهٔ پیش‌فرض از 15.04 به 15.12 MiB/s رسید.

هم‌زمان با بخشی از آزمون، روی همین سیستم برنامه را می‌ساختیم و آزمایش‌های دیگری هم اجرا می‌شد.
دو حالت را در ۴ دور جداگانه دوباره اندازه گرفتیم. با محدودیت هر پاسخ و تنظیمات
پیش‌فرض، میانه از 22.27 به 62.05 MiB/s رسید (2.79 برابر).
با تأخیر ۱۰۰ میلی‌ثانیه‌ای و ۴ اتصال ثابت، از 37.84 به 99.53 MiB/s رسید (2.63 برابر).
دو سری را جدا گزارش کرده‌ایم.
این اعداد تست ویندوز یا تضمین سرعت اینترنت نیستند.

## Full series · 8 measured rounds

Each row compares **one file** in release builds using the same test data.
Rates are MiB/s (1 MiB = 1,048,576 bytes). Ratios use unrounded medians.
The two default columns use the actual fresh connection settings. At a fixed
cap, compare 0.3 at four with 0.2 default, or 0.3 default with 0.2 at twelve.
For an upgrade retaining a four-connection preference, the **same 4** column
is more relevant than the change between fresh installs.

| Fixture | 0.2 default (4) | 0.3 default (12) | Defaults | 0.3 at 4 | Same 4 | 0.2 at 12 | Same 12 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Unpaced | 170.12 | 222.06 | 1.31× | 264.43 | 1.55× | 185.78 | 1.20× |
| Per response | 18.71 | 39.74 | 2.12× | 16.54 | 0.88× | 36.20 | 1.10× |
| Per GET | 31.17 | 55.77 | 1.79× | 64.75 | 2.08× | 32.75 | 1.70× |
| Shared cap | 15.04 | 15.12 | 1.01× | 14.66 | 0.97× | 14.32 | 1.06× |

- **Unpaced:** 96 MiB, no artificial delay. This probes the whole local stack,
  including the Python server, CPU, filesystem and host contention. It is not a LAN speed test.
- **Per response:** 32 MiB, 10 ms delay per 64 KiB of each response, proportional
  for short final blocks. More concurrent responses can increase total throughput
  here, so the fresh-default result does **not** isolate scheduler improvements.
- **Per GET:** 32 MiB, 100 ms delay before each response header, including the
  probe. Fewer short ranges can save waiting time. This is an origin delay,
  not a simulated 100 ms delay on every packet.
- **Shared cap:** 32 MiB, all streams share one paced 16 MiB/s budget. Additional
  connections cannot multiply the overall limit. Verification and storage time
  still count against measured throughput.

## Confirmation · 4 measured rounds

Other activity on this shared host, including release compilation, overlapped
the first series and there was substantial variation in individual results.
We therefore repeated the two delay fixtures in a separate, quieter run, with the
same sources and another warmup block. The two series remain separate:
**no results were discarded or pooled**.
The full-series four-connection per-response result was slower after the update.
The latency case and the fresh settings should not be generalized to every server.

| Fixture | 0.2 default (4) | 0.3 default (12) | Defaults | 0.3 at 4 | Same 4 | 0.2 at 12 | Same 12 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Per response | 22.27 | 62.05 | 2.79× | 22.81 | 1.02× | 59.80 | 1.04× |
| Per GET | 37.84 | 83.07 | 2.20× | 99.53 | 2.63× | 39.40 | 2.11× |

## What the server saw

These are the **fresh-default** groups, 0.2 → 0.3. Counts are medians of
observations per file, not configured limits. Peak is the busiest instant
of concurrent GET handlers in a trial. GET counts include the range probe;
the number of distinct TCP sockets can be smaller because HTTP/1.1 connections
are reusable. The speed columns give the full measured **minimum–maximum**.

| Fixture | 0.2 MiB/s | 0.3 MiB/s | Peak | GETs | Sockets |
|---|---:|---:|---:|---:|---:|
| Unpaced | 121.9–259.4 | 173.2–321.6 | 4 → 12 | 31 → 13 | 4 → 12 |
| Per response | 10.9–20.7 | 17.2–64.7 | 4 → 12 | 25 → 13 | 4 → 12 |
| Per GET | 17.9–34.0 | 32.4–85.4 | 4 → 12 | 25 → 13 | 5 → 12 |
| Shared cap | 12.4–15.3 | 14.4–15.7 | 4 → 12 | 26 → 13 | 4 → 12 |
| Repeat: Per response | 21.6–22.7 | 60.1–64.2 | 4 → 12 | 25 → 13 | 4 → 12 |
| Repeat: Per GET | 36.4–38.9 | 74.9–91.5 | 4 → 12 | 25 → 13 | 4 → 12 |

## How to audit the result

The [full record](benchmark-0.3.json) and
[confirmation](benchmark-0.3-confirmation.json) contain every warmup and timed trial,
including elapsed seconds and server-side counters, plus SHA-256 of both
engine input sets, both local test binaries, the driver and the harness.
This was **Linux x86_64**, rustc 1.100.1 (20ddd0171 2026-11-25), Python 3.12.16.
The [same Rust driver](../transfer-core/examples/bench_v3.rs) ran against both
the previous source archive and this release. All 13 candidate engine source
and Cargo input hashes matched the Windows build stage. The 0.3 driver also
cross-compiled as a Windows x64 PE; this does not mean that binary was run.
Each driver launched one file, without Tauri, WebView2, browser extensions,
an internet link, TLS or mirror failover. The results are **not** Windows runtime
measurements or a comparison with IDM or aria2. The host was shared. We
coordinated a quieter interval for the unpaced fixture; other builds or tests
could affect paced runs. Minima and maxima show the variability.

For each of four conditions, a complete warmup block precedes 8 measured
blocks. Each block runs all four engine/cap combinations, rotating the first
position. The 128 measured trials (6 GiB) exclude the 16 warmups. The confirmation
adds 32 measured transfers (1 GiB) and 8 additional warmups. Each trial creates a
new process, engine state and destination. Timing begins just before adding the
job and ends when the engine reports completion, polled at 2 ms intervals.
It includes network requests, file writes, checkpoints, engine integrity
verification and publication, not process startup or the driver's additional
read of the finished file. The harness checks version, connection setting,
Range responses, server byte count, zero retries and SHA-256. The driver
checks the engine digest and independently rehashes the finished file
against the expected digest supplied by the fixture.

| Fixture bytes | SHA-256 |
|---|---|
| 33,554,432 | `a93d883f019af9000ebe7df0fb7869ef052f32059d0ed674b49c3a1a34745bae` |
| 100,663,296 | `bf96ef4551d22ab6fc79c8ebf38399c5b562b554e446d76dd21a5f497ec51f4b` |

Run from the source root with Python 3.10+. The first command checks all
recorded trials, fixture digests, aggregates and the current source hashes;
add `--archive ../FluxDesk-0.2.0-Source.zip` to check the old inputs as well.
These checks validate consistency, not the authenticity of the report.
The remaining commands measure your machine and check the new records.
For Windows use `py -3` or `python` instead of `python3`. Actual measurement
requires Rust stable, Cargo and a working native build toolchain.

```sh
python3 tools/check-bench-v3.py --confirmation docs/benchmark-0.3-confirmation.json
python3 tools/bench-v3.py ../FluxDesk-0.2.0-Source.zip bench-local.json --rounds 8
python3 tools/bench-v3.py ../FluxDesk-0.2.0-Source.zip bench-repeat.json --rounds 4 --cases perResponse requestLatency
python3 tools/check-bench-v3.py bench-local.json --archive ../FluxDesk-0.2.0-Source.zip --confirmation bench-repeat.json
```

The [harness](../tools/bench-v3.py) rejects the wrong baseline archive; its
pinned SHA-256 is `943033aa13c47f5e6bf8cc2c24e3ae37a121f35ddfcc401784de65d14830f512`.
It extracts only the archived core's manifest-listed files, builds both
engines with Cargo `--locked --release` and uses the same deterministic
SHAKE-256 payload on a local IPv4 HTTP/1.1 server. Use `--offline` with
cached Rust dependencies. A new report path is required for every run.

The [aria2 manual](https://aria2.github.io/manual/en/html/aria2c.html)
distinguishes splitting one file (`--split`, `--min-split-size` and
`--max-connection-per-server`) from scheduling several whole downloads.
The [FluxDesk planner](../transfer-core/src/transfer/plan.rs) is Rust code
for assigning HTTP ranges; the cases here measure that single-file path.
See the [update notes](update-0.3.md) and
[Windows acceptance checklist](windows-0.3-acceptance.md) for other checks.
