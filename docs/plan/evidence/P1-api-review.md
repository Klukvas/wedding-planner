# P1 API independent review: approve-with-changes (M = apps/api/src/modules)

HIGH
1. XLSX bomb, M/guests/import-files.ts:30,54: ExcelJS expands merges and validations cell by cell, declared zip sizes are trusted. Count real inflated bytes while streaming, read only sheet and sharedStrings (and what is needed for names), ignore merges and validations, parse in a worker thread with heap and time limits.
2. M/guests/guests.service.ts:401: bulk delete reads members before the household lock; a plus-one added concurrently survives. Lock households, then re-read.
3. M/events/events.service.ts:191: deadlock between event delete and guest answer. One global lock order (households, then floor plan, then event), documented; bump versions; retry P2034 / 40P01 in a shared helper.

MEDIUM
4. M/rsvp/rsvp.service.ts:270 setResponses: require householdVersion, 409 on mismatch.
5. Dietary leaks to helpers: feed.ts:50 unread count must be filtered; invites.service.ts:84 contacts and link URLs require `guests` access. DECISION: hasDietary stays in the guest's own view.
6. guests.service.ts:241: dietary text survives deletion. DECISION: erase dietary notes on household/guest delete (journaled), tell the user in the confirmation payload.
7. NUL and control characters give 500: shared text schema in contracts/common.ts used by all free-text fields.
8. events.service.ts:176: include floor plan presence in the impact check.
9. guests.service.ts:401: bulk restore must match deletedAt like the single restore.

LOW
10. rsvp.service.ts:134 household size limit; restoreGuests skips limits.
11. restoreGuests ignores mergedIntoId.
12. invites.service.ts:182: marking as sent after revoke must not issue a link silently; answer with an error asking for an explicit reissue.
13. import preview shows more plus-ones than commit keeps: same clip, with a warning.
