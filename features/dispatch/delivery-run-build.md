# Delivery-run build

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.7 (14 December 2026, C0: the owner's Rounds 1 to 6 — release for calls, the rider's planning read, readiness, edits, the day's end and reopening; criteria `-49` to `-58`; 0.6, SLICE-002 Stage A: the pool no longer waits for the call; a draft gains and loses stops and can be cancelled; a `NO_ANSWER` may stay on the run)
> **Date:** 4 October 2026; revised 6 December 2026 and 14 December 2026
> **Owns:** assembling a draft delivery run — the ready pool, stop selection, sequencing, rider assignment, release for calls and readiness, and the changes a draft takes before dispatch
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §24.3, §24.4, §24.7, and cross-cutting §35.7, §16, §40
> **Slice:** `SLICE-002`

## 1. What this is, and why

Ops opens a draft run, adds eligible stops from the ready pool, orders them by hand, assigns a rider and **releases the run for calls**. **While the run is a draft, Ops may add stops, take one off, transfer, cancel or reopen** — day-to-day work, not an exception. The assigned rider reads the draft as planning work and, once it is released, makes the delivery-day call to each recipient ([recipient-confirmation](recipient-confirmation.md)). An order held by its call is resolved or taken off before the load is approved; **a parcel not reached may travel only on a carrying path Ops chooses** (recipient-confirmation §5.1). **Nothing here dispatches** — that is [atomic-dispatch](atomic-dispatch.md), and the separation is the point.

**Version 1 boundary.** Manual ordering; **an optimisation suggestion is a later task before launch**, and manual planning always stays available (Round 3 §3.3; §330: *"manual stop ordering… accepted launch simplification"*). Building a run is reversible; once the rider receives the approved load the run is dispatched, and only a recall before the start reverses that ([atomic-dispatch](atomic-dispatch.md)).

## 2. Governing sections

| Section| What it governs here|
|---|---|
| §24.3| The ready pool, lane guards, and what re-checks on adding a stop|
| §24.4| Draft run, rider selection, courier selection, stop ordering, note copying, rider swap|
| §24.7| Outbound third-party service modes and carrier identity|
| §35.7| **Cross-cutting.** Rules 3 and 4: grouping into the right flow; controlled assignment and stop order|
| §16| **Cross-cutting.** Lifecycle placement|
| §40| **Cross-cutting.** Non-functional targets|

The owner's rounds of 13 and 14 December 2026 (cited *R1* to *R6*) govern the behaviour below; [the `SLICE-002` plan's Appendix D](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-d--the-owners-rounds-of-13-december-2026-and-where-each-decision-lands) maps each of their decisions.


## 3. Surfaces and actors

| Surface| Actor| Can do| Gated by|
|---|---|---|---|
| Melarc Ops| Ops Staff| Create a draft run, with or without a rider, for today or a later operating day; add stops; take a stop off; transfer between drafts; cancel and reopen a draft; order the stops; assign a rider; record readiness; release for calls| `dispatch.run.create` (create, add, take off, cancel), `dispatch.run.sequence`, `dispatch.run.assign`; the keys of release, transfer, reopening and readiness are set with tasks C2 and C4|
| Melarc Ops| Senior Ops| The same; clears a reported motorcycle and approves a substitute| Same keys|
| Melarc Rider| Rider| **Reads its assigned draft as planning work** (R3 §3.1) — never the fee or another rider's work; checks in; reports a motorcycle; makes the delivery-day calls after release and reorders its pending stops| `dispatch.read`, `dispatch.recipient_confirmation.work` (the calls); the reorder's key is set with task C4|
| Melarc Vendor| Vendor account| **N/A.** A run spans vendors and is never vendor-visible| —|

## 4. Preconditions

- **A doorstep order need not be confirmed to be planned**: contact gates the load's approval ([atomic-dispatch](atomic-dispatch.md)), and the rider makes the delivery-day call after release. Outbound orders are lane-classified (§24.3).
- **The order's committed date equals the run's date** (R2 §2.1); a draft may be made for any operating day that is not past.
- Each order is **payment-cleared or credit-approved** (§24.3, `MSC-DEC-176`).
- The rider is **active** and, for release and everything after it, **ready**: checked in that day, with a functional registered device and a Melarc motorcycle confirmed serviceable for the day from the shared pool (R3 §3.2, R4 §4.4.1; manual until fleet integration).
- A registered courier exists where the outbound mode requires one (§24.4).

