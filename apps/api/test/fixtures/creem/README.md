# Creem test API responses

Recorded on 2026-12-30 in Kyiv (2026-12-29 UTC). Each JSON file contains one complete
HTTP response body from the v1 test API. None is a webhook body. No provider webhook
was delivered. The separate local signature checks used a reconstructed event envelope.

The local application created the checkouts, changed plans, opened the customer portal
and requested period-end cancellation through its Creem driver. Buyers used the published
test cards on hosted checkout. The driver read products, checkouts and search pages.
Direct test API calls read individual subscriptions, refunded transactions and ended
one fully refunded subscription immediately. No live requests were made.

## Reading the captures

- `product-*` covers the four USD products. `checkout-*-created` is the creation response.
  The other checkout files are reads by checkout ID. Before the page opens, the product
  is an ID. After a decline the order is still pending. A completed checkout can still
  show a paid order after a refund. The separate VAT example used Germany.
- For subscription 1, follow `checkout-subscription-completed`, `subscriptions-search-start`,
  `subscription-upgrade-response`, `subscription-changed-pro`, `subscription-downgraded-start`,
  `subscription-changed-brand` and `subscription-scheduled-cancel`. The upgrade response
  still shows the preceding transaction. The later read shows the new charge.
  In `transactions-search-downgrade`, the paid 2500 and refunded 3000 transactions share
  one order ID. Their transaction IDs differ.
- Subscription 2 starts in `checkout-subscription-start-refund-case` and `subscription-active`.
  Compare `refund-subscription`, `subscription-full-refund` and `subscription-canceled`.
  Immediate cancellation was a separate action following the refund.
- Subscription 3 starts in `checkout-subscription-brand`. Switching to Start refunded
  7000 of 9500. Compare `subscription-partial-refund`, `refund-balance` and
  `subscription-balance-refunded`. The last refund requested 2500. The transaction
  then reported 9500 refunded in total. Both reads show an active subscription.
- `refund-*` contains the pending responses from `POST /refunds`. Search results show
  the subsequent transaction states. Search requests used page size 100 except for
  `*-search-page-*`, which used 2 to exercise pagination. The numbered pages precede
  the immediate cancellation. `subscriptions-search` was recorded afterwards.

## Sanitization

Stable invented IDs preserve prefixes and joins across files, including external IDs,
price IDs and application metadata. Names, emails and all links were replaced.
Link placeholders are deliberately inert strings. No street address, card digits or IP
address appeared in these bodies. The invented buyers' country codes remain for tax
comparisons. Field names, types, nulls, amounts, timestamps, statuses and list order
are unchanged. The capture check compared every fixture with its source and scanned
the set for original IDs, buyer details, credentials and links.
