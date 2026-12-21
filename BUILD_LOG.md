# BUILD_LOG: Casework, a support case console (Project 04)

## The problem, in my words

When an order goes wrong, a support agent today fills one of six Google Forms. A team lead then checks each submission by
hand against three places (the store, the courier, a claims sheet) before anyone creates a replacement or a refund, also by
hand. The cost is slow resolutions, details typed again and again, wrong refund amounts when discounts are involved, and
repeat claimers slipping through.

**Who I designed for**
- **The support agent**, who works cases all day. They need one screen: type the order number, see everything about the
  order and the parcel, say what the customer wants, and get a decision the system has already acted on.
- **The team lead**, who should only see real exceptions (refunds over ₹2,000, repeat missing-item claimers, anything the
  policy doesn't cover), with the reason, so they can approve or reject in one click.
- **Finance**, for the one manual step that has to stay manual: paying COD refunds by bank transfer and entering the UTR.

The outcome I aimed for: an agent enters the request once, and the console applies the policy to live data, gets the money
right to the paisa, does the work in Shopify and with the courier, and keeps itself in sync when the courier's status changes.

## How it works

```
                       ┌──────────────────────── Next.js app (Vercel) ────────────────────────┐
 agent / team lead ──► │ UI (React)  ──►  API routes (/api/cases, /orders, /overview, ...)     │
                       │                         │                                             │
                       │                         ▼                                             │
                       │   cases.ts  orchestration: lock order → read live data → policy →     │
                       │             save decision → run actions idempotently → record         │
                       │      │            │                  │                 │              │
                       │      ▼            ▼                  ▼                 ▼              │
                       │  policy.ts    store.ts           courier.ts         db.ts            │
                       │  (pure rules,  Shopify Admin      retries, backoff,  repository       │
                       │   paisa maths) GraphQL            rate limit         (SQL)            │
                       └──────│────────────│──────────────────│─────────────────│─────────────┘
                              │            ▼                  ▼                 ▼
                              │     Shopify dev store    Mock courier API   Supabase Postgres
                              │     (orders, refunds,    (tracking, pickups, (cases, claims,
                              │      replacements,        re-delivery)        webhook events,
                              │      cancellations)           │               Shopify ids)
                              │                               │ signed webhooks
                              └── unit tests                  └──────► /api/webhooks/courier
```

**A request, end to end**
1. The agent finds the order (`GET /api/orders/:ref`): Shopify gives the order, the courier gives live tracking, and the
   database gives the customer's earlier claims (matched by phone or email).
2. The agent submits the request (`POST /api/cases`). The console takes a Postgres advisory lock on the order, so two agents,
   two app instances, or a webhook can't act on the same order at once.
3. It reads the order and tracking again, live, and runs `evaluate()` in `policy.ts`: a pure function with no I/O, so every
   rule is unit tested. It returns a decision, the planned actions, the amount in paise, a one-line reason, and every policy
   clause it checked.
4. The decision is saved, and approved or escalated claims go into the claims ledger straight away, so a duplicate request
   is caught even before the actions finish.
5. If approved, each planned action runs with a stable key (`caseId:index:type`), and finished actions are never repeated:
   - **Refunds:** Shopify `refundCreate` with `@idempotent(key)`, preceded by a re-check of the refund cap against the live order.
   - **Replacement orders:** `orderCreate`, tagged `case-<id>` and looked up before creating, and again after an uncertain failure.
   - **Cancellations:** `orderCancel`.
   - **Reverse pickups and re-delivery requests:** sent to the courier.
6. Courier webhooks arrive at `/api/webhooks/courier`. The HMAC signature is checked, the event ID is claimed atomically (so
   duplicates are ignored), and every case on that order is updated. For example, `rto_delivered` releases a held prepaid
   refund. A scheduled re-check, and a button, catch any missed webhook.

**Data model** (`db/schema.sql`):
- `cases`: one row per request. Key columns, plus JSON columns for the policy checks, planned and executed actions, and the timeline.
- `claims`: the ledger. Claims history (`source = 'history'`) plus claims approved in the console. Every duplicate,
  repeat-claimer and refund-cap check reads it.
- `webhook_events`: de-duplication of courier deliveries.
- `shipments`, `pickups`: last known courier status.
- `shopify_refs`: order ref, SKU and location mapped to their Shopify IDs.

Money is integer paise everywhere (`bigint` in the database).

## Key decisions

| Decision | Options considered | Why I chose this |
|---|---|---|
| Policy as a pure function | Rules spread through API handlers; a rules engine | Pure TypeScript is easy to read in an interview, and every clause of policy.md maps to a few lines that I test with all 28 cases plus edge cases. |
| Integer paise and largest-remainder allocation | Floats with rounding at the end | Floats drift (`1237.6 * 100 = 123759.99…`). Largest remainder guarantees the discount shares add up exactly to the discount, and cumulative unit pricing means refunding units one at a time never exceeds the line. |
| Import discounts as a fixed amount | Percentage codes in Shopify | `orderCreate` has no order-level fixed discount, and a percentage could round differently from `orders.json`. A fixed `itemFixedDiscountCode` equal to `discount_amount` makes every Shopify total match the data exactly (101/101 verified). |
| Next.js API routes + Supabase Postgres on Vercel | Express on Render; SQLite on a volume | One codebase for UI and API, quick live link, free tiers. Serverless means many instances, so locks and de-duplication had to live in Postgres, not in memory. |
| Postgres advisory locks per order | Row locks; a queue | Serializes all work on one order across instances without a job system. Queries inside a lock reuse the locked connection, so a request never needs two pooled connections. |
| Idempotency at every layer | Trust a single "did we do it" flag | Network failures happen mid-call. Action keys in our DB, Shopify's `@idempotent` key on refunds, a tag lookup for replacement orders, the courier's own de-duplication of pickups, and webhook event IDs together make every retry safe. |
| Hold when the courier is down | Use the last cached status | A cancel or refund decided on stale tracking could be wrong and irreversible. Holding with "courier unreachable" is safe, and the case is re-checked automatically. |
| Client-credentials login for Shopify | Static `shpat_` token | Since 2026, Dev Dashboard apps get a Client ID/Secret and 24-hour tokens. The console exchanges and renews tokens itself, and refreshes once on a 401 or access-denied. |
| Embedded Postgres (PGlite) for local dev | Require a local Postgres; keep a JSON file | The same SQL runs locally with no setup, and production code was also verified against a real Postgres 18 cluster. |

## Cases handled

**All 28 test cases:** results are in `output/case_results.csv`. They were run against the real Shopify dev store, and the
refunds, replacements and cancellations were checked by reading them back from Shopify. Summary:

| Decision | Cases |
|---|---|
| Approve | TC01, 04, 05, 06, 07, 11, 15, 17, 18, 22, 24, 27, 28 |
| Reject | TC03, 09, 10, 14, 16, 19, 21, 23, 25 |
| Hold | TC02 (photo), TC20 (parcel returning), TC26 (identity) |
| Escalate | TC08 (₹2,598 > ₹2,000), TC12, TC13 (repeat claimers) |

Refunds:
- TC04 ₹479.20, TC05 ₹317.21 and TC06 ₹359.10, each after its discount share.
- TC07 ₹299.00 as a COD refund by bank transfer.
- TC15 ₹549.00 (cancellation) and TC18 ₹898.20 (lost parcel, including shipping).
- TC24 ₹878.40.
- TC28 ₹499.00: one unit was already refunded, so only the remaining unit is refunded.

**Cases I handled that the brief didn't spell out:**
- **Repeat claimers using different contact details:** a customer who uses a different email but the same phone, or vice
  versa (TC12, TC13), matched on the requester's and the order's details.
- **Partial duplicates:** a request covering more units than remain unrefunded (TC28) refunds only the remaining units.
  Asking for more units than were ordered is rejected (TC10).
- **"Not received" while the courier says delivered:** escalated as a possible courier or fraud issue.
- **Reasons the policy doesn't cover:** escalated rather than guessed.
- **Courier unreachable or rate-limited:** a client-side limiter (55/min), `Retry-After` on 429, backoff on 503 and timeouts.
  If it stays down, the case is held and re-checked later.
- **Unknown AWB:** escalated.
- **Duplicate reverse pickup:** treated as already booked, using the courier's 409 response with its `pickup_id`.
- **Duplicate or concurrent webhooks:** processed exactly once (tested with a burst of 24 deliveries through a pool of 3
  connections). A forged signature is rejected with 401. If processing fails, the event is released so the courier's
  retry goes through.
- **Re-delivery that fails again** (`ndr` or `rto_initiated` after a reattempt): sent to a team lead.
- **Team lead approval:** re-checks the policy against fresh data before acting, in case the order changed while it waited.
- **Refunds made outside the console** (e.g. in the Shopify admin, or with a fresh database): the refund cap uses the larger
  of the store's refunded total and our ledger, and units Shopify shows as refunded can't be refunded again.
- **COD lifecycle:** bank details (IFSC and account number validated, stored server-side, only ever shown masked), then
  awaiting transfer, then the UTR is entered and the refund is mirrored in Shopify.
- **Bad input:** malformed order refs (no injection into Shopify search), quantities outside 1–100, bad dates, unknown orders.

## What didn't work, and where I had to correct the AI

I built this with an AI coding assistant. These are the places where its first attempt was wrong or incomplete, and what
I changed:

- **Wrong Shopify store.** The Shopify connector in my environment was signed in to a live production store, not a dev
  store. We used it only to look up API field names and never wrote to it, then created a separate Dev Dashboard store.
- **Outdated auth assumption.** The first setup assumed a copyable `shpat_` token. Shopify's 2026 Dev Dashboard flow uses
  a Client ID/Secret with 24-hour tokens, so the client was rewritten to exchange and auto-renew them.
- **Store setup surprises, each fixed in code or the README:**
  - Missing scopes.
  - Protected customer data access, required for custom apps since 10 Dec 2026.
  - `orderCreate` refusing to fulfil from a location where the products weren't stocked.
  - The 5-orders-per-minute limit on dev stores.
- **A refund could have gone out twice.** The duplicate check first relied only on our own ledger, so with a fresh database
  TC05 would have been refunded again. The fix also counts the units Shopify reports as refunded, and there's a test for it.
- **A deadlock waiting to happen.** The first Postgres version took two locks per webhook, each on its own pooled
  connection. With a burst of webhooks and a small pool, that deadlocks. Changed to one connection per request and an
  atomic event claim, then proved with a burst test.
- **Smaller issues:**
  - The automatic courier sync wrote "re-checked: hold" to the timeline every 2 minutes.
  - Scripts didn't exit because the database pool kept Node alive.
  - The history seed ran before the schema existed on a fresh database.
  - Mobile layouts overflowed because a grid column grew to fit its widest content.
- **First storage was a JSON file.** That doesn't meet the "real database" bar and can't work on serverless, so it was
  replaced with Postgres.

*(Add your own notes here on decisions you pushed back on or changed.)*

## What's missing or fragile, and what I'd do next

- **Webhook reachability:** the mock courier keeps state in memory and has to reach the console's public webhook URL.
  On free hosting it sleeps and forgets its state on restart (reverse pickups and re-delivery requests are lost).
- **Background sync on Vercel:** background timers don't run on Vercel, so the safety-net re-check is a daily Vercel cron
  (the Hobby plan limit) plus a button. Next I'd use a queue (e.g. Supabase cron or QStash) for retries and re-checks
  every few minutes.
- **Auth is basic:** HTTP Basic with two shared passwords (agent and lead). Next: real per-user accounts (Supabase Auth)
  and an audit of who did what.
- **COD bank details** are stored in plain columns, readable only server-side. Next: encrypt the account number at rest,
  or hand it straight to a payouts provider.
- **No customer messaging yet:** next, send the reason sentence to the customer by email or WhatsApp, and collect photos
  in the console instead of a checkbox.
- **Dev store quirks:** orders older than 60 days may be unreadable without `read_all_orders`, which the Dev Dashboard
  doesn't offer. This only affects CX-1085 (claims history only).

## Running cost

| Item | Cost |
|---|---|
| Vercel Hobby (app and cron) | ₹0 |
| Supabase free tier (Postgres) | ₹0 |
| Shopify dev store and Dev Dashboard app | ₹0 |
| Mock courier on Render free tier | ₹0 |
| AI or LLM APIs at runtime | none: decisions are deterministic code, no per-request AI spend |

**Per case:** about 3–6 Shopify GraphQL calls and 1–2 courier calls, all within free rate limits. Running the 28 test cases
costs nothing.

## Required output

- `output/case_results.csv`: `case_id,decision,action,amount,reason` for all 28 test cases.
