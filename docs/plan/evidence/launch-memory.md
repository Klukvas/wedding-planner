# Launch memory rehearsal, 28 December 2026

**Passed A7 on Docker Desktop arm64.** In three full capped runs the largest
simultaneous reading fell from 2,736 to 1,899 MiB. All 144 uploads persisted,
all 21 PDF packs passed inspection, and all 36 smoke checks passed. No OOM,
restart or cgroup memory-limit event occurred in the final runs.

## Budget

A Compose `mem_limit` caps consumption. Docker does not reserve the whole amount
at startup. D14 therefore checks the six permanent production ceilings against
4 GiB and the measured simultaneous load, including the temporary backup worker
and test mailbox, against decimal 4 GB. Both calculations allow 640 MiB for
Linux, Docker and system headroom.

| Check | MiB including reserve | Available MiB | Remaining MiB |
| --- | ---: | ---: | ---: |
| Permanent production ceilings | 3,456 + 640 = 4,096 | 4,096 | 0 |
| Largest simultaneous sample | 1,899 + 640 = 2,539 | 3,814.7 | 1,275.7 |

Each service's minimum is its highest final cgroup v2 `memory.peak` plus 25%,
rounded up. All values in MiB, with each peak rounded up before calculation.
The last column is the highest Docker stats memory reading in the final series.

| Service | Uncapped 1 / 2 / 3 | Capped 1 | Capped 2 | Capped 3 | Minimum | Ceiling | Stats |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| API | 1296 / 1343 / 1309 | 812 | 818 | 828 | 1035 | 1184 | 754 |
| Worker | 1100 / 1037 / 884 | 760 | 762 | 784 | 980 | 1440 | 683 |
| Web | 291 / 292 / 271 | 258 | 264 | 263 | 330 | 384 | 249 |
| PostgreSQL | 103 / 105 / 105 | 130 | 133 | 137 | 172 | 256 | 95 |
| Redis | 8 / 8 / 8 | 8 | 9 | 8 | 12 | 64 | 8 |
| Caddy | 76 / 60 / 58 | 57 | 47 | 49 | 72 | 128 | 35 |
| Mailpit, test only | 21 / 18 / 18 | 17 | 18 | 18 | 23 | 96 | 15 |
| Cold migrate | 208 / 207 / 171 | 144 | 143 | 133 | 180 | 384 | 141 |
| Migrate on populated DB | — / 205 / 173 | 141 | 155 | 103 | 194 | 384 | 51 |
| Backup journal worker | 359 / 351 / 342 | 300 | 288 | 298 | 375 | 1440 | 249 |

The worker's 512 MiB shared-memory mount counts toward its ceiling. The backup
runs a separate `compose run worker` with that same 1,440 MiB ceiling. Its peak
was 300 MiB. No maintenance overlay is needed. The script verified the Docker
memory and swap settings against the cgroups, including matching limits for
both one-offs. Docker's default combined memory and swap limit was twice each
memory ceiling. The largest sampled swap use per container was 20 KiB in the
final series and 24 KiB in the baseline. We left `memswap_limit` unset.

## What changed

The site media service admits two photos per API process in arrival order.
It waits before calling Sharp, retaining only the existing upload buffer and
queue bookkeeping. The web editor awaits each POST in
`apps/web/src/components/site/editor/photos-panel.tsx`, even for 24 selections.
Sixteen waiting places allow a 16-photo burst with room to spare and bound
queued input buffers at 160 MiB. An additional request when both active slots
and all waiters are occupied gets HTTP 429 with a 30-second retry interval.
Disconnects remove waiters. An active encode releases its slot after both
encoders settle, including on failure or cancellation.

The first full trial with the queue and starting ceilings reached 1,027 MiB
in the API, sampled 365.2 MiB of swap and reached 1,098 MiB in the worker.
It completed but missed the headroom target. Two shorter tuning trials skipped
the five-minute idle period. Limiting glibc to two allocation arenas still
gave a 1,017 MiB API peak. Also fixing its mmap threshold at 128 KiB let large
buffers return to Linux between bursts and gave 867 MiB. The final API uses
`MALLOC_ARENA_MAX=2` and `MALLOC_MMAP_THRESHOLD_=131072`. The higher API and
worker ceilings allow for variation across trials, using part of the unused
PostgreSQL and Redis budgets. Only the three full runs at the final settings
count toward acceptance.

## Simultaneous load

Each value is the highest sum of `memory.current` in a single 200 ms sample,
in MiB. Every run started with fresh containers and volumes, then kept the
processes warm. The observer tracked project container starts and OOM events,
including the backup and migration one-offs. Docker stats streams also recorded
CPU, up to 482% for the API and 158% for the worker in the capped runs.

