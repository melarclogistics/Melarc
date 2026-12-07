# SLICE-008 implementation plan — vendor administration

> **Status:** BUILT, NOT ACCEPTED. Written 29 November 2026 for the Product Owner's review, revised the same day after the reviewer's audit of PR #73, and **built from 29 November to 3 December 2026 on the owner's decisions, milestone by milestone**. [§10](#10-current-position) says what is built, what is provisional and which decisions are open. The owner holds the approval of the whole plan, the walk of Gates A to E and the signature of [the acceptance record](SLICE-008-ACCEPTANCE.md). *§0 is the reviewer's guide to the plan as it stood on 29 November, kept as it was written.*
> **Owns:** the order of work, the tasks and the owner's open decisions for [SLICE-008](../slices/SLICE-008.md).
> **Reads with:** [the slice](../slices/SLICE-008.md), the three features it builds ([onboarding and allowance](../../features/vendor/vendor-onboarding-and-allowance.md), [suspension](../../features/vendor/vendor-suspension.md), [pickup locations](../../features/vendor/vendor-pickup-locations.md)), and [the SLICE-001 plan](SLICE-001-IMPLEMENTATION-PLAN.md), whose method this plan keeps.

## 0. For the reviewer

**Read, in this order:** the slice's [§4 verdict](../slices/SLICE-008.md#4-verdict) and [§6 demonstration scripts](../slices/SLICE-008.md#6-demonstration-scripts) (§6.1 is Milestone A), then this section, [§4 the milestones](#4-milestones-gates-and-the-order-of-work), the tasks of Milestone A and [§9 the decisions](#9-owner-decisions). Everything else is the method and the later tasks.

**What this revision is.** The reviewer of PR #73 audited the first draft against the code and the contracts and found six places where it was wrong or unsafe. Each was checked again, by reading, on 29 November 2026 (§0.1), and the plan was re-sequenced so that **Milestone A is the Product Owner's decision of 5 November 2026 and nothing more**: *Ops creates a vendor, an authorized officer approves it, the vendor receives its setup link and signs in, and Ops books a pickup for it.* Credit, suspension and returns follow as later milestones and **do not hold Milestone A or the creation of riders**: `SLICE-009` depends on `SLICE-000` alone, as this slice does, and [the sequence table](../IMPLEMENTATION_PLAN.md#3-sequence) names no order between rows 008 and 009, so the owner may put rider creation straight after Gate A.

### 0.1 What the review found, what the reading shows, and where it is corrected

