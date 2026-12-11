# Delivery-run build

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.6 (SLICE-002 Stage A: the pool no longer waits for the call; a draft gains and loses stops and can be cancelled; a `NO_ANSWER` may stay on the run)
> **Date:** 4 October 2026; revised 6 December 2026
> **Owns:** assembling a draft delivery run — the ready pool, stop selection, sequencing, rider assignment, and the changes a draft takes before dispatch
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §24.3, §24.4, §24.7, and cross-cutting §35.7, §16, §40
> **Slice:** `SLICE-002`

## 1. What this is, and why

Ops opens a draft run, adds eligible stops from the ready pool, orders them by hand, and assigns a rider. **While the run is a draft, Ops may add stops, take one off, or cancel the draft** — day-to-day work, not an exception (the Product Owner's decision of 6 December 2026). The assigned rider makes the first call to each recipient from the draft's calls ([recipient-confirmation](recipient-confirmation.md)). An order whose call awaits an Ops decision is resolved or taken off before the run goes; **one that got no answer may stay and go if Ops keeps it**, the `NEXT_STOP` call its second chance, and Ops must choose for each (the Product Owner's rulings of 6 December 2026). **Nothing here dispatches** — that is [atomic-dispatch](atomic-dispatch.md), and the separation is the point.

**Version 1 boundary.** Manual ordering, no route optimisation (§330: *"manual stop ordering… accepted launch simplification"*). Building a run is reversible; dispatching one is not.

## 2. Governing sections

| Section| What it governs here|
|---|---|
| §24.3| The ready pool, lane guards, and what re-checks on adding a stop|
| §24.4| Draft run, rider selection, courier selection, stop ordering, note copying, rider swap|
| §24.7| Outbound third-party service modes and carrier identity|
| §35.7| **Cross-cutting.** Rules 3 and 4: grouping into the right flow; controlled assignment and stop order|
| §16| **Cross-cutting.** Lifecycle placement|
| §40| **Cross-cutting.** Non-functional targets|


## 3. Surfaces and actors

| Surface| Actor| Can do| Gated by|
|---|---|---|---|
| Melarc Ops| Ops Staff| Create a draft run; add stops; take a stop off; cancel the draft; order the stops; assign a rider| `dispatch.run.create` (create, add, take off, cancel), `dispatch.run.sequence`, `dispatch.run.assign`|
| Melarc Ops| Senior Ops| The same| Same keys|
| Melarc Rider| Rider| **Sees nothing of the run until dispatch.** A draft run is invisible to the rider it names. **What the rider sees are its calls**: the recipients of the draft's orders, each with its call card, from which it makes the first call ([recipient-confirmation](recipient-confirmation.md))| `dispatch.read`, `dispatch.recipient_confirmation.work` (the calls only)|
| Melarc Vendor| Vendor account| **N/A.** A run spans vendors and is never vendor-visible| —|

## 4. Preconditions

- **A doorstep order need not be confirmed to be planned**: confirmation gates dispatch ([atomic-dispatch](atomic-dispatch.md)), and the rider makes the first call on the draft (the Product Owner's ruling of 6 December 2026, amending §24.3). Outbound orders are lane-classified (§24.3).
- Each order is **payment-cleared or credit-approved** (§24.3, `MSC-DEC-176`).
- The rider is **active**, with a serviceable assigned motorcycle (§34.10).
- A registered courier exists where the outbound mode requires one (§24.4).

## 5. Behaviour

### 5.1 Normal path

1. **Ops opens a draft run** for a service date with its first orders (`createDeliveryRun`). No rider, no sequence yet.
2. **Ops adds eligible stops** from the ready pool (`listReadyPool`, `addDeliveryStops`). **Adding re-checks the commercial gate, availability, the claim of another run and lane compatibility** (§24.3) — eligibility at draft time is not eligibility now. **Confirmation is not checked here; dispatch checks it.** Adding changes no order's state.
3. **Ops orders the stops manually.** No optimisation exists.
4. **Refined-location notes are copied** from the confirmation call onto each stop (§24.4) — when the stop is made, or when a call made after planning captures one.
5. **Ops assigns an active rider** — a separate, separately permissioned act. The rider now makes the first call on each order from the draft's calls.
6. **An order whose call awaits an Ops decision is resolved or taken off** (`removeDeliveryStop`, a note mandatory); **for a `NO_ANSWER`, Ops chooses: keep it, naming it when it dispatches, or take it off** (the Product Owner's rulings of 6 December 2026: most recipients call back, and Ops must choose for each; an unanswered stop it has not chosen for refuses the dispatch). Nothing is deleted: the stop is `SKIPPED` with the system's reason `STOP_REMOVED`, the order's claim is released, and the order is on no run, in the state it had — in the pool again whenever it is eligible, and **an order held by the outcome of its call only once Ops has resolved whatever holds it**.
7. The run sits `DRAFT` until dispatch. **A draft no longer wanted is cancelled** (`cancelDeliveryRun`, a note mandatory): its pending stops are `SKIPPED` with `RUN_CANCELLED`, and their orders are released the same way.

### 5.2 A run may mix carrier identities and commercial modes

§24.3 and §24.7, `MSC-DEC-154–155` are explicit, and the rule is **counter-intuitive enough to be built wrong by default**:

> A courier run may mix registered and informal handoff-mode stops, and may mix `STATION_DROP` and `MELARC_COVERED_THIRD_PARTY_DELIVERY` commercial-mode stops — **Ops is not required to build separate runs per mode.**

The instinct is to segregate: one run per courier, one per commercial mode. **The specification explicitly removes that constraint**, and an implementation that enforces separation invents work for Ops that Melarc decided not to impose — on every run, every day.

### 5.3 Three moments, three operations

Assignment, dispatch and run start are **distinct**, and collapsing any two loses a rule:

| Moment| Actor| What it governs|
|---|---|---|
| **Assign rider**| Ops| The run has a named rider. Still invisible to them; its calls are not|
| **Dispatch**| Ops| Atomic commit; the rider is notified|
| **Start run**| **Rider**| Work begins. Only the rider does this (§24.6)|

`MSC-DEC-222` established this shape on the pickup side. It applies here symmetrically, and **holders were confirmed on 21 August** as A S P, each at the scope [permissions.md](../../contracts/permissions.md) gives it — restricting assignment to Senior Ops would have made the two halves of the product differ, which is a training cost paid on every officer.

### 5.4 Exception paths

| Path| Behaviour| Error code|
|---|---|---|
| Stop added, order held — at the hub by an outcome of the call, or by a suspension hold| Refused on re-check (§24.3)| `VALIDATION_FAILED`|
| Stop added, order not yet confirmed| **Accepted.** Confirmation gates dispatch, not planning (the Product Owner's ruling of 6 December 2026)| —|
| Stop added, payment gate no longer clear| Refused (§24.3, `MSC-DEC-176`)| `ORDER_NOT_COMMERCIALLY_CLEARED`|
| Several orders added, one of them refused| **The list adds nothing.** Each refusal is reported at the place of its order| The codes above|
| Stop added to, taken off, or cancelled on a run that is not `DRAFT`| Refused. What a change after dispatch does is a later decision| `STATE_CONFLICT`|
| Stop taken off, or draft cancelled, with a blank note| Refused| `REASON_REQUIRED`|
| Stop taken off that belongs to another run| Refused| `VALIDATION_FAILED`|
| Lane incompatible with the run| Refused (§24.3)| `VALIDATION_FAILED`|
| Rider inactive at assignment| Refused (§30.6)| `VALIDATION_FAILED`|
| Rider's motorcycle unavailable| Refused (§34.10)| `VALIDATION_FAILED`|
| Outbound mode requires a courier, none selected| Refused (§24.4)| `VALIDATION_FAILED`|
| Sequencing a dispatched run| Refused. The sequence is fixed at dispatch| `STATE_CONFLICT`|
| Two officers editing one run| One wins; the other sees the conflict (`If-Match`)| `STATE_CONFLICT`|
| Rider swapped before dispatch| Permitted, **re-homing stop routing data** (§24.4)| —|
| Same order added to two runs| Refused. §35.7.5 forbids one order reaching two mechanisms| `STATE_CONFLICT`|

### 5.5 What this feature must never do

- **Never enforce one run per courier or per commercial mode.** §24.3, `MSC-DEC-154–155` explicitly permit mixing. See §5.2.
- **Never trust eligibility recorded at draft time.** §24.3: adding a stop **re-checks**. A payment gate can close, a hold can be placed, a rider can go inactive between drafting and adding — and a confirmation can reset, which dispatch checks.
- **Never delete a stop.** A stop taken off a draft, or left pending when its draft is cancelled, is `SKIPPED` with the system's reason and stays in the run's history; only its order's claim is released.
- **Never treat the sequence as a constraint on the rider.** It is a plan. A rider working stops out of order is normal, and the system must record it rather than reject it.
- **Never optimise the route.** §330 records manual ordering as an accepted launch simplification. Automation *"should be introduced only when the data, rules and…"* conditions are met — none of which is met.
- **Never let a draft run be visible to the rider it names.** Dispatch notifies; a draft is Ops working material. The rider sees the draft's calls, never the run.
- **Never collapse assignment into dispatch.** Three moments, three rules — §5.3.

## 6. Entities — *pointer*

| Entity| Home|
|---|---|
| `DeliveryRun`, `DeliveryStop`| [domain-model.md](../../contracts/domain-model.md) §6.10|
| `RecipientConfirmation`| §6.10 — supplies the eligibility check and the note|
| `CourierProvider`| §6.9 — named, field detail deferred|

## 7. States — *pointer*

| Machine| Home| States this feature drives|
|---|---|---|
| `DeliveryRun.state`| [state-machines.md](../../contracts/state-machines.md) §12| Creates in `DRAFT`; assignment, adding and taking off stops do not change state; `DRAFT → CANCELLED`|
| `DeliveryStop.state`| §12.1| Creates in `PENDING`; `PENDING → SKIPPED` with `STOP_REMOVED` or `RUN_CANCELLED`|

## 8. Permissions — *pointer*

| Key| Holders| Scope| Home|
|---|---|---|---|
| `dispatch.run.create`| A S P| own hub (Platform Admin: all hubs)| [permissions.md](../../contracts/permissions.md) §7|
| `dispatch.run.sequence`| A S P| own hub (Platform Admin: all hubs)| §7 — **confirmed `MSC-DEC-232`**|
| `dispatch.run.assign`| A S P| own hub (Platform Admin: all hubs)| §7 — **confirmed `MSC-DEC-232`**|

## 9. Settings — *pointer*

None read directly. Pool eligibility depends on the payment gate, not on a setting.

## 10. Errors — *pointer*

`VALIDATION_FAILED`, `STATE_CONFLICT`, `ORDER_NOT_COMMERCIALLY_CLEARED`, `REASON_REQUIRED`, `RECIPIENT_PAYMENT_OUTSTANDING` — [errors-and-enums.md](../../contracts/errors-and-enums.md).

## 11. Audit events — *pointer*

| Event| Enhanced?| Home|
|---|---|---|
| `dispatch.run.created`|| [audit.md](../../contracts/audit.md) §5.3|
| `dispatch.run.rider_assigned`|| §5.3|
| `dispatch.run.stops_added` / `dispatch.run.stop_removed` / `dispatch.run.cancelled`|| §5.3 — designed; each joins the table with its writer|

## 12. API operations — *pointer*

`listReadyPool`, `createDeliveryRun`, `addDeliveryStops`, `removeDeliveryStop`, `cancelDeliveryRun`, `listDeliveryRuns`, `getDeliveryRun`, `setDeliveryStopOrder`, `assignDeliveryRider` — [openapi.yaml](../../contracts/openapi.yaml).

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

### `AC-SLICE-002-08` — Adding a stop re-checks eligibility

```text
Given an order that was payment-cleared and available when the run was drafted,
When its payment gate closes or a hold is placed on it before the stop is added,
Then adding the stop is refused,
And the refusal names which check failed,
And eligibility recorded earlier does not carry,
And an order that is cleared and available but not yet confirmed is accepted, because dispatch checks confirmation.
```

**Governs:** §24.3, the Product Owner's ruling of 6 December 2026 (confirmation gates dispatch, not planning) · **Surface:** Melarc Ops · **Test level:** API · **Code:** `ORDER_NOT_COMMERCIALLY_CLEARED`, `VALIDATION_FAILED`

### `AC-SLICE-002-09` — Assignment is distinct from dispatch

```text
Given a draft run with stops,
When a rider is assigned,
Then the run remains DRAFT,
And the rider cannot see the run,
And the rider receives no notification of the run,
And only dispatch makes it visible to them,
And the calls of its orders appear among the rider's calls.
```

**Governs:** §24.4, §24.6, `MSC-DEC-222`, the Product Owner's ruling of 6 December 2026 (the rider makes the first call) · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration

### `AC-SLICE-002-10` — The sequence is a plan, not a constraint

```text
Given a dispatched run whose stops carry a manual sequence,
When the rider arrives at stop three before stop one,
Then the arrival is accepted and recorded,
And no error is raised for working out of order,
And the recorded sequence is unchanged.
```

**Governs:** §24.4 · **Surface:** Melarc Rider · **Test level:** API

### `AC-SLICE-002-11` — One order cannot join two runs

```text
Given an order already added as a stop on one draft run,
When Ops attempts to add the same order to a second run,
Then it is refused,
And the refusal cites the existing stop,
And no order reaches two dispatch mechanisms.
```

**Governs:** §35.7.5 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `STATE_CONFLICT`

### `AC-SLICE-002-12` — A rider swap re-homes routing data

```text
Given a draft run assigned to one rider,
When Ops swaps in a different active rider before dispatch,
Then the assignment changes,
And stop routing data follows the new rider,
And the run remains DRAFT.
```

**Governs:** §24.4 · **Surface:** Melarc Ops · **Test level:** integration

### `AC-SLICE-002-26` — A draft gains stops, each judged again

```text
Given a draft run,
When Ops adds orders to it,
Then each order is judged now as at creation: the commercial gate, availability, the claim of another run and the lane,
And a list with one refused order adds nothing and reports each refusal at the place of its order,
And the added orders follow the last stop in the order listed,
And no order's state changes,
And a run that is not DRAFT refuses the addition with STATE_CONFLICT.
```

**Governs:** §24.3, §35.7.5, the Product Owner's decision of 6 December 2026 (add and remove stops) · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `ORDER_NOT_COMMERCIALLY_CLEARED`, `STATE_CONFLICT`, `VALIDATION_FAILED`

### `AC-SLICE-002-27` — A stop taken off a draft is skipped, never deleted

```text
Given a draft run with a stop whose call is awaiting an Ops decision, or got no answer and Ops chooses not to send it,
When Ops takes the stop off with a note,
Then the stop is SKIPPED with the reason STOP_REMOVED and stays in the run's history,
And in the same transaction the order's claim is released and the order is on no run, in the state it had,
And the order is held at the hub, out of the ready pool, until Ops has resolved whatever holds it,
And its confirmation record is kept whole,
And the remaining stops can be dispatched without it,
And a blank note is refused with REASON_REQUIRED, and a stop of a run that is not DRAFT with STATE_CONFLICT,
And the act is audited as dispatch.run.stop_removed.
```

**Governs:** §35.7.5, the Product Owner's decisions of 6 December 2026 (add and remove stops; a parcel taken off returns only when Ops has resolved what holds it), state-machines.md §11.2, §12.1 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `REASON_REQUIRED`, `STATE_CONFLICT`

### `AC-SLICE-002-28` — A draft can be cancelled, and only a draft

```text
Given a draft run with pending stops,
When Ops cancels it with a note,
Then the run is CANCELLED,
And every pending stop is SKIPPED with the reason RUN_CANCELLED and its order's claim is released,
  each order on no run, in the state it had,
And a dispatched, started, completed or cancelled run is refused with STATE_CONFLICT,
And a blank note is refused with REASON_REQUIRED,
And the act is audited as dispatch.run.cancelled.
```

**Governs:** state-machines.md §12, the Product Owner's decision of 6 December 2026 (cancel a draft) · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `REASON_REQUIRED`, `STATE_CONFLICT`

## 14. Open questions blocking this feature

| ID| What it blocks here| Type|
|---|---|---|
| ~~`OQ-075`~~| **Closed 21 August** by `MSC-DEC-232` — holders confirmed as proposed| —|
| `OQ-030`| Ready-pool and run-build screens| `ARTIFACT_REQUIRED`|

**No `VALUE_REQUIRED` question blocks this feature.** Run building reads no configured value — eligibility comes from state, not from settings.

## 15. What this feature still owes its slice

**Nothing outstanding.** Every dependency this feature named has closed. It contributes no blocker to its slice's Definition of Ready.

`DeliveryRun` and `DeliveryStop` were **signed on 21 August**, and the permission holders closed the same day. This section previously cited both as open.

**Readiness is not assessed here.** [definition-of-ready.md](../../standards/definition-of-ready.md) assesses it **for the complete vertical slice** and records the verdict in the slice document; a feature cannot answer §44.3 or §44.4 alone. This section feeds that assessment instead of duplicating it (`MSC-DEC-239`, closing `CONFLICT-029`).

## 16. Build status — *honest, per surface*

| Surface| Status| Gap|
|---|---|---|
| Melarc Ops| ⚪ not built| Screens `OQ-030`|
| Melarc Rider| ⚪ N/A until dispatch| The draft's calls are [recipient-confirmation](recipient-confirmation.md)'s|
| Melarc Vendor| ⚪ N/A| A run spans vendors|

## 17. Related

- **Siblings:** [recipient-confirmation](recipient-confirmation.md) · [atomic-dispatch](atomic-dispatch.md)
- **Precedent:** [pickup-manifest.md](../pickup/pickup-manifest.md) — the same three-moment shape on the pickup side
- **Slice:** `SLICE-002` in [IMPLEMENTATION_PLAN.md](../../delivery/IMPLEMENTATION_PLAN.md)
