# `SLICE-008` — Vendor administration

> **Status:** DRAFT SPECIFICATION — written 29 November 2026 for the Product Owner's review, revised the same day after the reviewer's audit of PR #73, and **built from 29 November to 3 December 2026 on the owner's decisions, milestone by milestone**; the owner's approval of the whole and the walk of its gates are awaited ([the plan's current position](../planning/SLICE-008-IMPLEMENTATION-PLAN.md#10-current-position))
> **Version:** 0.3
> **Date:** 3 December 2026
> **Owns:** the scope, readiness verdict and demonstration scripts of vendor administration
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §18.2, §29, §35.12, §36.12, §44, §45

## 1. Scope

How a registered vendor comes into existence, keeps its standing and leaves it: **created by Ops, approved or rejected by someone other than its creator (a Platform Admin may decide what they made), given or refused the account allowance by Platform Admin, suspended with its work held and located, reactivated or terminated, with its saved pickup locations managed.** `SLICE-000` seeded a vendor for a demonstration and `SLICE-001` built the pickup on a seeded vendor; this slice is how a hub gets a real one without database access (the Product Owner's decision of 5 November 2026, [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §3).

**It is built in milestones, each demonstrable on its own** ([the plan §4](../planning/SLICE-008-IMPLEMENTATION-PLAN.md#4-milestones-gates-and-the-order-of-work)). **Milestone A is the decision of 5 November 2026 and nothing more: Ops creates a vendor, an authorized officer approves it, the vendor receives its setup link and signs in, and Ops books a pickup for it.** The saved locations (B), the eligibility and the allowance (C) and suspension with its consequences (D) follow. None of them holds up Milestone A, and none needs to hold up the creation of riders: [`SLICE-009`](../IMPLEMENTATION_PLAN.md) depends on `SLICE-000` alone, as this slice does, and the owner sequences it.

| Feature| Criteria|
|---|---|
| [vendor-onboarding-and-allowance](../../features/vendor/vendor-onboarding-and-allowance.md)| 14 (`AC-VENDOR-01` to `-14`)|
| [vendor-suspension](../../features/vendor/vendor-suspension.md)| 19 (`AC-VSUSP-01` to `-19`)|
| [vendor-pickup-locations](../../features/vendor/vendor-pickup-locations.md)| 11 (`AC-VLOC-01` to `-11`)|
| **Total**| **44**|

**Operations of the contract this slice builds** (all are in [openapi.yaml](../../contracts/openapi.yaml); none is built): `createVendorOrganization`, `decideVendorOrganization`, `enableVendorAllowance`, `disableVendorAllowance`, `suspendVendor`, `reactivateVendor`, `terminateVendor`, `decideHeldParcelDisposition`, `escalateHeldParcel`, `listSecurityRiskHolds`, `openSecurityRiskHold`, `clearSecurityRiskHold`, `createVendorPickupLocation`, `updateVendorPickupLocation`, `setDefaultVendorPickupLocation`, `deactivateVendorPickupLocation` and `getVendorOperationalEligibility` (17). Already built and **reused, not rebuilt**: the vendor account reads, the credential re-issue and recovery and the setup (`SLICE-000`), and `listVendorPickupLocations`, which the pickup request reads (`SLICE-001`).

**Reads the contract lacks and this slice adds, each a deliberate contract change the owner approves first** (the plan's S8.4 and S8.22): `listVendorOrganizations` and `getVendorOrganization` (the application and its version, which `decideVendorOrganization` takes as `If-Match`: **no operation reads an organisation today**), and a worklist of held items for the hub that answers for them (D-08-11).

**Surfaces:** the [Ops Portal](../../surfaces/ops-portal.md): the slice is accepted at API and Ops Portal level, as `SLICE-001` was. The saved locations are also the **vendor's own** to manage (`vendor.pickup_location.manage`, own vendor): that half is verified at API level with the vendor's own credentials and its screen is `SLICE-015`'s (the Vendor PWA). The vendor is a party to nothing else here: [§29.1](../../PROJECT_MASTER_SPECIFICATION.md) forbids exposing this as tenant administration. The Rider app is not a party.

**Out of scope, and why.**

- **Reapplication, duplicate detection, the business-verification evidence set and promotion of a saved ad-hoc sender to a vendor** — [§18.2](../../PROJECT_MASTER_SPECIFICATION.md) names them downstream; `MSC-DEC-397` decided that a rejected vendor reapplies as a new record.
- **Offboarding retention** — `OQ-028` (qualified legal input).
- **The return-to-vendor disposition of a held parcel as a completed return** — the return record, its fee and its OTP closure are `SLICE-006`'s. **The outcome is already in the published request enum** (`HeldParcelDisposition`, and the generated client): until `SLICE-006` the operation refuses it with a stated answer and writes nothing (the plan's S8.22, D-08-02).
- **The administration of notifications** — editable templates and per-vendor preferences are `SLICE-010`'s. **The notification mechanism exists** (built in `SLICE-001`, task S1.12): the notice §29.6 requires on an escalation is built with the escalation (the plan's S8.23) and the notice on a return with the return (`SLICE-006`). The words of the escalation's notices were approved by the Product Owner on 6 December 2026 (D-08-04); the return's come with the return.
- **§29.8's searchable profile** and the statements, payments and exposure it lists — downstream by the section's own words, and `SLICE-007`, `SLICE-011` and `SLICE-012` for the figures. A vendor's `OVERDUE` standing is written by the statement slices, not here. **Credit that can be reserved against the GH₵200 limit is the same downstream machinery**: no code reads an allowance today (D-08-10).
- **Blocking an individual or ad-hoc sender** (`vendor.sender_block.create`, the `AdHocSenderBlock` entity): not one of the seventeen operations above. The key and the entity existed and no operation did; **it was built afterwards, as a follow-up task of the slice** (decision D-08-09 of 6 December 2026, built on 9 December 2026: `blockAdHocSender`, `liftAdHocSenderBlock` and `listAdHocSenderBlocks`, [the plan's §10](../planning/SLICE-008-IMPLEMENTATION-PLAN.md#10-current-position)).

## 2. Why this thread

1. **It removes the last database-only step of setting up a hub.** Every slice after it can start from a vendor that Ops made and Senior Ops approved.
2. **Most of the contract is already written** — seventeen operations, three feature documents with 44 criteria, the permission keys, the audit events and the settings — so the work is mostly building and proving. **It is not all written**: the review found that no operation reads an organisation or a suspension hold, and that the create schema does not say what the database requires; the plan adds what is missing deliberately, and the open items are few and named.
3. **It reuses what `SLICE-000` and `SLICE-001` proved**: the maker-checker of a staff identity, the setup grant and its delivery, the account lock, the blind-record discipline, and the pickup request's reads of the saved locations.

## 3. Definition of Ready — assessed 29 November 2026

Apply [definition-of-ready.md](../../standards/definition-of-ready.md) to the bounded task. The assessment below is a **reading of the documents and the code on 29 November 2026, repeated after the reviewer's audit; no test was run**.

| Area | Finding |
|---|---|
| Scope and criteria | Present: 44 criteria in three features, each with its governing section. |
| Contract | The operations, permissions, audit events and settings exist. **Found by the review, and corrected by the plan's S8.4, S8.22 and S8.23:** `VendorOrganizationCreate` requires only a hub and a legal name, while the domain model (§6.16, §6.8) and the database require a business contact **and** a recovery channel; **no operation reads a `VendorOrganization` or a `VendorSuspensionHold`**, yet `decideVendorOrganization`, `decideHeldParcelDisposition` and `escalateHeldParcel` take the record's version in `If-Match`; `HeldParcelDisposition` already lists `RETURN_TO_VENDOR` while the operation's text says it is absent. **Three state machines were in the deferred set** (`VendorOrganization`, `VendorAccountAllowance`, `VendorSuspensionHold`, `OQ-132`), and §1.1 of [state-machines.md](../../contracts/state-machines.md) says a state set without its transition table is incomplete for implementing transitions: **the `VendorOrganization` table is written (S8.2, §24 of that document) and the plan writes the other two with the milestone that drives each (S8.18, S8.20, still at §14); a written table is the current specification, which the Product Owner reviews** (historical signature bookkeeping is not part of development, §1.1). |
| Code | `vendor_organization`, `vendor_account`, `vendor_credential` and `registered_device` exist (migration `0034`), with `vendor_pickup_location` and `vendor_financial_standing` (`0045`). **The API can write none of the three vendor tables but a row lock and a secret, and `vendor_pickup_location` is read-only**: creating and deciding an organisation, and managing a location, need a database write path (policies, grants, guards) that the first draft did not name. **No table exists** for the allowance, the suspension hold or the security hold. **The database's rule that a creator may not decide its own record excepts one seeded identity, not a Platform Admin** (migration `0034`; staff identities got the tier rule in `0032`), so a Platform Admin's decision of its own record would be refused by the table. The seeded bundles hold `vendor.organization.approve` (Senior Ops at their hub, Platform Admin at all hubs) and `vendor.pickup_location.manage`: **no bundle holds `vendor.organization.create` or any other key of the slice**. |
| Ops Portal | There is **no page inventory** for vendor administration (`OQ-030`): [the Ops surface document](../../surfaces/ops-portal.md) lists the vendor accounts of `SLICE-000` only. **That screen shows the account's sign-in standing, and a vendor awaiting approval has an `ACTIVE` account; the booking form's vendor picker is built on the same read**, so once Ops can create a vendor the picker would offer one that cannot be booked. The plan drafts the rows in S8.3 for the Product Owner's approval. |
| Dependencies | `SLICE-000` (built). `SLICE-001`'s booking reads the organisation's status (`ACTIVE`; a suspended one is `SENDER_SUSPENDED`) and its contact phone, accepts a pickup location on the request, needs no standing row, and **reads no allowance flag**: every vendor prepays (verified by reading). **The setup link reaches only the capture sink until a delivery provider exists** (release gate G3). |
| **Order of the sequence** | **Three criteria name states and records that exist only in later slices.** After `SLICE-001` an order can only be `AWAITING_RECIPIENT_CONFIRMATION` (the fulfilment machine's first state, entered when an intake closes): `READY_FOR_DISPATCH`, `ASSIGNED` and `OUT_FOR_DELIVERY` are `SLICE-002`'s (the rider's start of the run makes the last; the arrival at a stop and every later state are `SLICE-003`'s), and the **`ReturnRecord`** that `AC-VSUSP-17` commits is `SLICE-006`'s. `AC-VSUSP-04` (an item out for delivery, held at rider custody) and `AC-VSUSP-09` (a hold whose custody is a rider's run) can be proved here only on **orders the test kit arranges in those states** (*fixture verified*, as `SLICE-001` named such evidence), and **`AC-VSUSP-17` cannot be met here at all**: it is owed to `SLICE-006` and never counted as evidenced. What a suspension holds, and what it never stops, at this place in the sequence is the Product Owner's (D-08-01). *Updated 21 December 2026: `SLICE-002` makes `READY_FOR_DISPATCH`, `ASSIGNED` and `OUT_FOR_DELIVERY`, and `AC-VSUSP-04` and `-09` are re-proved on orders its routes made; only the delivered order of `AC-VSUSP-04` stays arranged ([the record](../planning/SLICE-008-ACCEPTANCE.md#4-what-is-not-claimed-and-what-is-owed)).* |

## 4. Verdict

**Update, 3 December 2026.** Milestones A to E are built and tested; **nothing is walked or signed**: the four demonstration scripts of §6, Gates A to E and the signature of [the acceptance record](../planning/SLICE-008-ACCEPTANCE.md) are the Product Owner's. The answers the verdict below waited for were given (D-08-01: only orders get a hold row; D-08-07: a vendor reads nothing of its own suspension; D-08-10: the allowance records a decision that no code reads), the three transition tables are written (state-machines §24 to §26; the review of the last two is awaited) and the page rows are in [the Ops surface](../../surfaces/ops-portal.md#vendor-onboarding-routes--slice-008-milestone-a), with the words of Milestone D and of the notices of an escalation awaiting approval. Of the 44 criteria, 43 are cited by a test that runs and `AC-VSUSP-17` is owed to `SLICE-006`. [The plan's current position](../planning/SLICE-008-IMPLEMENTATION-PLAN.md#10-current-position) says what is built, what is provisional and which decisions are open. **What follows is the verdict of 29 November, kept as it was written.** Specification scope is retained; implementation and verification remain to be performed. **The slice as a whole is not `READY`**: three answers of the Product Owner govern its later milestones — what a suspension does to goods already in someone's hands (D-08-01), what a vendor may read of its own suspension (D-08-07) and what an allowance means before credit can be reserved (D-08-10) — and the transition tables of the allowance and of the holds (`OQ-132`) and the page inventory (`OQ-030`) are written milestone by milestone (the `VendorOrganization` table is written: S8.2). **Milestone A is not blocked by any of them.** It becomes `READY` when the owner has reviewed the `VendorOrganization` table (S8.2, written), approved the page rows and the contract additions of S8.3 and S8.4, and said when it starts (D-08-08). `AC-VSUSP-17` is owed to `SLICE-006` whatever else is decided, because it needs the return record. [The plan](../planning/SLICE-008-IMPLEMENTATION-PLAN.md) stages the work, records every decision it needs and what is still awaited. Do not infer a passing build, integration or release from this document.

## 5. What would make it `READY`

- **Milestone A:** the owner's review of the `VendorOrganization` table (S8.2), approval of the page rows (S8.3) and of the contract additions (S8.4), and the start (D-08-08). **Nothing else.** *All four were given on 29 November 2026 for the batch S8.3 to S8.13: the table confirmed with its three readings, the rows and the additions approved, the build on the branch of PR #65. The owner's walk of Gate A, the release approval and the push stay the owner's.*
- **Milestone B:** the page rows of the locations (D-08-04). It does not need Milestone A.
- **Milestone C:** the answer to D-08-10 for the allowance acts; the eligibility (S8.17) does not wait for it.
- **Milestone D:** the answers to D-08-01, D-08-07 and D-08-11, the confirmation of the refusal's shape (D-08-02) and the review of the suspension-hold table.

Each is a review of a drafted artifact or a decision that changes what is built ([the plan §0.4](../planning/SLICE-008-IMPLEMENTATION-PLAN.md#04-the-three-decisions-that-change-what-is-built)).

## 6. Demonstration scripts

§45.1 requires the Product Owner to **demonstrate the normal and material exception paths**. One script for each milestone, walked at its gate. Steps marked *(Vendor PWA)* are performed at API level with the vendor's own credentials here (the screen is `SLICE-015`'s). **In Local and Staging the setup link reaches the capture sink**, a folder outside the checkout, which the walk reads; a real delivery needs the provider that release gate G3 names (`OB-120` of [the SLICE-000 plan](../planning/SLICE-000-IMPLEMENTATION-PLAN.md)), and this slice does not build one.

### 6.1 Milestone A — onboarding

*Who:* an Ops Staff member and a Senior Ops of hub H1, a Senior Ops of hub H2 and a Platform Admin. **Four people, because the rule being proved is about who is who.**

**Normal path**

1. Ops Staff of H1 opens *New vendor* and gives the legal name, the responsible hub, **a business contact** (a phone or an e-mail: how Melarc reaches the business) and, separately, **a recovery channel** (a phone or an e-mail: where the setup link and any later recovery link go). **One act makes the organisation, its shared portal account with its identifier and its allowance record, disabled.** Nobody types a secret and no field exists for one. The organisation is `PENDING_SENIOR_OPS_REVIEW`: the vendor cannot sign in, and the booking form lists it as awaiting approval and does not let it be chosen.
2. Ops Staff cannot decide it (they hold no approval: `PERMISSION_DENIED`), and Senior Ops of H2 cannot (another hub: `PERMISSION_DENIED`).
3. Senior Ops of H1, in another browser after a reload, opens *Vendor approvals*: **the application is read from the server with its status, its creator and its version.** They approve and choose which registered channel the link goes to. **The organisation is `ACTIVE`; exactly one setup grant is queued to that channel, with the account identifier beside the link; the allowance still reads `DISABLED_PREPAYMENT_ONLY`.**
4. The vendor opens the link, sets its own secret and signs in. *(Vendor PWA)* **No administrator ever saw the secret.**
5. Ops Staff books a pickup for the vendor: it can now be chosen in the booking form, the pickup location is given on the request, and the booking is accepted. **Nothing about payment changes: the vendor prepays as every vendor does.**

**Exception paths, each of which must be demonstrated**

| Path| What must be seen|
|---|---|
| Self-approval, three people| **(a)** Ops Staff who made an application cannot decide it: `PERMISSION_DENIED`, because they hold no approval. **(b)** A Senior Ops who made one cannot decide it: `SELF_APPROVAL_FORBIDDEN`; another Senior Ops of H1, or a Platform Admin, can. **(c)** A Platform Admin, whose grant is at tier P, can decide one they made: accepted, and the record shows both actors, who are then one|
| No business contact, or no recovery channel| Each alone is refused, `VALIDATION_FAILED` naming the missing one; nothing is written; the form says what each is for|
| Rejection without a reason| Refused, `REASON_REQUIRED`; the record stays pending|
| Rejection with a reason| `REJECTED`, terminal, readable, no grant issued; **reapplying is a new record**|
| Decision on a record not pending, or on a stale version, or a second approver after the first| `STATE_CONFLICT`; the record is decided once|
| The chosen channel cannot be delivered to| `CREDENTIAL_DELIVERY_FAILED`: no grant exists and the decision is not recorded; the approver may decide again|
| A vendor awaiting approval| It cannot sign in or recover, it cannot be chosen in the booking form, and a booking that names it is refused|

### 6.2 Milestone B — saved pickup locations

1. The vendor (or Ops for it) saves two pickup locations: **the first is the default; the second is not.** Ops moves the default in one act. A deactivated location cannot be the default. *(Vendor PWA)*
2. Ops books a pickup for the vendor on a saved location; **editing the location afterwards does not rewrite the booked request.**

| Path| What must be seen|
|---|---|
| Retiring the default location while others exist| Refused; the last location may be retired|
| A vendor reading another vendor's locations| Answered as for a record that does not exist|

### 6.3 Milestone C — the eligibility and the allowance *(the allowance acts wait for D-08-10)*

1. The eligibility of a new vendor reads *may book; prepayment required*, and **discloses none of the four conditions**. It says what the commercial gate does, never more.
2. Platform Admin records the allowance decision with a reason; **Senior Ops cannot, in either direction.** **The screen says what the decision changes and what it does not: no order changes, and every vendor-paid portion is still paid before dispatch until credit can be reserved.** The eligibility still reads *prepayment required*, and nothing tells a vendor it can use credit.

| Path| What must be seen|
|---|---|
| Allowance call with no reason| `REASON_REQUIRED`|
| Disabling an allowance with confirmed orders and obligations| **Nothing is repriced or reversed**|

### 6.4 Milestone D — suspension and its consequences *(after D-08-01, D-08-07 and D-08-11)*

1. Senior Ops suspends the vendor citing one of the four grounds and a reason. **The login is blocked, live sessions end, every non-terminal item is held and says where it is, and nothing is charged, reversed or repriced.** What else a suspension stops, and what it never stops, is D-08-01's: the plan recommends that a rider's collection and hand-over, the hub's check-in and count and a delivery stop's close are always recorded.
2. Senior Ops of the hub that answers for an item **finds it in their own worklist** and continues the hold with a reason; **it has no end date.**
3. Platform Admin escalates one held item. **The vendor's contact is told, and the recipient too where a delivery attempt had started**; an escalation whose required notice cannot be recorded is refused.
4. A return to vendor is asked for a held item: **refused with the stated answer, and nothing changes** (the return is `SLICE-006`'s).
5. Reactivation, by an authority at least as high as the suspender's, **resumes every held item in one act and does not restore the allowance.**
6. Platform Admin terminates a suspended vendor with no hold still `HELD`; **the debt is not touched, and the account's recovery requests and setup grants end in the same transaction.**

| Path| What must be seen|
|---|---|
| A grounds value outside the four| `VALIDATION_FAILED`|
| Suspending a suspended vendor| `STATE_CONFLICT`|
| Hub Senior Ops disposing of an item accountable to another hub| `PERMISSION_DENIED`; **the disposition is scoped by the accountable hub, not by where the parcel is**|
| Hub Senior Ops escalating a held item| `PERMISSION_DENIED`; Platform Admin only|
| Reactivating a Platform Admin's suspension as Senior Ops| Refused; **symmetric or higher**|
| Terminating with a hold still `HELD`, or from `ACTIVE`| `STATE_CONFLICT`|
| A security hold opened by Platform Admin| New business stops, **an item out for delivery continues, the vendor still signs in and cannot read the hold, no suspension hold is created**; clearing the last open hold restores booking|

## 7. Test obligations

Per [engineering-standards.md](../../standards/engineering-standards.md) §3. Six carry unusual weight:

- **The maker-checker rule with three people, not two**: a test in which an Ops Staff creator, a Senior Ops creator and a Platform Admin creator each meet `decideVendorOrganization` and the table's own rule, with the outcomes of §6.1, so that neither the application nor the database can pass for the other.
- **What the schema says and what the database requires agree**: a request with a hub and a legal name only is refused `VALIDATION_FAILED` before any write, once for a missing business contact and once for a missing recovery channel; the database's checks are the backstop and are never what answers.
- **The application is read from the server**: a second officer in a new session opens a pending application and decides it on the version they read; a stale version is `STATE_CONFLICT`; a vendor awaiting approval can never be chosen for a booking.
- **A screen, a read or a message never says more than the platform does**: the eligibility's `requiresPrepayment` follows the commercial gate; nothing tells a vendor or an officer that credit can be used, that prepayment is waived, that a parcel was returned or that someone was told, unless that happened.
- **The separation of the three acts** (create, approve, enable the allowance) and of the four conditions (suspension, `OVERDUE`, allowance, security hold): a test per pair that one never moves the other, and the derived eligibility **discloses none of the four**.
- **Invalid transitions**, not only valid ones, for each of the three machines once its table is written.

And, as always, **negative access at the five §37.6 surfaces**: a vendor never reads a security hold or another vendor's record, and what a vendor may read of its own suspension is exactly what D-08-07 says; the hold reads are the all-hub `vendor.read` and the hub worklist of D-08-11, and no other hub staff's.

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
| `contract`| `contracts/state-machines.md`| §24 (`VendorOrganization`), §25 (`VendorAccountAllowance`) and §26 (`VendorSuspensionHold`), the three tables of `OQ-132`; §8 and §9 for the commercial and fulfilment effects|
| `contract`| `contracts/permissions.md`| §6 (maker-checker and its Platform Admin exception) and §7 and the bundles|
| `contract`| `contracts/settings.md`| `global_vendor_account_limit_amount`|
| `contract`| `contracts/audit.md`| §5.6b and §5.6c|
| `contract`| `contracts/errors-and-enums.md`| the codes the feature names|
| `contract`| `contracts/data-scope-registry.md`| §4.3: who reads the allowance, the suspension hold and the security hold|
| `slice_predecessor`| `delivery/slices/SLICE-000.md`| build dependency: the account, the grant and the session|
| `slice_predecessor`| `delivery/slices/SLICE-001.md`| build dependency for the held items and the booking the eligibility gates|
