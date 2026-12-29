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

Since then the bound comes before the body is read (`apps/api/src/common/bounded-upload.ts`):
16 uploads of any kind are received at once per API process, 2 per user, and the next gets 429
with a 10-second retry interval. Photos, contract pictures and spreadsheets are then processed
two at a time (`apps/api/src/infra/heavy-work.ts`). The two sections below measure that code.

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

**The API held; web, Caddy and Redis did not.** With the bounded upload interceptor, bursts of
parallel uploads of the largest allowed input of each kind never restarted the API. The same
bursts restarted the API built from the code before that change 6 times in one run. Through
Caddy, bursts of large bodies OOM-killed web and Caddy in both versions, most of them before
they reached the API, and large anonymous bodies to `/api` did the same without signing in.
Spreadsheet previews OOM-killed Redis. These three were left open here; the next section closes
them.

## Setup

Project `wp-hard-qa`, ports 18086 and 18446, `docker-compose.prod.yml` with the test overlay,
production memory limits, fake payments, file storage, internal TLS. Docker Desktop on macOS
arm64, Engine 24.0.6, Compose 2.21.0, LinuxKit 6.3.13, cgroup v2, 5 CPUs, 10,202 MiB in the
VM. Node 22.22.0, Next 16.5.3. Images were built from this checkout (`measure`). For the
comparison, the `api` image was built from a copy of the same tree with the W1 files restored
from `c2c7300` (`before`). The other three images are identical.

Each run starts a fresh stack, waits 20 s, sends bursts of parallel uploads with a pause
between them and removes the stack and its volumes. "One" sends a burst from one account,
"many" spreads it over several. "Direct" runs the client in a container on the stack's network
and goes straight to `api:4000`, which shows the API's own bound. "Caddy" goes from the host
through `https://localhost:18446`, Caddy and web, as a browser did then. The inputs were the
largest photo, contract picture and spreadsheet the limits allow.

## Results

- **API.** After the change it was never restarted. Each account had two uploads received at a
  time, sixteen in all, and every other request got 429 with `retryAfter` and `Retry-After: 10`.
  Before, it was OOM-killed and restarted 6 times; bodies were read into memory before the old
  photo queue could refuse them. During parallel spreadsheets it reached its cgroup limit with
  page cache (file storage writes through it); the kernel reclaimed cache, and Docker stats never
  showed more than 1,013 MiB without it, against 1,184 MiB. About 170 MiB of headroom is less
  than "well under" the limit.
- **Web and Caddy.** Through Caddy, web was OOM-killed in both versions: its `/api` rewrite read
  every body before the API could answer, signed in or not. Caddy was OOM-killed with it, by the
  kernel buffers of the upload connections. Readings above their limits are socket and kernel
  memory charged to the cgroup while it is being OOM-killed.
- **Redis.** The previews of the worst spreadsheet filled it to its container limit within the
  hour they were kept. The append-only file then reloaded the same keys, and Redis restarted 17
  times in one run, still `restarting` at the end. Rate limits and queues share it; sessions are
  in PostgreSQL.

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

# Load at launch: bounded bodies, previews and Redis, 29 December 2026

**No container goes down.** Under the loads that OOM-killed web, Caddy and Redis on the code
before this change (`11f402d`), no container of this branch was OOM-killed or restarted, in any
case. Other visitors kept being served, sign-in kept working, and refused requests get an answer
with a code instead of a dropped connection. One case misses the response line; see "What was
missed". The launch rehearsal runs to its end within its budget, the smoke check included.

## What is bounded, and where

