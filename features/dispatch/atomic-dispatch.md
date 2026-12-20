# Atomic dispatch

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.9 (15 December 2026, task D1: the approval and its withdrawal built; 0.8, C0: the owner's Rounds 1 to 6 — Ops approves, the rider receives and then starts; the recall before the start; criteria `-59` to `-67`; 0.7, D-02-31: the rider's start names `dispatch.run.execute`; 0.6, SLICE-002 Stage A: dispatch is where the call is checked, and a `NO_ANSWER` Ops keeps may leave with its run; orders become `ASSIGNED` at dispatch and `OUT_FOR_DELIVERY` at the rider's start)
> **Date:** 4 October 2026; revised 6 December 2026 and 14 December 2026
> **Owns:** the approval of a load, its receipt (the dispatch), the recall before departure and the start; the all-or-nothing revalidation; and the boundary between dispatch and delivery
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §24.5, §24.6, §24.8, §24.9, and cross-cutting §35.7, §16, §40
> **Slice:** `SLICE-002`

## 1. What this is, and why

Dispatch commits a whole run at once. §24.5 is unambiguous: **"Dispatch must be all-or-nothing."**

**Dispatch is established in two steps** (Round 3 §3.2, Round 4 §4.1 and §4.2). **Ops approves the travelling list**, judged all or nothing: the rider and the motorcycle, the courier, and **every** order's commercial gate, date, availability and — for a doorstep order — **the recipient contact** ([recipient-confirmation](recipient-confirmation.md)). **The assigned rider then verifies and receives that exact list**, which is the commit: custody passes, the run is dispatched and the orders are assigned. **The rider starts separately.** The approval stands until a material change, the end of the operating day or Ops's withdrawal; if one check fails, nothing is approved and nothing changes.

**`SLICE-002` ends when the rider has started the run, recovery before departure included** (the Product Owner's decision of 14 December 2026). §24.8: *"for doorstep work, dispatch does not equal delivery"* — the parcel reaches a terminal outcome only after OTP and payment under §25, which is `SLICE-003`.

## 2. Governing sections

| Section| What it governs here|
|---|---|
| §24.5| The atomic commit and its six-item revalidation set|
| §24.6| Run state direction; **dispatch is Ops, start is Rider**|
| §24.8| The doorstep boundary — dispatch is not delivery|
| §24.9| The outbound financial boundary|
| §35.7| **Cross-cutting.** Rule 5: one order cannot reach two mechanisms. Rules 7–8: the second prepayment gate. Rule 10: everything visible at dispatch comes from the authoritative record|
| §16| **Cross-cutting.** Lifecycle placement|
| §40| **Cross-cutting.** The 5-second critical-write target applies here|

The owner's rounds of 13 and 14 December 2026 (cited *R1* to *R6*) govern the behaviour below; [the `SLICE-002` plan's Appendix D](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-d--the-owners-rounds-of-13-december-2026-and-where-each-decision-lands) maps each of their decisions.


## 3. Surfaces and actors

| Surface| Actor| Can do| Gated by|
|---|---|---|---|
| Melarc Ops| Ops Staff| Approve a load; withdraw an approval; record a receipt for the rider on the rider's direct confirmation; recall before the start| `dispatch.run.dispatch` (the keys of the assisted receipt and recall are set with task D2)|
| Melarc Ops| Senior Ops| The same; receives escalated discrepancies| Same key|
| Melarc Rider| Rider| **Is told once, in the app**, of the approved load; **verifies and receives it**, then **starts the run** — two deliberate acts| assigned rider|
| Melarc Vendor| Vendor account| **N/A**| —|

## 4. Preconditions

- Run is `DRAFT`, released for calls, with **at least one stop** and an **assigned rider** ready for the day (checked in, a registered device, a motorcycle confirmed serviceable).
- Each doorstep order has **the rider's delivery-day confirmation, or a carrying path Ops chose with a reason** ([recipient-confirmation](recipient-confirmation.md) §5.1) — checked here, because planning does not require it; each order's committed date equals the run's; each is commercially cleared (§24.3, `MSC-DEC-176`) with no payer change awaiting a decision; no hold applies.
- Outbound orders have satisfied their **second** prepayment gate (§35.7.7–8).

## 5. Behaviour

### 5.1 Normal path

1. **Ops approves the load.** The server revalidates, in one transaction (§24.5), and reports **every** blocker together with the affected parcels and what may be done next (R4 §4.2):
   - rider still active and ready
   - the rider's motorcycle still serviceable (§34.10, R4 §4.4.1)
   - courier still active, where the outbound mode requires one
   - **every** order's credit or payment gate, with no payer change awaiting a decision
   - **every** order's committed date equal to the run's
   - **every** doorstep order's contact: the rider's delivery-day confirmation, or a carrying path Ops chose with a reason; never a held parcel ([state-machines.md](../../contracts/state-machines.md) §11.2)
   - **every** order's readiness and availability, holds included
   - lane compatibility
2. **The approval is kept as what was judged** — the membership, the rider and each parcel's contact facts, date, amount, payer and holds. **Approval moves no state and no custody.** It stands until a material change, the end of the operating day or a withdrawal; **reordering the same stops leaves it standing** (R4 §4.2).
3. **The rider is told in the app**, once for the run, and the workload refreshes; **no routine SMS** (R4 §4.2).
4. **The assigned rider verifies the parcels and acknowledges that exact list once** (R4 §4.1). **This receipt is the commit:** the run to `DISPATCHED`, every order to `ASSIGNED` (a carried parcel from `AWAITING_RECIPIENT_CONFIRMATION`), custody to the rider, and the amount each recipient owes recorded ([cash expectation](../../contracts/state-machines.md), §16.3). **The `PRE_DISPATCH` checkpoint closes**: a carried parcel's `NEXT_STOP` call is its second chance (`AC-SLICE-003-24`). Ops may record the receipt on the rider's behalf, only on the rider's direct confirmation (R4 §4.2.1).
5. **A parcel missing, unexpected or damaged** is reported, and Ops corrects the list and approves it again; the rider adds nothing (R4 §4.1).
6. **The rider starts the run** — a deliberate act, never an Ops one (§24.6), and not while a dispute of the receipt or a recall is unresolved. The run is `IN_PROGRESS` and its orders `OUT_FOR_DELIVERY`.
7. **Before the start, Ops can recall a fully reconciled load** (R3 §3.2): only parcels verified back are restored; a discrepancy is escalated to Senior Ops and the history kept.

**Built (task D1, 15 December 2026): step 1 and step 2** — `approveDeliveryRunLoad`, `withdrawDeliveryRunApproval` and the blockers on the run's read, under `dispatch.run.dispatch`, which **no bundle holds** until the receipt and the start are built. The approval keeps each parcel's committed date, contact version, commercial state, amount, payer split, the confirming or qualifying attempts and Ops's reason; a database trigger ends it on every change of a judged fact (a stop added, removed or transferred, the run cancelled, another rider, a call, a corrected number, a payer or terms change asked for, an order change, a parcel or suspension hold, the intake reopened, the rider no longer ready), and a reorder leaves it. **Repaired 15 December 2026 (the audit's H5, M4, M2; migration `0211`, contract 5.171.0):** the approval is **of the facts the officer was shown**: the run's read gives a `review_token` (a digest of every parcel's material facts, its rider and its day, not the order of the stops), the request carries it, and the approval compares it again under its locks against the facts it records: a run whose facts moved since is `STATE_CONFLICT` (`facts_changed`), recorded as no refusal and replacing nothing, and a reorder or a repeated request is untouched. While an approval stands the run's blockers are judged **with the parcels it carried**, so that its answer and the next read agree; a parcel that something other than its call keeps off the load (a hold, a change awaiting a decision, a restriction, an open intake) is offered no carry, and every blocker is still told. An approval whose day has ended reads `expired` while its stored state stands and **stays expired whatever the setting becomes** (the end-of-day worker is task C5's; the close-out of 15 December 2026, migration `0212`); a hold from a dispute, or a parcel a cancelled run carried, is a blocker too. **Not built:** courier and outbound clearance (every outbound parcel is refused `OUTBOUND_CHARGE_UNPAID`), steps 3 to 7. `dispatchDeliveryRun` stays in the contract, unbuilt; its withdrawal (D-02-33, a contract change) is put to the Product Owner.

