# Uploads and withdrawn notes: acceptance after round 2

Verdict: PASS. J1: a real `kill -9` at 5 points with 4 ways of removal, 20 of 20 left no unnamed object and no diet text. J2: with uploads of 9 s and 135 s, refused and with the reply lost, a withdrawal took 14 to 70 ms.

New findings, all for round 3:

1. Medium. `infra/stored-files.ts:138`, `s3.ts`: one DELETE that never answers holds the only cron slot; deletions, retention and reminders stop until the worker restarts.
2. Medium, data loss. `contracts.service.ts:147`: the reply to the activation commit lost gives 500, and both the new and the old contract are gone. Same pattern in `brand.service.ts:139`; an export shows "Ready" without a file.
3. Medium. `restore.sh:74`: an export made after the backup has no row after a restore, so a later withdrawal leaves its diet text in storage.
4. Medium. `s3.ts:121`: errors per key in a 200 reply are ignored: a removed photo lost its row, 6 objects stayed. A deleted wedding is swept again for 2 days only.
5. Low. `stored-files.ts:136`: 500 refused rows starve the rest.
6. Low. `privacy.service.ts:201`: erasure waits for deletes; deleting an export takes 9 s, or fails with 500 when storage does.
7. Low. `contracts.service.ts:169`: removal racing a replacement leaves live contracts no vendor names (3 of 25).

Not covered: clocks over 15 minutes apart with a late upload, real S3, `restore.sh` itself (its steps were run by hand), HEIC.

# Acceptance after round 3

Verdict: PASS. Findings 1 to 7 fixed, checked live; J1 and J2 hold (9 `kill -9` cases clean, withdrawals 25 to 44 ms, whole bucket equals the table). `restore.sh` was run for real with encrypted dumps on both drivers: a rehearsal changed nothing, photos, contracts and logos were untouched, 45 exports made during a reconcile were all kept.

Three rounds are used; these stay open:

- A Medium. `restore.sh:62`: with a wrong key the live database is dropped before the dump is read, leaving it empty and the app down. A failed safety copy only warns (line 59). Remedy: check the dump first, stop if the copy fails.
- B Medium. `restore.sh:74`: when storage refuses deletes during the replay, the script exits with the app down and no next step; README says it starts.
- C Low. `contracts.service.ts:141,186`, `budget.service.ts:338`: removing a contract while storage hangs takes 15 s instead of 2.
- D Low. `cron-registry.ts:43`: two worker processes overlap on one scan. Production runs one.
- E Low. `.env.example:130`: `RESTORE_DB` in the settings file is ignored; with `--yes` the live database would be replaced.
- By reading: a wrong `DATABASE_URL`, or one bucket for two installations, would delete exports in use. Only the first is documented.

Not covered: real S3, HEIC, AI pictures, clock skew, `kill -9` with retention, browser screens.

# Restore script: acceptance after round 4

Verdict: PASS at 41e545c. A, B, C and E fixed. Real scripts, encrypted dumps, throwaway stacks on both storage drivers.

- Wrong key, truncated or foreign plain dump, damaged journal, no space: live database untouched, application up, true message.
- Ctrl+C and SIGTERM at 14 points each: the old database is back, or the restored one once the application has started. `kill -9` at 14 points: the database is always whole; the application may stay stopped and no message is possible.
- A good restore differs from the dump only by the replayed deletions. Second restore and restore from the safety copy pass; smoke 10 of 10. Automatic rollback of a failed deploy passes.
- 35 ways of setting `RESTORE_DB`: `--yes` refused whenever a name was set. Removing a contract takes 2.1 s while deletes hang.

The rounds are used; these stay open:

- N1 Medium. `restore.sh:201`: the dump of another Prisma application passes as ours and `--yes` puts an empty database live. The previous data is only in `before-restore-*`. Remedy: require our first migration and core tables before migrating.
- N2 Low. `deploy/lib.sh`, `dump_database`: Ctrl+C during encryption leaves a truncated `before-restore-*.dump.enc` that looks valid. `backup.sh` shares the code. Remedy: encrypt to `.partial`, then rename.
- N3 Low. Same function: `kill -9` leaves an unencrypted `.dump.partial` that the next run does not mention.
- N4 Low. `restore.sh:268`: a database disk filled after the swap is reported as a storage problem.
- N5 Low. Ctrl+C can leave a stopped `worker-run-*` container.

Not covered: real S3, power loss, large databases, a dump newer than the release, parallel restores.

# Backup and restore: acceptance after round 5

Verdict: PASS at 0ecca21. N1 to N5 fixed. No data loss, no bad dump under a finished name: 115 interrupts of the backup, the safety copy and the deploy, 14 failures inside the dump pipe, 75 interrupts of a restore. Nine foreign or damaged files refused, our four kinds accepted. Regressions pass on both drivers, smoke 10 of 10.

The round the owner allowed is used; these stay open:

- R1 Medium, older than this round. `backup.sh:24`: there is only an EXIT trap, so a backup stopped by a signal (a reboot) usually reports success to `BACKUP_PING_URL` although no dump exists (26 of 26 TERM runs, 12 of 13 Ctrl+C). Remedy: the INT, TERM and HUP traps `restore.sh` has.
- R2 Low. `backup.sh:17`, `restore.sh:111`: two runs started within the same second delete each other's unfinished file; both fail loudly.
- R3 Low. `restore.sh:134`: when the database stops during the swap, the printed steps start the server but not the application.
- R4 Low. `restore.sh:188`: a foreign dump with unusual migration columns is refused with a question about the database server.
- `kill -9` of `restore.sh` leaves its temporary files, among them a plain copy of the deletion journal.
- After a full disk the printed command may answer "unhealthy" first and work about 20 s later.
- Seen once, not reproduced in 24 repeats: an orphaned `pg_restore` held the lock for 10 minutes, which delays the removal of leftovers.

Not covered: real S3, power loss, large databases, a dump newer than the release, parallel restores, non-root users, an image build inside `deploy.sh`.

# Backup scripts: acceptance after round 6

Verdict: PASS at 709e858. R1: 171 interrupted runs, no false success, no bad dump; R2: 15 overlapping pairs, no clash; R3: 10 stops around the swap, the printed commands bring the site back with the data the message names; R4: 8 foreign dumps named as foreign.

- README now says that the monitor must also alarm on silence, the only sign after `kill -9` or a power cut.
- Open, Low. `lib.sh:95`: a journal export killed by `kill -9` leaves `journal-*.jsonl.partial` (ids and times) until the 30-day pruning. README says so.
- A signal in the first 10 ms, before the traps are set, reports nothing. A monitor that hangs keeps the run open for about 90 s.

Not covered: real S3, a real reboot, large databases, non-root users, an image build inside `deploy.sh`.
