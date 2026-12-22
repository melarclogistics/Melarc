# `SLICE-001` — Pickup request through hub itemization

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.35
> **Date:** 29 October 2026
> **Owns:** the scope, readiness verdict and demonstration script for the proving slice
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §21, §22, §23, §44, §45

## 1. Scope

A parcel from **the sender's booking to a priced, itemized Order** — the spine of the product, and the thread every other slice depends on.

| Feature| Criteria|
|---|---|
| [pickup-request](../../features/pickup/pickup-request.md)| 20|
| [pickup-manifest](../../features/pickup/pickup-manifest.md)| 14|
| [pickup-collection](../../features/pickup/pickup-collection.md)| 11|
| [pickup-failure](../../features/pickup/pickup-failure.md)| 7|
| [hub-intake](../../features/hub/hub-intake.md)| 13|
| [itemization](../../features/hub/itemization.md)| 15|
| **Total**| **80**|

**Surfaces:** [Ops Portal](../../surfaces/ops-portal.md): the slice is accepted at API and Ops Portal level. The [Vendor PWA](../../surfaces/vendor-pwa.md) and [Rider Android](../../surfaces/rider-android.md) halves are verified at API level only, as `SLICE-000`'s are, and the two clients are their own slices, `SLICE-015` and `SLICE-016` (placeholder numbers; [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §3). The [recipient channel](../../surfaces/recipient-channel.md) is touched only for the ad-hoc handshake SMS.

**Out of scope:** recipient confirmation, dispatch, delivery, payment collection, settlement, returns, and the Vendor PWA and Rider Android app screens (`SLICE-015`, `SLICE-016`): the criteria stay in this slice, and only the proof of their client halves moves there. The slice ends when the intake closes.

## 2. Why this thread was chosen

Three reasons, all of which held:

1. **It touches every surface**, so it exercises the whole document set rather than one corner.
2. **It has no `DECISION_NEEDED` blocker** — the only product question in its path, `OQ-054`, was closed by `MSC-DEC-194` on 16 August.
3. **It is the spine.** Every later slice depends on an Order existing and being priced.

## 3. Definition of Ready — assessed 17 August 2026

Apply [definition-of-ready.md](../../standards/definition-of-ready.md) to the bounded task. Scope, contracts, demonstrations and dependencies are retained below. Resolve an actual product or technical gap before implementing the affected path. Historical approval labels and previous readiness assessments are not additional workflow requirements.

## 4. Verdict

Specification scope is retained; implementation and verification remain to be performed. Do not infer a passing build, integration or release from this document. Report readiness and results for the specific task being executed.

