# Data and APIs: Project 04

All people, phones, emails and tracking numbers are fictional.

## products.csv
sku, title, price_inr: the 20 products to create in your Shopify development store.

## orders.json
101 orders to load into your store. Each has:
- `order_ref` (e.g. CX-1071): our reference, used in test cases and by the courier. Keep it on the Shopify order (for example as a tag or note) so you can find it.
- `customer` (name, email, phone), `line_items` (sku, title, quantity, unit_price), `discount_code`, `discount_amount`, `shipping`, `total`, `payment_method` (`prepaid` or `cod`), `awb` (courier tracking number), `created_at`.

The amounts are the source of truth. Your imported Shopify orders should match them.

## claims_history.csv
Previous claims in the last 90 days: order_ref, customer_phone, customer_email, claim_type, items (`SKU:qty;SKU:qty`), amount refunded, status, date.

## test_cases.csv
28 requests: case_id, order_ref, request_type (`refund`, `replacement`, `missing`, `cancel`, `reattempt`), items (`SKU:qty;...`), reason, customer_phone, customer_email (the person raising the request), claim_date, photo_provided (`yes` or `no`).

## Mock courier API: mock_courier.js

```
node mock_courier.js              # http://localhost:4010
PORT=5000 node mock_courier.js    # another port
```

You can run it locally, or deploy it anywhere (Render, Railway, Fly.io) so your deployed app can reach it. Read the comment block at the top of the file for the full API: endpoints, authentication, the webhook format and signature, rate limits and error behaviour.

It loads its shipments from `courier_shipments.json`, which matches the AWBs in `orders.json`. State is kept in memory, so restarting it resets everything.
