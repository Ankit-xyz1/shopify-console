# Project 04: Support case console

## The situation

When a customer has a problem with an order (damaged, missing item, wrong item, wants to cancel, never arrived), a support agent today fills one of **six different Google Forms**. A team lead then checks each submission by hand against three systems before anything happens:

- the **online store** (Shopify): what was ordered, what was paid, what discount was used,
- the **courier**: where the parcel is and whether it was delivered,
- the **claims sheet**: has this customer complained before?

Then someone creates the replacement order or issues the refund by hand. Details get typed again and again, wrong refunds go out, repeat claimers slip through, and customers wait days for something that should take minutes.

## The outcome we want

An agent resolves any order problem from **one place**, entering information once. The system:

- pulls the order and the live delivery status automatically,
- applies the company's policy correctly, including the money (refund amounts must be right to the paisa when discounts are involved),
- **does the action in the real systems**: creates the free replacement order in the store, issues or records the refund, books a reverse pickup with the courier,
- stops wrong or risky requests before they go through, and sends only the real exceptions to a team lead,
- stays in sync when the courier's status changes later.

## What we give you

In the `data/` folder (see `data/README.md`):

- `policy.md`: the refund, replacement and cancellation policy.
- `products.csv` and `orders.json`: 20 products and 101 orders to load into **your own store**.
- `mock_courier.js`: a mock courier API you run yourself (Node 18+, no dependencies). It has shipment tracking, reverse pickups, re-delivery requests and status webhooks.
- `claims_history.csv`: past claims from the last 90 days.
- `test_cases.csv`: 28 customer requests to run through your console.

## You need a real store

Create a free **Shopify development store** through a free Shopify Partner account, and load our products and orders into it using the Shopify API. Writing that import is part of the task. Your console must read orders from, and create replacement orders or refunds in, that store through its API. Use test data only.

## Required output

Run all 28 test cases through your system and put the results in your repo as **`output/case_results.csv`**:

```
case_id,decision,action,amount,reason
```

- `decision`: `approve`, `reject`, `hold` (waiting on something, such as a photo or the parcel returning) or `escalate` (needs a team lead).
- `action`: what your system did or would do, in a few words.
- `amount`: refund amount in rupees, or 0.
- `reason`: one sentence.

## How we'll test it

- We'll compare your `case_results.csv` with our expected outcomes, including refund amounts.
- We'll look in your Shopify store for the replacement orders and refunds your console created.
- We'll trigger courier status changes and check your system reacts correctly.
- We'll try to break it: unknown orders, requests that should be blocked, the courier API failing or rate-limiting you.

## Limits

- Never refund more than the customer paid, in total, across all refunds on an order.
- Courier and store API keys stay on your server, never in the browser.
