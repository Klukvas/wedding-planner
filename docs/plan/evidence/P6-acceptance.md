# Billing, privacy, guest list: acceptance after the last round

Verdict: FAIL on J1 only. G1 (normal operation), G2, G3, H1 to H4 fixed. Backup, restore and journal replay leave no withdrawn text.

- J1 High, blocks a release. `print/export.worker.ts` `store()`: the object is uploaded before a committed row names it. The worker killed after the upload, then the guest erased: the file stays in storage and no scan finds it. The app never serves it. Commit the row, already expired, before the upload and activate it afterwards.
- J2 Medium. The upload runs under the wedding and note locks: storage answering in 9 s makes a withdrawal fail with 500 after 7.5 s.
- J3 Low. `billing/effects.ts` `reversed()`: a refund event without a transaction, 1 of 39 dollars, turns the plan off; two partials adding up to the whole leave it "paid". Unknown whether the provider sends such events.
- J4 Low, by D17. A guest who edits a note leaves the old text in existing files for up to 24 h.
- J5 Low. A slow undo in the guest list shows no pending state.

Not checked: real provider, daily reconciliation live. One possible contrast warning in the account deletion dialog at 360, not confirmed.

J1 and J2 belong to the print server (P5 API, one round used).