### 5.2 Partial dispatch is the plausible implementation, and it is wrong

The natural build, facing one order that fails revalidation, is to **drop that stop and dispatch the rest**. It feels helpful: nineteen good parcels should not wait for one bad one.

**§24.5 forbids it** — *"roll back all changes if one validation fails"* — and §35.7.5 explains why: *"the same order cannot be dispatched to two destinations or mechanisms through concurrent actions."*

**Partial dispatch is how that happens.** An order silently dropped from a run is still eligible, still in the pool, and will be picked up by the next run built — while a concurrent process may already be acting on the first dispatch. All-or-nothing is not fastidiousness; it is the control that keeps one parcel on one path.

**Taking a stop off before approval is not partial dispatch.** Where a parcel is held, or Ops chooses not to carry one, Ops takes that stop off the draft ([delivery-run-build](delivery-run-build.md): `removeDeliveryStop`, a predefined reason, audited) and approves the rest. A discrepancy found at receipt is handled the same way: Ops removes the item, approves the corrected list, and the rider receives that list (R4 §4.1). What §24.5 forbids is the commit itself dropping a stop, or a rider receiving part of an approved list.

### 5.3 A refused approval must leave a trace

A refused approval changes nothing. The run stays `DRAFT`, every order is untouched, and **without a record there is no way to tell that approval was attempted at all.**

