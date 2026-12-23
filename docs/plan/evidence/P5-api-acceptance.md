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
