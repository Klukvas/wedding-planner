# P0a independent review: approve-with-changes

HIGH
1. common/logger.ts:47: dietary text reaches logs through Postgres/Prisma error messages, Sentry too. Serialize only type, code, constraint, stack frames; fixed message for Prisma errors in both; test.
2. wedding.prisma:98, system.prisma:39-80: deleting a studio cascades link rows (couple loses unlink grace) and activity rows. Make WeddingStudioLink.studioId and ActivityLog.studioId nullable with SetNull; add DeletionKind.studio + studioId; handle couple-less weddings explicitly before studio deletion.
3. config/env.ts:140: production accepts public DEV_SECRETS and short keys inside a keyring. Reject dev values, check every keyring entry.

MEDIUM
4. client-ip.ts:17: normalise IPv6 to /64, unwrap ::ffff:, add a loose per-account failure cap.
5. sessions.ts:44 with web lib/server/api.ts:23: sliding expiry lost on server-rendered calls. Do not refresh on those (marker header) or relay the cookie.
6. web forwarding.ts:28: production web without INTERNAL_API_SECRET must fail at startup.
7. infra/plans.ts:90: Full granted by a subscription cancelled before the link, or unpaid/paused. Add WeddingStudioLink.fullProvidedAt, set only when an active subscription is observed during the link.
8. notification-lease.ts:43: no fencing. Return attempts from claim and require it in both updates.
9. core time.ts:85: dueReminders returns every past threshold. Return only the latest due one, floor = later of deadlineSetAt and household sentAt.
10. queues.ts:22,77: job timeout does not cancel. AbortSignal in JobContext; slot released only after the handler settles.
11. contracts/wedding.ts, policy.ts:80,104: past date accepted and then uncorrectable. Reject already archived dates on creation; allow date correction when archived with quota recheck under lock.
12. system.prisma:59: deletion journal cannot record guest erasure or dietary withdrawal. Add kinds guest, dietary_withdrawal and guestId.
13. mailer.ts:37: queued mail has no idempotency key. Generate in enqueue, seal into the message.