**Readiness check of 28 October 2026: `NOT_READY` as a complete vertical slice** ([the check](../planning/SLICE-001-READINESS-CHECK.md)). It found the specifications in disagreement, the contract not yet describing the slice, capabilities no slice supplies, two client applications that do not exist, and criteria that fail the quality gate. The Product Owner decided on 29 October 2026 which text governs, the launch-fee seed, the order of the count and the handshake, the reason catalogue, the operations to build, the grants and the launch prices, and that the Vendor PWA and the Rider Android app get their own slices (`SLICE-015`, `SLICE-016`), this slice being accepted at API and Ops Portal level; the master specification is version 1.16. [The plan](../planning/SLICE-001-IMPLEMENTATION-PLAN.md) stages the work in nine stages with a gate each (0 to 7 and 10; the clients' Stages 8 and 9 left it), and records every decision and what is still awaited (§10, §11). Completion of this slice is reserved for the point at which every required criterion is met at API and Ops Portal level; a criterion's Vendor or Rider client half is proved in `SLICE-015` or `SLICE-016`.

## 5. What would make it `READY`

Before implementing the priced pickup flow, establish the identity foundation and the hub pricing-configuration path described in [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §4a (decided 29 October 2026: a bounded launch-fee seed). Preserve outstanding evidence-storage and provider requirements in their owning documents. Apply the readiness checklist to the actual task. What is still awaited is listed in [the plan's section 10](../planning/SLICE-001-IMPLEMENTATION-PLAN.md#10-owner-resolutions--the-status-of-every-item).

## 6. Demonstration script

§45.1 requires the Product Owner to **demonstrate the normal and material exception paths**. This is what that demonstration must cover — and each line is a rule that would otherwise be plausible to get wrong.

A step or row marked *(Vendor PWA)* or *(Rider app)* is performed in that client. This slice demonstrates it at API level, with that actor's own credentials; the client demonstrates it in `SLICE-015` (Vendor PWA) or `SLICE-016` (Rider app).

**Normal path**

1. Ops creates a pickup request for a registered vendor: 3 packages, Tuesday, recipient pays. **An indicative estimate appears — base fee × 3, labelled provisional**. It is not a quote. **A declared value above GH₵500 requires the cap acknowledgement here, at booking** — not at itemization, which is after custody.
2. Ops confirms it. It joins the unmanifested pool.
3. Ops builds a manifest, orders the stops manually, assigns a rider. **Vendor self-cancellation closes at this moment.** *(Vendor PWA)*
4. Ops dispatches. The rider is notified; **the run has not started.**
5. The rider starts the run and works the stops out of order. *(Rider app)*
6. At a stop the rider records 3 collected; the vendor enters the code in the portal. **The channel records `PORTAL`, not nothing.** *(Rider app, Vendor PWA)*
7. The rider submits the hub handover with the pre-filled count, **corrected before submission**. *(Rider app)*
8. A receiver opens the intake. **The rider-declared count is nowhere in the response.**
9. The receiver submits the physical count. **The comparison is revealed for the first time.**
10. Ops itemizes 3 parcels into 3 Orders, **selecting a size class for each**. The server calculates the price; the client sends neither a price nor a zone. **The chosen class and the officer who chose it are recorded.**
11. One parcel is bound for Kumasi. Ops transcribes the carrier's waybill charge. **The server applies the hub margin and the size surcharge — the client cannot touch either.**
12. Ops closes the intake against the **hub** count.

**Exception paths, each of which must be demonstrated**

| Path| What must be seen|
|---|---|
| Single-package self-booking *(Vendor PWA)*| Refused, `PICKUP_MINIMUM_NOT_MET`|
| Corridor delivery off its batch day| **Priced at GH₵70, not refused.** The off-day trip is a real service|
| Large parcel delivered in Accra| **GH₵35 flat — no size surcharge.** The inverse of what §35.6.9 says|
| Large parcel to Kumasi| Carrier cost + margin **+ GH₵30**. The only mode the surcharge touches|
| Outside-Accra order, hub margin unset| **Refused, not priced at cost** (`MARGIN_NOT_CONFIGURED`)|
| Itemization with no size class chosen| Refused (`SIZE_CLASS_REQUIRED`). There is no default|
| Address corrected within the same service area| **No repricing workflow fires.** Nothing changed|
| One-package exception| **Any holder of `pickup.exception.approve`** approves — every Ops Staff member, Senior Ops and Platform Admin (Product Owner, 29 October 2026); never a vendor, and never the requester (a Platform Admin excepted). Recipient details become mandatory. **The GH₵20 pickup fee applies anyway** — approval does not waive it|
| Booking past the hub cutoff| **Confirms** and queues for Ops review. **No error**|
| Short collection *(Rider app)*| `PARTIALLY_COLLECTED` with a reason, and **office flagged at that moment**|
| Zero collection *(Rider app)*| Routed to failure. **No completed stop, no handover**|
| Portal down at the door *(Rider app, Vendor PWA)*| SMS fallback to the **registered number only**, logged|
| Vendor merely busy *(Rider app)*| **No fallback.** 10-minute wait, then the ordinary failure flow|
| Declaration 10, physical 9| Closure requires **9** orders. The 10 survives as discrepancy history|
| Damage on a matching count| Recordable. `MATCH` variance, `DAMAGED` condition, senior review|
| An order in `PAYMENT_REQUIRED`| **Counts toward parity.** The intake still closes|
| Two receivers on one intake| One wins; the other sees `STATE_CONFLICT`, not silent overwrite|
| Vendor views the closed intake *(Vendor PWA)*| Summary only. **No blind count, no declaration, no evidence, no adjudication**|

## 7. Test obligations

Per [engineering-standards.md](../../standards/engineering-standards.md) §3. Two carry unusual weight here:

- **Negative-access tests at all five §37.6 surfaces** — query, export, notification, file, API. The vendor-visibility boundary at §22.9 is the sharpest case: an export that leaks a blind count fails even if the API does not.
- **Invalid transitions**, not only valid ones. A transition table with no negative tests is untested.

## 8. Related

- **Plan:** [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md)
- **Carried in:** [§10](#10-carried-in-from-slice-002-the-owners-rounds-of-december-2026), what `SLICE-002`'s rounds of December 2026 change or add here
- **Features:** the six at §1
- **Surfaces:** the three at §1
- **Gates:** [definition-of-ready.md](../../standards/definition-of-ready.md) · [definition-of-done.md](../../standards/definition-of-done.md)

## 9. Normative dependencies


> The following paths identify the retained inputs for this slice. Read the portions relevant to the bounded task; these entries do not require historical approval processing.

| Kind| Document| Role|
|---|---|---|
| `standard`| `standards/definition-of-ready.md`| readiness and completion authority|
| `standard`| `standards/definition-of-done.md`| readiness and completion authority|
| `feature`| `features/pickup/pickup-request.md`| implementation input|
| `feature`| `features/pickup/pickup-manifest.md`| implementation input|
| `feature`| `features/pickup/pickup-collection.md`| implementation input|
| `feature`| `features/pickup/pickup-failure.md`| implementation input|
| `feature`| `features/hub/hub-intake.md`| implementation input|
| `feature`| `features/hub/itemization.md`| implementation input|
| `surface`| `surfaces/ops-portal.md`| interaction contract|
| `surface`| `surfaces/vendor-pwa.md`| interaction contract|
| `surface`| `surfaces/rider-android.md`| interaction contract|
| `surface`| `surfaces/recipient-channel.md`| interaction contract — touched only for the ad-hoc handshake SMS|
| `contract`| `contracts/openapi.yaml`| interface and state authority|
| `contract`| `contracts/domain-model.md`| interface and state authority|
| `contract`| `contracts/state-machines.md`| interface and state authority|
| `contract`| `contracts/permissions.md`| interface and state authority|
| `contract`| `contracts/settings.md`| interface and state authority|
| `contract`| `contracts/audit.md`| interface and state authority|
| `contract`| `contracts/errors-and-enums.md`| interface and state authority|
| `slice_predecessor`| `delivery/slices/SLICE-000.md`| real predecessor — build dependency: this slice cannot run against an unauthenticated system. §44 assesses specification rather than buildability, so it is not a readiness criterion|


<!-- NORMATIVE-EXCLUSIONS:BEGIN -->

**Deliberately excluded, and why.** A dependency graph is defined as much by what it refuses as by what it lists:

- `delivery/IMPLEMENTATION_PLAN.md` — sequencing and priority authority, **not an implementation input**. Nothing in it must be true for this slice to be built correctly
- `contracts/data-scope-registry.md` — precondition A says **all seven**, and this slice was assessed on 17 August, before `MSC-DEC-298` made the registry the eighth contract. It is not named anywhere in this slice's current sections
- **SLICE-014 is an integration dependency with no slice document yet.** Resolve the hub fee-configuration path described in the Implementation Plan §4a before demonstrating the priced pickup flow.

<!-- NORMATIVE-EXCLUSIONS:END -->

## 10. Carried in from SLICE-002: the owner's rounds of December 2026

> **Recorded 14 December 2026 from the Product Owner's Rounds 1 to 6 (13 and 14 December 2026), as [the `SLICE-002` plan](../planning/SLICE-002-IMPLEMENTATION-PLAN.md) audited them; checked against its Appendix E and completed on 20 December 2026.** `SLICE-001` is not closed, and these items change what it built or what it will build. **This section widens nothing, builds nothing and decides nothing**: it names the items so that the closure and the addendum start from them. The detail and the round are in [the plan's Appendix E](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-e--obligations-carried-to-other-slices-and-documents) (E.9, E.10, E.11 and E.12; the last column names the section of each), which owns each obligation; the open decisions are in its §9. **What is marked *proposed* is the plan's proposal and the owner has not confirmed it (D-02-48).**

| Item | Round | Where in the plan |
|---|---|---|
| **A supplementary pickup assignment after departure**, the dispatched manifest preserved and the addition acknowledged by the rider; the rider **calls the Vendor before every pickup**; an insufficient-space report with Ops's options and **the reassignment of one stop** while the first rider continues (`AC-SLICE-001-108` is an unapproved draft, and releases a claim only for `RUN_CUT_SHORT`); **a parcel taken off or held for capacity leaves the remainder as a linked task** (`AC-SLICE-001-108`) | R3 §3.5, §3.6·4, 5 | [E.9](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e9-the-pickup-family-booking-and-pricing-a-slice-001-addendum-slice-001-is-not-closed-and-these-change-what-it-built) |
| **An intermediate receipt at the hub** of collected parcels while the run stays open: **a partial receipt moves only the physically verified references, shows the remaining holder and keeps the reason for each concluded delivery**, and parcels already received stay received (`AC-SLICE-001-45` blocks a handover until every stop is terminal; `run_custody_handover` is once for a run). **Pickup hand-ins stay this slice's; the single acceptance of an addition to a *delivery* run (D4, the supplementary load) travels to `SLICE-003`** ([§10 of its document](SLICE-003.md#10-carried-in-from-slice-002-the-owners-rounds-of-december-2026), *proposed*) | R3 §3.5, R4 §4.4.4, R6.4 | [E.9](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e9-the-pickup-family-booking-and-pricing-a-slice-001-addendum-slice-001-is-not-closed-and-these-change-what-it-built), [E.12](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e12-the-round-6-screens-and-the-work-each-one-carries-to-other-slices) |
| **Booking**: a question for an unusually large, heavy or special parcel; **nine kinds of goods declined**; the **bulky exception** (a surcharge band quoted after collection, Senior Ops approval for each bulky parcel, the payer's agreement, a declined quote holding the parcel). *The surcharge schedule is the owner's and open.* **Unresolved with it**: the master specification applies a size-class surcharge only outside the service area and a flat one regardless of size elsewhere (the plan corrects the rounds' wording *flat rates by size*), and the booking's electronics evidence fields do not permit what the list of declined goods declines | R3 §3.6 | [E.9](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e9-the-pickup-family-booking-and-pricing-a-slice-001-addendum-slice-001-is-not-closed-and-these-change-what-it-built) |
| **The location model**: `latitude` and `longitude` are built into the shared `Location` and accepted by this slice's code, while Round 3 removes them from the proposed model (a change to this slice's contract and to stored places); a Maps search name and a GhanaPost code are added | R3 §3.3 | D-02-46 |
| **Two changes to built operations**: the pickup's dispatch and start refuse a **blocked** motorcycle (recommended yes for the block, no for the check-in), and **`correctOrderRecipient` gains an optional link to the instruction that asked for it**; each is shown to the owner with its task | R4 §4.4.1; R5 §5.2 | D-02-37(f), D-02-27 |
| **The heads-up SMS**: `heads_up_sms_enabled`, the global switch sent at the itemization close, becomes **a flag for each delivery zone read by `SLICE-002`'s lane**; **nothing of this slice's itemization close changes**; the flag's storage and administration are `SLICE-014`'s (*proposed* as its one owner) and the words' `SLICE-010`'s | R5 §5.3 | D-02-52; [E.11](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e11-the-messages-of-rounds-5-and-6-and-where-each-is-built) |
| **The hub's physical counts**, the missing-parcel incident and the handwriting of the order reference at hub processing (no slice owns them: [E.0](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e0-the-proposed-owner-of-each-disputed-item) *proposes* `SLICE-006` for the counts and the investigation, and the hold of a missing or damaged parcel is `SLICE-002`'s) | R1 §1.7, R4 §4.2 | [E.10](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e10-the-hubs-custody--no-slice-owns-it-d-02-48), D-02-48 |
| **The planner's read of a rider's pickup obligations** for the day, shown beside the delivery load (a read through a definer function, never a rule), and the combined itinerary of one rider's pickups and deliveries (the read is built by `SLICE-002`; the itinerary and the pickup-side reassignment are this addendum's) | R6.1, R3 §3.5 | [E.9](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e9-the-pickup-family-booking-and-pricing-a-slice-001-addendum-slice-001-is-not-closed-and-these-change-what-it-built), [E.12](../planning/SLICE-002-IMPLEMENTATION-PLAN.md#e12-the-round-6-screens-and-the-work-each-one-carries-to-other-slices) |