| Scenario | Uncapped 1 / 2 / 3 | Capped 1 | Capped 2 | Capped 3 |
| --- | ---: | ---: | ---: | ---: |
| Cold start including migration | 896 / 925 / 880 | 718 | 735 | 711 |
| Idle after five minutes | 800 / 758 / 793 | 691 | 694 | 674 |
| 1 photo | 1068 / 1093 / 1061 | 774 | 835 | 838 |
| 2 photos | 1358 / 1377 / 1329 | 934 | 973 | 984 |
| 4 photos | 1510 / 1550 / 1509 | 980 | 1001 | 1015 |
| 8 photos | 1717 / 1794 / 1724 | 1155 | 1140 | 1165 |
| 16 photos | — | 1314 | 1358 | 1406 |
| 60 MP JPEG, 10 MiB minus one byte | 1739 / 1784 / 1719 | 1213 | 1248 | 1262 |
| One PDF pack | 2346 / 2314 / 2144 | 1364 | 1443 | 1517 |
| Two parallel packs | 2357 / 2510 / 2306 | 1495 | 1626 | 1695 |
| 8 photos, two packs, pages and RSVP | 2544 / 2481 / 2332 | 1816 | 1843 | 1884 |
| Same with backup | 2724 / 2736 / 2458 | 1843 | 1870 | 1899 |
| Migration on populated DB | — | 1431 | 1439 | 1475 |
| Smoke after recovery and update | 2304 / 2103 / 1957 | 1300 | 1335 | 1383 |

Each burst used an empty gallery and concurrent multipart requests through
Caddy. The 12 MP JPEG, PNG and WebP files measured 4,196,337, 9,500,982 and
3,129,976 bytes. The cgroup readings include waiting requests' buffers.
All 96 baseline and 144 final uploads succeeded. The final runs checked 1,440
WebP and AVIF responses for type and width across five sizes per photo.
Eight uploads alone took 5.92–9.41 s before and 5.09–5.95 s after. The three
16-photo bursts took 9.78, 12.75 and 11.06 s.

Each run used two weddings with Mailpit verification, fake checkout, 150 guests
and 18 tables each. Poppler checked guest names and page counts in 21 packs per
series, all 37 pages. Single packs took 1.57, 3.11 and 1.56 s before and 1.56,
1.57 and 1.56 s after, below the 30 s target. Each series passed six RSVPs,
three local backups with dump readback and journal export, and 36 smoke checks.
After 15 seconds of recovery and a populated migration, API readings during
smoke were at most 531, 556 and 594 MiB. Memory remained above idle.

The baseline had no OOM or restart. Its first run exited after smoke on a
monitor assertion because the observer inherited the API image label.
Inspection confirmed zero API restarts. The observer had a separate label
from the second run onward. All three final runs exited successfully, with
one start per measured container and zero Docker restart counts or OOM kills.

## Scope and reproduction

Base `b559a4c46708fdea18a917221917f7c3cae0df65` plus local launch changes.
macOS arm64, Docker Desktop 4.23.0, Engine 24.0.6, Compose 2.21.0, LinuxKit
6.3.13, cgroupfs v2, five CPUs, 10,202 MiB RAM and 2,048 MiB swap in the VM.
Images used Node 22.22.0, Playwright 1.63.0, PostgreSQL 16.16, Redis 7.4.12,
Caddy 2.10.2 and Mailpit 1.35.1.

The shared VM cannot establish reclaim behavior on a 4 GB host or costs on
amd64. Check actual Linux MemTotal and repeat on comparable hardware before
relying on this sizing. Samples can miss short spikes. The reserve is an
allowance. Independent ceilings cannot guarantee that all services, a backup
and a migration can reach their limits together. The test did not cover
sustained traffic, a large database, simultaneous maximum-size inputs, builds
on the target host, remote S3 backups or a restore.

Run from the root with Node 24, built workspace dependencies, Poppler and
Python 3 on macOS. The script generates private temporary settings, uses
internal TLS on localhost ports 18085/18445 and removes the isolated
`wp-launch-5-mem` stack after each run.

```sh
df -h /
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --build
WP_SLOT=5 RUNS=3 node --import tsx scripts/measure/container-memory.mjs
docker image rm wp-launch-5-mem-{api,worker,web,migrate}:measure
```

The historical baseline predates the queue, allocator changes and 16-photo
burst. Run 1 used uncapped files directly and runs 2 and 3 used `--baseline`.
That option strips Compose limits only. With today's images it still exercises
the queue and cannot recreate the historical baseline.
