# P3b API independent review: approve-with-changes (paths under apps/api/src/modules)

1. HIGH ../infra/queues.ts:16, delivery/email-delivery.ts: mail queue has no rate limit and all attempts fit in 75 s; with a provider capped at 5 req/s 53 of 200 mails failed. Queue limiter (configurable), honour 429/Retry-After, longer jittered backoff.
2. HIGH email-delivery.ts:55,145: recover() re-adds a retained failed jobId, BullMQ ignores it, row stays queued. Remove/retry the failed job or use a job id per attempt.
3. MEDIUM reminders.service.ts:47,253: families that got no mail (late invite, opt-out) are not in the "who to remind" list. List everyone not actually e-mailed.
4. MEDIUM notifications/team-mail.ts:37: digests and other data mails go to unverified addresses; unverified accounts can send invitations. Require verification for both.
5. MEDIUM reminders.service.ts:54: merge repeats a reminder to the same address. Carry reminder keys over.
6. MEDIUM delivery/household-mail.ts:43,66: after the deadline reminders are refused and invitations drop the date.
7. MEDIUM notifications/unsubscribe.service.ts:66: bind the token to an address hash.
8. LOW digest.service.ts:114: count answers of a family split after answering.
9. LOW digest.service.ts: snapshot the payload so a retry sends the same body under the same key.
10. (from the guest UI worker) a saved plus-one cannot be removed by the guest: allow removing one's own plus-one until the deadline (soft delete, seat becomes free through the seating helper, history kept).
