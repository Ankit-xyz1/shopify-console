# Support case console (Project 04)

One screen where a support agent resolves any order problem, entering the details once. The console:

1. reads the order from the **Shopify store** and the **live tracking** from the courier,
2. applies `data/policy.md` (including paisa-exact refund maths with discounts),
3. **does the work in the real systems**: free replacement order in Shopify, refund in Shopify (or a COD refund
   awaiting bank transfer), order cancellation, reverse pickup or re-delivery with the courier,
4. stops wrong or risky requests and sends only real exceptions to a team lead,
5. stays in sync with the courier through signed webhooks (for example, a held prepaid refund is issued
   automatically when the parcel reaches the warehouse).

Stack: Next.js 16 (App Router) + React 19 + TypeScript, Node 20+, Postgres (Supabase in production; an embedded Postgres
locally when `DATABASE_URL` is empty). Deployed on Vercel. See [BUILD_LOG.md](BUILD_LOG.md) for the design write-up.

```
browser ──► Next.js API routes (src/app/api) ──► src/lib/cases.ts  (orchestration, idempotent actions)
                                                   ├─ policy.ts    (pure policy engine, no I/O)
                                                   ├─ store.ts     (Shopify Admin GraphQL | local simulation)
                                                   ├─ courier.ts   (retries, backoff, rate limiting)
                                                   └─ db.ts        (Postgres: cases, claims ledger, webhook de-dup, Shopify ids)
courier ──signed webhook──► /api/webhooks/courier ─┘
```

## Results

`output/case_results.csv` holds all 28 test cases (`case_id,decision,action,amount,reason`).

| Decision | Cases |
|---|---|
| approve | TC01, 04, 05, 06, 07, 11, 15, 17, 18, 22, 24, 27, 28 |
| reject | TC03, 09, 10, 14, 16, 19, 21, 23, 25 |
| hold | TC02 (photo), TC20 (parcel returning), TC26 (identity) |
| escalate | TC08 (refund > Rs 2,000), TC12, TC13 (repeat missing-item claimers) |

Refund amounts: TC04 479.20 · TC05 317.21 · TC06 359.10 · TC07 299.00 (COD) · TC08 2598.00 (pending lead) ·
TC15 549.00 · TC18 898.20 · TC20 599.00 (issued on `rto_delivered`) · TC24 878.40 · TC28 499.00.

## Setup

```bash
npm install
cp .env.example .env      # then fill it in (see below)
```

### 1. Shopify development store (one-time, done by you)

Since January 2026, new Shopify apps are created in the **Dev Dashboard** and authenticate with a Client ID and
Client Secret instead of a copyable `shpat_` token. The console exchanges those for an Admin API token itself
(client credentials grant), caches it, refreshes it before its 24-hour expiry, and refreshes again on a 401.