| Where | Bound |
| --- | --- |
| Caddy, `deploy/Caddyfile` | `/api/*` goes straight to the API, so web never holds an API body. Bodies up to 3 MiB for a logo, 11 MiB for an upload, 1 MiB for any other API request. Slow bodies end after 60 s on `/api`, 10 s on pages and `/monitoring`, 10 minutes for uploads. Caddy sets the client address and the internal secret on every API request, replacing what the client sent. |
| Caddy, pages | Pages take no body. A form posted before the page's scripts have loaded is sent back to its page with 303; any other body gets 405. Neither is read. `/monitoring` takes 16 KiB. |
| Caddy container, `docker-compose.prod.yml` | `GOMEMLIMIT: 96MiB`. `net.ipv4.tcp_rmem` is capped at 256 KiB per connection, because bytes sent and not read yet wait in kernel buffers charged to the container. |
| API, `apps/api/src/common/body-admission.ts` | A declared length above 1 MiB gets 413 at once. Bodies above 64 KiB or without a length: at most 4 parsed at once and 2 per client address; the others get 503 `unavailable` with Retry-After. A body other than an upload is cut when it is still arriving at its deadline, and Caddy answers 503: 50 s up to 64 KiB, 10 s plus its length at 32 KiB/s and at most 50 s above it, 20 s without a length. The measurements below ran with a flat 50 s for every body. Server timeouts in `apps/api/src/main.ts`: request 660 s, headers 20 s, keep-alive 35 s. |
| API, `apps/api/src/common/bounded-upload.ts` | 16 uploads received at once, 2 per user, counted before the body is read; the next gets 429 with Retry-After: 10. |
| Import previews, `apps/api/src/modules/guests/import-store.ts` | An unlogged PostgreSQL table instead of the main Redis, left out of the dump. Packed with gzip; at most 1 MiB packed and 16 MiB unpacked per preview, 30 minutes, one per user and wedding, 3 per user, 64 MiB packed for all. A full store answers 503 `unavailable` to a new preview; replacing one's own still works. The retention job removes expired rows; erasing a wedding or an account removes its previews. |
| Main Redis, `docker-compose.prod.yml` | `--maxmemory 32mb` with `noeviction` under the 64 MiB container limit: at the ceiling writes are refused, reads go on, and Redis is not killed. Old `import:*` keys are removed once at API start. |

## Before and after

The same load on both builds, through Caddy, every case after a restart of the services and
20 s of idle, with a probe asking for `/api/v1/health` and `/en` every 250 ms on a new TLS
connection. "Before" is `11f402d`, "after" this branch. Most "after" cases ran before the branch
was rebased on `a9ba09d` (payments), which does not touch these paths; previews, parallel photos
from many accounts and the launch rehearsal ran after it, and the photos gave the same answers
with 0 OOM. Memory in MiB:
web and the API as the highest `memory.current` and `memory.stat anon`, Caddy as `memory.peak`,
Redis as the memory it reports as used. The cases are large bodies to the API and to pages,
forms, large JSON, browser error reports, slow bodies, a slow honest upload among slow bodies,
parallel uploads of every kind from one and from many accounts, and spreadsheet previews.

| What | Before | After |
| --- | --- | --- |
| OOM kills and restarts | Caddy in every case of large bodies and of photos or contracts, web with photos, Redis 13 times under previews | none in any case |
| Web memory under large bodies | up to 180 MiB above idle, and up to its 384 MiB limit with uploads | at most 26 MiB above idle (highest 113), from probe page renders: no body reaches it |
| Caddy `memory.peak` | up to 198, OOM-killed at its 128 MiB limit | 20–86 |
| API anon, highest | 538 | 729, in parallel photos from many accounts (limit 1,184) |
| Main Redis under previews | from 1.9 to its limit, killed and restarted | 2.0 → highest 2.3 → 2.1 |
| Probe health p95 | about 1.0–1.4 s with dropped connections during uploads; 503 while Redis was down | 9–546 ms, no errors |
| Probe page p95 | up to 2.3 s; dropped connections during uploads | 36–604 ms, no errors, except large JSON (below) |
| Sign-in during previews | 15 of 26 failed with 503 | 39 of 39 |
| Refused requests | dropped connections, through web | 413 `payload_too_large`, 405 for page bodies, 303 for forms, 429 `rate_limited` and 503 `unavailable` with Retry-After |
| Slow bodies | `/api` and pages open until the client gave up | `/api` 503 after 50 s (the flat deadline of that run), pages 405 at once |
| An honest 10 MiB photo at 256 kbit/s among slow bodies | 408 after 310 s | 200 after 333 s |
| Uploads at their limits, one account / many | no photo or contract stored | two at a time per account, 16 in all; the rest 429 |

