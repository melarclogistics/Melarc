# `SLICE-002` — Recipient confirmation and dispatch

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.17 (Stage A: the Product Owner's rulings of 6 December 2026 — the rider makes the first call from a draft's calls, the call gates dispatch and a no-answer may go with its run, a draft gains and loses stops)
> **Date:** 4 October 2026; revised 6 December 2026
> **Owns:** the scope, readiness verdict and demonstration script for the dispatch slice
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §24, §20.2, §35.7, §44, §45

## 1. Scope

**From a priced order to a dispatched run.** The `PRE_DISPATCH` recipient-contact checkpoint — **made first by the assigned Rider, from the calls of a draft run assigned to it, and by Ops where it chooses, on one canonical record**, with the Vendor's assistance where contact fails — the ready pool, run assembly, **adding and taking off stops of a draft run or a draft pickup manifest, and cancelling a draft run**, the dispatch gate and the atomic commit (the Product Owner's rulings of 6 December 2026).

| Feature| Criteria|
|---|---|
| [recipient-confirmation](../../features/dispatch/recipient-confirmation.md)| 11 — `AC-SLICE-002-01` to `-06`, `-21` to `-25`|
| [delivery-run-build](../../features/dispatch/delivery-run-build.md)| 9 — `-07` to `-12`, `-26` to `-28`|
| [atomic-dispatch](../../features/dispatch/atomic-dispatch.md)| 10 — `-13` to `-20`, `-29`, `-32`|
| [pickup-manifest](../../features/pickup/pickup-manifest.md)| 2 — `-30`, `-31`: adding and taking off a stop of a draft manifest|
| **Total**| **32**|

**Surfaces:** [Ops Portal](../../surfaces/ops-portal.md) throughout; [Rider Android](../../surfaces/rider-android.md) for the rider's first `PRE_DISPATCH` calls, from the calls of a draft assigned to it (family L), the dispatch notification and run start; the [recipient channel](../../surfaces/recipient-channel.md) for the confirmation call; and the [Vendor PWA](../../surfaces/vendor-pwa.md) **for the recipient-contact exception** — a Vendor sees why their parcel is held, with the recipient's name, and may supply a corrected or alternative contact, **which Ops applies**. A run itself spans vendors and is never vendor-visible.

**Out of scope:** everything past the rider starting the run. §24.8 draws the line: *"for doorstep work, dispatch does not equal delivery."* The `NEXT_STOP` and `DOORSTEP` checkpoints, OTP, payment at the door and proof belong to `SLICE-003`.

## 2. Where this sits

`SLICE-001` ends with a priced order at a hub. `SLICE-002` gets it onto a rider's run. `SLICE-003` delivers it.

**The slice has one hard dependency on `SLICE-001` and one on `SLICE-000`:** an order must be priced and payment-gated before it can enter the ready pool, and nothing runs unauthenticated.

## 3. Definition of Ready — **current, re-run 4 September 2026 at Gate C C1-10**

Apply [definition-of-ready.md](../../standards/definition-of-ready.md) to the bounded task. Scope, contracts, demonstrations and dependencies are retained below. Resolve an actual product or technical gap before implementing the affected path. Historical approval labels and previous readiness assessments are not additional workflow requirements.

## 4. Verdict

Specification scope is retained; implementation and verification remain to be performed. Do not infer a passing build, integration or release from this document. Report readiness and results for the specific task being executed.

## 5. What bears on this slice without blocking readiness

| Question| Effect|
|---|---|
| ~~`OQ-051`~~| **Closed for this slice, and the figure it once set is retired.** `delivery_confirmation_max_attempts` was set at **3** by `MSC-DEC-237` and retired by `MSC-DEC-351` — **no call ceiling exists**, and the key must not be repurposed as a throttle|
| `OQ-048`| Telephony and notification provider. Blocks launch|
| `OQ-030`| The complete page inventory this slice's surfaces still owe, which is why the slice has no visual design (§4, *What `READY` would still not mean here*)|

## 6. Demonstration script

