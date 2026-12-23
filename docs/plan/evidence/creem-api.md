# Creem API facts (docs.creem.io, read 2026-12-23)

- Base: `https://api.creem.io/v1`, test `https://test-api.creem.io/v1`; header `x-api-key`.
- `POST /checkouts`: `product_id`, `success_url`, `request_id`, `units`, `customer.email`, `metadata`. Answer has `checkout_url`. The exact schema of `units` and `request_id` was **not confirmed** on a reference page.
- Webhook header `creem-signature` = hex HMAC-SHA256 of the raw body. Envelope `{id, eventType, created_at (ms), object}`.
- Events: `checkout.completed`, `refund.created`, `dispute.created`, `subscription.active|paid|canceled|scheduled_cancel|past_due|unpaid|expired|trialing|paused|update`. 5 attempts within 24 h.
- `subscription.*` object: `id, product, customer, status, current_period_start_date, current_period_end_date, canceled_at, metadata, last_transaction`.
- `POST /subscriptions/{id}/cancel`, `/upgrade`; portal `POST /customers/billing`; `GET /subscriptions/search?status=`, `GET /transactions/search?limit=` for reconciliation. Retrieve path form not confirmed.
- One currency per product, regional prices are not documented, so one product id per plan and region. Support of UAH and PLN as product currency is **not documented**: the owner has to check in the dashboard.
