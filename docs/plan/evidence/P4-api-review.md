# P4 API independent review: approve-with-changes (paths under apps/api/src/modules)

1. HIGH team/invites.service.ts:137: a second pending studio-issued `couple` invite lets a stranger join later and remove the real partner. When the first partner joins revoke the other studio-issued couple invites; recheck under the lock at accept.
2. MEDIUM team/wedding-team.service.ts:135: issue() must reload the caller's membership or studio role after lockWedding.
3. MEDIUM team/wedding-team.service.ts:197: a studio must not change a couple's helper invite; resend unchanged only; whatever a studio granted is removed on unlink.
4. MEDIUM team/studio-link.service.ts:54: DECISION: weddings unlinked and still in grace count towards the studio's active quota.
5. MEDIUM core/entitlements.ts:91: grace follows the live date without limit. DECISION: store `dateAtUnlink` on WeddingStudioLink (new migration assigned to this fix); Full lasts to min(current date, dateAtUnlink + 365 days) + 30 days, so a real postponement works and an endless one does not.
6. MEDIUM team/wedding-team.service.ts:135: a studio member can plant a second own account as couple. DECISION: the studio owner gets an e-mail about every couple invite sent by a member, and a couple that joined through a studio member's invite cannot unlink during the first 72 hours (clear message).
7. MEDIUM team/studio-team.service.ts:160: on member removal list helpers they invited and revoke them on request (flag in the request).
8. MEDIUM D26 for studios: over the plan limit the weddings linked last become read-only for the studio (oldest links stay editable); couples keep write access.
9. MEDIUM weddings/duplicate.ts:51: do not copy description and phone; copy the address only for studios with the venue flag.
10. LOW core/brand/subdomain.ts:30: compare squashed names, refuse product name and sign-in/login/secure/support variants.
11. LOW halls/halls.service.ts:168: save a plan version before applying a template over seated guests.
12. LOW unlink consequences mention that links the studio copied still work and offer a reissue.
13. Teams over the member limit after a downgrade: newest members become read-only, owner always works.