`dispatch.run.rollback` exists for that, and **every refused attempt is kept with all its blockers** (R4 §4.2): an atomic operation that fails silently is indistinguishable from one never attempted. Ops needs to know the difference — the first means *fix the failing order*, the second means *press the button*.

### 5.4 Outbound carries a second gate the credit gate does not satisfy

§35.7.7 and §35.7.8, and this is a distinct check from `MSC-DEC-176`'s credit reservation:

| Mode| Gate|
|---|---|
| `STATION_DROP`| The effective **hub-scoped** fee snapshot must be **backend-confirmed paid** before station dispatch|
| `MELARC_COVERED_THIRD_PARTY_DELIVERY`| The **combined waybill-plus-Melarc** charge must be backend-confirmed paid; the recipient owes nothing at destination|

**A vendor with available credit does not clear this gate.** They are different questions — one asks whether the vendor may owe, the other whether an outbound charge has actually been received.

### 5.5 Exception paths

**`RECIPIENT_PAYMENT_OUTSTANDING` was used here until 23 August, and it is not a milder mistake than a typo.** That code means *the recipient owes money at the door* (§35.8.2). At **dispatch** on a recipient-pays order the recipient **always** owes — that is the normal, healthy case — so a handler branching on it here reads a condition true of every correct delivery. `ORDER_NOT_COMMERCIALLY_CLEARED` is the dispatch-readiness code, it is what `state-machines.md` §9 has always used, and until now **no feature used it at all**.

| Path| Behaviour| Error code|
|---|---|---|
| Run has no stops| Refused| `MANIFEST_EMPTY`|
| No rider assigned| Refused| `RIDER_UNAVAILABLE`|
| Rider went inactive, not checked in or with no registered device| **Whole run refused** (R3 §3.2)| `RIDER_UNAVAILABLE`|
| Rider's motorcycle reported or unchecked| **Whole run refused**; after approval the receipt and the start are blocked for that motorcycle until a checked substitute (R4 §4.4.1). Same rule as pickup-manifest dispatch| `NO_SERVICEABLE_MOTORCYCLE`|
| Courier inactive, mode requires one| Whole run rolls back| `VALIDATION_FAILED`|
| One order's credit gate closed| **Whole run rolls back.** Not "drop that stop"| `ORDER_NOT_COMMERCIALLY_CLEARED`|
| One doorstep order with no delivery-day confirmation and no chosen carrying path, or held: a reschedule or location change awaiting Ops, a refusal, a wrong number, a dispute, an escalation| **Whole run refused.** Ops resolves it, or takes that stop off and approves the rest| `DISPATCH_NOT_CLEARED`|
| One doorstep order carried on a path of recipient-confirmation §5.1, with Ops's reason| **Approved with the load**, identified as conditional; the `NEXT_STOP` call is its second chance (`AC-SLICE-003-24`)| —|
| One unreached order neither chosen for carrying nor taken off| **Whole run refused.** Ops must choose for each| `DISPATCH_NOT_CLEARED`|
| A carrying choice for a stop that meets no path| Refused| `VALIDATION_FAILED`|
| Acknowledging a superseded or withdrawn approval| Refused| `STATE_CONFLICT`|
| Ops records a receipt without the rider's direct confirmation, or for an unusable device or a suspended rider| Refused (R4 §4.2.1)| set with task D2|
| A missing, unexpected or damaged parcel at receipt| Reported; the list is not received until Ops has corrected and approved it| —|
| A dispute after the receipt| The receipt stays; an investigation opens, and **the run cannot start until it is resolved**| —|
| Outbound charge unpaid| Whole run rolls back (§35.7.7–8)| `OUTBOUND_CHARGE_UNPAID`|
| Concurrent approvals or receipts of one run| One wins; the other sees the conflict, and a replay returns the same receipt| `STATE_CONFLICT`|
| Ops attempts to start the run| **Refused. Only the rider starts** (§24.6)| `INSUFFICIENT_AUTHORITY` (the plan proposes `PERMISSION_DENIED`, D-02-14)|
| Rider starts a run not theirs| Refused| `NOT_ASSIGNED_RIDER`|
| A rider notice fails| **The approval, the receipt and custody stand.** Where a failed notice shows and who retries it is open (D-02-22(c))| `DELIVERY_CHANNEL_FAILED`|

### 5.6 What this feature must never do