The highest probe readings during uploads were single samples: health 546 ms and a page 604 ms
in parallel photos from one account, from 8 probe requests while that case ran, above the
500 ms line for health. Over HTTP/1.1, up to a tenth of the large bodies refused early end in a
reset instead of the answer, because the client is still sending when the server closes; over
HTTP/2 the stream ends cleanly. Web grew from 95 to 130 MiB during the previews case, over
minutes of probe page renders while no body reached it, and returned to 95 after it.

## Previews and the store

Worst-case previews one after another, then the store filled by many people up to its 64 MiB:

- Every preview within the limits got 200. When the store was full, it held 70 previews,
  63.9 MiB packed and 68.1 MiB on disk with TOAST and indexes. Further previews and a new person
  got 503 `unavailable`; a person replacing their own preview got 200.
- After every row had expired and was removed as the retention job does, the table kept its
  69.1 MiB on disk, and a new person got 200 again. Autovacuum then ran on the table and its
  TOAST. A second fill reached 63.3 MiB packed and 69.8 MiB on disk: the freed space is used
  again, and the table does not grow by a second fill.
- PostgreSQL reached 220 MiB of its 256 MiB limit while the store was full, of which 177 MiB
  page cache, which the kernel takes back first, and 35 MiB anon. Idle it holds 47 MiB. The API
  reached 501 MiB anon (idle 261). The main Redis did not change by more than 0.3 MiB.

## What was missed

While many large JSON bodies arrive, for about two seconds a page can take up to about 2 s
(page p95 1.5 and 1.9 s in two runs; health p95 at most 145 ms). More than four of those bodies
are parsed one after another, though never more than four at once, and the API's anon memory
rose to about 460 MiB, a little below the 516 MiB before the change. No container is near its limit then. This
was accepted: a tighter bound would also refuse ordinary large saves.

## The launch rehearsal on this code

One complete run of the rehearsal in the first section (`RUNS=1`), with the images of this
branch after the rebase. Every photo burst was saved and checked (16 photos in 13.1 s), all packs
had their 37 pages (one pack 1.58 s, two 1.56 s, with photos and pages 2.00 s, with the backup
as well 3.30 s), and the backup, the recovery, the populated migration and all 16 smoke checks
passed. No OOM event and no swap; one start per container including the backup and migration
one-offs, and every container ended with 0 restarts, exit code 0 and its production limit.

| Check | MiB including reserve | Limit MiB |
| --- | ---: | ---: |
| Permanent production ceilings | 3,456 + 640 = 4,096 | 4,096 |
| Largest simultaneous sample | 2,288 + 640 = 2,928 | 3,814.7 |

Every peak plus 25 % stays under its ceiling, the worker's only just: 1,151 MiB during the packs
with photos, of which up to about 460 MiB page cache and shared memory, is 1,439 of its 1,440 MiB
with the margin. An earlier run of the same code peaked at 1,066 MiB with two parallel packs
(1,141 in this run), and 28 December gave 760–784 MiB. The API peaked at 882 MiB (1,103 of
1,184). The largest sample came during the packs with photos and the backup.

## Scope

Docker Desktop on macOS 27.2.1, arm64, Engine 24.0.6, Compose 2.21.0, LinuxKit 6.3.13, cgroup v2,
5 CPUs, 10,202 MiB in the VM, shared with other projects. Images built from this checkout.
Not measured: amd64, a 4 GB server, its kernel's buffer sizes and reclaim, HTTP/2 from a real
browser for every case, traffic from many addresses at once, remote S3 storage. Samples every
200 ms can miss short spikes; a single run per case, so the response times are orders of
magnitude, not exact.

## Reproduction

From the root, with Docker Desktop and the workspace dependencies. `--scenario=load` runs the
cases of `scripts/measure/load-scenarios.mjs`, each after a restart; amounts are options with
small defaults.

```sh
df -h /
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --scenario=load --build --tag=after
WP_SLOT=5 node --import tsx scripts/measure/container-memory.mjs --scenario=load --tag=after \
  --cases=previews --fill-accounts=25 --accounts=26
docker image rm wp-hard-qa-{api,worker,web,migrate}:after
```

With `--fill-accounts=N` the `previews` case also fills the store from N people, each with a
wedding of their own and two of a studio, asks as one more person while it is full, expires and
removes the rows and fills it again. It needs `--accounts` above N.
