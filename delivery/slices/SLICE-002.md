# `SLICE-002` — Recipient confirmation and dispatch

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.18 (14 December 2026, C0: the slice ends at departure, the recovery before it included; the criteria of the owner's rounds; the demonstration rewritten; 0.17, Stage A: the Product Owner's rulings of 6 December 2026 — the rider makes the first call from a draft's calls, the call gates dispatch and a no-answer may go with its run, a draft gains and loses stops)
> **Date:** 4 October 2026; revised 6 December 2026 and 14 December 2026
> **Owns:** the scope, readiness verdict and demonstration script for the dispatch slice
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §24, §20.2, §35.7, §44, §45

## 1. Scope

**From a priced order to a run that has left the hub** — the rider's start, recovery before it included. The recipient's delivery-day call, made by the assigned Rider, with Ops calling in advance or taking a call over where it chooses; the Vendor's and the individual sender's help where contact fails; the holds; the ready pool and run assembly, **adding, taking off, transferring, cancelling and reopening a draft**, and adding and taking off stops of a draft pickup manifest; **release for calls, Ops's approval of the load, the Rider's receipt of it (the dispatch) and the Rider's start** (the Product Owner's rulings of 6 December 2026 and Rounds 1 to 6 of 13 and 14 December 2026).

| Feature| Criteria|
|---|---|
| [recipient-confirmation](../../features/dispatch/recipient-confirmation.md)| 33 — `AC-SLICE-002-01` to `-06`, `-21` to `-25`, `-33` to `-48`, `-69` to `-74`|
| [delivery-run-build](../../features/dispatch/delivery-run-build.md)| 19 — `-07` to `-12`, `-26` to `-28`, `-49` to `-58`|
| [atomic-dispatch](../../features/dispatch/atomic-dispatch.md)| 19 — `-13` to `-20`, `-29`, `-32`, `-59` to `-67`|
| [pickup-manifest](../../features/pickup/pickup-manifest.md)| 2 — `-30`, `-31`: adding and taking off a stop of a draft manifest|
| **Total**| **73**|

`AC-SLICE-002-68`, additions to a run that has departed, is carried to `SLICE-003`. [The acceptance record](../planning/SLICE-002-ACCEPTANCE.md) says which criteria are proved; a criterion written here or in a feature is not evidence.

**Surfaces:** [Ops Portal](../../surfaces/ops-portal.md) throughout; [Rider Android](../../surfaces/rider-android.md) for the delivery-day calls, the planning view, the receipt and the start; the [recipient channel](../../surfaces/recipient-channel.md) for the morning SMS, the optional heads-up and the call; and the [Vendor PWA](../../surfaces/vendor-pwa.md) **for notices and instructions** — a Vendor sees why its parcel is held, with the recipient's name, and may supply a corrected or alternative contact, **which Ops applies**. A run itself spans vendors and is never vendor-visible.

**Out of scope:** everything past the rider starting the run. §24.8 draws the line: *"for doorstep work, dispatch does not equal delivery."* The `NEXT_STOP` and `DOORSTEP` checkpoints, OTP, payment at the door, proof and additions to a departed run belong to `SLICE-003`.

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

§45.1 requires the Product Owner to **demonstrate the normal and material exception paths**. Two things are shown, and neither replaces the other:

- **The API smoke check (S1 to S8)**, a technical check of the core path through the platform's own operations at the end of task D3 ([acceptance record §1.0](../planning/SLICE-002-ACCEPTANCE.md#10-the-first-demonstration-the-d3-smoke-check-at-the-api)).
- **The integrated walk** on the real screens and the rider's handset kit at the close (task E6): the steps below, and [the acceptance record §1](../planning/SLICE-002-ACCEPTANCE.md#1-the-walk-the-demonstration-script-from-a-clean-environment) row by row.

**Normal path**