- **Never dispatch partially.** §24.5, §35.7.5. See §5.2. This is the single most likely defect in the feature.
- **Never treat approval as custody.** Only the rider's verified receipt of the exact current list moves it (R4 §4.1).
- **Never let a notification failure reverse a commit.** The commit is the operation; the notice is a consequence.
- **Never send one notification per stop.** §24.5 says one run-level notification.
- **Never let Ops start a run, or start on a rider's behalf.** §24.6: the start is the rider's deliberate act and the moment the run genuinely begins.
- **Never accept a stale or withdrawn approval, a second receipt, or a receipt Ops records without the rider's direct confirmation.**
- **Never treat the credit gate as satisfying the outbound gate.** §5.4 — different questions.
- **Never read anything but the authoritative order record.** §35.7.10: price, recipient data, commercial mode, carrier, payment state and confirmation status all come from the order, never from a cached pool projection.
- **Never treat dispatch as delivery.** §24.8. A dispatched doorstep parcel has reached no terminal outcome.

## 6. Entities — *pointer*

| Entity| Home|
|---|---|
| `DeliveryRun`, `DeliveryStop`| [domain-model.md](../../contracts/domain-model.md) §6.10|
| `RiderCashCustody` (the amount recorded at the receipt)| §6.11; the approval record is proposed by [the plan](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md) (D-02-33)|
| `Order`| §6.7 — `commercial_state`, `fulfilment_state`, `commercial_mode`|

## 7. States — *pointer*

| Machine| Home| States this feature drives|
|---|---|---|
| `DeliveryRun.state`| [state-machines.md](../../contracts/state-machines.md) §12| `DRAFT → DISPATCHED` at the receipt `→ IN_PROGRESS` at the start; the recall (`DISPATCHED → DRAFT`) is proposed there|
| `Order.fulfilment_state`| §9| `READY_FOR_DISPATCH → ASSIGNED` at the receipt (a carried parcel: `AWAITING_RECIPIENT_CONFIRMATION → ASSIGNED`), `→ OUT_FOR_DELIVERY` at the rider's start|
| `DeliveryStop.state`| §12.1| Stops remain `PENDING` until the rider arrives; the recall's missing parcel is proposed there|

## 8. Permissions — *pointer*

| Key| Holders| Scope| Home|
|---|---|---|---|
| `dispatch.run.dispatch`| A S P| own hub (Platform Admin: all hubs) — approval today's key; the assisted receipt and recall are proposed under it| [permissions.md](../../contracts/permissions.md) §7|
| `dispatch.run.execute`| Rider| assigned| §7 — the rider's start (corrected 14 December 2026, D-02-31: it named `pickup.run.execute`, the pickup run's key)|

## 9. Settings — *pointer*

The approval reads the hub setting `delivery_operating_day_end` (no default, [settings](../../contracts/settings.md)): unset, nothing is approved (`SETTING_MISSING`); once the day has ended, `SERVICE_DATE_NOT_PERMITTED`. The instant itself is the Product Owner's (D-02-38). **An approval stands until the end of its day as the setting said while it stood** (R4 §4.2 decision 4): once that end is reached it stays reached however the setting is changed afterwards (an extension made after it gives nothing back, and a shortening put back does not either; an extension made before it is reached extends the day), so that a delayed day-end worker (C5) leaves no usable approval; a new approval is a new decision, asked while the day is open (the close-out of 15 December 2026, migration `0212`).

## 10. Errors — *pointer*

`MANIFEST_EMPTY`, `VALIDATION_FAILED`, `RIDER_UNAVAILABLE`, `NO_SERVICEABLE_MOTORCYCLE`, `ORDER_NOT_COMMERCIALLY_CLEARED`, `DISPATCH_NOT_CLEARED`, `OUTBOUND_CHARGE_UNPAID`, `SERVICE_DATE_NOT_PERMITTED`, `SETTING_MISSING`, `REASON_REQUIRED`, `STATE_CONFLICT`, `INSUFFICIENT_AUTHORITY`, `NOT_ASSIGNED_RIDER`, `DELIVERY_CHANNEL_FAILED` — [errors-and-enums.md](../../contracts/errors-and-enums.md).

**`ORDER_NOT_COMMERCIALLY_CLEARED`, not `RECIPIENT_PAYMENT_OUTSTANDING`** — this pointer still named the retired code after v0.3 corrected every other mention of it. `RECIPIENT_PAYMENT_OUTSTANDING` means the recipient owes at the door, true of every healthy recipient-pays order at dispatch; using it here would flag the normal case as an error. **`NO_SERVICEABLE_MOTORCYCLE` added** — CRIT-06 audit remediation, §5.1.

## 11. Audit events — *pointer*

| Event| Enhanced?| Home|
|---|---|---|
| `dispatch.run.approved`| No| [audit.md](../../contracts/audit.md) §5.3|
| `dispatch.run.approval_withdrawn`| No| §5.3|
| `dispatch.run.dispatched` (at the receipt)| **Yes**| §5.3|
| `dispatch.run.rollback`| **Yes**| §5.3|

## 12. API operations — *pointer*