## 5. Behaviour

### 5.1 Normal path

1. **Ops opens a draft run** for a service date with its first orders (`createDeliveryRun`). No rider, no sequence yet.
2. **Ops adds eligible stops** from the ready pool (`listReadyPool`, `addDeliveryStops`), grouped by zone and showing each visit and its priority (R3 §3.1, R2 §2.6). **Adding re-checks the commercial gate, availability, the date, holds, the claim of another run and lane compatibility** (§24.3) — eligibility at draft time is not eligibility now. **The first saved assignment reserves the parcel.** Confirmation is not checked here; the approval checks contact. Adding changes no order's state.
3. **Ops orders the stops manually**, or places new ones by hand among them.
4. **Refined-location notes are copied** from the confirmation call onto each stop (§24.4) — when the stop is made, or when a call made after planning captures one.
5. **Ops assigns an active rider** — a separate, separately permissioned act. The rider reads the draft as planning work.
6. **Ops releases the saved, assigned run for calls**, after the readiness check: **one notification in the app and no message to a customer**; the rider's calls begin, and later additions and outstanding calls are highlighted (R3 §3.1, R6 §6.1). **A run is released on its day and before the hub has ended it** (`not_service_day`, judged after the run is locked, at that instant): the rider's calls on a draft end with the day, so a release after it would begin calls nobody can make, and a day to come is planned as before (the close-out of 15 December 2026, migration `0212`).
7. **Edits continue while calls continue** (R3 §3.4): adding keeps unaffected confirmations; a stop is taken off with a predefined reason (a note for *Other* or an exceptional case), the whole visit by default, several at once with each parcel judged alone; parcels move between drafts in one act; the rider reorders its pending stops. **An approved load is reopened before anything is added**, which withdraws the approval.
8. **An order held by its call is resolved or taken off**; a parcel not reached travels only on a path Ops chooses at approval (recipient-confirmation §5.1). Nothing is deleted: a taken-off stop is `SKIPPED` with the system's reason `STOP_REMOVED`, the order's claim is released, and the order is on no run, in the state it had — in the pool again whenever it is eligible, and **an order held by the outcome of its call only once whatever holds it is resolved**.
9. **An undispatched draft is cancelled by the system at the end of its operating day** (R3 §3.7): its parcels return to the next eligible service day, holds respected; future drafts and dispatched runs are untouched. The instant of that day's end is not set (D-02-38).
10. **A draft no longer wanted is cancelled** (`cancelDeliveryRun`, a predefined reason): its pending stops are `SKIPPED` with `RUN_CANCELLED` and their orders released the same way. **The same run can be reopened** with its identity and history, never an expired date. Delivery and pickup assignments cancel independently.

