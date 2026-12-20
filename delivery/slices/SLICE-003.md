# `SLICE-003` — Doorstep delivery and OTP

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.44 (cleaned edition)
> **Date:** 4 October 2026
> **Owns:** the sequence, dependencies and readiness verdict for the doorstep thread
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §25, §19.6, §26.2–26.3, §44, §45
> **Verdict:** **`NOT_READY`**

## 1. Scope

The rider is at the door. This slice covers arrival, payment where due, OTP validation, the successful handover, the failed attempt, and the cash that comes home either way.

**Where it begins.** `SLICE-002` ends when the rider has started the run, recovery before the start included ([its scope](SLICE-002.md#1-scope)); the start itself (`startDeliveryRun`, built by `SLICE-002`) is not this slice's. **This slice begins at the first stop**: its arrival and the door, and every recovery after the start. The first stop's interaction is this slice's own, and so is, **as proposed and not yet confirmed by the owner**, the work added to a run that has already left (the supplementary load, `AC-SLICE-002-68`): [§10](#10-carried-in-from-slice-002-the-owners-rounds-of-december-2026) lists it with the rest that `SLICE-002`'s rounds hand over.

**Surfaces:** [Rider Android](../../surfaces/rider-android.md) throughout — this is the first slice whose **primary** surface is the rider app. [Ops Portal](../../surfaces/ops-portal.md) for the reattempt queue and cash confirmation. The [recipient channel](../../surfaces/recipient-channel.md) carries the OTP. The [Vendor PWA](../../surfaces/vendor-pwa.md) shows outcomes only.

**Out of scope:** the **formal Ops-controlled Return** after a failed delivery where that disposition is chosen (`SLICE-006`, `MSC-DEC-332`) — never triggered by a count — and the **implementation of the live Hubtel adapter** against the real merchant contract (whose owner the owner has not named: `SLICE-004` is the proposal of [Appendix E.0](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e0-the-proposed-owner-of-each-disputed-item), D-02-48). Hub cash reconciliation is **in** scope as specified since C1.1: `recordHubCashCount`, `resolveHubCashVariance` and `recordCashDisposition` are in the dependency set below.

## 2. Where this sits

`SLICE-002` ends with a rider starting a run. `SLICE-003` is what happens at each stop. §24.8 draws the line the other way round: *"for doorstep work, dispatch does not equal delivery."*

**Two hard dependencies:** `SLICE-002` for a dispatched run, and `SLICE-001` for a priced order — the recipient portion must be frozen before anyone can collect it.

## 3. Definition of Ready — *current, re-derived 4 September 2026 at Gate C C1.9*

Apply [definition-of-ready.md](../../standards/definition-of-ready.md) to the bounded task. Scope, contracts, demonstrations and dependencies are retained below. Resolve an actual product or technical gap before implementing the affected path. Historical approval labels and previous readiness assessments are not additional workflow requirements.

## 4. Verdict — *current, re-derived 4 September 2026 at Gate C C1-10*

Specification scope is retained; implementation and verification remain to be performed. Do not infer a passing build, integration or release from this document. Report readiness and results for the specific task being executed.

## 5. What bears on this slice without blocking readiness

| Question| Effect|
|---|---|
| ~~`OQ-092`~~| **Closed 26 August by `MSC-DEC-254`** — the hub's count is not blind.|
| `OQ-048`| The SMS provider contract alone — the OTP parameters are set. Blocks launch, not readiness.|
| `OQ-109`| The live Hubtel merchant contract. Blocks the provider adapter — blocker 2 in §4 — and nothing about the Product architecture|
| `OQ-030`| Visual design, as for every slice|

## 6. Demonstration script

§45.1 requires the Product Owner to demonstrate the normal and material exception paths.

**Normal path**

1. The script begins with a run that its rider has started (`SLICE-002`'s start: the orders are `OUT_FOR_DELIVERY`, no stop has moved). The first stop shows the landmark note captured at confirmation.
2. The rider marks arrival.
3. The order is a redelivery carrying **GH₵55 due — GH₵35 + GH₵20, one `OperationalPaymentDemand`, one prompt.** The recipient approves a Hubtel prompt for **GH₵50** on their own handset; the provider confirms. **A GH₵50 receipt exists, no fee line settles, GH₵5 remains due, and the OTP is refused.** The rider takes **GH₵5 in cash**: a GH₵5 receipt, GH₵5 of custody, and **the demand settles atomically on GH₵55** — GH₵35 and GH₵20, provenance across both receipts.
4. **The rider requests the OTP. It goes to the number on record** — not to the person at the door, if those differ.
5. The recipient reads out the OTP; the rider submits it; the backend validates.
6. The stop closes `DELIVERED`. **The audit event records that an OTP validated and never what it was.**
7. At the hub, the rider opens a `CashHandover` declaring GH₵300.
8. **A hub actor — not the rider — records the hub's confirmed total.** Equal: every custody record reconciles.

**Exception paths, each of which must be demonstrated**

| Path| What must be seen|
|---|---|
| Recipient refuses| **Attempt consumed**, Ops decision queue. **Not terminal**, and no return fee earned yet|
| A reason outside the five seeded defaults| **Accepted where active in the catalogue**; an inactive or wrong-checkpoint code is refused.|
| Senior Ops authorises handover without OTP| Stop `DELIVERED`, `delivery.otp.overridden` **enhanced-audited**. **Payment still settled first**|
| Amount due, OTP requested first| **Refused.** No OTP generated, none sent|
| Fully vendor-paid parcel| **OTP still required.** Payment is skipped; proof is not|
| Rider supplies a different destination number| **The schema has no field for it.** Structural, not validated|
| OTP fails after cash was taken| Stop `FAILED`, `payment_taken` true, **cash still tracked, no refund at the door**|
| Failed stop's parcel not returned at run end| Handover refused, `CUSTODY_NOT_RETURNED`. **No overnight custody**|
| A further trip after a failed physical attempt| **Ops schedules a `Redelivery`** — no ceiling, no automatic Return.|
| Redelivery scheduled for a chargeable recipient-side failure| **GH₵35 + GH₵20 snapshotted, payer recipient**; a Melarc-caused failure bills nobody.|
| Short tender — GH₵50 against GH₵55| **Recorded**: a GH₵50 `CASH` receipt, GH₵50 of custody, **no line settled**, GH₵5 due, handover blocked, the next collection for GH₵5.|
| Hubtel `STATUS_UNKNOWN` on the GH₵55 prompt| **No retry button.** Cash is refused without the Ops duplicate-risk grant and accepted with it, the grant consumed once; a late Hubtel success raises a `FinancialAdjustmentRequired` and settles nothing twice|
| Over-tender| **Accepted**, reconciled as a variance|
| Rider tries to confirm their own handover| Refused|
| Hub confirms a different total| `VARIANCE_OPEN`, **run financially held**, Ops cannot resolve it|
| A `RunCustodyHandover` moves the parcels| **The cash does not move.** The original rider still owes it|
| Ops attempts to close a stop as delivered| Refused. **Ops cannot close a stop**; hub Senior Ops may only **authorise** the OTP fallback the rider requested, and the rider executes|

**The Ops-cannot-close row is the one to watch during the demonstration.** The instinct to add an Ops close — for the rider with no signal, the recipient with a dead phone — is exactly what `MSC-DEC-326` answered deliberately: the rider **requests**, hub Senior Ops **authorises**, the rider executes, and the demand is `SETTLED` first.

**And the cash-survives-handover row is the one nobody would think to test.** `MSC-DEC-246` moves parcels between riders; `MSC-DEC-250` leaves the money with the person. Two decisions a day apart, and the interaction between them appears in neither.

## 7. Readiness path — **one item: approval of its inputs**

Check the predecessor capability, the feature criteria and the contract paths exercised by the demonstration. Resolve real missing product inputs or integrations before the affected implementation or production use. Use the current readiness checklist; document-signing history is not a prerequisite.

## 8. Related

- **Features:** [doorstep-delivery](../../features/delivery/doorstep-delivery.md) · [delivery-failure](../../features/delivery/delivery-failure.md) · [cash-collection](../../features/delivery/cash-collection.md)
- **Depends on:** [SLICE-002](SLICE-002.md) for a started run · [SLICE-001](SLICE-001.md) for a priced order
- **Carried in:** [§10](#10-carried-in-from-slice-002-the-owners-rounds-of-december-2026), what `SLICE-002`'s rounds of December 2026 agreed and left to this slice
- **Feeds:** `SLICE-004` cash reconciliation · `SLICE-006` return-to-vendor
- **Gates:** [definition-of-ready.md](../../standards/definition-of-ready.md) · [definition-of-done.md](../../standards/definition-of-done.md)

## 9. Normative dependencies


> The following paths identify the retained inputs for this slice. Read the portions relevant to the bounded task; these entries do not require historical approval processing.

| Kind| Document| Role|
|---|---|---|
| `standard`| `standards/definition-of-ready.md`| readiness and completion authority|
| `standard`| `standards/definition-of-done.md`| readiness and completion authority|
| `feature`| `features/delivery/doorstep-delivery.md`| implementation input|
| `feature`| `features/delivery/delivery-failure.md`| implementation input|
| `feature`| `features/delivery/cash-collection.md`| implementation input|
| `surface`| `surfaces/rider-android.md`| interaction contract|
| `surface`| `surfaces/ops-portal.md`| interaction contract|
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
| `slice_predecessor`| `delivery/slices/SLICE-002.md`| real predecessor — for a started run|
| `slice_predecessor`| `delivery/slices/SLICE-001.md`| real predecessor — for a priced order|


<!-- NORMATIVE-EXCLUSIONS:BEGIN -->

**Deliberately excluded, and why.** A dependency graph is defined as much by what it refuses as by what it lists:

- `SLICE-004`, `SLICE-006` — this slice **feeds** them. They come after and depend on it, not the reverse

<!-- NORMATIVE-EXCLUSIONS:END -->

## 10. Carried in from SLICE-002: the owner's rounds of December 2026

> **Recorded 14 December 2026 from the Product Owner's Rounds 1 to 6 (13 and 14 December 2026), as [the `SLICE-002` plan](../planning/SLICE-002-IMPLEMENTATION-PLAN.md) audited them; checked against its Appendix E and completed on 20 December 2026.** This section widens nothing and decides nothing: it names what `SLICE-002` agreed and does not build, so that this slice's plan starts from it. **The detail, the round and what `SLICE-002` leaves ready are in [the plan's Appendix E](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-e--obligations-carried-to-other-slices-and-documents), which owns each obligation; the last column names the section of each**; the open decisions are in its §9 (D-02-29, D-02-43, D-02-44, D-02-48, D-02-51, D-02-55). **A row marked *proposed*, *contested* or *open* is unresolved: *proposed* repeats what the plan's [E.0](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e0-the-proposed-owner-of-each-disputed-item) proposes and the owner has not confirmed (D-02-48), and none of it is a decision.**

| Obligation | Round | What `SLICE-002` leaves ready | Plan |
|---|---|---|---|
| **The NEXT-STOP call**: the replacement rider introduces themselves; a failed pre-dispatch or NEXT-STOP call alone consumes no attempt and no redelivery fee; a callback while nearby may be taken (`AC-SLICE-003-24`, the second chance of `AC-SLICE-002-32`) | R1 §1.1 d, §1.2 | The conditional carry and its reasons; the closed pre-dispatch checkpoint | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **A missed-contact skip resumed while the rider is still nearby**, after live contact, with the parcel aboard; refusals, new restrictions and qualifying failures cannot use it (`SKIPPED` is terminal today and the surface's `next-stop-recovery` row, R15 of [the Ops page rows](../../surfaces/ops-portal.md#e1-the-page-and-action-rows-for-the-owners-approval-d-02-23), which names this slice, must be reconciled with it) | R3 §3.4·9 | The stop's guard, which this slice restates, and the skip snapshot | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **A replacement number given after the receipt**: `correctOrderRecipient` is refused after dispatch (`order_dispatched`), so the case is handled here; the rider's card shows the original and the current number; the OTP goes to the official number only; **`MSC-DEC-384`'s three live calls apply to the new number** | R5 §5.2 (D-02-29, D-02-51) | The instruction record and the refusal | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **The cross-checkpoint exception queue** (NEXT-STOP and doorstep contact failures): its own key, reusing the contact record and the caller marker; it is R5 of [the Ops page rows](../../surfaces/ops-portal.md#e1-the-page-and-action-rows-for-the-owners-approval-d-02-23), which names this slice as its owner and which `SLICE-002` builds none of | R6.2 | The caller marker and the contact record | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution), [E.12](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e12-the-round-6-screens-and-the-work-each-one-carries-to-other-slices) |
| **The handover override** is never triggered by a number change; the OTP goes to the recorded number alone and a recipient may forward it | R1 §1.5 | The additional contacts | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **The door's request of a location change** (`requestDeliveryLocationChange`; `AC-SLICE-003-29` amended: the rider **records** the date and the system applies it only by rule) and **in-run postponement and relocation** | R2 §2.2, §2.4 | The request table and Ops's decision, the pre-dispatch rules | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **Doorstep collection**: exact cash and change, the Receive MoMo payment, mixed and third-party payments, the unresolved-attempt rule across rider and Ops, the windows, the classifications and the outage rule; the rider's live money view (`AC-SLICE-003-14` is started by `SLICE-002`'s dispatch facts) | R4 §4.3 | The dispatch facts written at the receipt | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution), [E.2](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e2-slice-004--delivery-fee-payment-and-reconciliation-and-the-cash-owner-contested-with-slice-003) |
| **Partial transfer between riders during a run**, with the exact parcels, the cash staying with its collector and a recovery by another rider or a spare; `run_custody_handover` is pickup-only today | R4 §4.4.2, §4.4.3 | The stop's one live claim; the supplementary addition | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **Additions to a run that has already left (D4)**, *proposed* for this slice: the operations `addSupplementaryDeliveryStops` and `acknowledgeSupplementaryLoad` (names proposed; neither is in the contract), `AC-SLICE-002-68` (the identifier is kept and never reused) and the acceptance record's walk rows X62, X63 and X101. Ops approves **only independently eligible work due today** (never a parcel held after missed contact that day, a hold, an unresolved fee dispute or work another rider returned at its final return), recorded apart while the original list stands; the rider verifies and accepts the added parcels **once** and makes the delivery-day calls for them before leaving: four outstanding deliveries become seven, **a repeated acceptance (the rider's retry) adds nothing**, a failed release leaves the run and its original departure as they were, parcels the hub already received stay received and the cash with the rider stays as it was (GHS 140 in the round's example). **The check repeated when deliveries are added at the hub (R4 §4.4.4 decision 6) was chosen as option B and the wording of B is unavailable: it is not reconstructed here, and the carried work does not decide its scope until the owner states it (D-02-44).** | R3 §3.5, R4 §4.4.3, §4.4.4, R6.4 | D1's approval record and D2's receipt and amount records | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution), [E.12](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e12-the-round-6-screens-and-the-work-each-one-carries-to-other-slices) |
| **The return workspace of Round 6.4**: the partial receipt of verified references of undelivered returns, the remaining holder and the reason for each concluded delivery; **a parcel the hub already received stays received**; **three independent reconciliations (pickups, returns, money), none settling another and none closing the day**; cash read-only mid-run. **Whose workspace it is, and the owner of the cash handover (this slice or `SLICE-004`), are open**: this slice is the plan's *proposed* owner of the workspace's shell (D-02-55(b)), of the intermediate delivery hand-ins and of the incident control after the start, while the final return's money (the declaration, the receiver's independent cash count, a pending transfer that creates no debt, Finance's verification, the three reconciliations; the acceptance record's walk row X102) goes to the cash owner, Finance's verification being `SLICE-004`'s; how its fleet return, incident handling, field transfers, variance resolution and day closure are shared out is E.12's | R6.4 (D-02-43, D-02-55) | The supplementary addition's idempotent acceptance; the dispatch facts | [E.0](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e0-the-proposed-owner-of-each-disputed-item), [E.2](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e2-slice-004--delivery-fee-payment-and-reconciliation-and-the-cash-owner-contested-with-slice-003), [E.12](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e12-the-round-6-screens-and-the-work-each-one-carries-to-other-slices) |
| **Late completion** recorded apart from a failure; a rider still out at the cutoff stays visible; no automatic compensation | R2 §2.5 | The holding area's Melarc-miss entry | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **`MSC-DEC-384`** (three live phone calls before an OTP) against **a parcel that left on two unanswered attempts**, or on a `NO_ANSWER` Ops kept: whether the accepted risk still holds for it is **open** (D-02-29; [the recipient channel](../../surfaces/recipient-channel.md) says so too) | R1 §1.2 | The attempts and their times | [E.1](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e1-slice-003--doorstep-delivery-otp-failure-and-stop-execution) |
| **The recipient's notices of a delivery and of a failed attempt** (master §20.3) and, *proposed*, **the customer's notice of a changed commitment, a delay or a redelivery, and of a decided location change, after the start** (before the start it is `SLICE-002`'s, marked by the writer of the revision and sent by the lane that sends its delivery-morning SMS; D-02-48 asks the owner). The routine *out for delivery* SMS is withdrawn and no slice builds it | master §20.3; R5 §5.3 | `SLICE-002`'s commitment-revision events | [E.11](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e11-the-messages-of-rounds-5-and-6-and-where-each-is-built) |
| **Road expenses** (the approval before every spend, several funding sources for one purchase, a personal expense reimbursed once, evidence for each): **who owns it is contested**: this slice's criteria label the claim and its approval (`AC-SLICE-003-38` to `-42`, `createRoadExpense`) while the sequence puts fuel and maintenance in `SLICE-011`. The category limits are the owner's and none is approved | R4 §4.3.5, §4.3.5A, §4.3.6A | The readiness record that names the day's bike and rider | [E.3](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e3-the-expense-owner-slice-011-by-the-sequence-table-slice-003-by-the-criterias-labels-contested) |
| **A rare overnight custody of a motorcycle and parcels** by a rider who cannot get back (the next morning's receipt; the rider stays the recorded holder): [the master specification's note at §25.4](../../PROJECT_MASTER_SPECIFICATION.md#254-custody-after-an-unsuccessful-attempt) says it amends the custody rules together, which is this slice's, while the plan's E.2 lists it among day closure with `SLICE-004`: **who owns it is open** (D-02-48) | R4 §4.3.6C | none | [E.2](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e2-slice-004--delivery-fee-payment-and-reconciliation-and-the-cash-owner-contested-with-slice-003) |