`approveDeliveryRunLoad` and `withdrawDeliveryRunApproval` (built), `dispatchDeliveryRun` and `startDeliveryRun` — [openapi.yaml](../../contracts/openapi.yaml). The plan proposes replacing `dispatchDeliveryRun` with the receipt, discrepancy and recall operations ([Appendix A](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-a--the-operations-of-the-slice)).

## 13. Acceptance criteria

### `AC-SLICE-002-13` — One failing order refuses the whole approval

```text
Given a draft run of twenty stops with an assigned ready rider,
When one order's commercial gate has closed since the run was built,
And Ops approves the load,
Then the approval is refused,
And the run remains DRAFT,
And all twenty orders are untouched,
And no stop was approved and none was silently dropped.
```

**Governs:** §24.5, §35.7.5, R4 §4.2 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `ORDER_NOT_COMMERCIALLY_CLEARED`

*Amended 14 December 2026: the all-or-nothing judgement is the approval's. Built with task D1; not built.*

### `AC-SLICE-002-14` — A refused approval is recorded

```text
Given an approval that fails revalidation,
When it is refused,
Then the attempt is kept with who, when and every blocker,
And dispatch.run.rollback is emitted naming the failing checks and orders,
And the record distinguishes an attempted approval from one never made,
And Ops can see why the run is still a draft.
```

**Governs:** §24.5, §38, R4 §4.2 · **Surface:** Melarc Ops · **Test level:** integration

*Amended 14 December 2026. Built with task D1; not built.*

### `AC-SLICE-002-15` — The rider is told once, in the app

```text
Given a run of twenty stops whose load Ops has approved,
When the rider is told,
Then exactly one notification appears in the app and the workload refreshes,
And no routine SMS is sent to the rider,
And no per-stop notification is generated.
```

**Governs:** §24.5, R4 §4.2 · **Surface:** Melarc Rider · **Test level:** integration

