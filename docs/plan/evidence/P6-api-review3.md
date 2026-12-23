# Payment rules: independent review, round 3

Verdict: PASS. N1 to N8 of round 2 are fixed without regressions. 109 tests of billing, studios, privacy and scripts pass.

New, all low (`effects.ts` unless noted)
- R1 `:490`, `deletion.service.ts:143`. The provider's cancel fails during a refund of a held payment: never retried, account deletion is not blocked while the provider still charges.
- R2 `:317`. `active` and `scheduled_cancel` before an underpaid `checkout.completed`: the plan stays active until reconciliation.
- R3 `:287`, `:353`. A refund before a discounted `checkout.completed`: the money is never judged, the subscription stays active.
- R4 `:371`. A hold lifted by an event older than the last subscription event starts the plan only at reconciliation.

Residual: a 21 % discount with `tax_amount: 0` and no `discount_amount` counts as an exempt buyer, with an alert. Check the fields in the provider's test mode.

Not checked: real Creem, real images, the real previous release.