§45.1 requires the Product Owner to **demonstrate the normal and material exception paths**.

**Normal path**

1. A priced, payment-cleared doorstep order enters the confirmation queue at itemization close, and the ready pool. **No call has been made, and none is needed to plan it.**
2. Ops opens a draft run with it, **alongside a `STATION_DROP` stop and an informal-carrier stop.** All three are accepted on one run, and no order changes state.
3. Ops orders the stops manually and assigns an active rider. **The run stays `DRAFT` and the rider sees nothing of it — only its calls.**
4. **The rider makes the first call, from its calls; no answer.** The attempt is a `RecipientContactAttempt` row — `checkpoint = PRE_DISPATCH`, actor type `RIDER` — **not a counter increment.** The order is not cleared, and its stop stays on the draft — **a no-answer may go with the run** (the Product Owner's ruling of 6 December 2026) — and **the Vendor is notified with the recipient's name and order reference.** The call card showed the rider the payer and the amount to collect, never the fee.
5. **The Vendor submits a corrected number; Ops applies it.** Ops calls on the corrected number — Ops may call, and need not; the recipient confirms and gives a landmark. **The refined-location note is captured** and reaches the stop, and the rider's calls now show *confirmed by Ops* — **the rider does not call again.**
6. The order is `READY_FOR_DISPATCH`: cleared.
7. Ops dispatches. Everything revalidates, confirmation included, and commits together: **the orders become `ASSIGNED`. One run-level notification reaches the rider.**
8. The rider starts the run. **The rider — not Ops.** The orders are `OUT_FOR_DELIVERY`.
9. The rider opens the first stop and sees the landmark note from step 5.

**Exception paths, each of which must be demonstrated**

| Path| What must be seen|
|---|---|
| Fully vendor-paid doorstep order on a draft, no call made| **Dispatch refused, `DISPATCH_NOT_CLEARED`.** Regardless of payer|
| One stop of a draft of twenty never called, or whose call awaits an Ops decision, at dispatch| **The whole run is refused.** Ops resolves it, or takes that stop off with a note; the order is released, held at the hub until Ops resolves it, and the other nineteen dispatch|
| One stop of a draft whose call got no answer, at dispatch| **Ops must choose.** Not chosen for: the whole run is refused, `DISPATCH_NOT_CLEARED`. Kept in the dispatch: it **dispatches with the run**, the event names it, and the calls show it not reached. Taken off: held at the hub. A callback after dispatch is refused as `PRE_DISPATCH` and taken at `NEXT_STOP`, where still no answer skips the stop with the parcel aboard (`SLICE-003`)|
| A confirmed order's date, destination or recipient contact changes| **The confirmation resets** to awaiting a call, and dispatch is refused until the recipient has been called again. **No confirmation expires with time**|
| The rider is swapped off a draft| **Its calls leave that rider's list** and appear on the new rider's|
| A draft no longer wanted| **Cancelled with a note.** Its stops are skipped, not deleted, and its orders released|
| A draft pickup manifest gains a request and loses a stop| The request added is judged as at creation and committed to the rider; the stop taken off is skipped as `STOP_REMOVED`, its request back in the pool and its rider commitment ended|
| Outcome recorded as `unreachable`| Order not cleared, and held unless it is a `NO_ANSWER` on a stop Ops keeps. **Not an error, not terminal**|
| Fourth, fifth call on a corrected number| **Accepted and recorded.** No force-extension, no approval, no ceiling|
| No new avenue after Vendor help| **Ops escalates by judgement** with a reason — `escalateRecipientConfirmation`. `escalated_at` set, senior queue, **held, not lost**. No count did it, and **a rider holding the shared key is refused**|
| Recipient asks to move the date or the address on the call| The rider records the request; **Ops decides** — a `CUSTOMER`-attributed commitment revision, the original destination preserved|
| A held parcel is loaded anyway| **Refused, `DISPATCH_NOT_CLEARED`**. Assigned to a run is not permitted to leave the hub|
| A recipient-pays order with a zero vendor portion| **Dispatches.** `NO_VENDOR_CHARGE` satisfies the commercial gate|
| Address corrected within the same service area| Corrected, **no repricing workflow fires**|
| Address corrected into a different service area| Controlled repricing; **both price versions preserved**|
| Stop added after its payment gate closed| **Refused on re-check.** Earlier eligibility does not carry|
| Same order added to a second run| Refused. One parcel, one path|
| **One order's credit gate closed at dispatch**| **The whole run rolls back.** Twenty stops untouched, run stays `DRAFT`, nothing silently dropped|
| That rollback| `dispatch.run.rollback` emitted. **Ops can tell an attempted dispatch from an unattempted one**|
| `STATION_DROP` with ample vendor credit but unpaid fee| Refused. **Credit does not satisfy the outbound gate**|
| Ops attempts to start the run| Refused. Only the rider starts|
| Dispatch commits, rider notification fails| **Dispatch stands.** Surfaced for retry, custody not reversed|
| Rider works stop three before stop one| Accepted. **The sequence is a plan**|

**The rollback row is the demonstration that matters.** Every other row can be reasoned to from the specification. That one requires seeing nineteen good parcels *not* dispatch because of one bad one — which is the behaviour every instinct argues against, and the one §35.7.5 depends on.

## 7. Readiness path — **one item: approval of its inputs**

Check the predecessor capability, the feature criteria and the contract paths exercised by the demonstration. Resolve real missing product inputs or integrations before the affected implementation or production use. Use the current readiness checklist; document-signing history is not a prerequisite.

## 8. Related

- **Features:** [recipient-confirmation](../../features/dispatch/recipient-confirmation.md) · [delivery-run-build](../../features/dispatch/delivery-run-build.md) · [atomic-dispatch](../../features/dispatch/atomic-dispatch.md) · [pickup-manifest](../../features/pickup/pickup-manifest.md) (adding and taking off a stop of a draft)
- **Depends on:** [SLICE-001](SLICE-001.md) for a priced order · [SLICE-000](SLICE-000.md) for authentication
- **Gates:** [definition-of-ready.md](../../standards/definition-of-ready.md) · [definition-of-done.md](../../standards/definition-of-done.md)

## 9. Normative dependencies


> The following paths identify the retained inputs for this slice. Read the portions relevant to the bounded task; these entries do not require historical approval processing.

| Kind| Document| Role|
|---|---|---|
| `standard`| `standards/definition-of-ready.md`| readiness and completion authority|
| `standard`| `standards/definition-of-done.md`| readiness and completion authority|
| `feature`| `features/dispatch/recipient-confirmation.md`| implementation input|
| `feature`| `features/dispatch/delivery-run-build.md`| implementation input|
| `feature`| `features/dispatch/atomic-dispatch.md`| implementation input|
| `feature`| `features/pickup/pickup-manifest.md`| implementation input — adding and taking off a stop of a draft manifest only|
| `surface`| `surfaces/ops-portal.md`| interaction contract|
| `surface`| `surfaces/rider-android.md`| interaction contract|
| `surface`| `surfaces/recipient-channel.md`| interaction contract|
| `surface`| `surfaces/vendor-pwa.md`| interaction contract|
| `contract`| `contracts/openapi.yaml`| interface and state authority|
| `contract`| `contracts/domain-model.md`| interface and state authority|
| `contract`| `contracts/state-machines.md`| interface and state authority|
| `contract`| `contracts/permissions.md`| interface and state authority|
| `contract`| `contracts/settings.md`| interface and state authority|
| `contract`| `contracts/audit.md`| interface and state authority|
| `contract`| `contracts/errors-and-enums.md`| interface and state authority|
| `contract`| `contracts/data-scope-registry.md`| interface and state authority|
| `slice_predecessor`| `delivery/slices/SLICE-001.md`| real predecessor — for a priced order|
| `slice_predecessor`| `delivery/slices/SLICE-000.md`| real predecessor — for authentication|

