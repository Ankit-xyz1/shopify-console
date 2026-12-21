# Customer support policy (fictional company, for this exercise)

"Today" for every test case is **20 December 2026**. A claim's age is counted from the delivery date in the courier's scan history.

## 1. Who can raise a request
1.1 The requester's phone **or** email must match the customer on the order. If neither matches, hold the request until identity is verified.

## 2. Damaged, leaked or wrong item
2.1 Must be raised within **7 days** of delivery.
2.2 A photo is required for damaged or leaked items. Without one, hold the request and ask for a photo.
2.3 The customer can choose a **free replacement** of the affected item, or a **refund** of that item.
2.4 For a wrong item, also book a **reverse pickup** of the wrong product with the courier.
2.5 The item and quantity must be part of the order.

## 3. Missing item
3.1 Must be raised within **3 days** of delivery.
3.2 First and second missing-item claims in 90 days: approve a free replacement.
3.3 A customer with **2 or more previous missing-item claims in the last 90 days** must be escalated to a team lead. The same customer may use a different phone number or email: treat claims as the same customer if **either** the phone or the email matches.

## 4. Refund amounts
4.1 An item's refund is what the customer actually paid for it: the item price minus its share of any order-level discount.
4.2 An order-level discount (fixed or percentage) is shared across items **in proportion to each line's value** (unit price × quantity).
4.3 Shipping is refunded only when **every item** in the order is refunded, or the order never reached the customer.
4.4 Total refunds on an order can never exceed what was paid. Check previous refunds in the claims history.
4.5 The same item and quantity can't be refunded or replaced twice.
4.6 Any single refund above **Rs 2,000** needs team lead approval before it is issued.

## 5. How refunds are paid
5.1 Prepaid orders: refund to the original payment method through the store.
5.2 Cash on delivery (COD) orders: there is no card or UPI to refund to. Collect the customer's bank details, record the refund as "awaiting transfer", and mark it complete when finance enters the bank transfer reference (UTR).

## 6. Cancellations
6.1 An order can be cancelled only before the courier picks it up (status `manifested`).
6.2 Prepaid: cancel and refund in full, including shipping. COD: cancel; nothing to refund.
6.3 After pickup, cancellation is not possible. Tell the customer they can refuse the delivery.

## 7. Delivery problems
7.1 Still in transit: no refund or replacement. Share the tracking status.
7.2 Courier marks the shipment `lost`: full refund including shipping (or a replacement if the customer prefers).
7.3 Failed delivery attempt (`ndr`): ask the courier for a re-delivery attempt if the customer is available.
7.4 Returning to origin (`rto_initiated`): no replacement. For prepaid orders, the full refund is issued once the parcel is back at the warehouse (`rto_delivered`). Until then, hold.