*Built (task C1, 14 December 2026; contract 5.166.0; migrations `0203` and `0204`): steps 1, 3 (the whole sequence), 4 (when the stop is made) and 5, the ready pool with its visits and priority, and the two reads; no rider's read of a draft. Built (task C4; contract 5.167.0; migrations `0205`, `0206`): step 6 (the release after the readiness verdict), the rider's planning read and reorder (step 5 and step 7's reorder), and the check-in, the shared motorcycle and its reports. Built (task C2; contract 5.168.0; migration `0207`): step 2 (adding), step 7's and 8's edits (taking off one, a visit or a selection; moving between drafts) and step 10 (cancel, and reopen the same run). The reasons of a removal and of a cancellation are catalogues with no word yet (D-02-42), so those two acts refuse every code. The withdrawal of an approval on an edit is task D1's; the day-end cancellation (step 9) task C5's.*

### 5.2 A run may mix carrier identities and commercial modes

§24.3 and §24.7, `MSC-DEC-154–155` are explicit, and the rule is **counter-intuitive enough to be built wrong by default**:

> A courier run may mix registered and informal handoff-mode stops, and may mix `STATION_DROP` and `MELARC_COVERED_THIRD_PARTY_DELIVERY` commercial-mode stops — **Ops is not required to build separate runs per mode.**

The instinct is to segregate: one run per courier, one per commercial mode. **The specification explicitly removes that constraint**, and an implementation that enforces separation invents work for Ops that Melarc decided not to impose — on every run, every day.

### 5.3 Distinct moments, distinct operations

Assignment, release, approval, receipt and start are **distinct**, and collapsing any two loses a rule:

| Moment| Actor| What it governs|
|---|---|---|
| **Assign rider**| Ops| The run has a named rider, who reads it as planning work|
| **Release for calls**| Ops| The rider's delivery-day calls begin; nothing goes to a customer and nothing leaves the hub|
| **Approve the load**| Ops| The travelling list, judged all or nothing ([atomic-dispatch](atomic-dispatch.md))|
| **Receive the load**| **Rider** (Ops may record it on the rider's direct confirmation)| **Custody moves and the run is dispatched**|
| **Start run**| **Rider**| Work begins. Only the rider does this (§24.6)|

`MSC-DEC-222` established assignment, dispatch and start on the pickup side; Rounds 3 and 4 split the delivery dispatch into Ops's approval and the rider's receipt. Holders of the run keys were confirmed on 21 August as A S P, each at the scope [permissions.md](../../contracts/permissions.md) gives it — restricting assignment to Senior Ops would have made the two halves of the product differ.

### 5.4 Exception paths

| Path| Behaviour| Error code|
|---|---|---|
| Stop added, order held — at the hub by an outcome of the call, or by a suspension hold| Refused on re-check (§24.3)| `VALIDATION_FAILED`|
| Stop added, order not yet confirmed| **Accepted.** Contact gates the approval, not planning| —|
| Stop added, payment gate no longer clear| Refused (§24.3, `MSC-DEC-176`)| `ORDER_NOT_COMMERCIALLY_CLEARED`|
| Stop added, committed date not the run's date| Refused (R2 §2.1)| set with task C1|
| Several orders added, one of them refused| **The list adds nothing.** Each refusal is reported at the place of its order| The codes above|
| Stop added to, taken off, or cancelled on a run that is not `DRAFT`| Refused. After the receipt only a recall before the start reverses; nothing is added to a departed run in this slice| `STATE_CONFLICT`|
| Stop taken off, or draft cancelled, with no predefined reason, or *Other* with a blank note| Refused| `REASON_REQUIRED`|
| Stop taken off that belongs to another run| Refused| `VALIDATION_FAILED`|
| Lane incompatible with the run| Refused (§24.3)| `VALIDATION_FAILED`|
| Rider inactive at assignment| Refused (§30.6)| `VALIDATION_FAILED`|
| Rider's motorcycle reported or unchecked| Refused at release, and again at approval, receipt and start (§34.10, R4 §4.4.1)| `NO_SERVICEABLE_MOTORCYCLE` (at assignment: `VALIDATION_FAILED`)|
| Release with no eligible rider| Refused; the draft stays saved (R6 §6.1)| set with task C4|
| Outbound mode requires a courier, none selected| Refused (§24.4)| `VALIDATION_FAILED`|
| Ops sequencing a dispatched run| Refused. The rider still reorders its pending stops (R2 §2.6)| `STATE_CONFLICT`|
| Two officers editing one run| One wins; the other sees the conflict (`If-Match`)| `STATE_CONFLICT`|
| Rider swapped before dispatch| Permitted: calls move to the new rider, valid arrangements and original callers kept, the former rider's access removed, a live approval withdrawn (R3 §3.2)| —|
| Same order added to two runs| Refused. §35.7.5 forbids one order reaching two mechanisms| `STATE_CONFLICT`|

### 5.5 What this feature must never do

- **Never enforce one run per courier or per commercial mode.** §24.3, `MSC-DEC-154–155` explicitly permit mixing. See §5.2.
- **Never trust eligibility recorded at draft time.** §24.3: adding a stop **re-checks**. A payment gate can close, a hold can be placed, a date can move, a rider can go inactive between drafting and adding — and a confirmation can reset, which the approval checks.
- **Never delete a stop.** A stop taken off a draft, or left pending when its draft is cancelled, is `SKIPPED` with the system's reason and stays in the run's history; only its order's claim is released.
- **Never treat the sequence as a constraint on the rider.** It is a plan. A rider working stops out of order is normal, and the system must record it rather than reject it.
- **Never make optimisation a condition.** A suggestion is a later task before launch (R3 §3.3); manual planning always works without it.
- **Never show the rider more of a draft than its own planning needs**: never the fee, another rider's work or an Ops-only field.
- **Never collapse assignment, release, approval, receipt and start** — §5.3.
- **Never cancel a dispatched run by expiry, and never revive an expired service date or a withdrawn approval** (R3 §3.7).

## 6. Entities — *pointer*

| Entity| Home|
|---|---|
| `DeliveryRun`, `DeliveryStop`| [domain-model.md](../../contracts/domain-model.md) §6.10|
| `RecipientConfirmation`| §6.10 — supplies the eligibility check and the note|
| `CourierProvider`| §6.9 — named, field detail deferred|

## 7. States — *pointer*

| Machine| Home| States this feature drives|
|---|---|---|
| `DeliveryRun.state`| [state-machines.md](../../contracts/state-machines.md) §12| Creates in `DRAFT`; assignment, release, adding and taking off stops do not change state; `DRAFT → CANCELLED`; the reopening (`CANCELLED → DRAFT`) and the system's expiry are proposed there|
| `DeliveryStop.state`| §12.1| Creates in `PENDING`; `PENDING → SKIPPED` with `STOP_REMOVED` or `RUN_CANCELLED`|

## 8. Permissions — *pointer*

| Key| Holders| Scope| Home|
|---|---|---|---|
| `dispatch.run.create`| A S P| own hub (Platform Admin: all hubs)| [permissions.md](../../contracts/permissions.md) §7|
| `dispatch.run.sequence`| A S P| own hub (Platform Admin: all hubs)| §7 — **confirmed `MSC-DEC-232`**|
| `dispatch.run.assign`| A S P| own hub (Platform Admin: all hubs)| §7 — **confirmed `MSC-DEC-232`**|

## 9. Settings — *pointer*

None read today: pool eligibility depends on the payment gate. The end of the operating day, which cancels an undispatched draft, has no setting and its instant is not set (D-02-38).

## 10. Errors — *pointer*

`VALIDATION_FAILED`, `STATE_CONFLICT`, `ORDER_NOT_COMMERCIALLY_CLEARED`, `REASON_REQUIRED`, `RECIPIENT_PAYMENT_OUTSTANDING` — [errors-and-enums.md](../../contracts/errors-and-enums.md).

## 11. Audit events — *pointer*

| Event| Enhanced?| Home|
|---|---|---|
| `dispatch.run.created`|| [audit.md](../../contracts/audit.md) §5.3|
| `dispatch.run.rider_assigned`|| §5.3|
| `dispatch.run.stops_added` / `dispatch.run.stop_removed` / `dispatch.run.cancelled`|| §5.3 — designed; each joins the table with its writer|

## 12. API operations — *pointer*

`listReadyPool`, `createDeliveryRun`, `addDeliveryStops`, `removeDeliveryStop`, `cancelDeliveryRun`, `listDeliveryRuns`, `getDeliveryRun`, `setDeliveryStopOrder`, `assignDeliveryRider` — [openapi.yaml](../../contracts/openapi.yaml). Release, readiness, transfer, reopening and the rider's reorder are proposals of [the plan's Appendix A](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-a--the-operations-of-the-slice); the contract changes with their tasks.

## 13. Acceptance criteria

### `AC-SLICE-002-07` — A run may mix carrier identities and commercial modes

```text
Given eligible outbound orders of both STATION_DROP and MELARC_COVERED_THIRD_PARTY_DELIVERY,
And stops using both a registered courier and an informal carrier,
When Ops adds all of them to one run,
Then every stop is accepted,
And no rule requires separate runs per mode or per carrier,
And the run dispatches as one.
```

**Governs:** §24.3, §24.7, `MSC-DEC-154–155` · **Surface:** Melarc Ops · **Test level:** integration

### `AC-SLICE-002-08` — Adding a stop re-checks eligibility, the date included

```text
Given an order that was payment-cleared and available when the run was drafted,
When its payment gate closes, a hold is placed on it or its committed date stops matching the run's date
  before the stop is added,
Then adding the stop is refused and the refusal names which check failed,
And eligibility recorded earlier does not carry,
And an order cleared and available but not yet confirmed is accepted, because the approval checks contact,
And adding to an approved load first reopens it, which withdraws the approval: a new approval and a new
  receipt are needed.
```

**Governs:** §24.3, R2 §2.1, R3 §3.4, the Product Owner's ruling of 6 December 2026 (confirmation gates dispatch, not planning) · **Surface:** Melarc Ops · **Test level:** API · **Code:** `ORDER_NOT_COMMERCIALLY_CLEARED`, `VALIDATION_FAILED`

*Amended 14 December 2026: the date and the withdrawal. Built with tasks C1 and C2 (the withdrawal of an approval is task D1's).*

### `AC-SLICE-002-09` — Assignment, release and approval are distinct

```text
Given a draft run with stops,
When a rider is assigned,
Then the run remains DRAFT and the rider reads it as planning work, never an Ops-only field or the fee,
And the rider receives no notification and holds no delivery-day call until Ops releases the run,
And releasing sends one notification in the app and none to a customer,
And only the rider's receipt of the approved load dispatches the run.
```

**Governs:** §24.4, §24.6, `MSC-DEC-222`, R3 §3.1, R6 §6.1 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration

*Amended 14 December 2026: the rider reads the draft, and the calls begin at release. As built (task B1) the calls appear at assignment and the draft is not readable; tasks C1 and C4 build the rest.*

### `AC-SLICE-002-10` — The sequence is a plan, not a constraint

```text
Given a dispatched run whose stops carry a manual sequence,
When the rider arrives at stop three before stop one, or reorders its pending stops,
Then the arrival or the new order is accepted and recorded,
And no error is raised for working out of order, and an arrival changes no recorded sequence,
And the approved load and its approval are unchanged,
And completed and skipped stops keep their history.
```

**Governs:** §24.4, R2 §2.6, R3 §3.4 · **Surface:** Melarc Rider · **Test level:** API

*Amended 14 December 2026: the rider's reorder. The sequence is task C1's and the reorder task C4's; the arrival is owed to `SLICE-003` (D-02-16). Not built.*

### `AC-SLICE-002-11` — One order cannot join two runs

```text
Given an order already added as a stop on one draft run,
When Ops attempts to add the same order to a second run,
Then it is refused,
And the refusal cites the existing stop,
And no order reaches two dispatch mechanisms.
```

**Governs:** §35.7.5 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `STATE_CONFLICT`

### `AC-SLICE-002-12` — A rider swap re-homes the calls and keeps valid arrangements

```text
Given a draft run assigned to one rider, with calls made,
When Ops swaps in a different active rider before dispatch,
Then the assignment changes and stop routing data follows the new rider,
And outstanding calls move to the new rider, valid arrangements and each call's original caller kept,
And the former rider reads none of it from that moment,
And an approval of the load is withdrawn,
And the run remains DRAFT.
```

**Governs:** §24.4, R3 §3.2 · **Surface:** Melarc Ops · **Test level:** integration

*Amended 14 December 2026. Built with task C1; not built.*

### `AC-SLICE-002-26` — A draft gains stops, each judged again

```text
Given a draft run, released or not,
When Ops adds orders to it,
Then each order is judged now as at creation: the commercial gate, availability, the committed date,
  the claim of another run, holds and the lane,
And a list with one refused order adds nothing and reports each refusal at the place of its order,
And the added orders follow the last stop in the order listed until someone places them,
And on a released run the new work is highlighted to the rider and unaffected confirmations are kept,
And no order's state changes,
And a run that is not DRAFT refuses the addition with STATE_CONFLICT.
```

**Governs:** §24.3, §35.7.5, the Product Owner's decision of 6 December 2026 (add and remove stops), R3 §3.4 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `ORDER_NOT_COMMERCIALLY_CLEARED`, `STATE_CONFLICT`, `VALIDATION_FAILED`

*Amended 14 December 2026: the date and the highlighting. Built with task C2.*

### `AC-SLICE-002-27` — A stop taken off a draft is skipped, never deleted

```text
Given a draft run with a stop whose parcel will not travel,
When Ops takes it off with a predefined reason, and a note where the reason is Other or the case is exceptional,
Then the stop is SKIPPED with the reason STOP_REMOVED and stays in the run's history,
And in the same transaction the order's claim is released and the order is on no run, in the state it had,
And a held order stays out of the ready pool until whatever holds it is resolved,
And its confirmation record is kept whole,
And the whole visit is offered by default, and several may be taken off in one act, each judged alone,
And a stop of a run that is not DRAFT is refused with STATE_CONFLICT, and a missing reason with REASON_REQUIRED,
And the act is audited as dispatch.run.stop_removed.
```

**Governs:** §35.7.5, the Product Owner's decision of 6 December 2026, R3 §3.4, state-machines.md §11.2, §12.1 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `REASON_REQUIRED`, `STATE_CONFLICT`

*Amended 14 December 2026: predefined reasons replace the mandatory note, the contract changing with task C2 (D-02-27). Built with task C2; the words of the removal reasons are not given (D-02-42), so no code is accepted yet.*

### `AC-SLICE-002-28` — A draft can be cancelled, and only a draft

```text
Given a draft run with pending stops,
When Ops cancels it with a predefined reason, and a note where the reason is Other,
Then the run is CANCELLED,
And every pending stop is SKIPPED with the reason RUN_CANCELLED and its order's claim is released,
  each order on no run, in the state it had,
And a parcel approved for conditional travel is held to its next eligible service day, with no same-day
  redistribution and no carried-over approval,
And other parcels may be redistributed that day with their valid confirmations, caller history and
  instructions, outstanding calls moved and the former rider's access removed,
And a dispatched, started, completed or cancelled run is refused with STATE_CONFLICT,
And a missing reason is refused with REASON_REQUIRED,
And the act is audited as dispatch.run.cancelled.
```

**Governs:** state-machines.md §12, R3 §3.7, the Product Owner's decision of 6 December 2026 (cancel a draft) · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `REASON_REQUIRED`, `STATE_CONFLICT`

*Amended 14 December 2026. Built with task C2; the words of the cancellation reasons are not given (D-02-42). **The conditional hold is built (the repair pass, 15 December 2026, migration `0211`):** the cancellation writes, for every parcel it releases that **an approval of the run carried** (the latest that did, whether or not it was still standing and **whatever a later approval of the run said of the parcel**: the rider's callback and a normal approval do not lift the hold; the close-out of 15 December 2026, migration `0212`, named it as the source), a restriction through the run's day. The parcel takes no run of that day or an earlier one however fresh its confirmation (the pool, a creation, an addition, a transfer, a reopening, a callback and an approval all refuse it: `held_to_next_day`), every other parcel stays available, a parcel the run no longer held keeps its holder's say, and **no promise is rewritten**: the parcel is plannable again for any later day its commitment names, which is the work of the tasks that re-promise it (B5, B9, C5). The system's day-end cancellation (C5) writes the same restriction, because it is the cancellation that does.*

### `AC-SLICE-002-49` — A run's date is its orders' committed date

```text
Given orders with committed delivery dates,
When Ops places them on a run,
Then the run's date equals each order's committed date,
And a draft may be made for any operating day that is not past,
And after an edit and before approval the date is checked again.
```

**Governs:** R2 §2.1 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with tasks C1 and C2; the check before approval is task D1's.*

### `AC-SLICE-002-50` — The pool is grouped by zone, with visits and priority

```text
Given eligible parcels across zones,
When Ops opens the ready pool,
Then it is grouped by zone, zones can be combined and a locality filtered,
And parcels for one verified recipient and destination show as one visit, a shared number alone never,
And each shows its priority and the facts behind it, highest first: repeated Melarc failures; overdue Melarc
  recovery; a special commitment; premium due today; batch due today; postponed now due;
  ordinary due today; conditionally authorised,
And a departure from that order is recorded with its reason, never refused,
And the server supplies the counts of parcels and of distinct visits, with no capacity warning or quota.
```

**Governs:** R2 §2.6, R3 §3.1, R6 §6.1 · **Surface:** Melarc Ops · **Test level:** API

*Added 14 December 2026. Built with tasks C1 and B6, the screen with E3; not built. The first level stays empty until Melarc misses are recorded (D-02-39). **Superseded in part on 16 December 2026** (the owner: route-based delivery without time slots): no preferred or strict window exists, so the third level holds only a recorded special commitment.*

### `AC-SLICE-002-51` — An unassigned draft is allowed, and the first save reserves

```text
Given a draft with no rider,
When Ops saves parcels to it,
Then the draft is kept and each parcel is reserved by that first saved assignment,
And another officer who tries to take one is shown the conflicting run within their access scope,
And unassigned work stays visible until it is assigned, held or given a recovery plan.
```

**Governs:** R3 §3.1, §3.7 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task C1; not built.*

### `AC-SLICE-002-52` — Ops releases a run for calls

```text
Given a saved draft with an eligible assigned rider,
When Ops releases it for calls,
Then the rider gets one notification in the app and no customer gets a message,
And the rider's delivery-day calls begin,
And parcels added afterwards are highlighted without repeating completed calls,
And a draft with no eligible rider cannot be released.
```

**Governs:** R3 §3.1, R6 §6.1 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration

*Added 14 December 2026. Built with task C4; not built.*

### `AC-SLICE-002-53` — Readiness is checked at every step

```text
Given a rider and a motorcycle for the day,
When the run is released, or its load approved, received or started,
Then readiness is checked: the rider checked in, a functional registered device, a motorcycle confirmed serviceable,
And a motorcycle reported broken is blocked from new dispatches at once and cleared only on Senior Ops's assessment,
And one motorcycle serves one rider and one rider one motorcycle, across days,
And Senior Ops or an authorised officer may approve a substitute, which never clears the reported motorcycle.
```

**Governs:** R3 §3.2, R4 §4.4.1 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration · **Code:** `NO_SERVICEABLE_MOTORCYCLE`

*Added 14 December 2026. Built with task C4; not built: there is no motorcycle register, check-in or record of the motorcycle in use.*

### `AC-SLICE-002-54` — Parcels move between drafts in one act

```text
Given two eligible drafts,
When Ops transfers parcels from one to the other,
Then the transfer is one act that leaves both as they were if any part fails, showing which parcel needs attention,
And the whole visit is offered by default, with a reasoned choice of parcels,
And a bulk removal or rescheduling shares one reason and judges each parcel alone.
```

**Governs:** R3 §3.4 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task C2 (the screen with E3).*

### `AC-SLICE-002-55` — The rider reorders its pending stops

```text
Given a run with pending stops,
When its rider reorders them, before departure or during the run,
Then the new order is kept apart from the approved load, delivery restrictions enforced and completed and
  skipped history kept,
And no approval is withdrawn,
And reordering gives no authority over assignments, prices, custody or outcomes.
```

**Governs:** R2 §2.6, R3 §3.4 · **Surface:** Melarc Rider · **Test level:** API

*Added 14 December 2026. Built with task C4; not built.*

### `AC-SLICE-002-56` — An undispatched draft expires at the end of its day

```text
Given a draft not dispatched when its operating day ends,
When the day ends,
Then the system cancels it with a system reason and releases its parcels to the next eligible service day,
  the cause attributed,
And a held parcel stays held,
And a future draft and a dispatched run are untouched,
And the day can be closed without a manual clearance of the expired draft,
And the approval and the receipt end at the same boundary.
```

**Governs:** R3 §3.7, R4 §4.2 · **Surface:** backend · **Test level:** integration

*Added 14 December 2026. Built with tasks C1, D2 and C5; not built. The instant of the day's end has no setting and is not set (D-02-38).*

### `AC-SLICE-002-57` — Cancelling an approved load accounts for every parcel

```text
Given a run whose load is approved and whose receipt is pending,
When Ops cancels it,
Then the approval is withdrawn and the pending receipt invalidated,
And every parcel is accounted for at the hub before the cancellation completes, discrepancies escalated,
And parcels approved for conditional travel are held to their next eligible service day,
And if the receipt succeeded first, the recall or a field handover applies instead.
```

**Governs:** R3 §3.7 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task C2; not built.*

### `AC-SLICE-002-58` — The same cancelled run can be reopened

```text
Given a cancelled run,
When Ops reopens it,
Then the original run returns with its identity and cancellation history, its skipped stops preserved and
  restored work on new stop records,
And the date, rider, reservations, holds, contact validity and commercial gate are checked again,
And work now on another run stays there, and a parcel held for conditional travel stays held,
And a new approval and receipt are needed,
And an expired service date is never revived.
```

**Governs:** R3 §3.7 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task C2, on the run's own date; whether a reopened run may take a new date is open (D-02-42). **Repaired 15 December 2026:** a parcel the cancelled run carried is not restored (`held_to_next_day`, told with the others in `not_restored`), whatever its fresh confirmation says; a reopening of a day whose operating day has ended is refused where the hub has set the end of its day.*

## 14. Open questions blocking this feature

| ID| What it blocks here| Type|
|---|---|---|
| ~~`OQ-075`~~| **Closed 21 August** by `MSC-DEC-232` — holders confirmed as proposed| —|
| `OQ-030`| Ready-pool and run-build screens. Round 6 §6.1 approved their layout; the page rows await the owner (D-02-23)| `ARTIFACT_REQUIRED`|
| D-02-37(f)| Whether the pickup's dispatch and start also refuse a reported motorcycle| `DECISION_NEEDED`|
| D-02-38(c)| The instant the operating day ends (tasks C1, C5)| `DECISION_NEEDED`|
| D-02-42(c)| Whether a reopened run may take a new date (task C2)| `DECISION_NEEDED`|
| D-02-46| The location model and the route-suggestion port (task C1)| `DECISION_NEEDED`|

**No `VALUE_REQUIRED` question blocks this feature.** Run building reads no configured value — eligibility comes from state, not from settings.

## 15. What this feature still owes its slice

**Nothing outstanding as first specified:** every dependency this feature named has closed. The owner's rounds of December 2026 add the decisions of §14, each needed before the task named in [the plan](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#9-owner-decisions).

`DeliveryRun` and `DeliveryStop` were **signed on 21 August**, and the permission holders closed the same day. This section previously cited both as open.

**Readiness is not assessed here.** [definition-of-ready.md](../../standards/definition-of-ready.md) assesses it **for the complete vertical slice** and records the verdict in the slice document; a feature cannot answer §44.3 or §44.4 alone. This section feeds that assessment instead of duplicating it (`MSC-DEC-239`, closing `CONFLICT-029`).

## 16. Build status — *honest, per surface*

| Surface| Status| Gap|
|---|---|---|
| Melarc Ops| 🟡 API and screens built; the screens are not accepted| The pool, creation, edits, transfer, cancellation, reopening, rider, release and the day-end lane (tasks C1 to C5) and the load's approval, withdrawal and blockers, its receipt, recovery and recall and the rider's start (tasks D1 to D3, [atomic-dispatch](atomic-dispatch.md)) are built at the API; the screens of the planning and the review of the day (tasks E2 to E5, on the layout of Round 6 §6.1) are built and **not accepted**. **Every act of the approval, the receipt and the recall is behind `dispatch.run.dispatch`, which no bundle holds**: a real session reads and is offered none, and the tests and the journeys act through a role arranged for a throwaway database only. What ran and what did not is [the acceptance record](../../delivery/planning/SLICE-002-ACCEPTANCE.md)|
| Melarc Rider| 🟡 API only| The planning read, the check-in, the motorcycle reports, the reorder (task C4), the acknowledgement of a load and the assigned rider's start (tasks D2, D3) are built at the API; the calls are [recipient-confirmation](recipient-confirmation.md)'s; the app is `SLICE-016`'s|
| Melarc Vendor| ⚪ N/A| A run spans vendors|

## 17. Related

- **Siblings:** [recipient-confirmation](recipient-confirmation.md) · [atomic-dispatch](atomic-dispatch.md)
- **Precedent:** [pickup-manifest.md](../pickup/pickup-manifest.md) — the same three-moment shape on the pickup side
- **Build order and evidence:** [the plan](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md) and [the acceptance record](../../delivery/planning/SLICE-002-ACCEPTANCE.md)
- **Slice:** `SLICE-002` in [IMPLEMENTATION_PLAN.md](../../delivery/IMPLEMENTATION_PLAN.md)
