# `SLICE-008` — Vendor administration

> **Status:** DRAFT SPECIFICATION — written 29 November 2026 for the Product Owner's review; implementation has not started
> **Version:** 0.1
> **Date:** 29 November 2026
> **Owns:** the scope, readiness verdict and demonstration script of vendor administration
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §18.2, §29, §35.12, §36.12, §44, §45

## 1. Scope

How a registered vendor comes into existence, keeps its standing and leaves it: **created by Ops, approved or rejected by a different person, given or refused the account allowance by Platform Admin, suspended with its work held and located, reactivated or terminated, with its saved pickup locations managed.** `SLICE-000` seeded a vendor for a demonstration and `SLICE-001` built the pickup on a seeded vendor; this slice is how a hub gets a real one without database access (the Product Owner's decision of 5 November 2026, [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §3).

| Feature| Criteria|
|---|---|
| [vendor-onboarding-and-allowance](../../features/vendor/vendor-onboarding-and-allowance.md)| 14 (`AC-VENDOR-01` to `-14`)|
| [vendor-suspension](../../features/vendor/vendor-suspension.md)| 19 (`AC-VSUSP-01` to `-19`)|
| [vendor-pickup-locations](../../features/vendor/vendor-pickup-locations.md)| 11 (`AC-VLOC-01` to `-11`)|
| **Total**| **44**|

**Operations of the contract this slice builds** (all are in [openapi.yaml](../../contracts/openapi.yaml); none is built): `createVendorOrganization`, `decideVendorOrganization`, `enableVendorAllowance`, `disableVendorAllowance`, `suspendVendor`, `reactivateVendor`, `terminateVendor`, `decideHeldParcelDisposition`, `escalateHeldParcel`, `listSecurityRiskHolds`, `openSecurityRiskHold`, `clearSecurityRiskHold`, `createVendorPickupLocation`, `updateVendorPickupLocation`, `setDefaultVendorPickupLocation`, `deactivateVendorPickupLocation` and `getVendorOperationalEligibility` (17). Already built and **reused, not rebuilt**: the vendor account reads, the credential re-issue and recovery and the setup (`SLICE-000`), and `listVendorPickupLocations`, which the pickup request reads (`SLICE-001`).

**Surfaces:** the [Ops Portal](../../surfaces/ops-portal.md): the slice is accepted at API and Ops Portal level, as `SLICE-001` was. The saved locations are also the **vendor's own** to manage (`vendor.pickup_location.manage`, own vendor): that half is verified at API level with the vendor's own credentials and its screen is `SLICE-015`'s (the Vendor PWA). The vendor is a party to nothing else here: [§29.1](../../PROJECT_MASTER_SPECIFICATION.md) forbids exposing this as tenant administration. The Rider app is not a party.

**Out of scope, and why.**

- **Reapplication, duplicate detection, the business-verification evidence set and promotion of a saved ad-hoc sender to a vendor** — [§18.2](../../PROJECT_MASTER_SPECIFICATION.md) names them downstream; `MSC-DEC-397` decided that a rejected vendor reapplies as a new record.
- **Offboarding retention** — `OQ-028` (qualified legal input).
- **The return-to-vendor disposition of a held parcel as a completed return** — the return record, its fee and its OTP closure are `SLICE-006`'s; see decision D-08-02 below.
- **The notifications** that §29.6 requires on a return or an escalation — `SLICE-010`; the obligation is recorded, as the feature says.
- **§29.8's searchable profile** and the statements, payments and exposure it lists — downstream by the section's own words, and `SLICE-007`, `SLICE-011` and `SLICE-012` for the figures. A vendor's `OVERDUE` standing is written by the statement slices, not here.
- **Blocking an individual or ad-hoc sender** (`vendor.sender_block.create`, the `AdHocSenderBlock` entity): the key and the entity exist and **no operation does**; decision D-08-09.

## 2. Why this thread

1. **It removes the last database-only step of setting up a hub.** Every slice after it can start from a vendor that Ops made and Senior Ops approved.
2. **Most of the contract is already written** — seventeen operations, three feature documents with 44 criteria, the permission keys, the audit events and the settings — so the work is mostly building and proving, and the open items are few and named.
3. **It reuses what `SLICE-000` and `SLICE-001` proved**: the maker-checker of a staff identity, the setup grant and its delivery, the account lock, the blind-record discipline, and the pickup request's reads of the saved locations.

## 3. Definition of Ready — assessed 29 November 2026

Apply [definition-of-ready.md](../../standards/definition-of-ready.md) to the bounded task. The assessment below is a **reading of the documents and the code on 29 November 2026; no test was run**.

| Area | Finding |
|---|---|
| Scope and criteria | Present: 44 criteria in three features, each with its governing section. |
| Contract | The operations, permissions, audit events and settings exist. **Three state machines are in the deferred set** (`VendorOrganization`, `VendorAccountAllowance`, `VendorSuspensionHold`, [state-machines.md](../../contracts/state-machines.md) §14, `OQ-132`), and §1.1 of that document says a state set without its transition table is incomplete for implementing transitions: **the tables are written by the plan's task S8.2 and are then the current specification**, which the Product Owner reviews (historical signature bookkeeping is not part of development, §1.1). |
| Code | `vendor_organization`, `vendor_account`, `vendor_credential` and `registered_device` exist (migration `0034`), with `vendor_pickup_location` and `vendor_financial_standing` (`0045`); **no table exists** for the allowance, the suspension hold or the security hold. Only the seeded bundles' `vendor.organization.approve` and `vendor.pickup_location.manage` are granted: **the other keys are in no bundle**. |
| Ops Portal | There is **no page inventory** for vendor administration (`OQ-030`): [the Ops surface document](../../surfaces/ops-portal.md) lists the vendor accounts of `SLICE-000` only. The plan drafts it in S8.3 for the Product Owner's approval. |
| Dependencies | `SLICE-000` (built). `SLICE-001`'s booking reads the vendor's standing and its saved locations; whether it reads the derived eligibility is checked in S8.1. |
| **Order of the sequence** | **Three criteria name states and records that exist only in later slices.** After `SLICE-001` an order can only be `AWAITING_RECIPIENT_CONFIRMATION` (the fulfilment machine's first state, entered when an intake closes): `READY_FOR_DISPATCH` and `ASSIGNED` are `SLICE-002`'s, `OUT_FOR_DELIVERY` is `SLICE-003`'s, and the **`ReturnRecord`** that `AC-VSUSP-17` commits is `SLICE-006`'s. `AC-VSUSP-04` (an item out for delivery, held at rider custody) and `AC-VSUSP-09` (a hold whose custody is a rider's run) can be proved here only on **orders the test kit arranges in those states** (*fixture verified*, as `SLICE-001` named such evidence), and **`AC-VSUSP-17` cannot be met here at all**: it is named as owed to `SLICE-006` and is never counted as evidenced. The Product Owner decides (D-08-01, D-08-02). |

## 4. Verdict

Specification scope is retained; implementation and verification remain to be performed. **Not `READY` as a complete slice today**, for four findings the plan resolves at its Stage 0 and two the owner decides first: the three untabled machines (`OQ-132`), the missing page inventory (`OQ-030`), the bundles that hold none of the new keys, and, for the owner, what "non-terminal work" a suspension holds at this place in the sequence (D-08-01) and whether the return disposition is built now or with `SLICE-006` (D-08-02). **Until the owner answers, 43 of the 44 criteria can be met here and `AC-VSUSP-17` is owed.** [The plan](../planning/SLICE-008-IMPLEMENTATION-PLAN.md) stages the work, records every decision it needs and what is still awaited. Do not infer a passing build, integration or release from this document.

## 5. What would make it `READY`

The Product Owner's answers to D-08-01 and D-08-02, and a review of the three tables of S8.2 and of the inventory of S8.3. The first two change what is built; the last two are written by the plan's first stage and cost the owner a review, not a design.

## 6. Demonstration script

§45.1 requires the Product Owner to **demonstrate the normal and material exception paths**. Steps marked *(Vendor PWA)* are performed at API level with the vendor's own credentials here.

**Normal path**

1. Ops (a hub's `Ops Staff`) creates a vendor: legal name, contact, responsible hub, a recovery channel. **One act makes the organisation and its shared portal account; the account has no secret and nobody types one.** The vendor is `PENDING_SENIOR_OPS_REVIEW` and cannot sign in.
2. **The creator tries to approve it and is refused** (`SELF_APPROVAL_FORBIDDEN`); a Platform Admin creator is the stated exception.
3. Hub Senior Ops of **another** hub tries and is refused; Senior Ops of the vendor's hub approves and chooses the channel. **The vendor is `ACTIVE`; exactly one setup grant is issued to the channel the approver chose; the allowance is still `DISABLED_PREPAYMENT_ONLY`.**
4. The vendor sets its own secret from the grant and signs in. *(Vendor PWA)* **No administrator ever saw the secret.**
5. Platform Admin enables the allowance with a recorded reason. **Senior Ops cannot, in either direction.** The derived eligibility reads *may book; prepayment not required*.
6. The vendor (or Ops for it) saves two pickup locations: **the first is the default; the second is not.** Ops moves the default in one act. A deactivated location cannot be the default. *(Vendor PWA)*
7. Ops books a pickup for the new vendor on its saved location; **editing the location afterwards does not rewrite the booked request.**
8. Senior Ops suspends the vendor citing one of the four grounds and a reason. **The login is blocked, live sessions end, every non-terminal item is held and says where it is, and nothing is charged, reversed or repriced.**
9. Senior Ops continues a hold with a reason; **it has no end date.** Reactivation, by an authority at least as high as the suspender's, **resumes every held item in one act and does not restore the allowance.**
10. Platform Admin terminates a suspended vendor with no hold still `HELD`; **the debt is not touched, and the account's recovery requests and setup grants end in the same transaction.**

**Exception paths, each of which must be demonstrated**

| Path| What must be seen|
|---|---|
| Rejection without a reason| Refused, `REASON_REQUIRED`; the record stays pending|
| Rejection with a reason| `REJECTED`, terminal, readable, no grant issued; **reapplying is a new record**|
| Decision on a record not pending| `STATE_CONFLICT`|
| Allowance call with no reason| `REASON_REQUIRED`|
| Disabling an allowance with confirmed orders and obligations| **Nothing is repriced or reversed**; later vendor portions need payment before dispatch|
| A grounds value outside the four| `VALIDATION_FAILED`|
| Suspending a suspended vendor| `STATE_CONFLICT`|
| Hub Senior Ops disposing of an item accountable to another hub| `PERMISSION_DENIED`; **the disposition is scoped by the accountable hub, not by where the parcel is**|
| Hub Senior Ops escalating a held item| `PERMISSION_DENIED`; Platform Admin only|
| Reactivating a Platform Admin's suspension as Senior Ops| Refused; **symmetric or higher**|
| Terminating with a hold still `HELD`, or from `ACTIVE`| `STATE_CONFLICT`|
| A security hold opened by Platform Admin| New business stops, **an item out for delivery continues, the vendor still signs in and cannot read the hold, no suspension hold is created**; clearing the last open hold restores booking|
| Retiring the default location while others exist| Refused; the last location may be retired|
| A vendor reading another vendor's locations| Answered as for a record that does not exist|

## 7. Test obligations

Per [engineering-standards.md](../../standards/engineering-standards.md) §3. Three carry unusual weight:

- **The separation of the three acts** (create, approve, enable the allowance) and of the four conditions (suspension, `OVERDUE`, allowance, security hold): a test per pair that one never moves the other, and the derived eligibility **discloses none of the four**.
- **Invalid transitions**, not only valid ones, for each of the three machines once its table is written.
- **Negative access at the five §37.6 surfaces**: a vendor never reads a hold, a security hold or another vendor's record; the hold reads are the all-hub `vendor.read` and no ordinary hub staff's.

## 8. Related

- **Plan:** [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md), and [the slice's own plan](../planning/SLICE-008-IMPLEMENTATION-PLAN.md)
- **Features:** the three at §1, and [vendor-authentication](../../features/identity/vendor-authentication.md), which owns what happens after the approval
- **Gates:** [definition-of-ready.md](../../standards/definition-of-ready.md) · [definition-of-done.md](../../standards/definition-of-done.md)

## 9. Normative dependencies

| Kind| Document| Role|
|---|---|---|
| `standard`| `standards/definition-of-ready.md`| readiness and completion authority|
| `standard`| `standards/definition-of-done.md`| readiness and completion authority|
| `feature`| `features/vendor/vendor-onboarding-and-allowance.md`| implementation input|
| `feature`| `features/vendor/vendor-suspension.md`| implementation input|
| `feature`| `features/vendor/vendor-pickup-locations.md`| implementation input|
| `feature`| `features/identity/vendor-authentication.md`| the setup grant, the shared secret and the single session this slice's approval hands to|
| `feature`| `features/identity/credential-recovery.md`| §5.7: the recovery of a rejected or terminated organisation's account|
| `surface`| `surfaces/ops-portal.md`| interaction contract|
| `surface`| `surfaces/vendor-pwa.md`| interaction contract — the vendor's own saved locations, at API level here|
| `contract`| `contracts/openapi.yaml`| interface and state authority|
| `contract`| `contracts/domain-model.md`| §6.16 to §6.18|
| `contract`| `contracts/state-machines.md`| §14, `OQ-132`; §8 and §9 for the commercial and fulfilment effects|
| `contract`| `contracts/permissions.md`| §7 and the bundles|
| `contract`| `contracts/settings.md`| `global_vendor_account_limit_amount`|
| `contract`| `contracts/audit.md`| §5.6b and §5.6c|
| `contract`| `contracts/errors-and-enums.md`| the codes the feature names|
| `slice_predecessor`| `delivery/slices/SLICE-000.md`| build dependency: the account, the grant and the session|
| `slice_predecessor`| `delivery/slices/SLICE-001.md`| build dependency for the held items and the booking the eligibility gates|
