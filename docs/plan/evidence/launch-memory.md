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

# Parallel uploads and large bodies, 29 December 2026

**The API holds; web, Caddy and Redis do not.** With the bounded upload interceptor, 100
parallel uploads of the worst input of each kind never restarted the API. The same bursts
restarted the API built from the code before the change 6 times. Through Caddy, 100 parallel
bodies of about 10 MB OOM-kill web (384 MiB) and Caddy (128 MiB) in both versions. Most of
these uploads never reach the API. Anonymous 11 MB bodies to `/api` brought web down at 32
parallel requests in two runs and at 48 in one. The worst spreadsheet previews also OOM-kill
Redis (64 MiB). This change does not fix web, Caddy or Redis. They are open risks.

## Setup

Project `wp-hard-qa`, ports 18086 and 18446, `docker-compose.prod.yml` with the test overlay,
production memory limits, fake payments, file storage, internal TLS. Docker Desktop on macOS
arm64, Engine 24.0.6, Compose 2.21.0, LinuxKit 6.3.13, cgroup v2, 5 CPUs, 10,202 MiB in the
VM. Node 22.22.0, Next 16.5.3. Images were built from this checkout (`measure`). For the
comparison, the `api` image was built from a copy of the same tree with the W1 files restored
from `c2c7300` (`before`). The other three images are identical.

One run takes about six minutes. It starts a fresh stack, waits 20 s, runs the bursts and
removes the stack and its volumes. Each burst sends 100 requests at once and waits 5 s
before the next. "One" sends all 100 from one account. "Many" spreads them over 20 accounts,
5 each. "Direct" runs the client in a container on the stack's network and goes straight
to `api:4000`, which shows the API's own bound. "Caddy" goes from the host through
`https://localhost:18446`, Caddy and web, as a browser does.

| Input | Bytes | Shape |
| --- | ---: | --- |
| Photo | 10,485,759 | JPEG 10000×6000 (60 MP, the photo limit), padded to 10 MiB minus one byte |
| Contract | 9,525,434 | PNG 8000×6250 (50 MP, the contract limit) |
| Spreadsheet | 838,493 | 2,001 rows × 60 cells, 3,275,250 characters of text (limit 4,000,000), unpacks to 40,750,572 bytes (limit 41,943,040) |

## Response codes

Two runs of the new code and one of the code before. A dropped connection (`ECONNRESET`,
`EPIPE`, `UND_ERR_SOCKET`) counts as "reset".

| Burst | Before | After, run 1 | After, run 2 |
| --- | --- | --- | --- |
| Direct photo, one | 18 × 200, 82 × 429 | 2 × 200, 98 × 429 | 2 × 200, 98 × 429 |
| Direct photo, many | 18 × 200, 82 × 429 | 16 × 200, 84 × 429 | 16 × 200, 84 × 429 |
| Direct contract, one | 40 × 429, 60 reset | 2 × 200, 98 × 429 | 2 × 200, 98 × 429 |
| Direct contract, many | 5 × 429, 95 reset | 16 × 200, 84 × 429 | 16 × 200, 84 × 429 |
| Direct sheet, one | 100 reset | 2 × 200, 98 × 429 | 2 × 200, 98 × 429 |
| Direct sheet, many | 100 reset | 14 × 200, 84 × 429, 2 × 500 | 17 × 200, 82 × 429, 1 × 500 |
| Caddy photo, one | 100 × 502 | 100 × 502 | 100 × 502 |
| Caddy photo, many | 100 × 502 | 98 × 502, 2 reset | 100 × 502 |
| Caddy contract, one | 100 reset | 2 × 200, 95 × 502, 3 × 429 | 100 × 502 |
| Caddy contract, many | 100 reset | 100 reset | 2 × 200, 98 × 502 |
| Caddy sheet, one | 1 × 200, 99 × 500 | 2 × 200, 98 × 429 | 98 × 429, 2 × 500 |
| Caddy sheet, many | 97 × 500, 3 × 502 | 1 × 200, 83 × 429, 15 × 500, 1 × 503 | 84 × 429, 16 × 500 |

Every 429 from the new code carries `retryAfter` and `Retry-After: 10`. The old photo queue
admitted 2 photos and kept 16 waiting. The other 82 bodies had already been read into memory
before the queue refused them. The 500 and 503 answers to spreadsheets in the new runs come
from Redis being OOM-killed under the stored previews (below). In the old run they come from
the API itself dying.

## Memory and restarts

Highest `memory.current` of each container during a burst, in MiB, sampled every 200 ms.
This includes page cache: file storage writes the stored pictures through it.