1. A priced doorstep order enters the confirmation queue at itemization close and, once commercially cleared, the ready pool. **No call is needed to plan it.**
2. Ops opens a draft with it, **beside a `STATION_DROP` stop and an informal-carrier stop**: all accepted on one run, and no order changes state.
3. Ops orders the stops and assigns a rider. The run stays `DRAFT`; the rider reads it as planning work and holds no call yet.
4. Ops releases it for calls after the readiness check: one notification in the rider's app, nothing to a customer.
5. The delivery-morning SMS goes, and **the rider makes the delivery-day call — even where Ops confirmed in advance** — recording each parcel's outcome, and a landmark that reaches the stop.
6. Ops approves the load: every blocker shown together, all or nothing.
7. The rider verifies the parcels and receives that exact list: **the orders are `ASSIGNED`**, the amounts due recorded; no SMS to the rider.
8. The rider starts the run. **The rider — not Ops.** The orders are `OUT_FOR_DELIVERY`.
9. The rider opens the first stop and sees the landmark. *The arrival is `SLICE-003`'s.*

**Exception paths, each of which must be demonstrated** (the acceptance record names every row; these carry the slice)

| Path| What must be seen|
|---|---|
| Fully vendor-paid doorstep order, no call made| **The approval refused, `DISPATCH_NOT_CLEARED`.** Regardless of payer|
| One stop of twenty not confirmed by the rider today, or awaiting Ops| **The whole approval refused.** Ops takes it off and approves nineteen|
| An Ops confirmation and no rider call| The approval refused: Ops's confirmation does not stand in for the rider's|
| A recipient not reached after two attempts 15 minutes apart, one the rider's| Nothing preselected; carried only with Ops's reason, identified as conditional|
| A switched-off phone, a refusal or a fee dispute| Held, with no conditional carry; the Vendor told of a refusal or dispute at once|
| A routine missed call| Nobody is told|
| An instruction received by WhatsApp or telephone| Applied at once by Ops; a replacement number resets the confirmation|
| A date, destination or official number changes after the call| The confirmation resets and the approval is withdrawn|
| A motorcycle reported broken| Release, approval, receipt and start blocked for it; a checked substitute continues without a new dispatch|
| One order's gate closed at approval| **The whole approval refused**, nothing silently dropped, `dispatch.run.rollback` recorded — Ops can tell an attempted approval from none|
| A superseded list acknowledged, or the same receipt sent twice| The first refused; the second returns the same receipt|
| A recall before the start| Only parcels verified back restored; a missing one stays accountable and out of planning|
| A draft not dispatched at the end of its day| Cancelled by the system; its parcels return to the next eligible day; holds kept|
| A draft pickup manifest gains a request and loses a stop| The request judged as at creation; the stop `STOP_REMOVED`, its request back in the pool|
| `STATION_DROP` with ample vendor credit but unpaid fee| Refused. **Credit does not satisfy the outbound gate**|
| Ops attempts to start the run| Refused. Only the rider starts|
| Rider works stop three before stop one, or reorders| Accepted. **The sequence is a plan**|

**The whole-approval row is the demonstration that matters.** Every other row can be reasoned to from the specification. That one requires seeing nineteen good parcels *not* approved because of one bad one — which is the behaviour every instinct argues against, and the one §35.7.5 depends on.

## 7. Readiness path — **one item: approval of its inputs**

Check the predecessor capability, the feature criteria and the contract paths exercised by the demonstration. Resolve real missing product inputs or integrations before the affected implementation or production use. Use the current readiness checklist; document-signing history is not a prerequisite.

## 8. Related

- **Features:** [recipient-confirmation](../../features/dispatch/recipient-confirmation.md) · [delivery-run-build](../../features/dispatch/delivery-run-build.md) · [atomic-dispatch](../../features/dispatch/atomic-dispatch.md) · [pickup-manifest](../../features/pickup/pickup-manifest.md) (adding and taking off a stop of a draft)
- **Depends on:** [SLICE-001](SLICE-001.md) for a priced order · [SLICE-000](SLICE-000.md) for authentication
- **Plan:** [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md), [the slice's own plan](../planning/SLICE-002-IMPLEMENTATION-PLAN.md) and [its acceptance record](../planning/SLICE-002-ACCEPTANCE.md)
- **Hands to later slices:** [the sequence's §4d](../IMPLEMENTATION_PLAN.md#4d-what-the-slice-002-rounds-of-december-2026-hand-to-later-slices), with the detail in [Appendix E of the plan](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-e--obligations-carried-to-other-slices-and-documents)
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