| # | The review's finding | What the reading of 29 November shows | Corrected in |
|---|---|---|---|
| 1 | The API accepts a vendor with a name and a hub; the database requires a business contact **and** a recovery channel | `VendorOrganizationCreate` requires only `responsible_hub_id` and `legal_name`; its text says a recovery channel is required and the schema does not. The database holds two separate checks: `vendor_organization_contact_present` and `vendor_credential_channel_present` (migration `0034`), each a phone or an e-mail. The domain model says both at §6.16 and §6.8 | S8.4, S8.9; slice §6.1, §7 |
| 2 | The table's self-approval exception is one seeded identity; the rule is a Platform Admin; the demonstration asks Ops Staff | `vendor_organization_checker_is_not_maker` lets a creator decide only if it is the reserved system actor; [permissions §6](../../contracts/permissions.md) lets any acting grant at tier P, which staff identities got by trigger in `0032`. **No bundle holds `vendor.organization.create`; Ops Staff hold no approval**, so an Ops Staff creator is `PERMISSION_DENIED`, never `SELF_APPROVAL_FORBIDDEN`. Domain model §6.16 said the two differ "always" (corrected by S8.2) | S8.2, S8.7, S8.11; slice §6.1, §7 |
| 3 | The accounts screen shows sign-in standing; an approver needs the application, its creator and its version | `listVendorAccounts` says *authentication status only* and filters on the account's `ACTIVE`/`SUSPENDED`. **No operation in the contract reads a `VendorOrganization`**, and `decideVendorOrganization` takes `If-Match` with no read that gives the version. A vendor awaiting approval has an `ACTIVE` account (domain model §6.16) | S8.3, S8.4, S8.10, S8.12 |
| 4 | An approved allowance cannot remove prepayment | No code outside tests reads an allowance: the commercial gate resolves `NO_VENDOR_CHARGE` or `PAYMENT_REQUIRED` from the vendor's portion alone; `CREDIT_RESERVED` is a vocabulary value with no builder and no exposure machinery exists ([state-machines §8](../../contracts/state-machines.md)). The first draft's script said the eligibility would read *prepayment not required* | D-08-10; S8.17, S8.18; slice §6.3 |
| 5 | A refused next step could strand goods; Senior Ops cannot find the held items they must decide | The draft had no rule for goods a rider holds. **No operation lists suspension holds at all**; the registry gives their read to all-hub `vendor.read` ([data-scope-registry §4.3](../../contracts/data-scope-registry.md)), which Senior Ops hold at their own hub only; `decideHeldParcelDisposition` and `escalateHeldParcel` take the version of a hold nobody can read. The registry, the feature, the slice and the plan also disagree about what the vendor may read | D-08-01, D-08-07, D-08-11; S8.20 to S8.22 |
| 6 | `RETURN_TO_VENDOR` exists; the notices are not `SLICE-010`'s | `HeldParcelDisposition.outcome` lists it, in the contract since the baseline commit and in the generated client; only the operation's text says it is absent. [`SLICE-010` is administration only](../IMPLEMENTATION_PLAN.md#3-sequence), the mechanism having been built in `SLICE-001` (S1.12), and Run K already refuses an act whose required notice cannot be recorded | D-08-02; S8.22, S8.23; slice §1, §3; the suspension feature (this plan's §7) |

### 0.2 Settled by the sources — no decision is asked

| Question | Settled by |
|---|---|
| What contact a vendor needs | **A business contact and a recovery channel, kept apart, each at least one phone or e-mail**: [domain model §6.16 and §6.8](../../contracts/domain-model.md), the checks of migration `0034`, and the create schema's own text |
| Who approves, and the exception | **Senior Ops at the vendor's hub and Platform Admin; a creator is excluded unless the acting grant is at tier P**: [permissions §6 and §7](../../contracts/permissions.md) (the decision of 25 October 2026), [the error catalogue](../../contracts/errors-and-enums.md) and the seeded bundles |
| The published return value | **`RETURN_TO_VENDOR` is in the request enum and the generated client**; the return record that completes it is `SLICE-006`'s |
| Who owns the notices | **`SLICE-010` owns the administration of notifications only**; the mechanism is `SLICE-001`'s ([the sequence table](../IMPLEMENTATION_PLAN.md#3-sequence), row 010) |
| The words a suspended vendor meets at sign-in | **`INVALID_CREDENTIALS`, indistinguishable at the surface**: [vendor-authentication §5.3](../../features/identity/vendor-authentication.md) (the first half of D-08-07) |

### 0.3 Found while verifying, not in the review

- **The API has no way to write the three vendor tables or the saved locations.** Migration `0034` grants it a row lock and a secret; `0045` makes `vendor_pickup_location` read-only. Creating and deciding an organisation, setting the credential's delivery channel at approval and managing a location are database work the first draft did not name (S8.6, S8.14).
- **The booking form's vendor picker is built on the accounts read**, so a vendor awaiting approval, whose account is `ACTIVE`, would be offered as bookable and refused at the booking (S8.4, S8.12).
- **The seeded vendor has no allowance row**; "exactly one for each organisation" needs a backfill (S8.8).
- **The identifier draw lives only in fixture tooling** (`tools/fixtures/vendor-fixture.ts`), which the API does not import; the runtime draws its own from the constants of `vendor-vocabulary.ts` (S8.9).
- **The setup link reaches only the capture sink until a real provider exists** (release gate G3, `OB-120`): "the vendor receives its link" is true in Local and Staging, and the walk reads it from the sink (S8.13).
- **A business contact with no phone leaves a booking without its default pickup phone**: the booking takes it from the request's own phone, else the organisation's `contact_phone`, and refuses when there is neither, so the officer gives one on the request (S8.12 says so on the form).
- **The domain model's "always" was stale, and S8.2 corrected it;** the suspension feature's "reads its own hold records only after reactivation, which does not exist yet" is stale too (S8.20; §7).

### 0.4 The three decisions that change what is built

| Decision | Needed before | The plan recommends | Until it is answered |
|---|---|---|---|
| **D-08-01** goods in someone's hands when a suspension lands | S8.20 | **Never refuse the recording of what Melarc physically holds**; a suspension stops starting or advancing work | Milestone D does not start |
| **D-08-07** (second half) what a vendor may read of its own suspension | S8.20 | **Nothing, in this slice**; a security hold in no option | Milestone D does not start |
| **D-08-10** what an enabled allowance means before credit can be reserved | S8.18 | **Record the decision, change no order, and say so on the screen** | **Decided 30 November 2026: option (b), D-12 retained** (see below); S8.18 and S8.19 are built |

**The Product Owner's decisions of 30 November 2026** (they govern what is built; the first three are recorded here and in the places they name):

- **D-08-10: option (b), and D-12 is retained.** A Platform Admin may enable or disable a vendor's allowance, with a reason either way; enabling it does not let goods leave unpaid, **a vendor that owes GH₵30 on an order still pays that GH₵30 before dispatch**, and changing it leaves every existing order, price and obligation untouched. The Ops screen says so plainly. **Credit reservation, billing and statements are the later financial work's:** [the brief of this slice's option (c)](SLICE-008-CREDIT-RESERVATION-BRIEF.md) is deferred to the ledger work (`SLICE-007`).
- **`AC-VLOC-09`: `NOT_FOUND`.** A vendor that names another vendor's location gets the status and the public response of a location that does not exist. The criterion and the contract agree, and a test compares both responses.
- **`AC-VLOC-10`: the two staff refusals are kept.** Creating a location for a vendor outside the officer's hubs is `HUB_SCOPE_VIOLATION`; changing, setting the default of or retiring a location outside them is `PERMISSION_DENIED`; an officer without the management permission is `PERMISSION_DENIED` whatever the hub. The criterion is corrected and the other three are documented separately.
- **The eligibility read** is a staff browser read only (`riderSession` removed, contract 5.127.0); **location creation stays `NORMAL`** in the observability catalogue, with the retry proved by a test (one location, one event).
- **The first pickup address.** An authorised Ops officer opens a newly approved vendor with no saved location, enters and saves its first address through the portal, reloads the record and books on it; the onboarding journey walks exactly that.
- **For Milestone D, D-08-01 (suspension):** new pickup requests are refused once a suspension takes effect; for a scheduled pickup the deciding point is whether the rider has reached the shop: **not yet** (Ops stops that pickup, the rider continues the rest of the run, and **no cancellation fee is charged to the vendor automatically**), **already there** (the pickup goes ahead, even when the vendor still has every parcel), **3 of 5 collected** (the remaining 2 are collected: the parcels already booked for that stop, and the vendor adds no new batch), **Ops unsure** (it confirms with the rider before stopping the stop). **Once Melarc holds the parcels** their collection, handover, check-in, orders, dispatch and delivery continue under the usual payment and delivery rules: a suspension alone strands no parcel and delays no recipient. **D-08-02 (returns):** the return-to-vendor workflow stays in `SLICE-006`; a suspension by itself instructs no rider or hub to return goods. Milestone D takes these as written.

One approval is also owed before Milestone D: **D-08-11**, the hub worklist of held items. The rest of [§9](#9-owner-decisions) is a review of a drafted artifact, a confirmation or a note.

### 0.5 What the owner is asked now

1. **Approve the correction** of the two documents (this revision), with the four sentences it corrects in the suspension feature (§7).
2. **Approve the preparation of Milestone A**: review the `VendorOrganization` table (D-08-03), approve the page rows and the contract additions (D-08-04), and say when it starts (D-08-08).
3. **Hold the rest.** Nothing in Milestones B to E is asked for.

## 1. How to use this plan

Work on **one task at a time**, in the order of [§4](#4-milestones-gates-and-the-order-of-work). Hand a coding agent one block of [§5](#5-the-tasks), never the slice:

```text
Implement task S8.NN of delivery/planning/SLICE-008-IMPLEMENTATION-PLAN.md.
Read the block, the documents it names and nothing else.
Change only the files it lists; add no operation, table or dependency it does not name.
Write the failing tests first, test as the SLICE-000 plan's §3 testing cadence says, and report the actual results.
Stop at its stop conditions. Do not start another task.
```

Avoid *Implement SLICE-008* and *Build vendor administration*. A coding agent executes a task; it does not decide Melarc product policy, and a value or a transition this plan calls *proposed* is the owner's to sign.

**A task block** names what it needs (tasks and owner decisions), the suites that prove it (the run codes of [the SLICE-000 plan §3](SLICE-000-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps): **B** base set, **D** database tests, **W** browser tests, **E** integrated tests, **L** Linux or CI, **M** manual or owner), the operations and the criteria it completes, what it **builds on** that exists, what it **newly builds**, its files, its **does not** and its **stop if**. A task that lists D, W or E is not done on `pnpm test` alone.

**What this plan is not.** It is not an approval, a schedule or a claim that any check ran. A criterion is met by integrated behaviour ([definition of done](../../standards/definition-of-done.md)), never by a task, a fixture or a green unit test.

### 1.1 Baseline of this plan

| Fact | Value |
|---|---|
| Written on | 29 November 2026, on `feat/slice-008-vendor-administration`, cut from the head of the branch of PR #65 (`feat/slice-001-stage-7`, draft, at `92def02`), **before** `SLICE-001` is accepted: the Product Owner's walk and the signature of its Gate 10 are not done. Revised the same day after the audit of PR #73 |
| Contract | [openapi.yaml](../../contracts/openapi.yaml) already declares all 17 operations of this slice; **none is built** (`apps/api/src/tools/contract/implemented-scope.ts` lists what exists). It declares **no read of an organisation or of a suspension hold**. The plan changes the contract only where a task says so, deliberately, with the owner's approval |
| Criteria | 44: `AC-VENDOR-01` to `-14`, `AC-VSUSP-01` to `-19`, `AC-VLOC-01` to `-11`. **`AC-VSUSP-17` is owed to `SLICE-006`** |
| Starting state | Migrations to `0135`. `vendor_organization`, `vendor_account`, `vendor_credential` and `registered_device` exist (`0034`); `vendor_pickup_location` and `vendor_financial_standing` (`0045`). **The API writes none of them but a lock and a secret. No table exists for the allowance, a suspension hold or a security hold** |
| Verification of the starting state | None was run for this plan. It is a reading of the documents and of `apps/api/src/vendor/`, `apps/api/src/pickup/`, `apps/api/src/platform/auth/vendor/`, `apps/api/src/tools/seed/bundles.ts`, migrations `0034`, `0035`, `0045`, `0049`, the generated client and `PickupRequestCreatePage.tsx`, made on 29 November 2026 and repeated after the audit |

## 2. What exists today, and what is future behaviour

### 2.1 Existing and tested — reuse it, do not rebuild it

- **The vendor's authentication** (`SLICE-000`): the account, its identifier, the credential, the setup grant and its delivery through the credential-delivery queue, the vendor's sign-in and its single session, the registered browsers, the recovery and the re-issue (`listVendorAccounts`, `getVendorAccount`, `reissueVendorCredentialSetup`, `recoverVendorCredential`, `completeVendorCredentialSetup`). The approval of this slice **issues the same grant** the re-issue issues, **with the account identifier beside the link** (`AC-SLICE-000-98`); it must not build a second path. The re-issue refuses an account unless its organisation is `ACTIVE`, so a pending vendor cannot be given a link around the approval.
- **The vocabulary and the table's checks**: all six organisation statuses, both account statuses and both delivery channels are in `vendor-vocabulary.ts` and as `CHECK`s in `0034`; the table requires **both** a business contact and a recovery channel, and a decision with its actor and moment. Its rule against deciding one's own record excepts **only the reserved system actor** (S8.7).
- **The maker-checker of a staff identity** (`SLICE-000`): `SELF_APPROVAL_FORBIDDEN`, with a Platform Admin's exception by the tier of the acting grant (`meetsTier(grant.tier, 'P')`) and, in the table, by a trigger that reads the maker's bundle grant (migration `0032`): the pattern S8.7 follows. And `vendor-locked-account.ts`.
- **What the booking reads of a vendor** (`SLICE-001`): the organisation's status (`ACTIVE`; `SUSPENDED` is `SENDER_SUSPENDED`; any other status is a validation failure of the vendor field), its `contact_phone` as the default pickup phone (the officer gives one when there is none), a pickup location on the request or a saved one, and the financial standing only for the grace window (no row is never overdue). **It reads no allowance.**
- **The saved locations' reads** (`listVendorPickupLocations`), the table `vendor_pickup_location` with its one-default index (`0045`), and the copy a booking keeps of the location it books (`resolved_pickup_location`).
- **The settings key** `global_vendor_account_limit_amount` (GH₵200) is keyed in [settings.md](../../contracts/settings.md) §7.1.
- **Audit and error codes**: [audit.md](../../contracts/audit.md) §5.6b, §5.6c and the codes the three features name; none is to be added (S8.22 may name a rule inside an existing code).
- **The notification mechanism** (`SLICE-001`, S1.12): the envelope an act writes in its own transaction, the lane that sends it, the drafts of words, and Run K's rule that **an act whose required notice cannot be recorded is refused** (`NOTIFICATION_FAILED`).

### 2.2 Does not exist — future behaviour

- The 17 operations, and the reads of S8.4 and S8.22.
- **The API's way to write**: the creation and decision of an organisation, the credential's delivery channel at approval, and a saved location (S8.6, S8.14).
- The tables of the allowance, the suspension (and who suspended it), the hold of an item and the security hold; the derived eligibility.
- **The grants of the keys**: only `vendor.organization.approve` (Senior Ops at their hub, Platform Admin at all) and `vendor.pickup_location.manage` are in the seeded bundles. `vendor.organization.create`, `vendor.allowance.enable` and `.disable`, `vendor.suspension.create` and `.lift`, `vendor.organization.terminate`, `vendor.held_parcel.decide` and `.escalate` and `vendor.security_hold.manage` are in **no** bundle.
- Every Ops screen of the slice: there is no page inventory ([OQ-030](../../surfaces/ops-portal.md)).
- The transition tables of the allowance and of the suspension hold (`OQ-132`). **The `VendorOrganization` table exists** ([state-machines §24](../../contracts/state-machines.md), S8.2).

### 2.3 Statements a reader may take as true and are not

- *"The return disposition is not built because the machine cannot express it."* **Stale**: [state-machines.md](../../contracts/state-machines.md) §9 holds the transitions from the other non-terminal states to `RETURN_TO_VENDOR_IN_PROGRESS` (re-signed, `MSC-DEC-400`). What is missing is the **record** it commits (`ReturnRecord`, `SLICE-006`).
- *"The request enum omits `RETURN_TO_VENDOR`."* **False**: the enum lists it, and so does the generated client. Only the operation's text says it is absent (S8.22 corrects it).
- *"A held item is any non-terminal order."* After `SLICE-001` an order is at most `AWAITING_RECIPIENT_CONFIRMATION`; the later states are other slices'. See D-08-01.
- *"Suspension blocks all ordinary work."* The hold is **per order**; a pickup request, a run's stop or an intake of a suspended vendor is not an order, and goods in a rider's hands must stay recordable. D-08-01.
- *"Enabling the allowance removes prepayment."* Nothing reads the allowance and credit cannot be reserved. D-08-10.
- *"The table refuses a creator deciding its own record, and a Platform Admin is the exception."* The table refuses every creator but one seeded identity, a Platform Admin included (S8.7).
- *"An `ACTIVE` account is a vendor that can book."* A vendor awaiting approval has an `ACTIVE` account; what a booking reads is the organisation's status.
- *"`SLICE-010` owes the notices of an escalation."* It owns their administration only.

### 2.4 Traps a task author meets

- **Three acts, three authorities, three keys.** Create (Ops), decide (Senior Ops, own hub, not the creator below tier P), allowance (Platform Admin, all hubs). A task that lets one imply another is wrong in the direction that extends credit nobody approved.
- **The four conditions are four records** (suspension, `OVERDUE`, allowance, security hold) and the derived eligibility is **lossy on purpose**: no field of it, no error code and no message may disclose which one holds.
- **The account's lock.** The approval, a suspension, a termination, a recovery and a re-issue all touch the same account: each takes the account's lock first and the transitions out of `REJECTED` and into `TERMINATED` end the account's outstanding recovery requests and setup grants and cancel their delivery jobs **in the same transaction** ([credential-recovery.md](../../features/identity/credential-recovery.md) §5.7).
- **Accountability is not custody.** A hold records `responsible_hub_id` (who decides) and `custody_location` (where it is). The scope of a disposition is the first, never the second.
- **The application and the sign-in are two standings.** A screen or a picker that reads the account's status as the vendor's standing misleads: wherever the organisation is the subject, the organisation's status is shown.
- **No secret is ever typed by an administrator** (`MSC-DEC-265`): the create request has no secret field, and its absence is tested.
- **Reactivation does not restore the allowance and resumes every hold in one act.**

## 3. Rules every task keeps

The rules of [the SLICE-001 plan §3](SLICE-001-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps) and [the SLICE-000 plan §3](SLICE-000-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps) hold for every block without being repeated: one bounded task and a failing test first; contract-first, with the generated client regenerated and never edited; tables in the first task that reads or writes them, forward migrations only, forced row-level security and a registry row; authorization on held permissions and never on a role name; negative-access tests at the five surfaces with each operation; no secret in a log, event, label, cache or `package:source`; persisted expiries on one fresh database time after the locks; the existence rule (a vendor asking for another party's record is answered as for one that does not exist; staff outside the hubs of a record are `HUB_SCOPE_VIOLATION`).

Specific to this slice:

- **The decisions of a person are recorded with their actor, reason and moment**, and a reason is mandatory wherever a feature says so (`REASON_REQUIRED`), checked **before** the record is read.
- **A refusal never discloses the four conditions.** A suspended, terminated or rejected vendor's sign-in is refused in the one wording the vendor's sign-in already uses (`INVALID_CREDENTIALS`: settled, [§0.2](#02-settled-by-the-sources--no-decision-is-asked)).
- **A screen, a read or a message never says more than the platform does.** Nothing tells a vendor or an officer that credit can be used, that prepayment is waived, that a parcel was returned or that someone was told, unless that happened; the derived eligibility reports what the commercial gate does, not what a flag says.
- **A notice is built with the act that requires it**, in that act's transaction, by the mechanism that exists; an act whose required notice cannot be recorded is refused. Its words are drafts until the Product Owner approves them, and the lane holds them back from a real provider.
- **The write path belongs to the first task that needs it.** The API holds only what a migration gave it: a task that creates or changes a row names the policy, grant or function that lets it, and the allow-list and posture tests that list it.
- **A fixture is not product.** The seeded vendor stays a non-production fixture ([MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §4b); a criterion that depends on arranged data is *fixture verified* and says so.
- **An added table, key or bundle revision is a reviewed line** in the test that lists it (the allow-list and posture tests of `SLICE-000`), changed in the same task.

## 4. Milestones, gates and the order of work

Each milestone ends in a demonstration the owner can walk ([the slice §6](../slices/SLICE-008.md#6-demonstration-scripts)), and each gate is **the owner's decision**, never an agent's.

| Milestone | Tasks | Ends at | What it proves | Waits for |
|---|---|---|---|---|
| **A — Onboarding** | S8.1 to S8.13 | **Gate A** | `AC-VENDOR-01` to `-07`, `-13`, `-14`; `AC-VSUSP-16` | D-08-03 (table A), D-08-04 (rows and contract A), D-08-08 |
| **B — Saved pickup locations** | S8.14 to S8.16 | **Gate B** | `AC-VLOC-01` to `-11` | The page rows of B (D-08-04). **It does not need A**: the owner may put it before or after |
| **C — Eligibility and the allowance** | S8.17 to S8.19 | **Gate C** | `AC-VENDOR-08` to `-12` | the eligibility (S8.17) needs A's allowance table; **the allowance acts (S8.18, S8.19) need D-08-10** |
| **D — Suspension and its consequences** | S8.20 to S8.27 | **Gate D** | `AC-VSUSP-01` to `-15`, `-18`, `-19` (`-04`, `-09` fixture verified; `-17` owed) | A and S8.17; **D-08-01, D-08-07, D-08-11**; the confirmation of D-08-02 |
| **E — Close** | S8.28 to S8.31 | **Gate E** | The slice | the milestones that were built |

Milestones B, C and D do not depend on one another except where a task says so; the owner orders them. **Rider creation (`SLICE-009`) depends on none of B to E.**

## 5. The tasks

### Milestone A — Onboarding

*The demonstration of [the slice §6.1](../slices/SLICE-008.md#61-milestone-a--onboarding): Ops creates, an authorized officer approves, the vendor gets its link and signs in, Ops books.*

#### S8.1 — Reconcile the documents with the contract and the code (done, in two passes)

| | |
|---|---|
| **Needs**| none |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Done on 29 November 2026.** The first pass corrected the suspension feature's stale statement that the return disposition cannot be expressed and the wording of `decideHeldParcelDisposition`'s scope (the order's accountable hub, not where the parcel is: text only, the client regenerated). **The second pass, the review of PR #73, verified the three facts the first could only read, and corrected one answer:** **(1)** `SLICE-001` reads **no allowance flag** (no code outside tests reads one); **(2)** `listVendorAccounts` **cannot serve the approval**: it gives the account's sign-in status, **no operation reads an organisation**, and nothing gives the version `decideVendorOrganization` takes (S8.4, S8.10); **(3)** `HeldParcelDisposition.outcome` **already lists `RETURN_TO_VENDOR`**: the first pass read the operation's text, which says it is absent, and repeated it (S8.22).
**Files.** `features/vendor/*.md` (stale sentences only), `delivery/slices/SLICE-008.md`, this plan.
**Does not.** Change a criterion, a state, a permission or an operation.

#### S8.2 — The `VendorOrganization` transition table (`OQ-132`) (done, for the owner's review)

| | |
|---|---|
| **Needs**| S8.1; **D-08-03** (this table) |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** [state-machines.md](../../contracts/state-machines.md) §14 (the state set and the decided transitions of `MSC-DEC-397`), §1.1 (**the written table is the current specification**), the features, and [permissions §6](../../contracts/permissions.md).
**Newly builds.** The table of `VendorOrganization`: creation (`CREATED_BY_OPS → PENDING_SENIOR_OPS_REVIEW` in the one act), `→ ACTIVE`, `→ REJECTED`, `ACTIVE → SUSPENDED`, `SUSPENDED → ACTIVE`, `SUSPENDED → TERMINATED`, every other pair refused with its code; each with actor, guard (**the decider is not the creator unless the acting grant is at tier P**), effects (the one setup grant and its message; the end of the account's recovery requests and grants on `REJECTED` and `TERMINATED`) and failure code. It corrects the two statements of domain-model §6.16 that say the creator and the decider differ "always" (they follow the decision of 25 October 2026).
**Files.** `contracts/state-machines.md` (§14 and the new §24), `contracts/domain-model.md` (§6.16), `contracts/errors-and-enums.md` (one row), `features/vendor/vendor-onboarding-and-allowance.md` (§7, §15), `features/vendor/vendor-suspension.md` (§15), `features/identity/vendor-authentication.md` (§7), `delivery/IMPLEMENTATION_PLAN.md` (row 008), `delivery/slices/SLICE-008.md`, this plan. Beyond the table itself and the two statements of §6.16, the other files held sentences that called the machine untabled or unwritten, which this task makes false.
**Does not.** Write the tables of the allowance or of the holds (S8.18, S8.20); invent a transition that `MSC-DEC-397` and the features do not state.
**Stop if.** A transition the features imply is not in `MSC-DEC-397`.

**Done on 29 November 2026.** [state-machines.md §24](../../contracts/state-machines.md) holds the table: six rows (creation in one act, approval, rejection, suspension, reactivation, termination) and the row that refuses every other pair with `STATE_CONFLICT`, each with its actor, guard, effects and failure codes, the codes being those each operation already declares; §14 now points to it. **The stop condition did not fire:** every transition the features imply is stated by `MSC-DEC-397`, the features or the operations' own text, and none is invented. **Three readings are put to the owner with the table (D-08-03):** **(a)** a **termination revokes the account's registered browsers** (its device credentials), which [credential-recovery §5.7](../../features/identity/credential-recovery.md) hands to this table ("as that slice specifies"), and a suspension does not, so that a reactivated vendor signs in again normally; **(b)** an approver's channel of a kind the vendor never registered is `CREDENTIAL_DELIVERY_FAILED`, the contract's "no deliverable registered channel", and not `VALIDATION_FAILED`; **(c)** the lift's rule needs **who suspended and at which tier**, the sources record the suspender only on each hold ([domain model §6.17](../../contracts/domain-model.md)), and a suspension that holds nothing would leave none: S8.20 adds the record (§7, finding 2). **Corrected with it:** the two statements of domain-model §6.16 that said the creator and the decider differ "always" (the `decided_by` row and the invariant; both now give the tier-P exception), an orphaned sentence after the rejection invariant, and every sentence that called the machine untabled.

#### S8.3 — The Ops page rows of onboarding (`OQ-030`) (done)

| | |
|---|---|
| **Needs**| S8.1; **D-08-04** (rows A); [PRODUCT_DESIGN_DIRECTION.md](../../design/PRODUCT_DESIGN_DIRECTION.md) read first |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Newly builds.** Rows for [the Ops surface document](../../surfaces/ops-portal.md), each naming the reference pattern it adapts (the queue workspace, the record, the task form), the operation it calls, its key and its states: **Vendors** (the existing accounts entry, extended: **two standings said apart**, the application (the organisation's status, who made it, when, who decided it) and the sign-in (the account's status, the secret, the browsers)), **New vendor** (the task form of `createVendorOrganization`, asking for the business contact and the recovery channel as two labelled groups with what each is for), **Vendor approvals** (the approver's queue and the decision, with the channel the approver chooses) and **the booking form's vendor picker** (it lists a vendor whose application is not yet approved as *awaiting approval* and does not let it be chosen). The People and access group already holds *Vendors*; the plan **extends that entry**, it does not add a second.
**Files.** `surfaces/ops-portal.md`.
**Does not.** Build a screen; add a dashboard section, a timer or a placeholder; present the rows as approved; draw a credential, a secret, a setup link or a recovery address.
**Stop if.** A screen needs an operation the contract lacks and S8.4 does not add.

**Done on 29 November 2026.** [surfaces/ops-portal.md §7](../../surfaces/ops-portal.md#vendor-onboarding-routes--slice-008-milestone-a) holds the rows, **approved by the Product Owner for Milestone A the same day** (D-08-04; the words they quote stay drafts). **Three routes join the Vendors entry** (`/admin/vendors/new`, the approvals queue `/admin/vendors/approvals` and the application `/admin/vendors/approvals/{id}`, which holds the decision) and **two are extended** (`/admin/vendors`, `/admin/vendors/{id}`: the application and the sign-in in two columns and two sections, never one badge); the booking form's row (`/pickup-requests/new`) gains the picker's rule, the navigation table and the New menu name the additions, and **no sidebar entry is added**. Every row says its reload, its empty, its refusals in plain words, its unavailable channels and its stale decision. The stop condition did not fire: every screen is served by an operation the contract has or S8.4 adds. **One question is carried to the owner, and it blocks nothing:** the approvals queue is not on *My work*, because `getQueueSummary` counts no vendor queue and adding one changes that read (D-08-12 below).

#### S8.4 — The contract additions of onboarding (done)

| | |
|---|---|
| **Needs**| S8.1; **D-08-04** (the contract additions of A) |
| **Run**| B |
| **Operations**| `createVendorOrganization` (its request schema), `listVendorOrganizations` and `getVendorOrganization` (new); `listVendorAccounts` and `getVendorAccount` (one additive field) |
| **Criteria**| none |

**Builds on.** [openapi.yaml](../../contracts/openapi.yaml); the model of `listStaffIdentities` and `getStaffIdentity` (a list, a record, its `ETag`); `listVendorAccounts`'s scope (the caller's grant; a `hub_id` narrows and never widens).
**Newly builds.** A deliberate contract change, which the owner approves before any code follows, and then the client regenerated and `contract:check` and `api-client:check` passing:
1. **`VendorOrganizationCreate` says what the database and the domain model require**: at least one of `contact_phone` and `contact_email`, and at least one of `recovery_phone` and `recovery_email` (each an `anyOf`), the recovery values in the shapes the database's checks hold (an international number, `^\+[1-9][0-9]{7,14}$`; an address with an `@`), and its text says what each pair is for (a business contact reaches the business; a recovery channel is where the setup and recovery links go).
2. **`listVendorOrganizations`** (the queue: `operational_status`, `hub_id`, `q`, a page) **and `getVendorOrganization`** (the record, with the `ETag` that `decideVendorOrganization` takes as `If-Match`, and later the suspension, the lift and the termination), under `vendor.read` at the caller's scope (Ops Staff and Senior Ops at their hub, Platform Admin and Finance at all hubs): **no new key**. The record carries the status, the business contact, the creator and the decider and their moments, the reason of a rejection, and *whether* a recovery channel exists and which one the approver chose, **never an address or a secret**; a vendor reads none of it. How the two actors are named is for the owner's review of this task (the payer-corrections' reads, which name their two actors, are the precedent).
3. **`VendorAccountSummary` gains the organisation's `operational_status`** (read-only), so the accounts screen and the booking form's picker can say *awaiting approval*. The alternative is that the picker moves to the new list; the owner chooses.
**Files.** `contracts/openapi.yaml`, `packages/api-client` (generated), `contracts/permissions.md` (the `vendor.read` row names the two reads), `features/vendor/vendor-onboarding-and-allowance.md` (§12).
**Does not.** Add a key, a field that carries a credential or a recovery address, or a change to what the `SLICE-000` screens already parse beyond the one additive field; declare a read of a suspension hold (S8.22).
**Stop if.** The additive field changes what the shape guard of the accounts screens accepts.

**Done on 29 November 2026 (contract 5.125.0, approved by the Product Owner the same day).** [openapi.yaml](../../contracts/openapi.yaml): `VendorOrganizationCreate` carries the two requirements as two `anyOf`s inside an `allOf` (the business pair, the setup-link pair) and the shapes the database holds; `listVendorOrganizations` (`GET /vendor-organizations`: `operational_status`, `hub_id`, `q`, a page, oldest first) and `getVendorOrganization` (`GET /vendor-organizations/{id}`, answering the organisation's own `ETag`), both under `vendor.read`; `VendorOrganization` gains `vendor_account_id`, `created_by_name`, `decided_by_name` (the payer corrections' pattern), `has_recovery_phone`, `has_recovery_email` and `delivery_channel`, **never an address**; `VendorAccountSummary` gains `operational_status`; the stale text that called the machine untabled is replaced; the client is regenerated. **Rulings, each the smallest change that the approval needs** (the owner is told in the handoff): **(1)** `createVendorOrganization` declares `HUB_SCOPE_VIOLATION` (a hub outside the grant is refused by that code, as `createStaffIdentity` refuses it) and `decideVendorOrganization` declares `HUB_SCOPE_VIOLATION` and `NOT_FOUND`, as `reissueVendorCredentialSetup` and `approveStaffIdentity` do: **the cross-hub refusal of S8.11 is therefore `HUB_SCOPE_VIOLATION`, not `PERMISSION_DENIED`** (an officer who holds no approval key at all is still `PERMISSION_DENIED`); **(2)** the business phone takes the same international shape as the setup-link phone, so a booking never starts from a number it cannot use; **(3)** the decision's `reason` is one screened line of at most 1000 characters, as a staff note is, so that the audit never refuses it after the act has begun; **(4)** **the additive field is built in this task, not in S8.10**: `contract:check` compares the two implemented reads (`listVendorAccounts`, `getVendorAccount`) with the contract, so the contract and the code change together (`vendor-account-view.ts`, its schemas and ETag, the Ops Portal's shape guard and fixtures). **Files beyond the plan's list:** `architecture/OBSERVABILITY_AND_RECOVERY.md` (the performance catalogue holds one row for every operation: 229), `apps/api/src/vendor/` (the three files above), `apps/ops-web/src/platform/vendor/vendor-shape.ts` and the fixtures. **The shape guard of the accounts screens accepts what it accepted, plus the one field it now requires** (the stop condition did not fire). **Checked**: `contract:check`, `api-client:check`, 18 contract and catalogue test files of the API (1,200 tests, including the new `vendor-onboarding-contract.test.ts`, 25), the Ops Portal's vendor tests (4 files, 136), `vendor-account-routes.db.test.ts` (11) on a disposable database.

#### S8.5 — The grant that lets Ops create (done)

| | |
|---|---|
| **Needs**| S8.1 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** [permissions.md](../../contracts/permissions.md) §7 (`vendor.organization.create`: Ops Staff, Senior Ops, Platform Admin; own hub, Platform Admin all hubs), `bundles.ts` and the way `REPRICE_GRANTS` and migration `0130` add grants after a seed (an addition ends no session).
**Newly builds.** `vendor.organization.create` for Ops Staff and Senior Ops at their hub and for Platform Admin at every hub, as a seed row and as a forward migration for an existing database; the posture and allow-list tests that list bundles and keys, changed in the same task. `vendor.organization.approve` (Senior Ops at their hub, Platform Admin at all hubs, tier P) and `vendor.read` are already held.
**Files.** `apps/api/src/tools/seed/bundles.ts`, one migration, the tests that read the catalogue and the bundles.
**Does not.** Grant any other key of the slice (each comes with its milestone); give a Platform Admin a scope its grant lacks.
**Stop if.** The holders of the key differ between the catalogue and the feature.

**Done on 29 November 2026.** [bundles.ts](../../apps/api/src/tools/seed/bundles.ts) holds `VENDOR_CREATE_GRANTS` (Ops Staff and Senior Ops at their own hub, Platform Admin at every hub, tiers A, S and P) and migration `0136` carries the same rows for a database seeded before them, on the pattern of `0130`: an addition that raises three bundles by one revision and ends no session. The stop condition did not fire: the catalogue row (`A S P · own hub · P: all hubs`) and the feature agree. Tests: the seed's (`seed-data.test.ts`: the key is the slice's, the reach is pinned for each holder, Finance, the Rider and the Vendor hold none, Ops Staff still hold no approval), the migration's (`slice-001-grants.db.test.ts`, a new block after `0130`: the rows, one revision for three bundles, no floor moved, no session ended, a second run changes nothing) and the history baseline of `platform-admin-widening-record.db.test.ts`.

#### S8.6 — The organisation's write path and its guard (done)

| | |
|---|---|
| **Needs**| S8.2 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** Migration `0034` (the three tables, their forced row-level security, the policies of the vendor keys; the API runs with `SELECT`, the account's row lock and the secret's columns); the pattern of migrations `0029` and `0030` (a mutation admitted by a policy that names the authorization key of the operation, or a definer function, under the lint's and the catalogue's rules).
**Newly builds.** **The write path nothing gives the API yet**, in one forward migration: the creation of the organisation, its account and its credential (the recovery channel, the secret null) under `vendor.organization.create`; the decision (status, decider, moment, reason) and the credential's `delivery_channel` under `vendor.organization.approve`; **the transition guard of S8.2's table** as a trigger, so that every refused pair is refused for every writer; and the allow-list and posture lines for every grant it adds. The hub scope of the reads is S8.10's.
**Files.** One migration, `apps/api/src/vendor/vendor-organization.schema.ts` (and the account's and the credential's schemas), `contracts/data-scope-registry.md`, the posture and allow-list tests, a database test of every refused transition.
**Does not.** Edit migration `0034`; give the API an `UPDATE` of the recovery channel's two address columns; let any writer move an organisation along a pair the table refuses.
**Stop if.** The migration lint or the catalogue check wants a grant this block does not name.

**Done on 29 November 2026 (migration `0137`).** The API holds `INSERT` on the organisation and the account, `INSERT` of the recovery channel's two columns on the credential and `UPDATE` of the four decision columns of the organisation, each admitted by a policy that names the key of the operation and the hub of the grant (a creator reads back only the one pending row it made; no read of another organisation is added). **The credential's delivery channel is chosen by a function, not a policy** (`melarc.choose_vendor_delivery_channel`, listed in the posture's approved definer functions): the credential is the authentication capability's alone, so the function runs as the owner under `vendor.organization.approve`, for the one account the transaction locked, while the application is pending, and answers `false`, writing nothing, for a kind the account never registered. **The machine is a trigger** (`vendor_organization_guard`): the five pairs of state-machines §24 and no other, the decision written once with the move out of pending, the identity, the maker and the hub kept, and an approval refused while no channel is chosen. The stop condition did not fire. **Two tests that arranged an organisation by an illegal pair were corrected** (`recovery-completion-routes` and `recovery-request-routes` moved an `ACTIVE` organisation straight to `TERMINATED`: they now suspend it first, which is the machine's own path and leaves recovery open until the termination) and the helper that inserts a vendor now also inserts its allowance row. Tests: `vendor-organization-write-path.db.test.ts` (the creation's every refusal, the decision, the channel function, **all thirty pairs of statuses**), `migrations`, `policy-structure`, `registry-grants`, `migration-lock-order`, `negative-access-sweep`.

#### S8.7 — The maker-checker rule in the database (done)

| | |
|---|---|
| **Needs**| S8.1 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none (proved with `AC-VENDOR-03` at S8.11) |

**Builds on.** `vendor_organization_checker_is_not_maker` (a `CHECK` of `0034`: a decided row's checker is not its maker unless the maker is the reserved system actor) and migration `0032`, which replaced the same kind of check on `staff_identity` with a trigger that reads the maker's bundle grant.
**Newly builds.** The check is dropped and a trigger of its own takes its place, **keeping the constraint's name in its refusal**: a decided row whose checker is its maker is accepted **only if the maker's bundle grants `vendor.organization.approve` at tier P**, or the maker is the reserved system actor (the fixture). The application states the same rule first, from the tier of the acting grant, so the table is the backstop for every other writer. **Tested with every kind of maker in one test**: a Senior Ops maker and an Ops Staff maker deciding their own rows are refused (`23514`, the constraint's name), because neither bundle grants approval at tier P; a Platform Admin maker is accepted; the fixture's reserved actor is accepted. (At the API an Ops Staff creator never reaches this rule: it holds no approval and is `PERMISSION_DENIED` first.)
**Files.** One migration, `apps/api/test/database/` (the test above).
**Does not.** Change who may approve; edit `0034`; apply to a row already decided.
**Stop if.** The maker's tier cannot be read where the trigger runs without a privilege `0032` did not need.

**Done on 29 November 2026 (migration `0138`).** The check is dropped (and removed from the Drizzle schema file) and `vendor_organization_transition_checker` takes its place, **keeping the constraint's name in its refusal**: a decided organisation whose decider is its maker is accepted only if the maker's bundle holds `vendor.organization.approve` at tier `P`, or the maker is the reserved system actor; a maker the table cannot find fails closed. The stop condition did not fire: the trigger reads the maker's identity and bundle as the writer, as `0032` does, because the one case that needs the read is the case where the writer is the maker. **One test holds every kind of maker**: Senior Ops and Ops Staff refused with the constraint's name, a Platform Admin accepted (both actors recorded, the same person), the fixture's reserved actor accepted, an unknown maker refused, a row written directly refused, and a different decider accepted whoever made it.

#### S8.8 — The allowance table and its backfill (done)

| | |
|---|---|
| **Needs**| S8.1 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none (the tables) |

**Builds on.** The organisation table; [data-scope-registry §4.3](../../contracts/data-scope-registry.md), which gives the record to all-hub `vendor.read` and denies it to ordinary hub staff.
**Newly builds.** `vendor_account_allowance`, one row for each organisation, `DISABLED_PREPAYMENT_ONLY` from creation, with who, when and why it last moved (empty until it moves), in a forward migration with forced row-level security, the owner, the registry row and the grants; **a row for every organisation that already exists** (the seeded vendor, and any made before), so that "exactly one for each organisation" holds on the first day; the insert is admitted for the creation of S8.9.
**Files.** `apps/api/src/vendor/vendor-account-allowance.schema.ts`, one migration, `contracts/data-scope-registry.md`, the posture and allow-list tests.
**Does not.** Add a column to the organisation that the domain model does not name; store an amount (the limit is one platform figure and the per-vendor state is a flag); build `enableVendorAllowance` or `disableVendorAllowance` (S8.18); read the row for any decision.
**Stop if.** The migration lint or the posture check wants a grant the block does not name.

**Done on 29 November 2026 (migration `0139`, snapshot by drizzle-kit).** `vendor_account_allowance` has one row for each organisation (unique), `DISABLED_PREPAYMENT_ONLY` from creation, with `decided_by`, `decided_at` and `reason` empty together until it moves, an `ENABLED` row always decided, and **no amount**. It is read by an all-hub `vendor.read` and by the vendor it is about, **not by ordinary hub staff**, and inserted by the creation and the seed alone: the API holds `SELECT` and `INSERT`, **no update and no delete** until Milestone C. The row of every organisation that already exists is made by the migration (tested on a database built before it), and the fixture's function writes its own (replaced, owner and grant kept). The stop condition did not fire. The Drizzle schema was generated by `db:generate`; the one statement it generated for the check dropped in `0138` is not repeated. Tests: `vendor-organization-write-path.db.test.ts` (the one row, the three checks, the read by scope, no update, the backfill, the fixture), `vendor-fixture`, `vendor-accounts`, `registry-grants`.

#### S8.9 — `createVendorOrganization` (done)

| | |
|---|---|
| **Needs**| S8.2, S8.4, S8.5, S8.6, S8.8 |
| **Run**| B, D |
| **Operations**| `createVendorOrganization` |
| **Criteria**| `AC-VENDOR-01`, `-02` |

**Builds on.** The tables of S8.6 and S8.8; [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.7a (the identifier's form); `vendor-vocabulary.ts` (its alphabet, length and pattern); the idempotency store.
**Newly builds.** One transaction that creates the organisation in `PENDING_SENIOR_OPS_REVIEW` with `created_by` the caller, its allowance row, its `VendorAccount` and its `VendorCredential` (**a null secret, the recovery channel, no `delivery_channel` until the approver chooses**); the identifier is **drawn here** from a cryptographically secure source over the shared constants and retried on the unique index (the only draw today is the fixture tool's, which the API does not import); **before anything is written** a request with no business contact, no recovery channel or a recovery value of the wrong shape is `VALIDATION_FAILED`, naming what is missing, and a hub outside the caller's grant is refused; **no setup grant is issued and no secret is accepted** (the request has no field for one, tested as an absence); `vendor.organization.created` (ordinary, a maker act). Own hub for Ops Staff and Senior Ops, all hubs for Platform Admin. Tests: each missing rule alone and both, with the database's checks never being what answers; a replayed `Idempotency-Key`; the five surfaces.
**Files.** `apps/api/src/vendor/vendor-organizations.controller.ts`, `.service.ts`, `-schemas.ts`, `-providers.ts`, `vendor.module.ts`, `apps/api/src/tools/contract/implemented-scope.ts`, the generated client, tests.
**Does not.** Issue a grant, enable the allowance, check for a duplicate (D-08-06), or accept a hub outside the caller's grant.
**Stop if.** Creation would need an identifier or a field the contract does not carry.

**Done on 29 November 2026 (contract 5.125.0; migrations `0140`, `0141`).** `apps/api/src/vendor/` holds the controller, the service (`VendorOrganizations`), the schemas, the view and its ETag, the providers and the identifier's draw; the operation is in `IMPLEMENTED_OPERATIONS` and `contract:check` finds no drift (133 operations). **One transaction** (the key's idempotency record, the organisation in `PENDING_SENIOR_OPS_REVIEW` made by the caller, the `ACTIVE` account with an identifier **drawn from the secure source and retried on the unique index** by a tested helper, the credential with the recovery channel, **no secret and no delivery channel**, the allowance, the event `vendor.organization.created`); **no grant, no job, no message and no address in any answer or event** (tested by absence). The hub is judged first (`HUB_SCOPE_VIOLATION`; an all-hub grant naming a hub that does not exist is a `VALIDATION_FAILED`), then the shape; **a request with no business contact, no setup-link channel or a value of the wrong shape is refused by the contract's schema before anything is written, naming the members** (`/contact_phone` and `/contact_email`, `/recovery_phone` and `/recovery_email`); the two pairs are stated in the schema as *the one absent makes the other required*, both ways, **instead of the `anyOf` S8.4 first wrote, because the validator names the failing members of the first and not of the second** (a change of the contract's own text and of its test, no change of what is required). Names are well-formed text with no control character; a recovery destination no message could be queued to is refused now, not after weeks of waiting. **Found and corrected on the way**, each by a test that failed: the creator reads back the one account it made (PostgreSQL judges `INSERT ... ON CONFLICT` by the table's read policy, so migration `0137` carries `vendor_account_create_select`); the audit's closed set of object types gained `VendorOrganization` (migration `0141`, generated, and the vocabulary); `createVendorOrganization`'s stale `422` response was removed from the contract (no code of it ends there); the names of the two officers come from `melarc.vendor_organization_names` (migration `0140`, read-only, for staff under the three vendor keys). Tests: `vendor-organization-create-routes.db.test.ts` (27: the whole act and what it leaves, the maker's event, every refusal, the retry, the four surfaces), `vendor-account-identifier.test.ts` (4), the contract test, and the catalogue set (`migrations`, `policy-structure`, `registry-grants`, `audit-event`, `negative-access-sweep`: 11 files, 746 tests).

#### S8.10 — The organisation reads (done)

| | |
|---|---|
| **Needs**| S8.4, S8.6 |
| **Run**| B, D |
| **Operations**| `listVendorOrganizations`, `getVendorOrganization`; `listVendorAccounts`, `getVendorAccount` (the additive field) |
| **Criteria**| `AC-VENDOR-05` (*readable through `vendor.read`*) |

**Newly builds.** The two reads of S8.4 (**the additive field was built with S8.4**, because the contract check compares the two account reads that exist), **scoped to the caller's grant as `listVendorAccounts` is** (a `hub_id` narrows and never widens; one outside the grant is an empty page; a record of another hub is told as `getVendorAccount` tells it), the hub judged in the statement and in the service, because the organisation's read policies name keys and no hub (the booking judges it the same way), and its scope-probe policy (`0049`) and `RECORD_ENTITIES` row checked to serve these reads; the `ETag` is the organisation's version; **a rejected record stays queryable with its reason; a vendor reads none of it.** Tests: **a second officer, in a new session, opens a pending application and decides it on the version they read**; a stale version is `STATE_CONFLICT` at S8.11; an officer of another hub does not see it; no address and no secret in any answer; the five surfaces.
**Files.** `apps/api/src/vendor/` (a controller, service and schemas for the two reads), one migration for the policies, the generated client, tests.
**Does not.** Add a field that carries a credential or an address; read another hub's organisation without the grant.
**Stop if.** The additive field changes a response `SLICE-000`'s screens already parse.

**Done on 29 November 2026 (migration `0140` carries the names; the additive field was built with S8.4).** `listVendorOrganizations` and `getVendorOrganization` are in `vendor-organizations.controller.ts` and `.service.ts`, in `IMPLEMENTED_OPERATIONS`, the route inventory and the performance catalogue (`contract:check`: 135 operations, no findings). **The scope is the account's policy**: the rows are read through the account (`vendor_account` joined to its organisation), whose read policy holds the hub of the grant, so a hub's staff read their hubs and an all-hub grant reads every hub; `hub_id` narrows and never widens, and a hub outside the grant is an empty page answered with no statement. **The organisation's own read policy names keys and no hub** (0034), so the guard finds every organisation visible and cannot tell another hub's from an absent one: the service judges the scoped statement's miss itself (`HUB_SCOPE_VIOLATION` for a record that exists in a hub the grant does not reach, `NOT_FOUND` for one that does not), the hub axis being informative by the Product Owner's decision. The record carries its `ETag` (the digest of the whole representation: it moves with the status, the decision, the reason and the chosen channel and with nothing a sign-in touches). The credential's three indicators come from `melarc.vendor_credential_facts` in the same `REPEATABLE READ` snapshot, and the two officers' names from `melarc.vendor_organization_names`; **no address, no secret and no link is read or returned** (tested for four kinds of reader). A read outside the actor's own hub writes the bounded `auth.hub_boundary.crossed`. Oldest first, `q` as text (`%` and `_` mean themselves). **The additive field** on the two account reads moves the account's version when its organisation is decided, so that a re-issue read before the decision is stale. The stop condition did not fire. Tests: `vendor-organization-read-routes.db.test.ts` (17: **a second officer in a new session reads the same record, maker and version**, the version moves and does not move, a rejected record stays readable with its reason, the scope, the filters, the paging, the surfaces, the audit, the additive field), the route inventory, the openapi description and `negative-access-sweep` (487), with `vendor-accounts`, `vendor-account-routes`, `create-routes` and `write-path`.

#### S8.11 — `decideVendorOrganization` (done)

| | |
|---|---|
| **Needs**| S8.7, S8.9, S8.10 |
| **Run**| B, D |
| **Operations**| `decideVendorOrganization` |
| **Criteria**| `AC-VENDOR-03` to `-07`, `-13`, `-14`; `AC-VSUSP-16` |

**Builds on.** S8.9 and S8.10; the setup grant issue and its delivery job (the re-issue's own function, which carries the account identifier beside the link); the account's lock; the credential-recovery rule that the transition into `REJECTED` ends the account's outstanding recovery requests and grants.
**Newly builds.** Under the organisation's and the account's locks: approval moves the record to `ACTIVE`, stores the `delivery_channel` the approver chose and issues **exactly one** `VENDOR_CREDENTIAL_SETUP` grant, delivered to that channel and **never to an address in the request**, with the account identifier beside the link; if no deliverable channel exists nothing is written (`CREDENTIAL_DELIVERY_FAILED`); rejection requires a reason (`REASON_REQUIRED`, checked first), reaches the terminal `REJECTED`, issues no grant and ends the account's outstanding recovery in the same transaction; a decision on a record not pending, or on a stale version, is `STATE_CONFLICT`; `vendor.organization.approved` and `.rejected` (enhanced) carry both actors. **The three people are tested, not two:** Ops Staff are `PERMISSION_DENIED`; a Senior Ops creator is `SELF_APPROVAL_FORBIDDEN` and another Senior Ops of the hub is accepted; a Platform Admin whose grant is at tier P is accepted on a record it made, with both actors recorded (the exception lifts the same-actor rule and nothing else); Senior Ops of another hub is `HUB_SCOPE_VIOLATION` (S8.4's ruling: the operation declares it as its siblings do; `PERMISSION_DENIED` is an officer who holds no approval key at all). **No operation returns a rejected record to review** (`AC-VENDOR-14`, `AC-VSUSP-16`): a test reads the contract for that absence. The approval leaves the allowance `DISABLED_PREPAYMENT_ONLY` and emits no allowance event (`AC-VENDOR-07`).
**Files.** The service and controller of S8.9, the grant and delivery integration, tests.
**Does not.** Enable the allowance; choose the channel for the approver; notify the vendor other than by the grant's delivery.
**Stop if.** The setup grant's delivery needs a channel the credential does not hold.

**Done on 29 November 2026.** `VendorOrganizations.decide` and the route `POST /vendor-organizations/{id}/decision` (136 operations, `contract:check` finds no drift; the contract gained the `404` its declared `NOT_FOUND` needs). **One transaction** under the account's lock and then the organisation's own row, in the order the contract states: the reason of a rejection before the record is read (`REASON_REQUIRED`; a reason the audit would refuse is `VALIDATION_FAILED` naming `/reason`); the version (`STATE_CONFLICT`, for a stale one and for an application no longer pending); **the maker-checker rule last** (`SELF_APPROVAL_FORBIDDEN`, lifted by the acting grant at tier `P` and by nothing else, with the database's trigger (0138) as the backstop for every writer); then, for an approval, the channel (`melarc.choose_vendor_delivery_channel`: a kind never registered is `CREDENTIAL_DELIVERY_FAILED` with nothing written), the move to `ACTIVE`, **exactly one** `VENDOR_CREDENTIAL_SETUP` grant issued by the platform's own store and its message queued to **the registered address of the chosen kind** (read under the lock, never from the request, which has no member for an address) **with the account identifier beside the link**, the events (`auth.setup_grant.issued`; `vendor.organization.approved` or `.rejected`, enhanced, with the status, the decider and the chosen kind as a before and after, both actors and the grant in the related ids, `decider_is_maker` in the detail, **never the token or an address**). Nothing is sent on the response path: the job is untouched (`QUEUED`, no attempt), so a provider's later failure is its own outcome. **The allowance is never touched** and no allowance event is written. A rejection issues no grant and no message, is terminal, keeps its reason, and is not undone: no operation of the contract reopens it and no request carries a status. A cross-hub record is `HUB_SCOPE_VIOLATION` (the organisation's read policy names no hub, so the service tells it, as in S8.10) and one that does not exist is `NOT_FOUND`. **The stop condition did not fire**: the credential holds the channel the approver chose, by the function of `0137`. Tests: `vendor-organization-decide-routes.db.test.ts` (22: the whole approval from a second officer's session, the phone, the unregistered kind, the allowance, the event, the job, the request's shape; the rejection and the order of its reason; the stale version and the two officers deciding together, one winner, one grant, one message; **the three people**: Ops Staff `PERMISSION_DENIED`, a Senior Ops maker `SELF_APPROVAL_FORBIDDEN` and another Senior Ops accepted, a Platform Admin accepted on its own application with both actors recorded and the exception lifting that rule only; Senior Ops of another hub; the surfaces), the route inventory, the openapi description and `negative-access-sweep` (492).

#### S8.12 — The onboarding screens

| | |
|---|---|
| **Needs**| S8.3 (approved), S8.9, S8.10, S8.11 |
| **Run**| B, W |
| **Operations**| `createVendorOrganization`, `listVendorOrganizations`, `getVendorOrganization`, `decideVendorOrganization`, `listVendorAccounts` |
| **Criteria**| the Ops halves of `AC-VENDOR-01` to `-06`, `-13` |

Each screen reads [PRODUCT_DESIGN_DIRECTION.md](../../design/PRODUCT_DESIGN_DIRECTION.md) first, is composed from one of its page templates, takes its words from one table the Product Owner approves (drafts until then), judges every answer through a shape guard held to the contract by answers captured from the API, never hand-writes an API type, and ends with a browser test on the real stand-in and axe at the verified widths.
**Newly builds.** **New vendor** (the two contacts in two labelled groups, each saying what it is for, and saying that a booking asks for a pickup phone when the business contact has none); **Vendor approvals** (the queue and the decision, **read from the server**, so that a reload or another officer's browser shows the same application, its creator and its version; approve with the channel chosen among the registered ones, or reject with a reason; the decision is sent on the version read); **the Vendors list and record**, with the application and the sign-in apart; **the booking form's picker**, which lists a vendor whose application is not yet approved as *awaiting approval* and does not let it be chosen.
**Does not.** Draw a credential, a secret, a setup link or an address of a recovery channel (**no page may have a field capable of displaying one**); name a role or a permission key; offer an act the held keys do not allow (the server decides, the screen only follows); present a figure that was not read.
**Stop if.** A screen needs an answer the reads of S8.10 do not give.

**Done on 29 November 2026.** `/admin/vendors/new`, `/admin/vendors/approvals` and `/admin/vendors/approvals/{id}` are built over `platform/vendor/vendor-organization-{shape,api}.ts` (the shape guard reads the contract's fields and no other, so an address, a link or a secret has nowhere to go), with words in `vendor-onboarding-copy.ts` (drafts for the Product Owner). The list shows the application and the sign-in as two standings; the record has an *Application* section of its own read and offers a setup-link re-issue only for an approved application; the booking form's vendor picker finds a vendor whose application is not approved, says why and offers no way to choose it (`PickerOption.unavailable`). The decision is made on the version read (a conflict clears the choice and keeps the reason), and a lost answer of the creation is sent again under the same key. **One presentation change from the text of S8.3, for the Product Owner to confirm: *Approvals* is a link in the header of `/admin/vendors`, beside *New vendor*, and not a second tab** (two queues, not two views of one). Two further, routine: a status domain `VENDOR_APPLICATION` joined the one table of statuses (and its document), and an icon `add-vendor`. The credential guard of the identity screens now names the one form that may hold the setup-link pair (it is written, never read back) and fails on any other file that names it. Checked (targeted, 29 November 2026): ops-web typecheck and lint; the vitest files of the vendor pages (list 35, record 23, new 25, approvals 18, application 28), of the navigation, the picker, the booking page, the status table and the guards the change reaches; `recovery.spec.ts` 18, `pickup.spec.ts` 158 and the new `vendor-onboarding.spec.ts` 6 in Chromium against the production build.

#### S8.13 — The journey and the acceptance of Milestone A

| | |
|---|---|
| **Needs**| S8.12 |
| **Run**| E, L, M |
| **Operations**| none |
| **Criteria**| every criterion of Milestone A, cited |

**Newly builds.** The journey of [the slice §6.1](../slices/SLICE-008.md#61-milestone-a--onboarding) on the real stack through the harness's journeys (`e2e/`; the `SLICE-001` journeys are the pattern: the real worker, a browser for Ops, the vendor's own setup and sign-in at API level, each step citing the criteria it walks) **on a day the hub works**; the setup link is read from the capture sink and **the note says so**, with what is owed to release gate G3; the exception paths of the script, each shown; a record, generated from the repository as `SLICE-001-ACCEPTANCE.md` is, that **the owner walks and signs**.
**Does not.** Build a provider or a Vendor PWA screen; present a journey that was not run as run.

**Done on 29 November 2026.** `e2e/harness/journeys/vendor-onboarding-journey.ts`, registered last in the list of `staff-journeys.ts`, walks on the real stack (API, database, delivery worker, capture sink, built Ops Portal): two officers made through the screens by the two administrators; a maker adds a vendor; the application is read from the server by an approver in a session of its own and approved with a chosen channel; the link reaches the captured sink for that kind of channel alone, with the account identifier; the vendor sets its secret, registers its browser and signs in (the vendor's half is an API client: no Vendor PWA); Ops selects the vendor and books a pickup for the next day the hub works; a rejection needs a reason and stays final, and the same business applies again as a new application. Exception paths shown: the maker is offered and given no decision on what it made, nothing is sent before approval or for a rejection, an unapproved vendor cannot be chosen in the booking picker. It cites `AC-VENDOR-01` to `-07` and `-14` and `AC-VSUSP-16`. **Owed and named:** (1) the link is read from the capture sink, so "received" is owed to release gate G3; (2) nothing is arranged for the booking (see the correction batch below: the vendor has a business email, no phone and no saved location); (3) the journey runs after the first two journeys of the list (the two administrators), so a run that selects it selects those two with it; (4) a decision on a moved version and a decision by a second approver at once are proved by the database and browser tests, not here; (5) **the generated acceptance record that the owner walks and signs is not built** (the generator of `SLICE-001-ACCEPTANCE.md` is slice 1's): the owner's walk is unsigned. The server's refusal of a booking for a vendor whose application is not approved has its own database test (`pickup-request-creation-routes.db.test.ts`).

**The correction batch of Milestone A, 29 November 2026** (an external review before the owner's walk; each finding was verified against the code before it was changed). **(1) First pickup:** verified, the own-packages form had no phone field, the request never carried `primary_phone`, and a vendor with no saved location was told "the default saved location" would be used. The form now asks for the pickup phone, says a vendor with no saved location has none and asks for the address of this pickup (sent as `location_overrides`), and does not offer the choice it cannot honour; the journey is now an **email-only business with zero saved locations** and arranges nothing (the `add-saved-location` arrangement was removed). **(2) Database authority:** verified, migration `0142` restates three rules: `vendor_organization_names` reads the organisations **of the caller's hubs** (it held no hub), the credential insert is bound to **the account of the creator's own pending application**, and the decision's update policy requires **a pending source** (the key could set a suspended organisation `ACTIVE`; shown by running the new test against the old policy). Tests in `vendor-organization-write-path.db.test.ts`. **(3) Rejection cleanup:** verified, the decision wrote no cleanup; `melarc.end_vendor_outstanding_credentials` (a definer function under the key of the decision, for the account the transaction has locked and an organisation rejected in it) ends the outstanding setup grants and recovery requests and cancels their delivery jobs, in the transaction of the rejection; test in `vendor-organization-decide-routes.db.test.ts` with outstanding records arranged first, a refused rejection ending nothing. **(4) The function list:** verified, `bootstrap-functions.db.test.ts` expected 75 functions against 77 (and 78 with the new one); updated. **(5) The cross-hub refusal:** the decision of another hub's application is `PERMISSION_DENIED` (`AC-VENDOR-13`), as recommended; the authorized staff read keeps `HUB_SCOPE_VIOLATION`; the contract (5.125.0, still unreleased), the route, the copy and the tests agree, and the earlier ruling of S8.4 that a cross-hub decision is `HUB_SCOPE_VIOLATION` is withdrawn. **The decisions:** the Approvals link, the status domain and the icon are approved; the wording edits are made (*Approval queues a setup link for the channel you choose*; *choose another registered channel* only where a second is registered, otherwise *try again when this channel is available*); the credential guard's exception stays write-only and its test now fails on any property access of either name, and the create, list and detail answers are already held free of the raw addresses by `vendor-organization-create-routes` and `-read-routes`. One consequence of (2) found while testing: the decision reads the organisation under the account's lock and takes the row's own lock only for an application that awaits review, because a locking read of a decided row is now hidden by the policy.

**Gate A.** The owner walks §6.1 of the slice: the four people, every exception row, the link from the sink and the booking.

### Milestone B — Saved pickup locations

*Independent of A in code: the owner may put it before or after A. It needs no new key: `vendor.pickup_location.manage` is already held by Ops Staff, Senior Ops, Platform Admin and the vendor.*

#### S8.14 — Manage a vendor's saved locations (Ops, and the vendor's own)

| | |
|---|---|
| **Needs**| S8.1; **D-08-04** (rows B) |
| **Run**| B, D |
| **Operations**| `createVendorPickupLocation`, `updateVendorPickupLocation`, `setDefaultVendorPickupLocation`, `deactivateVendorPickupLocation` |
| **Criteria**| `AC-VLOC-01` to `-08`, `-10`, `-11` |

**Builds on.** `vendor_pickup_location` and `listVendorPickupLocations`; **the one-default index and the rule that a default is active, which `0045` already holds**; the pickup request that copies the location it books (`resolved_pickup_location`). **The table is read-only to the API today.**
**Newly builds.** The write path (policies that name the key of each operation, or definer functions, in one forward migration) and the four operations: **the first location of a vendor becomes the default and a later one does not; exactly one default, moved in one act**; **editing a location never rewrites a request already booked** (a test edits the location after booking and reads the request); a deactivated location is kept, cannot become the default, and the default cannot be retired while others are active (the last one may be); **serviceability is not evaluated at save** (it is judged at booking, as before); Ops acts at their own hub, Platform Admin at all, and a vendor at its own record.
**Files.** `apps/api/src/vendor/vendor-pickup-locations.*`, `vendor-pickup-location.schema.ts`, one migration, tests.
**Does not.** Geocode or validate a place; change the booking's own choice of destination.
**Stop if.** The migration lint wants a grant the block does not name.

#### S8.15 — The vendor's own reach

| | |
|---|---|
| **Needs**| S8.14 |
| **Run**| B, D |
| **Operations**| the four of S8.14, as the vendor |
| **Criteria**| `AC-VLOC-09` |

**Newly builds.** The tests, with the vendor's own session, that a vendor manages only its own locations and that another vendor's location id is answered **exactly as one that does not exist**; the vendor's half of each operation verified at API level, its screen being `SLICE-015`'s.
**Does not.** Build a Vendor PWA screen.

#### S8.16 — The locations screen and the journey of Milestone B

| | |
|---|---|
| **Needs**| S8.14, S8.15 |
| **Run**| B, W, E |
| **Operations**| the four of S8.14 |
| **Criteria**| the Ops halves of `AC-VLOC-01` to `-08` |

**Newly builds.** *A vendor's saved locations* on the vendor's record (as S8.12 builds its screens), the journey of [§6.2](../slices/SLICE-008.md#62-milestone-b--saved-pickup-locations), its criteria cited.

**Gate B.** The criteria `AC-VLOC-01` to `-11` pass on the real routes, the pickup request still books on a saved location, and no booked request changed.

**Done on 30 November 2026 (S8.14 to S8.16, built, uncommitted; Gate B is the owner's walk).** *Contract 5.126.0* (unreleased): `VendorPickupLocation` carries a required `version` (the quoted `ETag`, sent back as `If-Match`), the four operations declare `NOT_FOUND`, the creation `HUB_SCOPE_VIOLATION` and `STATE_CONFLICT`, and the stale 422 is gone. *Migrations* `0143` (the audit object type `VENDOR_PICKUP_LOCATION`) and `0144` (insert and update policies in one `CASE melarc.principal_type()` each, staff through an organisation visible under the manage key and, for a creation, `ACTIVE`; the vendor through its own organisation; `INSERT` and a column-limited `UPDATE` granted to the runtime role; the audit insert policy for a vendor's own location events). *API* `vendor-pickup-locations.{controller,service,providers}.ts`: the first active location is the default and a later one is not; the default moves in two statements of one transaction under the one-default index; the creation takes an `Idempotency-Key` and is replayed; the version is compared under a lock on the organisation's locations (staff cannot lock the organisation row); a location of another vendor is `NOT_FOUND`, exactly as one that does not exist; a deactivated location is kept and cannot become the default; the default cannot be retired while another is in use; a booking copies the place it was made for, so a later edit changes no request (proved by a test and by the journey). *Portal* `VendorLocationsPanel` on the vendor's record (table and cards, the acts through `ActDialog`, the words in `vendor-location-copy.ts`, drafts for the owner) and `version` in the pickup shape. *Journey*: the onboarding journey now also saves two locations from the portal, moves the default, saves and changes a third from the vendor's own session, books Ops on it and changes it afterwards.

**Conflicts and findings for the owner (S8.14 to S8.16).** (1) `AC-VLOC-09` says `PERMISSION_DENIED` for another vendor's location; the platform's existence rule and S8.15 here say `NOT_FOUND` alike for foreign and absent: **built as `NOT_FOUND`**. (2) `AC-VLOC-10` says `PERMISSION_DENIED` for an Ops officer of another hub: built so on update, default and retire; the creation names the vendor on its path, so the guard's `HUB_SCOPE_VIOLATION` stays there (as for every operation that names an organisation). (3) Serviceability is not judged at save, as the plan says; a location the hub cannot serve is refused only when it is booked. (4) `createVendorPickupLocation` takes an `Idempotency-Key` and is listed `NORMAL` in the observability catalogue: the consistency test passes; say if it should be `ENHANCED`.

### Milestone C — Eligibility and the allowance

#### S8.17 — `getVendorOperationalEligibility`

| | |
|---|---|
| **Needs**| S8.8 (the allowance table); the answer to S8.1 item 1, which is in |
| **Run**| B, D |
| **Operations**| `getVendorOperationalEligibility` |
| **Criteria**| `AC-VENDOR-11`, `-12` |

**Builds on.** The allowance row, the organisation's status, `vendor_financial_standing` and, from S8.26, the security hold. **What exists today: `SLICE-001` reads no allowance flag.** Its commercial gate (`itemization.service.ts`, `order-confirmation.ts`) resolves an order to `NO_VENDOR_CHARGE` or `PAYMENT_REQUIRED` from the vendor's portion alone, **for every vendor, as if every allowance were disabled**; the `CREDIT_RESERVED` branch of [state-machines.md](../../contracts/state-machines.md) §8 has no builder and no exposure exists.
**Newly builds.** The derived projection that says *may this vendor book today* and *does the vendor-paid portion need prepayment*, **lossy on purpose**: no field, code or message says which of the four conditions holds, and none says a security hold exists. **`requiresPrepayment` reports what the commercial gate does, never what the flag says**: it is `true` for every vendor until the slice that builds the reservation, even if the allowance row says `ENABLED`. `AC-VENDOR-11` (a vendor portion above zero with the allowance disabled resolves `PAYMENT_REQUIRED` and the order cannot reach `READY_FOR_DISPATCH` until it is settled) is **already true of the code and is proved here on the real route against a vendor made by Milestone A**. It reads three conditions now; S8.26 adds the fourth.
**Files.** The vendor module, tests; the generated client only if the answer's shape changes.
**Does not.** Restate the commercial machine; build `CREDIT_RESERVED` or the exposure; expose the projection's inputs; treat `OVERDUE` as suspension or as the flag.
**Stop if.** A reader of the vendor's standing is found that the plan did not name, or the proof needs a change to a price or a state `SLICE-001`'s tests pin.

**Done on 30 November 2026 (S8.17, built, uncommitted).** *Contract 5.127.0:* the operation names the organisation in the path, is read by a staff browser session alone (`riderSession` withdrawn: no rider holds `vendor.read`) and declares `HUB_SCOPE_VIOLATION` and `NOT_FOUND`; the optional members of the answer stay unanswered until Milestone D gives them a source. *Migration `0145`:* the allowance is a global control that only an all-hub reader may read, so the one function `melarc.vendor_allowance_state_for_eligibility` judges the caller (staff under `vendor.read`, the organisation in a hub of the grant) and returns the state alone, under a new capability `vendor_eligibility` (registered in `task-capabilities.ts`, `capability-access.ts`, the registry §5.2 and the definer allow-list); a hub officer still reads no row of the allowance. *API:* `vendor-operational-eligibility.{ts,service,controller,providers}.ts`: the three records are read in one snapshot and handed to `eligibilityOf`, which says `mayCreatePickup` (an `ACTIVE` organisation) and `requiresPrepayment`; **`requiresPrepayment` is true for every vendor** (`CREDIT_RESERVATION_BUILT = false`), whatever the flag, and an overdue vendor may still book. `AC-VENDOR-11` is `SLICE-001`'s `AC-SLICE-001-51` on the real route (no new test here); `AC-VENDOR-12` is `vendor-operational-eligibility-routes.db.test.ts` (12 tests: an enabled allowance and an overdue standing still say prepayment, a non-active organisation cannot book, another hub's officer is `HUB_SCOPE_VIOLATION`, the answer has four members). **S8.18 and S8.19** follow: the owner first chose D-08-10 (c) on 30 November and then, the same day, **(b) with D-12 retained**; [the brief of (c)](SLICE-008-CREDIT-RESERVATION-BRIEF.md) is deferred to the ledger work.

#### S8.18 — `enableVendorAllowance` and `disableVendorAllowance` *(waits for D-08-10)*

| | |
|---|---|
| **Needs**| S8.17; **D-08-10**; **D-08-03** (the allowance table) |
| **Run**| B, D |
| **Operations**| `enableVendorAllowance`, `disableVendorAllowance` |
| **Criteria**| `AC-VENDOR-08`, `-09`, `-10` (with `-07`, proved at S8.11) |

**Newly builds.** First, **the table of `VendorAccountAllowance`** (two states, Platform Admin, a reason both ways, an idempotent call refused `STATE_CONFLICT`), written and reviewed. Then, as the owner's answer to D-08-10 decides: Platform Admin only, all hubs; the organisation must be `ACTIVE`; a reason mandatory both ways (`REASON_REQUIRED`); **no probation threshold is evaluated**; the state is a flag; **disabling reprices and reverses nothing** (a test with confirmed itemized orders and an outstanding obligation shows every `commercial_state` and every obligation unchanged); `vendor.allowance.enabled` and `.disabled` (enhanced). **The act records a decision and changes no order**, and every word that describes it says so.
**Does not.** Read the global limit's exposure (the statement slices'), change an order, move on suspension or reactivation (`AC-VSUSP-13`), or let any answer, message or screen tell a vendor that credit can be used.
**Stop if.** The commercial machine's branch on the flag reads a column other than the allowance row.

#### S8.19 — The allowance screen and the journey of Milestone C

| | |
|---|---|
| **Needs**| S8.17, S8.18 |
| **Run**| B, W, E |
| **Operations**| `enableVendorAllowance`, `disableVendorAllowance`, `getVendorOperationalEligibility` |
| **Criteria**| the Ops halves of `AC-VENDOR-08` to `-12` |

**Newly builds.** The allowance act on the vendor's record (words the owner approves, **saying exactly what it changes and what it does not**), the eligibility shown as the projection gives it, and the journey of [§6.3](../slices/SLICE-008.md#63-milestone-c--the-eligibility-and-the-allowance-the-allowance-acts-wait-for-d-08-10).

**Gate C.** Platform Admin records and reverses the decision with reasons; Senior Ops cannot; the eligibility says what the gate does and discloses none of the four conditions; disabling touches no confirmed order.

**Done on 30 November 2026 (S8.18 and S8.19, built, uncommitted; Gate C is the owner's walk).** *Contract 5.128.0:* `enableVendorAllowance` and `disableVendorAllowance` as built (the allowance's `version` as `If-Match`, the new one as `ETag`, `NOT_FOUND`, `STATE_CONFLICT` for a stale version, an organisation that is not `ACTIVE` and a call that changes nothing; `REASON_REQUIRED` in both directions) and **a new read, `getVendorAllowance`** (`GET /vendor-organizations/{id}/allowance`, `vendor.read`, an all-hub reader's only), added because no existing read carried the state or the version the screen needs: **a contract addition the owner is asked to confirm**. *Migrations:* `0146` (the audit object type `VendorAccountAllowance`), `0147` (the select and update policies on the allowance under the two keys, all hubs, one direction for each key, who, when and why written with the decision; the organisation readable under the keys), **`0148` (a finding: the two keys were in the catalogue and in no bundle, so no one could use the operations; they are granted to the Platform Admin at every hub, as an addition that ends no session)**. *API:* `vendor-allowance.{service,controller,providers}.ts`; the act reads the allowance and its organisation under the row's lock, writes the state, the decider, the moment and the reason, and writes one enhanced event with the state either side and the reason and **no amount**; it reads and writes no order, price or obligation (a test reads the statements the login sent). *Portal:* `VendorAllowancePanel` and `VendorEligibilityPanel` on the vendor's record: the panel is for the holders of the two keys, **says before the act and in its dialog what turning it on does not do** (goods do not leave unpaid; every part of a delivery charge the vendor owes is paid before dispatch; no existing order, price or amount owed changes; credit, billing and statements come later), asks for a reason, and tells a stale version; the second panel tells the eligibility's two facts and nothing of why. *Journey:* Senior Ops sees none of it and is refused by the API; a Platform Admin turns it on with a reason, the vendor still pays before dispatch (the eligibility says so), and turns it off with one. **The words are drafts for the owner's approval** (`vendor-allowance-copy.ts` and `ALLOWANCE_WORDS`).

### Milestone D — Suspension and its consequences

*Needs Milestone A and S8.17, and the owner's answers to D-08-01, D-08-07 and D-08-11. The table below is what D-08-01 is about.*

| Where the goods are when the suspension lands | What records them today (after `SLICE-001`) | What D-08-01 decides |
|---|---|---|
| With the vendor, a pickup requested or confirmed | the pickup request (and a stop once dispatched) | whether it is stopped, and what a rider already on the way does |
| With a rider on a pickup run | the stop, the collection and the run's custody | whether the rider can still collect and hand over and is never left holding goods |
| Handed to the hub, not yet checked in or counted | the intake | whether the hub checks in and counts |
| Checked in, no order yet | the intake's parcel | whether an order may be made; **no hold row can exist, because a hold names an order** |
| An order exists (awaiting recipient confirmation, here) | the order | the hold the domain model describes |
| Ready, assigned, out for delivery (`SLICE-002`, `SLICE-003`) | arranged orders only | the hold, with rider custody recorded and never recalled |

#### S8.20 — The tables of suspension and holds

| | |
|---|---|
| **Needs**| Gate A; S8.17; **D-08-01**, **D-08-03** (the hold table and the record of who suspended), **D-08-07**, **D-08-11** |
| **Run**| B, D |
| **Criteria**| none (the tables) |

**Newly builds.** **The table of `VendorSuspensionHold`**, written and reviewed, with the record that makes the lift symmetric (who suspended, at which tier, proposed here as one row for each suspension because the domain model has no field for it); then the suspension record, `vendor_suspension_hold` (one row for each held item: the order, the accountable hub, the custody location, the state, the snapshotted grounds and reason, the deciding actor and reason) and `security_risk_hold` (the machine of [state-machines §21](../../contracts/state-machines.md), signed), each with forced row-level security, the registry rows (**what each reader sees is what D-08-07 and D-08-11 decided: the registry row of the suspension hold is corrected in the same task to say so**) and the posture and allow-list lines.
**Does not.** Give the vendor any grant on a security hold; give any hub staff a read the owner did not approve.

#### S8.21 — `suspendVendor`

| | |
|---|---|
| **Needs**| S8.20 |
| **Run**| B, D |
| **Operations**| `suspendVendor` |
| **Criteria**| `AC-VSUSP-01` to `-07` |

**Newly builds.** Under the organisation's and the account's locks: one of the four grounds and a reason (`VALIDATION_FAILED`, `REASON_REQUIRED`), the organisation and its account `SUSPENDED`, **every live session ended with reason `SUSPENDED`** in the same transaction, a later `vendorSignIn` refused as it already refuses any non-`ACTIVE` account; **one hold for each item D-08-01 names, each with the hub that answers for it and where it is** (an item out for delivery records rider custody and is **held as a record, never recalled**); **nothing is charged, reversed or repriced and no `ReturnRecord` exists afterwards** (`AC-VSUSP-05`); own hub for Senior Ops and all hubs for Platform Admin; `STATE_CONFLICT` on an already suspended vendor; `vendor.suspension.created` (enhanced). **It adds no refusal to a step that records what Melarc physically holds** (as D-08-01 is answered): a test suspends a vendor with a rider mid-run and shows the rider's hand-over still lands, and the booking's and the confirmation's existing `SENDER_SUSPENDED` stay.
**Does not.** Change the allowance, the financial standing or any order's state; notify.
**Stop if.** An item's location cannot be derived from a record that exists (`custody_location` would be invented), or an act would leave a rider holding goods it cannot record or hand over.

**Done on 30 November 2026 (S8.20, S8.21 and S8.24, built, uncommitted; the rest of Milestone D follows in the next paragraph).** *The owner's answers of that day:* **D-08-11 yes, as proposed** (the hub's worklist of held items, with the vendor's name, where the item is, its state, the hub, the grounds category and how long, and never the reason or the suspender); **D-08-07: the vendor reads nothing of its own suspension** (the registry row of the hold is corrected: vendor `DENY`); **D-08-01: only orders get a hold row**. *Tables (S8.20):* `vendor_suspension` (one row for each suspension, **recorded even when it holds nothing**, with the maker's **tier**, which makes the lift symmetric), `vendor_suspension_hold` (one row for each held order; the vendor's name as it was, so that a hub's worklist reads no organisation; **the application's login holds no `SELECT` on its `reason` and `created_by`**) and `security_risk_hold` (migrations `0149`, `0152`; the generated tables and the hand-written policies in one file); the audit object types; **a finding: the six keys of suspension were in the catalogue and in no bundle, so migration `0151` grants them (Senior Ops: suspend, lift, decide, at its hub; Platform Admin: those three at every hub and escalate, terminate and the security holds)**. *Holds (S8.21):* the `order` table is read under no key of staff, so **the one function `melarc.create_vendor_suspension_holds`** (migration `0150`, a new capability `vendor_suspension` registered in the five places a capability is) reads the vendor's orders as the owner and writes one `HELD` hold for each **non-terminal** order: not delivered, not returned to the vendor, not handed to a carrier in a station drop, not reversed and not financially closed (**a reading the owner may correct**: the sources name `DELIVERED` and `RETURNED_TO_VENDOR` as terminal and say terminality of a carrier handover depends on the commercial mode); the order's own hub answers for it (the composite key), and **an item assigned or out for delivery says `With a rider`**, the one location the order's own state gives (no delivery run exists to name: the custody location is never invented). *Acts:* `suspendVendor` and `reactivateVendor` (contract 5.129.0): on the version, with a reason and one of the four grounds, an organisation of another hub is `PERMISSION_DENIED` (`AC-VSUSP-06`), every live session ends with `SUSPENDED`, the account follows, **no order, price, obligation or allowance is written** (a test compares every order row before and after), the lift is symmetric (`INSUFFICIENT_AUTHORITY`), resumes every held item in one act and leaves the allowance as it was. *The owner's rules for goods in motion (D-08-01)* **need no new code and are guarded**: a new request is refused for a suspended vendor (`SENDER_SUSPENDED`, existing), a scheduled pickup is stopped by Ops by the existing cancellation (with its fee waivable) only where the rider has not reached the shop, and **no recording of goods Melarc holds reads the vendor's standing**: `suspension-adds-no-refusal.test.ts` fails if any file of the pickup, fleet or hub domains but the two that start work (the booking and its confirmation) reads it. Tests: `vendor-suspension-routes.db.test.ts` (12), the tripwire (1), the grants migration tests (`0151`).

**Done on 1 and 2 December 2026 (S8.22, S8.25, S8.26 and S8.27, built, uncommitted; Gate D is the owner's walk; S8.23 follows in the next paragraph).** *Contract 5.130.0 and 5.131.0.* **S8.22:** `listVendorSuspensionHolds` and `getVendorSuspensionHold` (`vendor.held_parcel.decide`, the items whose accountable hub is in the caller's grant) answer the new `HeldItem`, **which has no reason and no maker** (the application's login holds no `SELECT` on those two columns; the vendor's name and the order's code are snapshotted on the hold so that a hub's worklist reads no organisation and no order); `decideHeldParcelDisposition` answers it too, on the item's `version`: `CONTINUE_HOLD` with a reason keeps the item `HELD` with no expiry and writes one enhanced event that says where the item physically is; **an item of another hub is `PERMISSION_DENIED` (`AC-VSUSP-09`) even while the parcel is with a rider, and the hub that answers for it accepts it**; **`RETURN_TO_VENDOR` is refused `STATE_CONFLICT`, rule `return_not_available`, and writes nothing** (D-08-02). The hub of an item is told by one function that gives it and nothing else (`melarc.vendor_hold_hub`, migration `0153`). **S8.25:** `terminateVendor`, a Platform Admin's alone, from `SUSPENDED` only and with nothing `HELD`, on the version; **the account's outstanding setup grants and recovery requests end, their delivery jobs are cancelled and its registered browsers are revoked** in the same transaction (the cleanup function of `0142` generalised, `0153`); no order, price or obligation is read or written. **S8.26:** `listSecurityRiskHolds`, `openSecurityRiskHold`, `clearSecurityRiskHold` (a Platform Admin's, under keys of their own, holds coexist, a cleared hold stays on the record); **the derived eligibility reads the fourth condition** through one boolean function (`0154`), answers `mayConfirmVendorPaidOrder`, reads `false` for both while any hold is open and says nothing of why. **S8.27 (the page rows of D, proposed here for the owner's approval under D-08-04):** a *Standing* panel on the vendor's record (suspend, lift, end the relationship, each for the holder of its key, with the words that say what a suspension does not change), a *Security holds* panel for a Platform Admin, and a *Held items* page (`/admin/vendors/held-items`, reached from a *Held items* button on the Vendors page for the holders of the decide key; no sidebar entry). The onboarding journey walks suspension, the refused sign-in, the lift, a security hold that leaves the vendor signing in, its clearing, a second suspension and the end of the relationship. *Findings for the owner:* (1) **S8.23 had no channel for its notice, and the owner chose one on 3 December 2026: it is built, in the next paragraph.** (The notification mechanism wrote envelopes about a pickup request or a manifest for the sender, the recipient and the vendor's in-app feed; none reached a vendor's business contact, the in-app feed is unreadable while the vendor is suspended, and a business may have given an email and no phone.) (2) **An open security hold is told by the eligibility and not yet enforced by the booking**: a vendor with an open hold is refused by whoever reads `mayCreatePickup`, and the creation of a pickup request does not read it (it reads the organisation's status only, and is the one place that may be told to; a small follow-up, on the owner's word). (3) A Senior Ops of a hub sees the held items of the hub that answers for them even if the vendor belongs to another hub, as `MSC-DEC-142` says. (4) The held-item reading of terminal orders is mine (above) and the owner may correct it. Tests: `vendor-held-items-routes.db.test.ts` (9, with the termination), `vendor-security-holds-routes.db.test.ts` (5), the eligibility tests, the portal's `VendorStandingPanels` (8) and `VendorHeldItemsPage` (5).

**Done on 3 December 2026 (S8.23, built, uncommitted; Gate D is the owner's walk).** *The owner's decision of that day:* the notice of an escalation goes to **the vendor's business contact, by email or by phone, whichever the vendor registered**; that needed a new message kind and a reader of the vendor's contact in the notification mechanism, built here. *Contract 5.132.0.* **`escalateHeldParcel`** (`POST /vendor-suspension-holds/{id}/escalate`, `vendor.held_parcel.escalate`, a Platform Admin's alone, on the item's `version`, with a reason; hub Senior Ops is `PERMISSION_DENIED`) moves the item from `HELD` to `AUTHORIZED_EXCEPTION_DISPOSITION` and, **in the same transaction**, `melarc.record_escalation_notices` (migration `0155`) writes the notices §29.6 requires: **one to the vendor's business phone** (a text, `vendor.held_parcel.escalated_sms`) or, where only an email is registered, **to its business email** (`…_email`), and **one to the recipient only where a delivery attempt had already started** (`…_recipient`); each envelope holds the hold, the order and its code and nothing else. **A notice that is part of the rule and cannot be recorded refuses the whole escalation and changes nothing** (`NOTIFICATION_FAILED`, the rule named in `details.rule`: `vendor_no_contact`, `recipient_no_number` or `notice_not_recorded`), as Run K's rule does for a payer. The audit event `vendor.held_parcel.escalated` (enhanced) carries the reason as its note and `{custody_location, vendor_notice, recipient_notice}`, and no number, address or wording. *The lane (the mechanism of `SLICE-001`, extended):* a new audience `VENDOR_CONTACT`, a new channel `EMAIL` (**captured only, until gate G3 connects an email service**: with a real provider the lane holds an email back as `CHANNEL_NOT_AVAILABLE` and never hands it to the text provider; with the capture sender it writes the email, the template's title as its subject, where the harness reads it), three message kinds with **draft templates** (`HELD_PARCEL_ESCALATED_VENDOR_SMS`, `…_VENDOR_EMAIL`, `…_RECIPIENT`; each names the order and nothing else, and says nothing of the suspension, its reason or its maker, D-08-07; **not approved**, so with a real provider the lane holds them back as `WORDING_NOT_APPROVED`), the reader `melarc.notification_escalation_notice()` (one destination and the order's code, for the one envelope the lane is working on and for no other; the lane holds the destination in memory for the one send) and four read policies (the order, the intake, the request and the organisation, **each naming its own table's columns only**: a policy that names another table whose policy names it back fails every read of either with `42P17`, which the first run found, and which the migration's comments now say). An email counts in none of the day's text limits and keeps a one-way digest and no hint (a reserved place needs the digest: the table's rule); the tables keep no number, address or wording. *The portal:* an **Escalate** act beside *Keep held* on the *Held items* page, for the holder of the key; its dialog says who is told and that a notice names the order and nothing else, asks for a reason, and tells a refusal in its own words (nothing was changed and the item is still held; what to correct); **it never says a notice was sent or delivered**: the answer carries nothing of them, and the message log shows what became of each. The message log's words cover the new audience, channel and kinds. *Findings for the owner:* (1) **When a vendor registered both a phone and an email, the text is sent and not the email** (the phone is the approved transactional channel and the one a real provider can carry; the email only exists as a capture until G3): say if both should be told. (2) **"A delivery attempt had already started" is read from the order**: the state is out for delivery, a failed attempt, at the hub after a failure, ready for a re-attempt or handed to a carrier, or an attempt has been counted; say if the reading is wrong. (3) **A vendor that registered only an email is not told until an email service exists** (G3); the escalation is recorded and the notice is held back with its reason, and the officer is told so in the dialog (draft words). A vendor with a phone is texted only once the Product Owner has approved the words. (4) The one platform switch of texts (`sms_enabled`) also holds the email back: one switch for both until the owner says otherwise. (5) A notice not sent within a day expires (a provisional time to live, as every message kind has one). (6) The business contact is a place for a business notice and never for a code: the number of a fallback handshake code is still the credential's own (F-23). (7) **A defect of Milestone C, found by this run and fixed:** the portal's test reader of the permission catalogue ignored the second key of a two-key row, so `vendor.allowance.disable` was not known to it; it reads both now. (8) The message log shows an email notice's address column as *No number*, since an address keeps no hint; the word is a draft. (9) The booking of a pickup does not read an open security hold (finding 2 above) and remains the owner's to decide. Tests: `vendor-held-items-escalation-routes.db.test.ts` (26: the act and its refusals, the envelopes, the two escalations racing, and **the lane run over the envelopes of real escalations**: the texts, the email, a real provider, the limits, a contact lost or corrected after the act, and what the one reader answers, to whom and to nobody), the adapters' tests for an email, `message-list.test.ts`, the portal's `VendorHeldItemsPage`, `message-presentation` and `notification-shape` tests, and the sweep of negative access (`escalateHeldParcel`). **Checked by a break:** three deliberate breaks of the lane (an email handed to any sender, an email counted in the text limits, an address given a hint) fail exactly the three tests written for them.

#### S8.22 — The worklist of held items and `decideHeldParcelDisposition`

| | |
|---|---|
| **Needs**| S8.21; **D-08-11**; **D-08-02** (the shape of the refusal) |
| **Run**| B, D |
| **Operations**| `listVendorSuspensionHolds`, `getVendorSuspensionHold` (new), `decideHeldParcelDisposition` |
| **Criteria**| `AC-VSUSP-08`, `-09` (`AC-VSUSP-17` is owed to `SLICE-006`) |

**Newly builds.** **The worklist** as D-08-11 approves it: the held items whose `responsible_hub_id` is in the caller's grant, with the version a decision takes; **no read of the vendor** and none of a security hold. `CONTINUE_HOLD` with a reason (the hold stays `HELD`, **no expiry**, audited), the scope being **the order's accountable hub and never its custody** (a test holds a parcel on a rider's run and shows Senior Ops of its accountable hub accepted and another hub refused). **`RETURN_TO_VENDOR` is in the published enum and the return record is `SLICE-006`'s, so the operation refuses it and writes nothing**: proposed answer `409 STATE_CONFLICT` with the rule `return_not_available` (a rule name inside an existing code, as `no_failed_stop` is for the escalation of a pickup; no new code), stated in the operation's text, which today says the value is absent from the enum and is corrected here with the generated client; a test shows the hold, the order and the audit unchanged. The screen offers only what the server accepts.
**Files.** `apps/api/src/vendor/` (the worklist and the disposition), one migration for the hub-scoped read, `contracts/openapi.yaml`, the generated client, `contracts/data-scope-registry.md`, tests.
**Does not.** Move an order's fulfilment state; commit a return; notify (S8.23).
**Stop if.** The worklist would show the vendor's or the suspender's identity or the suspension's reason text.

#### S8.23 — `escalateHeldParcel` and its notice

| | |
|---|---|
| **Needs**| S8.22 |
| **Run**| B, D |
| **Operations**| `escalateHeldParcel` |
| **Criteria**| `AC-VSUSP-10` |

**Builds on.** The notification mechanism of `SLICE-001` (the envelope in the act's transaction, the lane, Run K's rule that a required notice that cannot be recorded refuses the act).
**Newly builds.** Platform Admin only, to `AUTHORIZED_EXCEPTION_DISPOSITION`, with a reason (`vendor.held_parcel.escalated`, enhanced). **The notice §29.6 requires is built here**: in the escalation's own transaction one envelope for the vendor's contact, and for the recipient where a delivery attempt had started; **an escalation whose required notice cannot be recorded is refused** (`NOTIFICATION_FAILED`); the words are drafts the Product Owner approves and say what happened and nothing the platform cannot honour. Hub Senior Ops is `PERMISSION_DENIED`.
**Does not.** Notify about a return (the return's own); promise a return, a claim or a refund.
**Stop if.** The mechanism has no channel for the vendor's business contact (the owner chooses the channel). *It had none, and the owner chose on 3 December 2026: the business contact, by email or by phone, whichever the vendor registered (the Done paragraph of 3 December above).*

#### S8.24 — `reactivateVendor`

| | |
|---|---|
| **Needs**| S8.21 |
| **Run**| B, D |
| **Operations**| `reactivateVendor` |
| **Criteria**| `AC-VSUSP-11` to `-13` |

**Newly builds.** **Symmetric or higher**: Senior Ops lifts only a suspension a hub Senior Ops made, at their hub; a Platform Admin's suspension only Platform Admin lifts (`INSUFFICIENT_AUTHORITY`); one act resumes **every** `HELD` hold; the account returns to `ACTIVE`; **the allowance is untouched**; exactly one `vendor.suspension.lifted` carrying both actors.
**Does not.** Resume an item singly; enable the allowance.

#### S8.25 — `terminateVendor`

| | |
|---|---|
| **Needs**| S8.23, S8.24 |
| **Run**| B, D |
| **Operations**| `terminateVendor` |
| **Criteria**| `AC-VSUSP-14`, `-15` |

**Newly builds.** Platform Admin only; from `SUSPENDED` only and **only with no hold `HELD`** (`STATE_CONFLICT` otherwise); a reason; **the debt is untouched** (a test with an unpaid obligation); and **in the same transaction, under the account's lock, the account's outstanding recovery requests and setup grants end and their delivery jobs are cancelled**, so that a terminated organisation's account cannot recover.
**Does not.** Close, write off or zero any balance; decide offboarding retention (`OQ-028`).

#### S8.26 — The security holds

| | |
|---|---|
| **Needs**| S8.17, S8.20 |
| **Run**| B, D |
| **Operations**| `listSecurityRiskHolds`, `openSecurityRiskHold`, `clearSecurityRiskHold` |
| **Criteria**| `AC-VSUSP-18`, `-19` |

**Newly builds.** Platform Admin opens and clears with a reason each way; the eligibility reads `mayCreatePickup` and `mayConfirmVendorPaidOrder` false while **any** hold is open and recovers only when the last is cleared; an item out for delivery continues, **the vendor still signs in and cannot read the hold, and no suspension hold is created**; Senior Ops is `PERMISSION_DENIED`; clearing a cleared hold is `STATE_CONFLICT`; the cleared holds stay on the record with who and why.
**Does not.** Disclose the hold to the vendor, or move the organisation's status.

#### S8.27 — The screens and the journey of Milestone D

| | |
|---|---|
| **Needs**| S8.21 to S8.26; the page rows of D (**D-08-04**) |
| **Run**| B, W, E |
| **Operations**| those of S8.21 to S8.26 |
| **Criteria**| the Ops halves of the criteria of D |

**Newly builds.** The suspension, reactivation and termination acts on the record; **the Senior Ops worklist of held items** and its disposition; the security holds list and its acts (as S8.12 builds its screens); the journey of [§6.4](../slices/SLICE-008.md#64-milestone-d--suspension-and-its-consequences-after-d-08-01-d-08-07-and-d-08-11), `AC-VSUSP-04` and `-09` named *fixture verified* on the orders the test kit arranges, `AC-VSUSP-17` named as owed.

**Gate D.** The criteria of D pass on the real routes with the arranged orders named *fixture verified*; the four conditions' separation is tested pairwise; a rider mid-run can still record and hand over; the worklist shows a Senior Ops what their hub answers for and nothing else; `AC-VSUSP-17` is named as owed.

### Milestone E — Close

| Task | Does | Evidence |
|---|---|---|
| **S8.28** | **The citation inventory** for the 44 criteria, reusing `scripts/slice-001-citations.ts` generalised to a slice name, with `AC-VSUSP-17` owed | A root test: every criterion cited by a test that runs or named as owed |
| **S8.29** | **Negative access at the five surfaces** (a vendor never reads a security hold or another vendor; no log, event, metric or export carries a secret or a grant) and **concurrency**: two approvers, an approval racing a suspension, two suspensions, a lift racing a termination, an allowance flip racing a decision, each with one winner and no deadlock | Database tests, the alone project |
| **S8.30** | **Metrics and alerts** for the slice's failure modes (a setup grant not delivered after an approval, a decision refused as stale, a suspension that held nothing, an escalation refused for want of its notice) with runbook sections | The metric catalogue test and the rehearsal |
| **S8.31** | **Documentation sweep and the acceptance record**, generated from the repository as `SLICE-001-ACCEPTANCE.md` is | A record the **owner walks and signs**; the signature is theirs |

**Done on 3 December 2026 (S8.28 to S8.31, built; Gate E is the owner's walk and signature).** *S8.28:* `scripts/slice-008-citations.ts` takes the inventory of `scripts/slice-001-citations.ts` to this slice's identifiers, and `scripts/slice-008-citations.test.ts` (in `test:root`) holds it: every one of the 44 criteria is cited by a test that runs, but `AC-VSUSP-17`, which is named as owed; a running test that cites the owed one fails it, and so does removing the only citation of another. *S8.29:* `vendor-administration-negative-access.db.test.ts` (a vendor reads no hold, no suspension and no other vendor's record, whatever scope it forges; a hub's Senior Ops reads the vendor master and the items its own hub answers for and nothing else; a vendor with an open security hold signs in and none of its reads says there is a hold; a suspended vendor is told what a wrong secret is told, D-08-07; no read, ledger row, outbox row, message, metric or log line carries a token, an address, a secret or a reason, and a planted one is seen) and `alone/vendor-administration-concurrency.db.test.ts` (two approvers, an approval and a suspension, two suspensions, a lift and a termination, two decisions of an allowance, an allowance and a rejection: one winner each, `STATE_CONFLICT` for the other, no deadlock), with the rows of [security-test-matrix §31.2c](../../standards/security-test-matrix.md) and their test in `test:root`. *S8.30:* three counters (`vendor_decision_conflicts_total{act}`, `vendor_suspensions_total{result}` and `vendor_escalations_refused_total{rule}`), counted by `apps/api/src/vendor/vendor-administration-metrics.ts` from the four services and by the notification lane, four SEV-3 rules in `alert-rules.ts` (five decisions refused as stale in 15 minutes; a suspension that held nothing; an escalation refused for want of its notice; and, **in addition to the plan's four**, an email recorded and not delivered), the runbook [§4.3e](../../architecture/OBSERVABILITY_AND_RECOVERY.md), unit tests, and a rehearsal on the real routes, worker and outbox (`vendor-administration-alerts.db.test.ts`) whose seven mutations of the production wiring were each caught. **The plan's fourth mode, a setup link not delivered after an approval, has no rule of its own**: its outcome is the delivery job's and never the approval's, so the *Credential delivery* alert fires for it alone (proved: no double page) and the runbook says to re-issue the link. **The thresholds and the severity are provisional launch defaults, this task's reading, for the owner to confirm.** *S8.31:* [the acceptance record](SLICE-008-ACCEPTANCE.md), made from the repository by `scripts/slice-008-acceptance.ts` and held to it by a test; and this sweep of the documents (the rows of Milestones B and C and the *Not on this surface* paragraph of the Ops surface, the build status of the three features, the slice's status and verdict, the sequence plan and [§10](#10-current-position)). **The sweep also found two tables that this plan put first in their tasks and nobody had written, and wrote them from the code as built**: `VendorAccountAllowance` at [state-machines §25](../../contracts/state-machines.md) (S8.18) and `VendorSuspensionHold` at §26 (S8.20), both for the Product Owner's review (D-08-03). The code was built before the tables, which is the order this plan's stop conditions forbid (§8): the tables describe what is built, and a correction the owner asks for is made to the table and the code together.

**Gate E.** The record is complete; every open obligation is named, among them the real delivery provider (G3), the return record (`SLICE-006`), the credit reservation (D-08-10) and the Vendor PWA (`SLICE-015`); Stages 8 and 9 of `SLICE-001` are not part of it.

## 6. Traceability

| Criteria | Task |
|---|---|
| `AC-VENDOR-01`, `-02` | S8.9 |
| `AC-VENDOR-03`, `-04`, `-06`, `-13`, `-14`; `AC-VSUSP-16` | S8.11 |
| `AC-VENDOR-05` | S8.10 (readable), S8.11 (rejected, terminal) |
| `AC-VENDOR-07` | S8.11 (the approval leaves the flag), re-proved at S8.18 |
| `AC-VENDOR-08` to `-10` | S8.18 |
| `AC-VENDOR-11`, `-12` | S8.17 |
| `AC-VLOC-01` to `-08`, `-10`, `-11` | S8.14 |
| `AC-VLOC-09` | S8.15 |
| `AC-VSUSP-01` to `-07` | S8.21 |
| `AC-VSUSP-08`, `-09` | S8.22 |
| `AC-VSUSP-10` | S8.23 |
| `AC-VSUSP-11` to `-13` | S8.24 |
| `AC-VSUSP-14`, `-15` | S8.25 |
| `AC-VSUSP-17` | **owed to `SLICE-006`** (D-08-02) |
| `AC-VSUSP-18`, `-19` | S8.26 |

## 7. Findings of the reading

The first six findings of the review and the ones found while verifying are in [§0.1 and §0.3](#01-what-the-review-found-what-the-reading-shows-and-where-it-is-corrected). What else the tasks carry:

1. `AC-VSUSP-04` and `-09` name an order out for delivery and a rider's run; **no such order exists until `SLICE-003`** (D-08-01's table).
2. The domain model has no record of **who suspended** and at which tier, yet the lift is symmetric (`vendor.suspension.lift`); S8.20 proposes one.
3. Duplicate detection is downstream ([§18.2](../../PROJECT_MASTER_SPECIFICATION.md)): two organisations of one legal name can be created, and a double entry under two keys now reaches it (D-08-06).
4. **Sentences this revision corrects in the suspension feature**, because they repeat what the audit found wrong: §14's note, which said the contract's enum omits `RETURN_TO_VENDOR`; and §5.1 item 7, §11 and §15, which gave the notices to `SLICE-010`.
5. **Statements this plan does not edit and tasks do:** `openapi.yaml`'s text for `decideHeldParcelDisposition` (the value "absent from the enum": S8.22); the registry row of the suspension hold and the suspension feature's §3 row on what the vendor reads, which says "after reactivation, which does not exist yet" although reactivation is decided (D-08-07, S8.20); the headers of the onboarding feature, which still call `SLICE-008` unwritten; the entity row of the vendor-authentication feature (§6: "field detail deferred", which domain-model §6.16 and §6.17 now give).
6. **The three readings of S8.2** (the registered browsers revoked at a termination, an approver's channel of a kind never registered, and the suspender's record of finding 2) are the owner's to confirm with the table (D-08-03).

## 8. Stop conditions and the task handoff

The stop conditions and the handoff format of [the runbook](BOOTSTRAP_B0_RUNBOOK.md#7-stop-conditions) and of [the SLICE-001 plan §9](SLICE-001-IMPLEMENTATION-PLAN.md#9-stop-conditions-and-the-task-handoff) apply. Add: a task that would let one act imply another of the three; a read that discloses one of the four conditions; a build against a machine whose table is unwritten; and **a screen, a read or a message that would say more than the platform does**.

## 9. Owner decisions

*Each is the Product Owner's to answer or to confirm. D-08-01 to D-08-10 keep the identifiers of the first draft, because contract text and the features cite them; their status is new. D-08-11 is new, and D-08-13 to D-08-15 were added with the owner's decisions of 6 December 2026.*

| ID | Decision | Status | The plan's recommendation | Needed before |
|---|---|---|---|---|
| **D-08-01** | **Goods in someone's hands when a suspension lands** ([the table at Milestone D](#milestone-d--suspension-and-its-consequences)). The hold is per order, but most of a vendor's goods are not orders yet. **Which acts stay possible on goods already moving**, and **how are goods that are not yet an order held?** | **The owner's judgement** | **(1) Never refuse the recording of what Melarc physically holds** (a rider's collection and hand-over, the hub's check-in and count, a delivery stop's close, a return to the hub): a suspension stops *starting or advancing* work (a booking, a confirmation, a new order, a dispatch). **(2) Only orders get a hold row**; a parcel that is not yet an order stays where its own record puts it and is shown as held on the vendor's record, and no order is made for it until reactivation. The alternative to (2) widens the hold to requests and parcels, a change of the domain model | S8.20 |
| **D-08-02** | **The return disposition** | **Settled by the sources**: the outcome is in the published enum and the return record is `SLICE-006`'s. **What is left is to confirm the shape of the refusal** | `CONTINUE_HOLD` and escalation are built; a request for `RETURN_TO_VENDOR` is refused and writes nothing: `409 STATE_CONFLICT`, rule `return_not_available`, no new code. `AC-VSUSP-17` is owed to `SLICE-006` | S8.22 |
| **D-08-03** | **Review the transition tables** (`OQ-132`) and approve the record of who suspended. **Not a gate**: §1.1 of the state machines makes the written tables the current specification, and a correction you ask for is made | **Review**, by milestone. **`VendorOrganization`: confirmed by the Product Owner on 29 November 2026, with its three readings**: a suspension ends live sessions and keeps the registered browsers that stay independently valid; a termination revokes them; a valid channel kind the vendor never registered is `CREDENTIAL_DELIVERY_FAILED` (the application stays pending, no grant and no delivery job are written); and the suspension milestone **records every suspension even when it holds no parcel** (S8.20). **The other two were written on 3 December 2026, from the code as built, at [state-machines §25 and §26](../../contracts/state-machines.md) (not with their tasks: [§10](#10-current-position)), and were approved by the Product Owner on 6 December 2026**, with the record of who suspended and one correction: **a Platform Admin may turn the allowance off while the vendor is `SUSPENDED`** (turning it on still needs `ACTIVE`), **built on 7 December 2026** with D-08-13's task (contract 5.143.0). Accepted until `SLICE-006` and the claims process exist: an escalated item has no way out, and a termination needs every held item escalated or resumed first | `VendorOrganization` (S8.2, **written and confirmed**, Milestone A); `VendorAccountAllowance` (S8.18); `VendorSuspensionHold` with the record of who suspended (S8.20) | S8.18; S8.20 |
| **D-08-04** | **Approve the Ops page rows and the contract additions** | **Approval**, by milestone. **A: approved by the Product Owner on 29 November 2026**: the rows of S8.3 (the existing Vendors entry extended, with the list, the record, *New vendor*, the approvals queue and the decision view; no sidebar change); **both creation requirements** (at least one business phone or email and, separately, at least one recovery phone or email, labelled by purpose, the recovery details entered at creation); **`listVendorOrganizations` and `getVendorOrganization`** (scoped by the caller's `vendor.read` grant, the planned filters and a page, the organisation's own `ETag` as `If-Match`, the maker and the decider named as the payer-corrections' reads name theirs: `created_by` with `created_by_name`, `decided_by` with `decided_by_name`; reading an application is not deciding it; the available kinds of setup channel and the kind chosen may be read where the reader is authorized, **never an address, a secret, a token or a link**); and **the one additive field**, `operational_status` on `VendorAccountSummary` (the booking picker stays on its account read and uses it; **only an operationally `ACTIVE` organisation can be chosen, and the server enforces that itself**). B, C and D bring their rows with them. **B, C and D: approved by the Product Owner on 6 December 2026, as built**: every word of their screens and refusals (and of Milestone A's), the three notices of an escalation (`apps/api/src/platform/notifications/templates.ts`) and the four rules of S8.30 with their thresholds and SEV-3 as launch defaults, with two corrections made the same day: the *Held items* sentence that an email waits for an email service is deleted (real email exists since 6 December 2026), and the fourth rule says that email is not set up here | S8.4 (the contract text) and S8.12 (the screens) |
| **D-08-05** | **Which bundles hold which keys** | **Settled** by [permissions §7](../../contracts/permissions.md) | As the catalogue names them; Milestone A adds one key, `vendor.organization.create` (S8.5) | — |
| **D-08-06** | **Duplicates**: two organisations of one legal name and hub | **Settled** ([§18.2](../../PROJECT_MASTER_SPECIFICATION.md): detection is downstream) | Allow, as written; a non-blocking warning at creation would be a product change, which the owner may ask for. Unlike the fixture, this is now reachable by a double entry under two keys | — |
| **D-08-07** | **What a suspended, rejected or terminated vendor meets, and what it may read** | **Split.** *The sign-in wording is settled* (`INVALID_CREDENTIALS`, [vendor-authentication §5.3](../../features/identity/vendor-authentication.md)). **What a vendor may read of its own suspension is the owner's judgement**: the registry gives it its own row of the suspension hold and denies only the security hold; the feature says after reactivation; the slice and the first draft said never | **Nothing, in this slice**: the registry's "own" is corrected to deny (S8.20); a vendor-safe history can come with the Vendor PWA if the owner wants it. **A security hold is unreadable by the vendor in every option** | S8.20 |
| **D-08-08** | **When it starts.** `SLICE-001`'s walk and the signature of its Gate 10 are not done; `SLICE-008` builds on its committed code | **The owner's. Approved for the Milestone A batch (S8.3 to S8.13) on 29 November 2026: build on the current branch** (the head of PR #65); the owner's walk, the release approval and the permission to push stay the owner's | The documents may be approved now; **start Milestone A once the branch of PR #65 is merged or the owner says to branch from it** | S8.5 (the first code) |
| **D-08-09** | **Blocking a sender** (`vendor.sender_block.create`, `AdHocSenderBlock`): the key and the entity exist and no operation does; [permissions §7](../../contracts/permissions.md) says the operation lands with this slice | **DECIDED 6 December 2026: a follow-up task of this slice**, after D-08-13's, which first brings the owner a short design, how a block is lifted (`OQ-033`) included | Not in this slice; name the slice that builds the operation | the follow-up task |
| **D-08-10** | **DECIDED 30 November 2026: option (b); D-12 retained; the credit-reservation brief is deferred to the ledger work.** *The question was:* **What an enabled allowance means before credit can be reserved.** After this slice the flag can be moved and no order reads it: every vendor still pays before dispatch. **(a)** Do not build the acts until the slice that reserves credit; **(b)** build them as a recorded decision that changes no order, with a screen that says so and a projection that never promises credit; **(c)** build the reservation here | **The owner's judgement** | **(b)**, after Milestone A, and only once the owner has seen the words: `AC-VENDOR-08` to `-10` need the operations, and the honest screen is what makes them safe. The eligibility (S8.17) does not wait | S8.18 |
| **D-08-11** | **The worklist of held items for the hub that answers for them.** No operation lists suspension holds, and the registry gives their read to all-hub `vendor.read` (`MSC-DEC-295`, `MSC-DEC-299`), which Senior Ops do not hold, yet a Senior Ops decides each item of their hub | **Approval of a contract and registry change** | Add `listVendorSuspensionHolds` and `getVendorSuspensionHold` (with the version a decision takes) under `vendor.held_parcel.decide`, for the items whose accountable hub is in the caller's grant (Platform Admin at all hubs). **Columns: the item, the vendor's name, where it is, its state, the hub, the grounds category and for how long; never the suspension's reason text or the suspending actor.** The registry's restriction gains one line: *and the hub that answers for the item, through this read alone* | S8.20, S8.22 |
| **D-08-12** | **Should applications waiting for approval appear on *My work*?** (found by S8.3, 29 November 2026) The staff approver's queue does (`queueStaffAwaitingApproval`); the vendor approvals queue would need a seventh queue in `getQueueSummary`, its counter, its entry in the reporting data dictionary and the list of acts that change a queue. **Not asked of Milestone A**: the queue is reached from the Vendors entry | **DECIDED 6 December 2026: yes, a follow-up task** that adds a counted queue of applications awaiting approval for vendors and for riders (`SLICE-009`'s riders have the same gap), with its entries in the reporting data dictionary; its design comes to the owner first | **Yes, in a later task**: an approver should not have to open a page to learn that a vendor waits. It is a change of a contract read and of the data dictionary, so it is the owner's to approve first | the follow-up task |
| **D-08-13** | **Whether booking refuses a vendor with an open security hold** (a finding of the close, [§10](#10-current-position)). `AC-VSUSP-18` and the signed row of `SecurityRiskHold` (`MSC-DEC-414`) say that new business stops; only the eligibility read said so, and the booking did not read the hold | **DECIDED 6 December 2026: the server refuses.** `createPickupRequest` refuses a vendor while any hold on it is `OPEN`, with an answer that gives no reason (the hold stays undisclosed), for Ops now and for the Vendor PWA later; a pickup booked before the hold goes on | **Built on 7 December 2026**, with D-08-03's correction and D-08-15 (3): contract 5.143.0 (`SENDER_NOT_ELIGIBLE`, judged after the scope and the standing), migration `0175` (`melarc.vendor_booking_hold_open`, one boolean for staff or the vendor under `pickup.request.create`), and the words the owner approved on 7 December 2026: *This vendor may not book pickups now, so nothing was booked. Pickups already booked for them go ahead.* | the build task (done) |
| **D-08-14** | **The walk of Gates A to E** | **DECIDED 6 December 2026: the owner walks them during UAT**, and not in a walk of their own before it; the results are written in [the acceptance record](SLICE-008-ACCEPTANCE.md), whose test keeps a walked, declined or signed record (corrected the same day, as `SLICE-009`'s was) | — | UAT |
| **D-08-15** | **The findings of the build** ([§10](#10-current-position)) | **DECIDED 6 December 2026**: (3) the four rules of S8.30 read the service's figure, every instance added, as `SLICE-009`'s do, **built with D-08-13 on 7 December 2026**; (4) a follow-up task adds an Ops act that corrects a vendor's business contact, its design first; (5) accepted: no browser journey of held items before `SLICE-003`, because the API and screen tests cover them and UAT walks them; (7c) `SLICE-001`'s two sentences of a repricing say that the price is worked out again (made the same day); (1), (2) and (6) ask nothing | As decided | the build task; the designs |

## 10. Current position

*Written 3 December 2026, when Milestone E closed; updated 6 December 2026 with the owner's decisions of that day (§9: D-08-03, D-08-04, D-08-09 and D-08-12 to D-08-15), and 7 December 2026, when the build task they left was made. Read this first when resuming: it says what is built, what is decided and what is left to build. Which criterion runs where is in [the acceptance record](SLICE-008-ACCEPTANCE.md), which is made from the repository.*

**Built, tested and merged into main (PR #73, 4 December 2026); not walked and not signed: the owner walks Gates A to E during UAT (D-08-14).** The four demonstration scripts of [the slice](../slices/SLICE-008.md#6-demonstration-scripts), the gates and the signature of the record are the owner's.

| Milestone | Tasks | What exists |
|---|---|---|
| **A**, onboarding | S8.1 to S8.13 | Contract 5.125.0; migrations `0136` to `0142`. Ops creates a vendor, another officer approves or rejects it, the setup link is queued to the channel the approver chose, the application and the sign-in are shown apart, and the booking picker offers only an active vendor. The journey `e2e/harness/journeys/vendor-onboarding-journey.ts` |
| **B**, saved locations | S8.14 to S8.16 | Contract 5.126.0; migrations `0143` and `0144`. The four acts on a vendor's locations, by Ops and by the vendor, and the panel on the vendor's record |
| **C**, eligibility and the allowance | S8.17 to S8.19 | Contract 5.127.0 and 5.128.0; migrations `0145` to `0148`. The eligibility read, the allowance read and its two acts (a recorded decision that no order reads, D-08-10), and the two panels |
| **D**, suspension | S8.20 to S8.27 | Contract 5.129.0 to 5.132.0; migrations `0149` to `0156`. Suspend, lift and terminate; the hub's worklist of held items with *Keep held* and *Escalate*; the notices of an escalation; the vendor-level security holds; and the screens. `0156` is the correction of 3 December: the two policies `0149` added to `session` ask a function, so that authenticating a request locks no vendor table (finding 7) |
| **E**, the close | S8.28 to S8.31 | The citation inventory, negative access and races, the metrics, alerts and runbook, the acceptance record, and the sweep of the documents, which also wrote the tables of [state-machines §25 and §26](../../contracts/state-machines.md) |

**Approved on 6 December 2026 (D-08-04).** Every word of the screens and the refusals of Milestones A to D (the words of the locations and of the allowance acts were approved on 30 November 2026), the three notices of an escalation, and the four rules of S8.30 with their thresholds and severity, as launch defaults that telemetry recalibrates (the fourth, which the plan did not ask for, is kept). With the approval, the *Held items* sentence that an email waits for an email service was deleted (real email exists since 6 December 2026), and the fourth rule says that email is not set up here.

**Decided on 6 December 2026, and what each leaves to build** (§9):

1. **The build task, built on 7 December 2026 (contract 5.143.0, migration `0175`):** booking refuses a vendor with an open security hold without saying why, `SENDER_NOT_ELIGIBLE`, for the office and for the vendor, and a pickup booked before the hold goes ahead (D-08-13); a Platform Admin may turn the allowance off while the vendor is suspended, and the vendor's record offers it (D-08-03); the four vendor rules read the service's figure (D-08-15 (3)). Its two sentences were approved by the owner on 7 December 2026. At the owner's request the same day, the record's locations and allowance panels say what fits a suspended, rejected or terminated vendor, which their sentence of an application still waiting did not. **Limits:** the booking picker still lists a vendor under a hold as *Active*, and the refusal comes when the booking is sent; a booking committed at the moment a hold opens can still be made, as with a suspension.
2. **Three follow-up tasks, each bringing its design to the owner first:** blocking a sender (D-08-09); a counted queue on *My work* of the applications awaiting approval, for vendors and riders (D-08-12); correcting a vendor's business contact (D-08-15 (4)).
3. **Reviewed:** the tables at [state-machines §25 and §26](../../contracts/state-machines.md) (`OQ-132`, D-08-03), approved with the correction above; §24 was confirmed on 29 November 2026.

**Owed evidence, not claimed.** The owner's walk of Gates A to E, during UAT (D-08-14), and the signature of the record. `AC-VSUSP-17`, which is `SLICE-006`'s (until its return record exists `RETURN_TO_VENDOR` is refused with `STATE_CONFLICT`, rule `return_not_available`, and writes nothing); `AC-VSUSP-04` and `-09`, named *fixture verified* because no delivery run makes the orders before `SLICE-003`. The Vendor PWA's halves of the scripts (`SLICE-015`). Production delivery (release gate G3): since 6 December 2026 the worker sends real email (Resend) and texts (Hubtel) where a deployment sets them up, and the notices of an escalation are approved, so they go out; a deployment that sends real texts and has no email provider holds an email back (`CHANNEL_NOT_AVAILABLE`), which the fourth rule of S8.30 reports. The credit reservation (the ledger work: no code reads an allowance). Hosted evidence: HTTPS, Firefox and WebKit, the hosted run of the final tree and the Staging walk.

**Findings of the build, ruled by the owner on 6 December 2026 (D-08-15).**

1. The tables of S8.18 and S8.20 were not written with their tasks; the sweep wrote them from the code (§25 and §26, [S8.31 above](#milestone-e--close)).
2. A setup link never delivered after an approval has no rule of its own: it is the *Credential delivery* alert's, and the rehearsal shows no double page.
3. *Stale* counts a stale, missing or malformed version and a wrong state alike (both are `STATE_CONFLICT`); a refusal by a rule of the act (a return not available, a termination with an item still held) is not counted. Every rule judged each API instance separately, like the others in its file, and one API was assumed. **Ruled, and built on 7 December 2026:** the four rules read the service's figure.
4. No operation corrects a vendor's business contact, so the notice of an escalation goes to the contact the vendor was created with, whether or not it is still right. **Ruled:** a follow-up task adds the act, its design first.
5. No browser journey arranges an order to hold: *Escalate* is proved by API tests and by the portal's own tests, and the worklist's journey would need orders the test kit arranges. **Ruled:** accepted until `SLICE-003`; UAT walks it.
6. Test support only: `apps/api/test/database/support/vendor-routes.ts` gained the cipher a delivery worker opens the queued credential messages with; the `SLICE-001` acceptance record's cell for `AC-SLICE-001-80` changed (`database 3`) when the inventory was generalised to a slice's identifiers.
7. **The first run of every database file (3 December 2026) found what the targeted runs of the slice had not reached, and it was fixed in the same task.** (a) The two policies `0149` added to `session` named `vendor_account` and `vendor_organization` in a subselect; a policy is expanded into every statement on its table and the planner locks every table it names, those of their policies included, `pickup_request` among them, so every authentication waited for any exclusive lock on those tables and four lock-based tests (two of the lookup's failure, one of its slot, one of the count of a pickup) were answered at the session lookup. The earlier policies of `session` name no table (`0030`, `0040`); `0156` moves the subselect into `melarc.vendor_account_in_hub_scope`, an invoker function run only when the branch is, and `authentication-lock-footprint.db.test.ts` holds that the five tables the policies reached, locked exclusively, stall no signed-in request (it failed for each of the five before). (b) `refusal-order-sweep` had no member of its list of the operations a vendor is served for the two location acts a vendor now makes, and sent more requests from one Ops Staff session than the 120 a minute it is allowed: it names the two and spreads its requests over four sessions. (c) `hub-terms-change.db.test.ts` failed twelve tests on a Thursday, as the journey of the orders had: the Kasoa corridor's flat fee is for Friday, an order committed for a Friday costs the same in the corridor, and nothing is repriced; the test now writes the corridor's next fee version for Sunday, as the arrangement `set-corridor-batch-day` does for the journeys. The batch-day rule itself is unchanged (the fee table of `settings.md` section 7.2), but on a corridor's batch day a move into the corridor changes no price and the screens still said that the price will change. **Ruled:** the two sentences now say that the price is worked out again (6 December 2026).

**What awaits the owner:** the walk during UAT and the signature; the go for the build task, and the three designs when they come (above). Engineering owes the build task (D-08-13, with D-08-03's correction and D-08-15 (3)) and the three follow-up tasks, and nothing else but a correction the owner asks for.