| Burst | API before | API after 1 / 2 | Web before | Web after 1 / 2 | Caddy before | Caddy after 1 / 2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Idle | 244 | 238 / 300 | 87 | 97 / 67 | 54 | 45 / 32 |
| Direct photo, one | 1186 | 477 / 496 | 92 | 76 / 68 | 32 | 46 / 40 |
| Direct photo, many | 1209 | 766 / 765 | 109 | 85 / 90 | 22 | 46 / 40 |
| Direct contract, one | 1184 | 682 / 679 | 120 | 77 / 69 | 21 | 39 / 36 |
| Direct contract, many | 1184 | 1131 / 1100 | 104 | 77 / 83 | 25 | 39 / 36 |
| Direct sheet, one | 1184 | 1118 / 1094 | 105 | 77 / 72 | 21 | 36 / 27 |
| Direct sheet, many | 1184 | 1184 / 1184 | 74 | 107 / 104 | 19 | 36 / 26 |
| Caddy photo, one | 571 | 673 / 715 | 415 | 385 / 401 | 285 | 235 / 194 |
| Caddy photo, many | 363 | 648 / 487 | 399 | 387 / 389 | 197 | 129 / 265 |
| Caddy contract, one | 399 | 532 / 487 | 401 | 390 / 389 | 132 | 286 / 308 |
| Caddy contract, many | 396 | 510 / 596 | 392 | 385 / 387 | 128 | 137 / 299 |
| Caddy sheet, one | 1184 | 641 / 730 | 384 | 384 / 134 | 130 | 130 / 109 |
| Caddy sheet, many | 1184 | 721 / 990 | 384 | 375 / 168 | 141 | 108 / 105 |

| Whole run | Before | After 1 | After 2 |
| --- | ---: | ---: | ---: |
| API starts (1 = no restart) | 7 | 1 | 1 |
| Web starts | 5 | 5 | 5 |
| Caddy starts | 4 | 3 | 2 |
| Redis starts | 1 | 9 | 17 |
| OOM events of the project | 19 | 35 | 54 |
| API `memory.peak` | 1216 | 1184 | 1184 |
| API highest Docker stats reading, without inactive file cache | 1184 | 1013 | 1007 |
| Web `memory.peak` | 415 | 393 | 424 |
| Caddy `memory.peak` | 383 | 286 | 348 |

Web, Caddy and Redis readings above their limits are socket and kernel memory charged to the
cgroup while it is being OOM-killed. The API after the change reached its cgroup limit during
the parallel spreadsheet bursts. The kernel then reclaimed page cache, and Docker stats never
showed more than 1,013 MiB without it. It was never killed. About 170 MiB of headroom is less
than "well under" the limit. Fewer places (8 instead of 16) would save up to 80 MiB of bodies
and 8 previews in flight. That is a decision for the plan, not taken here.

## Anonymous large bodies through web

`POST /api/v1/auth/login` with an 11,000,000-byte JSON body and no session, from the host
through Caddy, more requests at a time until something fails. Caddy allows bodies up to
12 MB. Next's `/api` rewrite reads each body before the API answers 413.

| Parallel | Before | After, run 1 | After, run 2 | Web memory, run 2 (MiB) |
| ---: | --- | --- | --- | ---: |
| 2 | 2 × 413 | 2 × 413 | 2 × 413 | 156 |
| 4 | 4 × 413 | 4 × 413 | 4 × 413 | 156 |
| 8 | 8 × 413 | 8 × 413 | 8 × 413 | 159 |
| 12 | 12 × 413 | 12 × 413 | 12 × 413 | 202 |
| 16 | 16 × 413 | 16 × 413 | 16 × 413 | 258 |
| 24 | 24 × 413 | 24 × 413 | 24 × 413 | 332 |
| 32 | 32 × 502, web restarted | 5 × 413, 27 × 502, web restarted | 32 × 413 | 385 |
| 48 | — | — | 48 reset | 389 |

Run 2 started from a web server that had recovered to 156 MiB. It shows about 7 MiB per
parallel body until the 384 MiB limit. In the other two runs, web was still near its limit
after the upload bursts. Without signing in, 32 parallel bodies took web down in two runs of
three, and 48 in the third. A3 sends this back to the dispatcher. Every upload is exposed the
same way, because the body passes through Caddy and web before the API can count it.

## Open risks found here

1. Web copies every `/api` body. At 24 to 48 parallel bodies of 10 to 12 MB, signed in or
   not, it is OOM-killed and restarts, and Caddy with it at 100. The API limit cannot help,
   because the bodies die before they reach it.
2. Redis runs with `--maxmemory-policy noeviction` but no `--maxmemory`, under a 64 MiB
   cgroup limit. Two previews of the worst spreadsheet grew it from 6 to 45 MiB, and it did
   not shrink: each preview is kept for an hour. By that arithmetic three or four previews
   within an hour would be enough, even one after another; only parallel ones were tried.
   The append-only file then reloads the same keys, and Redis restarted 17 times in run 2,
   with status `restarting` at the end. Sessions, rate limits and queues share it.
3. API headroom with the worst inputs is about 170 MiB (see above).

## Reproduction

From the root, with Docker Desktop and the workspace dependencies:

```sh
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --scenario=uploads --build
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --scenario=uploads
# Comparison: build only the API from another tree under its own tag, reuse the other images.
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --scenario=uploads \
  --build --tag=before --source=/path/to/old-tree --services=api
for s in web worker migrate; do docker tag wp-hard-qa-$s:measure wp-hard-qa-$s:before; done
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --scenario=uploads --tag=before
docker image rm wp-hard-qa-{api,worker,web,migrate}:{measure,before}
```

The script prints the codes of each burst, the state of each container after the direct and
the Caddy part, and a final JSON line with readings per phase. A `git archive` of the old
commit does not build: the image then lacks the built workspace packages. Copy the working
tree without `node_modules` and `.git` instead. Samples every 200 ms can miss short spikes.
The VM is shared with the host, so treat these as orders of magnitude for a 4 GB server, not
exact sizes.
