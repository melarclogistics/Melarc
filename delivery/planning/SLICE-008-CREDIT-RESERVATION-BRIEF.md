# SLICE-008: building the credit reservation (D-08-10, option c): the brief for the Product Owner's approval

**DEFERRED (30 November 2026, the Product Owner's second answer): option (b) is chosen and D-12 is retained. Nothing here is to be built in `SLICE-008`; the reservation, the exposure, the release and the statements are the ledger work's (`SLICE-007`), where this brief is its starting point.** *The brief as written the same day:* *30 November 2026. Written for the Product Owner. Nothing in this brief is built. Milestones A and B and S8.17 (the eligibility) are built and uncommitted; S8.18 and S8.19 (the allowance acts and their screen) wait for this.*

On 30 November you answered D-08-10 with **(c): build the credit reservation here**, so that an enabled allowance really lets an order reserve credit. That changes the commercial machine of `SLICE-001`, and an earlier decision says the opposite, so it is a business-rule change that [the project rules](../../CLAUDE.md) ask to be surfaced before it is built.

## 1. What the sources say today

- **D-12 (29 October 2026, [the readiness check](SLICE-001-READINESS-CHECK.md#d-12-credit-reservation)):** *no credit reservation; the commercial gate is bounded to `NO_VENDOR_CHARGE` and `PAYMENT_REQUIRED`; the ledger is SLICE-007's*. The alternative it names is to *supply the `OQ-005` artifact* (the credit ledger and the statement design). It has not been supplied. (c) reverses D-12 and needs that artifact, or your decisions below in its place.
- **The machine** ([state-machines §8](../../contracts/state-machines.md#8-order--commercial-machine)): `PRICED → CREDIT_RESERVED` when *allowance enabled, account not `OVERDUE`, sufficient global exposure*, **exposure reserved exactly once, keyed by order**; failure codes `ALLOWANCE_DISABLED`, `ACCOUNT_OVERDUE`, `CREDIT_LIMIT_EXCEEDED`. The master specification (section on credit, line 250) adds that **earned unpaid charges keep consuming the same exposure without double counting**, and that **the limit amount and the detailed release mechanics remain open**.
- **The limit:** `global_vendor_account_limit_amount` is `CONFIRMED` at **GH₵200** ([settings](../../contracts/settings.md)). The specification calls it one company-wide limit *for every approved registered vendor*; the machine says *sufficient global exposure*. **I read it as a limit for each vendor** (so each vendor may owe up to GH₵200 on the account at one time); say if it is one ceiling for all vendors together.
- **What the code does:** the gate (migration `0111`, held by the database for every writer; `itemization.service.ts`, `order-confirmation.ts`) reads the vendor's portion alone: zero is `NO_VENDOR_CHARGE`, above zero is `PAYMENT_REQUIRED`, for every vendor. Nothing reads the allowance, the standing or an exposure. `vendor_financial_standing` has no production writer (the statement that makes a vendor `OVERDUE` is `SLICE-011`'s).

## 2. The business risk to decide on first

A reservation without a ledger and statements **extends credit that nothing bills**: there is no statement slice to turn a reserved order into an invoice, to mark a vendor `OVERDUE`, or to release the exposure when it is paid. Within this slice the exposure can only fall when an order is reversed. So each vendor with an enabled allowance would reserve up to GH₵200, and after that every new order of its would be `PAYMENT_REQUIRED` until a later slice releases the exposure. That is **safe** (it never extends more than the limit) and **honest** (the screen says so), but it is a smaller promise than the specification makes. If you want the release and the standing to work, `OQ-005` and the statement slice come first.

## 3. What (c) changes if you approve it

| Where | Change |
|---|---|
| The order guard and gate (a new migration restating `0111`, `0113`, `0115`) | The gate reads, for a vendor portion above zero: the allowance, the organisation's standing and the vendor's exposure, in that order, and takes the order to `CREDIT_RESERVED` or `PAYMENT_REQUIRED`; a reservation table with **one row per order** (unique on the order), the exposure computed from it under a lock of the vendor's allowance row so two orders cannot both fit |
| `itemization.service.ts`, `order-confirmation.ts` | The orders that wait for their parcel are gated at confirmation with the same rule |
| Payer correction (`0113`), change of terms (`0129`, S1.39g), arrival reversal (`0115`) | Each re-runs the gate for an order that can now be `CREDIT_RESERVED`, adjusting or releasing the one reservation; today each refuses or ignores a reserved order |
| Audit | `order.credit.reserved` (already in the vocabulary); a release and an adjustment each need an event |
| `SLICE-001` tests | The criteria `AC-SLICE-001-51`, `-65`, `-66` keep their meaning (a disabled allowance and a zero portion); the tests that say *no allowance exists* are restated |
| S8.18, S8.19 | As planned, plus the words of the screen |

**Size:** one design pass with you, then about three runs (the gate and its migration with the database tests; the three re-run paths; the allowance acts, the screen, the journey), with the targeted tests of each.

## 4. What I need you to decide (my proposal in each row; one reply of *approved as proposed*, or the changes, is enough)

| # | Decision | Proposal |
|---|---|---|
| 1 | Reverse D-12 for this slice | **Yes**, recorded as D-08-10 (c), with D-12 marked superseded in its section |
| 2 | The limit | **Per vendor**, GH₵200 from the setting, read at the moment of the gate |
| 3 | What counts as exposure | The vendor portions (`sender_minor`) of the vendor's orders that are `CREDIT_RESERVED` and not yet released. **Earned unpaid charges are added by the statement slice** (a statement line replaces the reservation line by line, so nothing is counted twice) |
| 4 | When a reservation is released | **Only when the order is reversed before dispatch** (arrival reversed). A delivered order's exposure stays until the statement slice exists, so this slice never extends more than the limit. A return after dispatch (a `ReturnRecord`) is a later slice's |
| 5 | The order of the checks | Zero portion first (`NO_VENDOR_CHARGE`, the account never read); then allowance enabled, organisation `ACTIVE`, standing `GOOD`, exposure plus this portion within the limit; the first one unmet is recorded as the reason on the event (`ALLOWANCE_DISABLED`, `ACCOUNT_OVERDUE`, `CREDIT_LIMIT_EXCEEDED`) and the order is `PAYMENT_REQUIRED` for its whole vendor portion (**no part is put on credit**, as there is no part payment) |
| 6 | The three codes | **Reasons recorded, not refusals**: the order is still saved and `PAYMENT_REQUIRED`. (The machine lists them as failure codes of the transition; read as errors they would refuse an order the vendor can pay for.) Say if the payer correction should instead be refused with `CREDIT_LIMIT_EXCEEDED` |
| 7 | A change of terms or a payer correction on a reserved order | The gate is re-run from the new portion: the one reservation is adjusted if it still fits; if it no longer fits the order becomes `PAYMENT_REQUIRED` for the whole portion **and the checker is told before approving** (the screen shows the order's new state, as it shows the new price today) |
| 8 | Enabling the allowance | Changes **no existing order**: orders already `PAYMENT_REQUIRED` stay so (they may be paid). Disabling reprices and reverses nothing and **keeps every reservation** |
| 9 | `OVERDUE` | The gate reads the standing row, but **nothing in this slice can make a vendor overdue** (the statement slice does); the test arranges it. The screen does not say credit is being watched |
| 10 | The words | Drafts, for you to approve, in the screens and in the answer of the eligibility: enabling says what it does and what it does not (*new orders may be put on the vendor's account up to GH₵200 while it is in good standing; nothing is billed until statements exist*); no message to a vendor says credit can be used |
| 11 | `requiresPrepayment` of the eligibility (built, S8.17) | Becomes *not enabled, or overdue, or the limit would be passed*: the single place `CREDIT_RESERVATION_BUILT` changes, and the eligibility then asks the same function as the gate, so the two cannot disagree |

## 5. If you would rather not approve it now

(b) of D-08-10 stays available at no extra cost: the allowance acts are built as a recorded decision that changes no order, with a screen that says so, and the reservation is built by the slice that owns the ledger. The eligibility already reports prepayment for every vendor, so no screen promises credit.
