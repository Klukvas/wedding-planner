# Billing, privacy, finder: independent review, round 2

Verdict: FAIL (1 high, 3 medium, 4 low). Every finding of round 1 of P6 and P5 is fixed.

- N1 High, `effects.ts:84`, `:164`, `billing.service.ts:278`. Rightful payments become `held`: the price was lowered while a page was open; an older order judged by today's price; `amount` net of tax although `amount_paid` is the full price; a VAT-exempt buyer. Judge by the total charged, accept the ordered or the current price, reopen the page when the price changes, put the ordered amount in the checkout metadata, add an operator command to accept a held payment.
- N2 Medium, `effects.ts:73`, `billing.service.ts:475`. `incomplete` counts as billed: a failed first charge or a refunded held payment keeps blocking checkout and account deletion. Do not block on `incomplete`; close the held subscription on refund.
- N3 Medium, `effects.ts:314`, `:324`. A held subscription becomes active through an event without metadata. Store the purchase link on the subscription.
- N4 Medium, `rollback.sh`. The previous release does not fit the new unique indexes and the `held` status. Document or handle.
- N5 Low, `effects.ts:205`. An old unrefunded duplicate hides the next one.
- N6 Low, `billing.service.ts:278`. `replace: true` at the same price returns the same page, so a dead provider page blocks for 30 minutes.
- N7 Low, studio `setArchived`: no row lock, four parallel calls each log a change.
- N8 Low. A couple with a held payment is offered checkout again without a warning.

Sound: abandoned pages free up, migrations on dirty data, hall revision races, archive rights.
Not checked: real Creem (tax fields, `incomplete`), S3, real images.
