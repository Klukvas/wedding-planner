# Speed changes: acceptance

## First pass, at d642bf0

Verdict: FAIL on one medium defect. The hall, pictures, fonts and measuring were tested against a build of b0683a8, before the speed changes.

1. Medium, new. The context bar followed the selection late. Up to 100 ms after pressing table B on a slow processor, Rotate, Lock and the fields changed table A: 11 of 12 at 60 ms and CPU x4; before the changes 0 of 120.
2. Low, new. Delete in the first frame of a resize or rotation removed the held table, 12 of 12.
3. Low, new. Fonts that failed were waited for twice: canvas after 8.4 s instead of 4.4 s.
4. Low, old. `floor-perf.mjs` held the 1.5 s budget for the server's picture of the plan, not for the canvas that can be edited.
5. Low, old. While font requests hang the canvas never paints.

Passed: 166 random gesture scenarios end in the same server state as before; partner moves and deletes during a drag; 14 picture sizes and old pictures, 172 fetches without a 404; look unchanged on 36 screenshots; Lighthouse over HTTP/2, median of 5: photo 1511 ms, poster 1505 ms, answer forms 968 and 936 ms, CLS up to 0.004. Eight uploads at once: API peak 1.5 GB (1.4 before); `docker-compose.prod.yml` sets no memory limit.

Over budget: canvas open 1833 to 1980 ms (before 2005 to 2112), drag p95 33 ms.

Not checked: real devices, S3, HTTP/3, photo sharpness against the older widths.