1. Open the [Dev Dashboard](https://dev.shopify.com/dashboard) and create a free account if needed.
2. **Dev stores > Create dev store.** Create the store *here*, not from a store admin: the client credentials grant
   only works when the app and the store are in the same Dev Dashboard organization (otherwise you get
   `shop_not_permitted`).
3. In the store admin, set **Settings > General > Store currency** to **INR**.
4. **Apps > Create app.** In its version, add these Admin API scopes:
   `write_products, read_products, write_orders, read_orders, read_all_orders, write_customers, read_customers,
   read_locations, write_merchant_managed_fulfillment_orders`. Release the version and **install the app on your dev
   store**.
5. **Protected customer data** (required for apps created since 10 December 2026, granted instantly, no review):
   app **Settings > Access requests > Protected customer data access > Manage**. Select **Customer data** (level 1)
   and the fields **Name, Email, Phone and Address** (level 2), then **Request access**. Without it, Shopify answers
   "This app is not approved to access the Order object".
6. From the app's **Settings**, copy the **Client ID** and **Client Secret**.
7. In `.env` set `SHOPIFY_STORE_DOMAIN=your-store.myshopify.com`, `SHOPIFY_CLIENT_ID=…`, `SHOPIFY_CLIENT_SECRET=…`
   and **clear `STORE_MODE`** (`STORE_MODE=local` runs against a file-backed simulation instead of Shopify).

The import script prints the scopes the token actually carries and warns if one is missing; `/api/health` shows the
same (never the token). If you add a scope later, release a new app version and approve it on the store.
An older custom app with a static `shpat_` token still works: put it in `SHOPIFY_ADMIN_TOKEN` instead.

### 2. Database (Supabase)

1. Create a Supabase project (free tier).
2. **SQL Editor > New query**: paste and run [`db/schema.sql`](db/schema.sql), then [`db/seed.sql`](db/seed.sql) (the
   claims history). Both are safe to run twice. The app also loads the claims history by itself if that table is empty.

   | Table | Holds |
   |---|---|
   | `cases` | one row per request: decision, status, amount (paise), policy checks, planned and executed actions, timeline |
   | `claims` | the claims ledger: history from `claims_history.csv` plus claims approved in the console |
   | `webhook_events` | courier event ids already processed (de-duplication) |
   | `shipments`, `pickups` | last known courier status |
   | `shopify_refs` | order ref / SKU / location to Shopify id |

   Row-level security is enabled on every table, so Supabase's public API keys can't read them; the console connects
   directly as the database owner.
3. Copy the connection string from **Project Settings > Database > Connection string**: use the **Transaction pooler**
   (port 6543) for Vercel, and put it in `DATABASE_URL`.
4. To bring in what already ran locally (the 28 cases and the Shopify ids), run once with `DATABASE_URL` set:
   ```bash
   npm run db:setup
   ```
   It applies the schema, loads the claims history, and copies `var/db.json` and `var/shopify_map.json` if they
   exist, without overwriting anything already in Postgres.

Locally, leave `DATABASE_URL` empty to use an embedded Postgres in `var/pgdata` with the same schema. Only one process
can open it at a time, so stop `npm run dev` before running `npm run db:setup` or `npm run cases` locally.

### 3. Import products, orders and past refunds

```bash
npm run import:shopify
```

- Products are upserted by handle with `productSet`, so re-running is safe.
- Each order is created with `orderCreate`, named after its `order_ref` (e.g. `CX-1071`), tagged with the ref, and
  carrying `order_ref`, `awb` and `payment_method` as custom attributes. The discount is applied as a fixed amount
  equal to `discount_amount`, so every Shopify total matches `orders.json` to the paisa (the script prints `OK` or
  `MISMATCH` for each order). Shipped orders are imported fulfilled with the AWB as tracking number; orders still
  `manifested` stay unfulfilled so they can be cancelled.
- Prepaid orders get a successful sale transaction; COD orders are paid only once delivered.
- Refunds from `claims_history.csv` are replayed into Shopify, so the store's refunded totals are true.
- **Development stores allow only 5 new orders per minute**, so the import paces itself (about 21 minutes for 101
  orders). It is resumable: progress is saved to the `shopify_refs` table after every order.

### 4. Run it

```bash
npm run courier    # mock courier on http://localhost:4010 (terminal 1)
npm run dev        # console on http://localhost:3000   (terminal 2)
```

The app registers its webhook with the courier on startup (and re-registers every 5 minutes, since the mock forgets
it on restart). The **Register courier webhook** button does the same on demand.

### 5. Run the 28 test cases

```bash
npm run cases                        # in-process; executes actions in Shopify and with the courier
npm run cases -- --api http://localhost:3000   # same, through the running app's HTTP API
npm run cases -- --dry-run           # decisions only, executes nothing
```

Cases are keyed by `case_id`, so re-running never repeats a refund, replacement or pickup. The CSV always reports
the first decision on each request; later events (photo received, webhook, team lead) show in the console.

Add `--out path.csv` to write the results somewhere else.

To start completely fresh locally: stop the app, delete `var/pgdata` (and `var/local_store.json` in local mode), and
restart the courier.

### 6. Deploy on Vercel

1. **Courier:** deploy `data/mock_courier.js` somewhere public (e.g. a Render free web service running
   `HOST=0.0.0.0 node data/mock_courier.js`). The app must reach it, and it must reach the app.
2. **App:** import the repository into Vercel and set these environment variables:
   - `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `SHOPIFY_API_VERSION=2026-10`
   - `DATABASE_URL` (Supabase transaction pooler)
   - `COURIER_BASE_URL`, `COURIER_API_KEY`, `COURIER_WEBHOOK_SECRET`
   - `APP_BASE_URL` (your Vercel URL), `CRON_SECRET`, `AGENT_PASSWORD`, `LEAD_PASSWORD`, `POLICY_TODAY=2026-12-20`

   Leave `STORE_MODE` empty.
3. After the first deploy, sign in as `lead`, open **Integrations** and press **Connect status updates**, so the courier
   sends webhooks to the live URL. Press it again whenever the courier restarts; the mock forgets it.
4. `vercel.json` schedules a daily re-check of cases waiting on the courier (`/api/cron/sync`, authorised by
   `CRON_SECRET`); the **Re-check waiting cases** button does the same on demand. Background timers in
   `src/instrumentation.ts` only run on a long-lived server such as `npm run dev`.

### Tests

```bash
npm test        # 46 tests: all 28 expected outcomes, money edge cases, courier retry/429/404, Shopify token renewal
npm run typecheck
```

## Using the console

| Screen | What it's for |
|---|---|
| **Overview** | What needs a person now: approvals, failed actions, COD transfers, customers to chase, parcels in motion. Also the decision split, money refunded, and recent activity. |
| **New case** | Find the order, say what the customer needs, get the decision. The order panel shows what was bought and paid, live courier tracking, and the customer's earlier claims (matched by phone or email). |
| **Cases** | Every request, with filters (open, team lead, on hold, action failed, bank transfer due, closed) and search by case, order, customer or phone. |
| **Case detail** | The decision and amount, the next step it's waiting for, every policy clause checked, the refund worked out line by line, what was done in Shopify and with the courier (with links to the Shopify admin), and the timeline. |
| **Approvals** | Team-lead queue: escalations, with the clause that triggered them, and COD refunds to mark as paid. |
| **Orders** | Look up any order and its cases; open a case from there. |
| **Integrations** | Shopify connection and its access, courier status and recent calls, and buttons to connect status updates, re-check waiting cases, and advance the mock courier. |

Follow-ups on a case appear in its **Next step** panel: photo received, identity verified, re-check now, retry failed
actions, team-lead approve or reject, COD bank details and transfer reference.

### Access control (optional)

Set `AGENT_PASSWORD` and/or `LEAD_PASSWORD` to turn on HTTP Basic auth (users `agent` and `lead`). Only `lead` can
approve/reject escalations, mark COD transfers complete, and run admin operations. With no passwords set, the console
is open (local development).

## How the policy is applied

`src/lib/policy.ts` is a pure function `evaluate(request, {order, shipment, claims, today})`, so every rule is unit
tested. The order of checks: order exists → identity (1.1) → live courier status → request-specific rules.

| Policy | Implementation |
|---|---|
| 1.1 identity | Requester phone (last 10 digits) **or** email (case-insensitive) must match the order. Otherwise **hold** until an agent marks identity verified. |
| 2.1 / 3.1 windows | Days from the `delivered` scan in the courier history to the claim date: ≤ 7 (damaged/leaked/wrong), ≤ 3 (missing). |
| 2.2 photo | Damaged/leaked without a photo → **hold**; "Photo received" re-evaluates. |
| 2.3 / 2.4 | Refund or free replacement as requested; wrong item also books a reverse pickup. |
| 2.5 | Every SKU must be on the order with at least the requested quantity. |
| 3.2 / 3.3 | Missing item → free replacement, unless the same customer (phone **or** email, of the requester or the order) has ≥ 2 missing-item claims in the last 90 days → **escalate**. |
| 4.1 / 4.2 | Order discount shared across lines in proportion to line value, by the largest-remainder method in integer paisa, so shares always add up exactly. Within a line, unit refunds are cumulative so refunding units one by one never exceeds the line total. |
| 4.3 | Shipping refunded only when every unit ends up refunded, or the parcel never reached the customer. |
| 4.4 | Cap = paid − max(store's refunded total, claims ledger). Checked at decision time **and** again right before the refund call, under a per-order lock. |
| 4.5 | Units already refunded or replaced on the order (history + console) are removed; if none remain → **reject**. |
| 4.6 | Any single refund > Rs 2,000 → **escalate** with the refund planned; the lead's approval re-checks with fresh data, then executes. |
| 5.1 / 5.2 | Prepaid → Shopify refund to the original transaction. COD → "awaiting bank details" → "awaiting transfer" → UTR entered → completed (and mirrored in Shopify). |
| 6 | Cancel only when the courier status is `manifested`. Prepaid: cancel with full refund; COD: cancel, nothing to refund. After pickup → reject, customer can refuse delivery. |
| 7.1 | In transit → reject, share tracking. |
| 7.2 | `lost` → full refund including shipping (or full replacement if asked). |
| 7.3 | `ndr` → request re-delivery from the courier. |
| 7.4 | `rto_initiated` → no replacement; prepaid → **hold**, and the full refund is issued automatically on the `rto_delivered` webhook. COD → nothing to refund. |

### Judgement calls (where the policy is silent)

- **TC28** asks to refund 2 units when 1 was already refunded: the remaining unit (Rs 499) is approved, rather than
  rejecting the whole request (4.4 + 4.5).
- **TC20** (hold) reports Rs 599 as its amount: that is the refund already committed and issued automatically when
  the parcel is back. **TC08** (escalate) likewise reports the Rs 2,598 awaiting approval.
- **TC19** (refund while in transit) is a **reject** with tracking shared, since 7.1 says no refund is due; nothing
  is waiting to happen.
- "Not received" when the courier says **delivered** → escalate (possible courier or fraud issue). A reason the
  policy does not cover → escalate.
- Approved **and escalated** claims enter the ledger immediately, so a second agent cannot file the same claim while
  the first one is with a lead. A lead rejection removes it.
- Missing-item claims always get a replacement (3.2), whatever request type the agent picked.

## Failure handling

- **Courier**: client-side limiter (55 req/min, under the courier's 60); `429` waits for `Retry-After`; `503`, timeouts
  and network errors retry with exponential backoff and jitter (5 attempts). If the courier is still down, the case is
  **held** ("courier unavailable"), never decided on stale data; "Re-check" or the automatic 2-minute sync picks it up.
  Unknown AWB → escalate. Duplicate reverse pickup (409 with `pickup_id`) is treated as already booked.
- **Shopify**: `THROTTLED`/429 responses are retried after the cost bucket refills. Refunds use the
  `@idempotent(key)` directive (required from API 2026-07), keyed by case and action, so a retry can never refund
  twice. Replacement orders are tagged `case-<id>` and looked up before creating, and again after an uncertain failure.
- **Actions**: each planned action has a stable key; done actions are skipped on retry; one failing action does not
  undo others; the case shows *action failed* with the error and a Retry button.
- **Webhooks**: HMAC-SHA256 of the raw body checked with a constant-time compare (bad signature → 401);
  duplicate `event_id`s are ignored; a 2xx is returned only after the event is fully processed, so the courier's
  retries cover our failures. A periodic sync re-checks waiting cases in case a webhook is lost.
- **Bad input**: order refs and case ids are validated (no query injection into Shopify search), quantities must be
  1–100, unknown orders are rejected, malformed bank details/UTR are refused.

## Security

- Shopify credentials (Client ID/Secret and the short-lived token made from them, kept only in server memory) and the courier key are read only in server code (`src/lib`, API routes). No `NEXT_PUBLIC_` variables are
  used, and a check of the built client bundle finds no keys.
- Bank account numbers are stored server-side and only ever sent to the browser masked (`XXXX1234`).
- `.env` and `var/` are git-ignored. Supabase tables have row-level security on, so the public API keys can't read them.
- Each order is locked with a Postgres advisory lock while it's being worked on, across all app instances; webhook events
  are claimed atomically, so concurrent or repeated deliveries are processed once.

## Limitations

- The mock courier keeps its state in memory. On free hosting it sleeps and forgets everything (pickups, re-delivery
  requests, the webhook address) when it restarts. The courier must reach the app's webhook URL (`APP_BASE_URL`).
- On Vercel's free plan the automatic courier re-check runs once a day; use **Re-check waiting cases** for anything sooner.
- `POLICY_TODAY=2026-12-20` pins "today" as the brief requires; clear it to use the real date.