*Amended 14 December 2026: in the app, not by SMS. Built with task D2 at the API (the approved load is in the rider's workload read, `approved_load`, and no message is queued: `delivery-run-receipt.db.test.ts`, `delivery-run-start.db.test.ts`); the app's notice is `SLICE-016`'s.*

### `AC-SLICE-002-16` — Approval is Ops's, receipt the rider's, start the rider's alone

```text
Given an approved load,
When the assigned rider verifies it and acknowledges that exact list,
Then the run is dispatched,
And when an Ops user attempts to start it, the start is refused,
And when the assigned rider starts it the run becomes IN_PROGRESS,
And a rider who is not assigned to that run is refused both the receipt and the start,
And Ops may record the receipt for the rider only on the rider's direct confirmation.
```

**Governs:** §24.6, R3 §3.2, R4 §4.1 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** API · **Code:** `INSUFFICIENT_AUTHORITY`, `NOT_ASSIGNED_RIDER`

*Amended 14 December 2026. Built with tasks D1 to D3; not built. The code for an officer's start is the plan's open proposal (D-02-14).*

### `AC-SLICE-002-17` — The outbound gate is separate from the credit gate

```text
Given a STATION_DROP order for a vendor with ample available credit,
When the station-drop fee snapshot is not backend-confirmed as paid,
And the run is dispatched,
Then the dispatch is refused,
And available credit did not satisfy the outbound gate,
And a MELARC_COVERED_THIRD_PARTY_DELIVERY order behaves the same against its combined charge.
```

**Governs:** §35.7.7, §35.7.8, §24.9 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `OUTBOUND_CHARGE_UNPAID`

### `AC-SLICE-002-18` — A failed notice never reverses anything

```text
Given an approved or received load,
When the rider's notification fails,
Then the approval, the receipt and custody stand,
And the failure never acknowledges a receipt or removes the approved workload,
And it surfaces as DELIVERY_CHANNEL_FAILED for an operator.
```

**Governs:** §24.5, §39.9, R4 §4.2 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `DELIVERY_CHANNEL_FAILED`

*Amended 14 December 2026: there is no SMS to fail. Built with task D2 (nothing a notification does touches the receipt); where a failed notice shows and who retries is open (D-02-22(c)).*

### `AC-SLICE-002-19` — Dispatch is not delivery

```text
Given a doorstep order on an approved load,
When the rider receives the load,
Then the order is ASSIGNED and not DELIVERED,
And when the rider starts the run the order is OUT_FOR_DELIVERY, still not DELIVERED,
And no terminal outcome is recorded and no proof of delivery exists.
```

**Governs:** §24.8, the Product Owner's ruling of 6 December 2026, R4 §4.1 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** API

*Amended 14 December 2026: `ASSIGNED` at the receipt. Built with tasks D2 and D3 (**Built before signature (15 December 2026)**, migrations `0213` and `0215`): the receipt writes the assignment, the start the departure, and no stop moves, no outcome and no proof is written.*

### `AC-SLICE-002-20` — A reported or unchecked motorcycle blocks the approval

```text
Given a draft run whose motorcycle was confirmed serviceable when it was released,
When that motorcycle is reported broken before the approval,
And Ops approves the load,
Then the approval is refused and the run remains DRAFT, every order untouched,
And a report after approval blocks the receipt or the start on that motorcycle,
And the same rider and load may continue on a checked substitute without a new dispatch.
```

**Governs:** §24.5, §34.10, R3 §3.2, R4 §4.4.1 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `NO_SERVICEABLE_MOTORCYCLE`

*CRIT-06 audit remediation; mirrors `AC-SLICE-001-15` in [pickup-manifest.md](../pickup/pickup-manifest.md). Amended 14 December 2026: proved with the manual report, the automatic detection being `SLICE-011`'s. Built with tasks C4 and D1; not built.*

### `AC-SLICE-002-29` — An order without contact, or awaiting Ops, refuses the approval

```text
Given a draft run of twenty doorstep stops with an assigned ready rider,
And nineteen of its orders confirmed by that rider today and one whose address correction awaits an Ops decision,
When Ops approves,
Then the approval is refused with DISPATCH_NOT_CLEARED, naming that order,
And the run remains DRAFT and all twenty orders are untouched,
And dispatch.run.rollback is emitted,
And an order on the run never called is refused the same way,
And when Ops takes that stop off and approves again, the load of nineteen is approved and can be received,
And the order taken off is on no run and out of the ready pool until its request is resolved.
```

**Governs:** §24.5, §35.7.5, the Product Owner's rulings of 6 December 2026, R1 §1.1 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `DISPATCH_NOT_CLEARED`

*Amended 14 December 2026. Built with tasks D1 and C2; not built.*

### `AC-SLICE-002-32` — A parcel not reached travels only when Ops chooses it on a path that allows it

```text
Given a draft run with a stop whose recipient the delivery-day calls did not reach,
When Ops approves without choosing to carry it,
Then the approval is refused with DISPATCH_NOT_CLEARED, naming the stop, and nothing changes,
And when the stop meets a carrying path and Ops chooses it with a reason,
Then the load can be approved and received, the order ASSIGNED from AWAITING_RECIPIENT_CONFIRMATION,
And the audit names each parcel carried this way with its path,
And a choice for a stop that meets no path is refused with VALIDATION_FAILED,
And a switched-off or wrong number, a refusal, a dispute, an unresolved location or fee, a postponement or
  an explicit hold is refused with DISPATCH_NOT_CLEARED,
And the confirmations read by Ops and the rider show the order not yet reached,
And a PRE_DISPATCH attempt recorded after the receipt is refused with STATE_CONFLICT, contact continuing at
  NEXT_STOP,
And when Ops takes an unreached stop off, the order is held at the hub until it is resolved.
```

**Governs:** §24.5, R1 §1.2, state-machines.md §9, §11.2 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration · **Code:** `DISPATCH_NOT_CLEARED`, `STATE_CONFLICT`, `VALIDATION_FAILED` · **Continues in `SLICE-003`:** the `NEXT_STOP` call and its skip, `AC-SLICE-003-24`

*Amended 14 December 2026: the paths of R1 §1.2 replace the ruling of 6 December 2026 that only a `NO_ANSWER` may travel, kept by name. Built with tasks B6 and D1; task B1 built the refusal of a late call.*

### `AC-SLICE-002-59` — The approval is Ops's and stands until a material change

```text
Given an approved load,
Then only an authorised Ops officer could have approved it, and supervising preparation gives no right to,
And it stands until a material change (membership, rider or eligibility, a hold or cancellation, delivery
  arrangements, date, payment eligibility or amount, a reported discrepancy), the end of the operating day or
  an Ops withdrawal,
And reordering the same stops leaves it standing,
And an amount that changes with the same membership withdraws it,
And a superseded approval cannot be received.
```

**Governs:** R4 §4.2 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task D1; not built.*

### `AC-SLICE-002-60` — Every blocker is shown and every refused attempt kept

```text
Given several draft runs, one of them with two faults,
When Ops reads its blockers or approves the runs,
Then every detected blocker is shown together, with its affected parcels and the next permitted action,
And the blockers can be read before an approval is attempted, parcels and distinct visits counted apart and
  the possible collection supplied by the server,
And each run is judged alone, a blocked one left pending while another proceeds,
And every refused approval is kept.
```

**Governs:** R4 §4.2, R6 §6.3 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task D1, the screen with E4; not built.*

### `AC-SLICE-002-61` — The rider receives the exact approved list once

```text
Given an approved load,
When the assigned rider verifies the parcels and acknowledges that exact list,
Then dispatch is established: custody passes to the rider, the run is DISPATCHED and the orders ASSIGNED,
And acknowledging a superseded or withdrawn list is refused,
And a repeated or replayed acknowledgement returns the same receipt and makes no second dispatch,
And starting the run is a separate act.
```

**Governs:** R3 §3.2, R4 §4.1 · **Surface:** Melarc Rider, Melarc Ops · **Test level:** API

*Added 14 December 2026. **Built before signature (15 December 2026)** with task D2 (migration `0213`; `acknowledgeDeliveryRunLoad`, `recordDeliveryRunLoadReceipt`): `delivery-run-receipt.db.test.ts`. Not signed; `dispatch.run.dispatch` is granted to no bundle.*

### `AC-SLICE-002-62` — A missing, unexpected or damaged parcel is Ops's to resolve

```text
Given a rider verifying an approved load,
When a parcel is missing, unexpected or damaged,
Then the rider reports it, damage with a photograph, and cannot add a parcel,
And Ops removes a missing one, restores or adds an unexpected one after checks, and isolates a damaged one
  for Senior Ops,
And the corrected list needs a new approval before it is received,
And a count that matches proves nothing,
And a missing parcel stays outside the rider's custody, under investigation,
And a dispute raised after the receipt keeps the receipt, opens an investigation and blocks the start until
  it is resolved.
```

**Governs:** R4 §4.1, §4.2.1 · **Surface:** Melarc Rider, Melarc Ops · **Test level:** integration

*Added 14 December 2026. **Built before signature (15 December 2026)** with task D2 part 2 (migration `0214`; `reportLoadDiscrepancy`, `resolveLoadDiscrepancy`): `delivery-load-discrepancy.db.test.ts`. The photographs of a damaged parcel are stored evidence of owner `ORDER`, purpose `CONDITION`; declaring such evidence through `createEvidence` is not opened by this slice. No slice yet owns the hub's incident and isolation (D-02-48).* **Repaired 16 December 2026 (migration `0216`, `delivery-run-repair-reports.db.test.ts`, `delivery-batch4-repair-upgrade.db.test.ts`):** a report names the approval or the receipt it is about; a load can carry several faults reported against the same approval while its investigation is open; a parcel under an open report is protected until it is resolved; an unexpected parcel is identified and then closed by the verified return or the checked addition; the hold names the hub (before a receipt) or the receipt's rider (after it) as accountable and the officer as its recorder; every open report can be reached (`discrepancies_open_count`, `discrepancies_page_token`).

### `AC-SLICE-002-63` — Ops records a receipt only on the rider's direct confirmation

```text
Given a rider who cannot acknowledge because of lost connectivity or a temporary technical problem,
When authorised Ops records the receipt after the rider's direct confirmation, in person or by telephone,
Then the record names the officer, the reason, the method and the time,
And a supervisor's assurance alone is not enough,
And an unusable device or a suspended rider cannot be bypassed,
And the rider still starts the run,
And on reconnecting the rider sees the receipt, its count, officer and time, with a way to raise a
  discrepancy, and is not asked to accept again.
```

**Governs:** R4 §4.2.1 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration

*Added 14 December 2026. **Built before signature (15 December 2026)** with task D2 (`recordDeliveryRunLoadReceipt`, `delivery-run-receipt.db.test.ts`; the start stays the rider's, `delivery-run-start.db.test.ts`). The offline start and the continuity of work in an outage are open (D-02-33).*

### `AC-SLICE-002-64` — The approved run appears in the rider's app

```text
Given a load Ops has approved,
Then it appears in the assigned rider's app with one notification and no routine SMS,
And a failed notification neither acknowledges receipt nor reverses custody or removes the approved workload.
```

**Governs:** R4 §4.2 · **Surface:** Melarc Rider · **Test level:** integration

*Added 14 December 2026. **Built before signature (15 December 2026)** with task D2, proved at the API by the rider's workload read (the app is `SLICE-016`'s).*

### `AC-SLICE-002-65` — The amount due is recorded once, at the receipt

```text
Given an approved load with recipient-paid, split and vendor-paid parcels,
When it is received,
Then the amount each recipient owes is recorded once, conditional parcels identified, and a parcel the Vendor
  pays in full records none,
And no cash custody exists until the rider takes cash,
And at most one record is live for a parcel and none changes after the receipt,
And a failed receipt records nothing,
And a parcel with an unresolved payer change was not approved.
```

**Governs:** R4 §4.3.1 · **Surface:** backend · **Test level:** integration

*Added 14 December 2026. **Built before signature (15 December 2026)** with task D2 (`rider_cash_custody`, migration `0213`; only the recall's exit is built). The record's home and its exits for a parcel not paid in cash are proposed (D-02-43).*

### `AC-SLICE-002-66` — A recall before the start restores only what is verified back

```text
Given a received load that has not started,
When Ops recalls it,
Then only a parcel the hub has physically verified back returns to the state it held before the receipt, its
  amount record superseded,
And a parcel not handed back stays the rider's responsibility, its amount record open and an incident
  opened, and cannot be planned again,
And a discrepancy is escalated to Senior Ops,
And the run returns to draft only once every parcel is verified back or so held,
And the dispatch history is kept.
```

**Governs:** R3 §3.2 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. **Built before signature (15 December 2026)** with tasks D2 and D3 (`recallDeliveryRunLoad`, `delivery-run-recall.db.test.ts`; the start against a recall, `alone/delivery-run-start-race.db.test.ts`). The states it needs are proposed for signature (state-machines.md §12, §12.1, §16.3).* **Repaired 16 December 2026 (`delivery-run-repair-load.db.test.ts`):** a recall freezes the rider's reorder as it freezes the rest; a request is judged whole before anything is written; a repeat of what stands records and audits nothing and keeps the first officer, reference and moment; a damaged parcel that comes back is isolated for Senior Ops; the rider of the receipt stays accountable for a parcel not recovered whoever the run is given to next.

### `AC-SLICE-002-67` — The load is verified against original and current details

```text
Given an approved load,
When the rider verifies it,
Then each parcel shows its order reference, recipient name, locality, vendor, photo on demand and the count of
  parcels for the same recipient,
And the original written name, number and location stand beside the current approved ones, differences marked,
And the amount each recipient owes and the total are shown, conditional parcels identified, never the
  delivery fee,
And no per-parcel tap or scan is required.
```

**Governs:** R4 §4.1, §4.2, §4.3.1 · **Surface:** Melarc Rider, Melarc Ops · **Test level:** API

*Added 14 December 2026. **Built before signature (15 December 2026)** with task D2 (the rider's and staff's reads show `original`, `differences` and `recipient_parcel_count` beside each card, and never the fee); the screen is E4's.*

`AC-SLICE-002-68` (additions to a run that has departed) is **carried to `SLICE-003`** and is not written here.

## 14. Open questions blocking this feature

| ID| What it blocks here| Type|
|---|---|---|
| `OQ-030`| Dispatch screens: Round 6 §6.3 approved the layout of the review; the page rows await the owner (D-02-23)| `ARTIFACT_REQUIRED`|
| `OQ-048`| The notification provider; a push channel for the rider is `SLICE-016`'s| `EXTERNAL_INPUT`|
| D-02-33(f)| An offline start, and continuing in a nationwide outage with no server access (later, `SLICE-016`)| `DECISION_NEEDED`|
| D-02-38(c)| The instant the operating day ends, which also ends an approval (tasks C1, C5)| `DECISION_NEEDED`|
| D-02-54| The form of Ops's reason for a conditional carry (task D1)| `DECISION_NEEDED`|

**No §24.5 question is open**: its atomicity and §35.7's gates are confirmed. The rows above are what the rounds leave unsaid.

## 15. What this feature still owes its slice

| Owed| Blocks which DoR area| Owner|
|---|---|---|
| Visual design| D — *satisfied at slice level* by the page inventory under `MSC-DEC-223`| `OQ-030`|

**Nothing structural as first specified.** The owner's rounds of December 2026 add the open points of §14, each needed before the task named in [the plan](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#9-owner-decisions).

**Readiness is not assessed here.** [definition-of-ready.md](../../standards/definition-of-ready.md) assesses it **for the complete vertical slice** and records the verdict in the slice document; a feature cannot answer §44.3 or §44.4 alone. This section feeds that assessment instead of duplicating it (`MSC-DEC-239`, closing `CONFLICT-029`).

## 16. Build status — *honest, per surface*

| Surface| Status| Gap|
|---|---|---|
| Melarc Ops| 🟡 API and screens built; the screens are not accepted| The load's approval, withdrawal and blockers (task D1), its receipt and recovery and the recall (tasks D2, D3) are built at the API; the screen of the approval, the receipt and the recall (`/delivery-runs/{id}` and the review of several runs, task E4) is built and **not accepted**. **Every act is behind `dispatch.run.dispatch`, which no bundle holds**: a real session reads and is offered none, and the tests and the journeys act through a role arranged for a throwaway database only. The visual design (`OQ-030`) is satisfied at slice level by the page inventory|
| Melarc Rider| 🟡 API only| The acknowledgement of the load and the start by the assigned rider alone (tasks D2, D3) are built at the API; the in-app notice and the app are `SLICE-016`'s|
| Melarc Vendor| ⚪ N/A||

## 17. Related

- **Siblings:** [recipient-confirmation](recipient-confirmation.md) · [delivery-run-build](delivery-run-build.md)
- **Next slice:** delivery execution — §25, OTP and payment at the door
- **Build order and evidence:** [the plan](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md) and [the acceptance record](../../delivery/planning/SLICE-002-ACCEPTANCE.md)
- **Slice:** `SLICE-002` in [IMPLEMENTATION_PLAN.md](../../delivery/IMPLEMENTATION_PLAN.md)
