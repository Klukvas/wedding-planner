# Creem API facts (docs.creem.io, read 2026-12-23, 2026-12-25 and 2026-12-28)

- Base: `https://api.creem.io/v1`, test `https://test-api.creem.io/v1`; header `x-api-key`. Test keys start with `creem_test_`. The app takes the mode from the base URL (`api.creem.io` is live, any other host test) and, in production, accepts only these two bases and a key of the same mode.
- `POST /checkouts`: `product_id`, `success_url`, `request_id`, `units`, `customer.email`, `metadata`. Answer has `checkout_url`. The exact schema of `units` and `request_id` was **not confirmed** on a reference page. `GET /checkouts?checkout_id=` is documented and answers.
- `GET /products/{id}`: `price` (integer, minor units), `currency`, `billing_type` (`onetime` | `recurring`), `billing_period` (`every-month`, `every-year`; for a one-time product absent or `once`), `status` (`active`), `mode` (`test` | `prod` | `sandbox`; samples also show `local`). The setup check (`creem-check.cli.ts`) compares all six with the price we sell.
- Webhook header `creem-signature` = hex HMAC-SHA256 of the raw body. Envelope `{id, eventType, created_at (ms), object}`; the object carries `mode`. The app accepts `test`, `sandbox`, `local` with a test key and `prod`, `production`, `live` with a live key; any other value is rejected without effects, a missing one is processed with a warning.
- Events: `checkout.completed`, `refund.created`, `dispute.created`, `subscription.active|paid|canceled|scheduled_cancel|past_due|unpaid|expired|trialing|paused|update`. 5 attempts within 24 h.
- `refund.created`: `refund_amount` is in the buyer's currency; the docs say to compare it with `transaction.amount_paid`. `transaction.refunded_amount` is a running total; transaction status `refunded` or `partialRefund`.
- Whether `checkout`, `transaction`, `order`, `subscription`, `customer` and `product` always come expanded is **not documented**: `objects.ts` accepts an id or an object for each.
- `subscription.*` object: `id, product, customer, status, current_period_start_date, current_period_end_date, canceled_at, metadata, last_transaction`.
- `POST /subscriptions/{id}/cancel`, `/upgrade`; portal `POST /customers/billing`; `GET /subscriptions/search` (`status`, `page_number`, `page_size`, in the current OpenAPI spec) and `GET /transactions/search` for reconciliation.
- One currency per product, only USD and EUR. So the couple plan has one USD product ($39) for every language; the old UAH and PLN prices stay in the database for past payments and are not offered.

## Observed on 2026-12-30 in test mode

The [40 sanitized API responses](../../../apps/api/test/fixtures/creem/README.md) cover five purchases, seven transactions and three subscriptions. The setup script and product check ran in Linux. No provider webhook was delivered. Local signature and redelivery checks used a reconstructed envelope.

- The four products were active and priced in USD. The one-time product reported `once`, the others `every-month`. Typed objects reported `test`. Pagination, portal and refund acknowledgements omitted mode.
- Creem rejected `127.0.0.1` in `success_url` with HTTP 400 and accepted `localhost`. Checkout lookup echoed the request id and metadata. A decline left the order pending. A completed checkout expanded the order, product, customer and subscription. All five completed checkouts included `order.transaction`, `order.amount_paid` and `order.currency`. The declined checkout included `amount` and `amount_due` without `amount_paid`.
- Both searches accepted page size 100. With size 2, subscription search returned two pages and transaction search four, ending with `next_page: null`. All twelve search responses included `current_page`, `total_pages`, `total_records`, `prev_page` and `next_page`. The first page had a null previous page. Both links were null on the six single-page responses. Subscription search expanded product, customer and last transaction. Transaction search returned reference ids.
- Start → Pro charged $30 under the original $25 order with a different transaction id. Pro → Start immediately refunded the $30. The upgrade reply and the next read had identical `updated_at` but different `last_transaction_id`. The transaction list distinguishes paid charges from refunded ones.
- Brand → Start returned 7000 of 9500. After another 2500, `refunded_amount` reached 9500 and `partialRefund` became `refunded`. The refund API had acknowledged the request as `pending` with `transaction_id`, `amount` and `currency`.
- Two reads showed the refunded subscription still active with a next charge, once after a direct $25 refund and once after returning the balance on Brand. Separate immediate cancellation returned `canceled`. Ordinary period-end cancellation returned `scheduled_cancel` with no next charge. The portal opened.
- Both $39 purchases were refunded in full. The German order included $6.23 VAT. Both German and Ukrainian buyers paid in USD.
- Transaction search by `order_id` returned exactly the charges of that order. The `status` filter accepted `refunded`, `partialRefund`, `chargeback` and `chargedBack`. An empty result is one page with `total_records: 0` and `total_pages: 0`.

Refunded transactions kept their original list positions. A webhook triggers a lookup by order. Daily reconciliation reads every page for each status (`refunded`, `partialRefund`, `chargeback`). For a refunded studio purchase the app checks the customer’s full transaction history and waits for Creem to confirm cancellation before removing the plan. A recent subscription update can defer the check until the next daily run, up to one day.

## Still unverified

Actual webhook delivery, expansion of nested references and event fields including `mode` and `refund_currency` remain unverified. The run did not cover renewal and its refund, natural expiry, foreign currency, a partial refund of a couple purchase, discounts, tax exemption or live mode.
