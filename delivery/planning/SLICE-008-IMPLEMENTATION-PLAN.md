# SLICE-008 implementation plan — vendor administration

> **Status:** DRAFT PLAN — written 29 November 2026 for the Product Owner's review. **Nothing in it is built, approved or run.**
> **Owns:** the order of work, the tasks and the owner's open decisions for [SLICE-008](../slices/SLICE-008.md).
> **Reads with:** [the slice](../slices/SLICE-008.md), the three features it builds ([onboarding and allowance](../../features/vendor/vendor-onboarding-and-allowance.md), [suspension](../../features/vendor/vendor-suspension.md), [pickup locations](../../features/vendor/vendor-pickup-locations.md)), and [the SLICE-001 plan](SLICE-001-IMPLEMENTATION-PLAN.md), whose method this plan keeps.

## 0. For the reviewer

**Read, in this order:** the slice's [§4 verdict](../slices/SLICE-008.md#4-verdict) and [§6 demonstration script](../slices/SLICE-008.md#6-demonstration-script), then this plan's [§7 findings](#7-findings-of-the-reading-for-s81-to-settle) and [§9 decisions](#9-owner-decisions). Everything else is the method and the tasks.

**What is decided by this draft, and what is not.** The scope (three features, 44 criteria, 17 operations), the stages and the tasks are proposals; the criteria, the contract and the permission catalogue are the existing specification, and the plan changes none of them. Nothing is built.

**The three decisions that change what is built** (the rest are approvals of a drafted artifact or of a recommendation):

| | If you do not answer, the plan assumes | Because |
|---|---|---|
| **D-08-01** what a suspension holds | Orders only, the later states proved on arranged orders; a continued pickup of a suspended vendor is refused at its next step | The hold is per order in the domain model, and after `SLICE-001` an order is at most awaiting recipient confirmation |
| **D-08-02** the return disposition | `CONTINUE_HOLD` and escalation are built; the return is owed to `SLICE-006` and `AC-VSUSP-17` is named as owed | The return needs the `ReturnRecord`, which is `SLICE-006`'s |
| **D-08-10** what an enabled allowance changes | Nothing, until the slice that builds the credit reservation and the exposure | `SLICE-001` reads no allowance flag: every vendor prepays today |

**What this plan did to the documents already (task S8.1, 29 November 2026):** it corrected the suspension feature's stale statement that the return disposition cannot be expressed, and the wording of `decideHeldParcelDisposition` in the contract (the disposition is scoped by the order's accountable hub, not by where the parcel is: a text change only, no schema, key or behaviour changed, the client regenerated and the contract check passing).

## 1. How to use this plan

Work on **one task at a time**, in the order of [§4](#4-stages-gates-and-the-order-of-work). Hand a coding agent one block of [§5](#5-the-tasks), never the slice:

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
| Written on | 29 November 2026, on `feat/slice-008-vendor-administration`, cut from the head of the branch of PR #65 (`feat/slice-001-stage-7`, draft, at `92def02`), **before** `SLICE-001` is accepted: the Product Owner's walk and the signature of its Gate 10 are not done |
| Contract | [openapi.yaml](../../contracts/openapi.yaml) already declares all 17 operations of this slice; **none is built** (`apps/api/src/tools/contract/implemented-scope.ts` lists what exists). The plan changes the contract only where a task says so, deliberately, with the owner's approval |
| Criteria | 44: `AC-VENDOR-01` to `-14`, `AC-VSUSP-01` to `-19`, `AC-VLOC-01` to `-11`. **`AC-VSUSP-17` is owed to `SLICE-006`** unless the owner decides otherwise (D-08-02) |
| Starting state | Migrations to `0135`. `vendor_organization`, `vendor_account`, `vendor_credential` and `registered_device` exist (`0034`); `vendor_pickup_location` and `vendor_financial_standing` (`0045`). **No table exists for the allowance, a suspension hold or a security hold** |
| Verification of the starting state | None was run for this plan. It is a reading of the documents and of `apps/api/src/vendor/`, `apps/api/src/platform/auth/vendor/` and `apps/api/src/tools/seed/bundles.ts` |

## 2. What exists today, and what is future behaviour

### 2.1 Existing and tested — reuse it, do not rebuild it

- **The vendor's authentication** (`SLICE-000`): the account, its identifier, the credential, the setup grant and its delivery through the credential-delivery queue, the vendor's sign-in and its single session, the registered browsers, the recovery and the re-issue (`listVendorAccounts`, `getVendorAccount`, `reissueVendorCredentialSetup`, `recoverVendorCredential`, `completeVendorCredentialSetup`). The approval of this slice **issues the same grant** the re-issue issues; it must not build a second path.
- **The vocabulary**: all six organisation statuses, both account statuses and both delivery channels are in `vendor-vocabulary.ts` and as `CHECK`s in `0034`; the table already refuses a decision by its own maker (a `CHECK`, with the reserved system actor excepted for fixtures) and a decision without its actor and moment.
- **The saved locations' reads**: `vendor_pickup_location` and `listVendorPickupLocations`, which the pickup request reads at booking (`SLICE-001`, `vendor_pickup_location_id` on the request).
- **The maker-checker and the account lock** of `SLICE-000` (staff identity: `SELF_APPROVAL_FORBIDDEN`, a Platform Admin creator's exception by the scope of the grant) and `vendor-locked-account.ts`.
- **The standing read by the booking** (`vendor_financial_standing`, `OVERDUE` or not), written only by a fixture until the statement slices.
- **The settings key** `global_vendor_account_limit_amount` (GH₵200) is keyed in [settings.md](../../contracts/settings.md) §7.1.
- **Audit and error codes**: [audit.md](../../contracts/audit.md) §5.6b, §5.6c and the codes the three features name; none is to be added.

### 2.2 Does not exist — future behaviour

- The 17 operations; the tables of the allowance, the suspension (and who suspended it), the hold of an item and the security hold; the derived eligibility.
- **The grants of the keys**: only `vendor.organization.approve` (own hub) and `vendor.pickup_location.manage` are in the seeded bundles. `vendor.organization.create`, `vendor.allowance.enable` and `.disable`, `vendor.suspension.create` and `.lift`, `vendor.organization.terminate`, `vendor.held_parcel.decide` and `.escalate` and `vendor.security_hold.manage` are in **no** bundle.
- Every Ops screen of the slice: there is no page inventory ([OQ-030](../../surfaces/ops-portal.md)).
- The three transition tables (`OQ-132`).

### 2.3 Statements a reader may take as true and are not

- *"The return disposition is not built because the machine cannot express it."* **Stale**: [state-machines.md](../../contracts/state-machines.md) §9 now holds the transitions from the other non-terminal states to `RETURN_TO_VENDOR_IN_PROGRESS` (re-signed, `MSC-DEC-400`). What is missing is the **record** it commits (`ReturnRecord`, `SLICE-006`). S8.1 corrects the feature's text.
- *"A held item is any non-terminal order."* After `SLICE-001` an order is at most `AWAITING_RECIPIENT_CONFIRMATION`; the later states are other slices'. See D-08-01.
- *"Suspension blocks all ordinary work."* The hold is **per order**; a pickup request, a run's stop or an intake of a suspended vendor is not an order. D-08-01.

### 2.4 Traps a task author meets

- **Three acts, three authorities, three keys.** Create (Ops), decide (Senior Ops, own hub, never the creator), allowance (Platform Admin, all hubs). A task that lets one imply another is wrong in the direction that extends credit nobody approved.
- **The four conditions are four records** (suspension, `OVERDUE`, allowance, security hold) and the derived eligibility is **lossy on purpose**: no field of it, no error code and no message may disclose which one holds.
- **The account's lock.** The approval, a suspension, a termination, a recovery and a re-issue all touch the same account: each takes the account's lock first and the transitions out of `REJECTED` and into `TERMINATED` end the account's outstanding recovery requests and setup grants and cancel their delivery jobs **in the same transaction** ([credential-recovery.md](../../features/identity/credential-recovery.md) §5.7).
- **Accountability is not custody.** A hold records `responsible_hub_id` (who decides) and `custody_location` (where it is). The scope of a disposition is the first, never the second.
- **No secret is ever typed by an administrator** (`MSC-DEC-265`): the create request has no secret field, and its absence is tested.
- **Reactivation does not restore the allowance and resumes every hold in one act.**

## 3. Rules every task keeps

The rules of [the SLICE-001 plan §3](SLICE-001-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps) and [the SLICE-000 plan §3](SLICE-000-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps) hold for every block without being repeated: one bounded task and a failing test first; contract-first, with the generated client regenerated and never edited; tables in the first task that reads or writes them, forward migrations only, forced row-level security and a registry row; authorization on held permissions and never on a role name; negative-access tests at the five surfaces with each operation; no secret in a log, event, label, cache or `package:source`; persisted expiries on one fresh database time after the locks; the existence rule (a vendor asking for another party's record is answered as for one that does not exist; staff outside the hubs of a record are `HUB_SCOPE_VIOLATION`).

Specific to this slice:

- **The decisions of a person are recorded with their actor, reason and moment**, and a reason is mandatory wherever a feature says so (`REASON_REQUIRED`), checked **before** the record is read.
- **A refusal never discloses the four conditions.** A suspended, terminated or rejected vendor's sign-in is refused in the one wording the vendor's sign-in already uses (D-08-07).
- **No notification is invented.** The vendor's setup grant uses the existing delivery path; the notices §29.6 requires on a return or an escalation are `SLICE-010`'s and are recorded as owed.
- **A fixture is not product.** The seeded vendor stays a non-production fixture ([MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §4b); a criterion that depends on arranged data is *fixture verified* and says so.
- **An added table, key or bundle revision is a reviewed line** in the test that lists it (the allow-list and posture tests of `SLICE-000`), changed in the same task.

## 4. Stages, gates and the order of work

| Stage | Tasks | Ends at | What it proves |
|---|---|---|---|
| **0 — Reconciliation** | S8.1 to S8.4 | **Gate 0**: documents and contract agree; the tables, the inventory and the grants are drafted and the owner has answered D-08-01 to D-08-05 | No product code |
| **1 — Onboarding** | S8.5 to S8.8 | **Gate 1**: Ops creates, Senior Ops approves or rejects, the vendor receives its setup grant | `AC-VENDOR-01` to `-06`, `-13`, `-14`; `AC-VSUSP-16` |
| **2 — Allowance and eligibility** | S8.9, S8.10 | **Gate 2**: Platform Admin moves the flag; the commercial gate and the booking read it | `AC-VENDOR-07` to `-12` |
| **3 — Saved pickup locations** | S8.11, S8.12 | **Gate 3** | `AC-VLOC-01` to `-11` |
| **4 — Suspension and its consequences** | S8.13 to S8.18 | **Gate 4**: suspend, hold, dispose, escalate, reactivate, terminate, security holds | `AC-VSUSP-01` to `-15`, `-18`, `-19` (`-04`, `-09` fixture verified; `-17` owed) |
| **5 — Ops Portal** | S8.19 to S8.23 | **Gate 5**: the screens of the approved inventory | The criteria's Ops halves, through the real client |
| **6 — Close** | S8.24 to S8.28 | **Gate 6**: the acceptance record, ready for the owner's walk | The slice |

Stages 1 to 3 do not depend on each other except where a task says so; **Stage 4 needs Stages 1 and 2** (an organisation and its allowance to suspend) and **Stage 5 needs the stage whose operations a screen calls**. Each gate is **the owner's decision**, never an agent's.

## 5. The tasks

### Stage 0 — Reconciliation

No product code. The documents, the contract and the grants are brought into line, and what needs the owner is put in front of the owner.

#### S8.1 — Reconcile the documents with the contract and the code

| | |
|---|---|
| **Needs**| none |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** The three features, the contract, the domain model §6.16 to §6.18, state-machines §8, §9 and §14, and the code of §2.
**Newly builds.** A written list, in this plan's §7, of every place the documents disagree with each other or with the code, each with the decision that settles it; the corrections that need no decision (the feature's statement that the return disposition cannot be expressed, §2.3; the build-status tables). It **verifies, and says it verified**, three facts this plan could only read: **(1)** whether `SLICE-001`'s booking and itemization read the allowance flag and the vendor's standing through the derived eligibility or through the fixture's own columns; **(2)** whether `listVendorAccounts` can serve the approval queue (organisation status, creator, hub) or a read must be added (D-08-04); **(3)** which `decideHeldParcelDisposition` request enum the contract holds today (`RETURN_TO_VENDOR` present or absent).
**Files.** `features/vendor/*.md` (build status and the stale sentence only), `delivery/slices/SLICE-008.md`, this plan.
**Does not.** Change a criterion, a state, a permission or an operation; decide D-08-01 to D-08-09.
**Stop if.** A contradiction involves a business rule: surface it.

#### S8.2 — The transition tables of the three machines (`OQ-132`)

| | |
|---|---|
| **Needs**| S8.1; **D-08-03** |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** [state-machines.md](../../contracts/state-machines.md) §14 (the state sets and the decided transitions of `MSC-DEC-397`), the three features, and §1.1 of that document, which makes **the written tables the current specification** (a table is written, not signed: historical signature bookkeeping is not part of development).
**Newly builds.** The tables of `VendorOrganization` (`CREATED_BY_OPS → PENDING_SENIOR_OPS_REVIEW` in the one act of creation; `→ ACTIVE`, `→ REJECTED`; `ACTIVE → SUSPENDED`; `SUSPENDED → ACTIVE`; `SUSPENDED → TERMINATED`; every other pair refused with its code), `VendorAccountAllowance` (two states, Platform Admin, a reason both ways, idempotent calls refused as `STATE_CONFLICT`) and `VendorSuspensionHold` (`HELD → RESUMED` by reactivation only and for every row at once; `HELD → AUTHORIZED_EXCEPTION_DISPOSITION` by escalation only; `HELD → HELD` by `CONTINUE_HOLD`; a held item's return as D-08-02 decides), each with actor, guard, effects and failure code, **the current specification once written, and reviewed by the owner (D-08-03)**. The record that makes the lift symmetric (who suspended, at which tier) is proposed here as one row for each suspension, since the domain model has no field for it.
**Files.** `contracts/state-machines.md`, `contracts/domain-model.md` (the suspension record, if D-08-03 approves it), this plan's §7.
**Does not.** Start a task of Stages 1 to 4 that drives a machine before its table is written (§1.1: a state set without its table is incomplete for implementing transitions); invent a transition that `MSC-DEC-397` and the features do not state.
**Stop if.** A transition the features imply is not in `MSC-DEC-397`.

#### S8.3 — The Ops Portal page inventory (`OQ-030`)

| | |
|---|---|
| **Needs**| S8.1; **D-08-04**; [PRODUCT_DESIGN_DIRECTION.md](../../design/PRODUCT_DESIGN_DIRECTION.md) read first |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Newly builds.** Rows for [the Ops surface document](../../surfaces/ops-portal.md), each naming the reference pattern it adapts (the queue workspace, the record, the task form), the operation it calls, its key and its states: **vendors** (the list and a vendor's record: standing, allowance, hub, locations, suspension and holds, history), **new vendor** (the task form of `createVendorOrganization`), **vendor approvals** (a queue and the decision, with the channel the approver chooses), the **allowance** act on the record, the **suspension**, **reactivation** and **termination** acts, the **held items** queue and its disposition, the **security holds** list and its acts, and the **saved locations** of a vendor. The People and access group already holds *Vendors* for the accounts of `SLICE-000`; the plan **extends that entry**, it does not add a second.
**Files.** `surfaces/ops-portal.md`.
**Does not.** Build a screen; add a dashboard section, a timer or a placeholder; present the inventory as approved.
**Stop if.** A screen needs an operation the contract lacks (the read of S8.1, item 2): raise it as a contract change for the owner.

#### S8.4 — The grants of the keys

| | |
|---|---|
| **Needs**| S8.1; **D-08-05** |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** The permission catalogue ([permissions.md](../../contracts/permissions.md) §7, which names who holds each key and at what scope), the seeded bundles and their revisions, `SECURITY_DESIGN.md`'s rule that a bundle content change reads and writes its revision and ends sessions as one unit.
**Newly builds.** The ten keys of §2.2 granted to the bundles the catalogue names (Ops Staff `A`, Senior Ops `S`, Platform Admin `P`; the vendor's own bundle `V` for `vendor.pickup_location.manage`), at the stated scope (own hub or all hubs); the posture and allow-list tests that list bundles and keys changed in the same task, and the migration or seed revision that applies it to an existing environment.
**Files.** `apps/api/src/tools/seed/bundles.ts`, the migration or seed revision, the tests that read the catalogue and the bundles.
**Does not.** Grant a key the catalogue does not name to a bundle; give a Platform Admin a scope its grant lacks (Platform Admin status alone is no bypass).
**Stop if.** A key's holders in the catalogue and in the features disagree.

**Gate 0.** The documents and the contract agree; the tables and the inventory are drafted; D-08-01 to D-08-05 are answered; the owner has reviewed the three tables.

### Stage 1 — Onboarding

#### S8.5 — The tables of onboarding

| | |
|---|---|
| **Needs**| Gate 0 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none (the tables) |

**Builds on.** `vendor_organization` and its guard trigger, `vendor_account`, `vendor_credential` (migration `0034`).
**Newly builds.** `vendor_account_allowance` (one row for each organisation, `DISABLED_PREPAYMENT_ONLY` from creation, who and when and why it last moved), in a forward migration with forced row-level security, the registry row, the owner and the grants; the allowance row is created **in the same act as the organisation** (S8.6).
**Files.** `apps/api/src/vendor/vendor-account-allowance.schema.ts`, one migration, `contracts/data-scope-registry.md`, the posture and allow-list tests.
**Does not.** Add a column to the organisation that the domain model does not name; store an amount (the limit is one platform figure and the per-vendor state is a flag).
**Stop if.** The migration lint or the posture check wants a grant the plan does not name.

#### S8.6 — `createVendorOrganization`

| | |
|---|---|
| **Needs**| S8.2 (the creation row), S8.4, S8.5 |
| **Run**| B, D |
| **Operations**| `createVendorOrganization` |
| **Criteria**| `AC-VENDOR-01`, `-02` |

**Builds on.** The organisation, account and credential tables; the account identifier generator of `SLICE-000` ([SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.7a); the idempotency store.
**Newly builds.** One transaction that creates the organisation in `PENDING_SENIOR_OPS_REVIEW` with `created_by` the caller, its allowance row, its `VendorAccount` (with a generated identifier) and its `VendorCredential` with **a null secret and at least one recovery channel**; **no setup grant is issued and no secret is accepted** (the request schema has no field for one, tested as an absence); the audit event `vendor.organization.created` (ordinary, a maker act). Own hub for Ops Staff and Senior Ops, all hubs for Platform Admin; the responsible hub is a hub of the caller's grant.
**Files.** `apps/api/src/vendor/vendor-organizations.controller.ts`, `.service.ts`, `-schemas.ts`, `-providers.ts`, `vendor.module.ts`, `apps/api/src/tools/contract/implemented-scope.ts`, the generated client, tests.
**Does not.** Issue a grant, enable the allowance, check for a duplicate (D-08-06), or accept a hub outside the caller's grant.
**Stop if.** Creation would need an identifier or a field the contract does not carry.

#### S8.7 — `decideVendorOrganization`

| | |
|---|---|
| **Needs**| S8.6 |
| **Run**| B, D |
| **Operations**| `decideVendorOrganization` |
| **Criteria**| `AC-VENDOR-03` to `-07`, `-13`, `-14`; `AC-VSUSP-16` |

**Builds on.** S8.6; the setup grant issue and its delivery job (the re-issue's own function); the same-actor exclusion; the account's lock; the credential-recovery rule that the transition into `REJECTED` ends the account's outstanding recovery requests and grants.
**Newly builds.** Under the organisation's and the account's locks: approval moves the record to `ACTIVE` and issues **exactly one** `VENDOR_CREDENTIAL_SETUP` grant, delivered to the `delivery_channel` the approver chose in the call and **never to an address in the request**; rejection requires a reason (`REASON_REQUIRED`, checked first), reaches the terminal `REJECTED`, issues no grant and ends any outstanding recovery of the account in the same transaction; a decision on a record not pending is `STATE_CONFLICT`; the creator below the Platform Admin tier is refused `SELF_APPROVAL_FORBIDDEN`; another hub is `PERMISSION_DENIED`; `vendor.organization.approved` and `.rejected` (enhanced) carry both actors. **No operation returns a rejected record to review** (`AC-VENDOR-14`, `AC-VSUSP-16`): the contract holds none, and a test reads the contract for that absence.
**Files.** the service and controller of S8.6, the grant and delivery integration, tests.
**Does not.** Enable the allowance; choose the channel for the approver; notify the vendor other than by the grant's delivery.
**Stop if.** The setup grant's delivery needs a channel the credential does not hold.

#### S8.8 — The reads the approval needs

| | |
|---|---|
| **Needs**| S8.7; the answer to S8.1 item 2 |
| **Run**| B, D |
| **Operations**| `listVendorAccounts`, `getVendorAccount` (extended) or a new read, as S8.1 finds |
| **Criteria**| `AC-VENDOR-05` (*readable through `vendor.read`*) |

**Newly builds.** Whatever S8.1 shows is missing for the approver to see a pending organisation with its creator and hub and a rejected one with its reason: the existing reads extended if the contract already allows it, or **one new read added to the contract with the owner's approval**. A vendor never reads another's record, and a rejected record stays queryable.
**Does not.** Add a field that carries a credential or a secret; read another hub's organisation without the grant.
**Stop if.** The extension would change a response `SLICE-000`'s screens already parse.

**Gate 1.** On the real stack: Ops creates, the creator is refused as approver, Senior Ops of another hub is refused, the right Senior Ops approves and the vendor sets its secret from the one grant and signs in; a rejection with its reason is terminal and readable; a reapplication is a new record.

### Stage 2 — Allowance and eligibility

#### S8.9 — `enableVendorAllowance` and `disableVendorAllowance`

| | |
|---|---|
| **Needs**| S8.7 |
| **Run**| B, D |
| **Operations**| `enableVendorAllowance`, `disableVendorAllowance` |
| **Criteria**| `AC-VENDOR-08`, `-09`, `-10` (with `-07`, proved at S8.7) |

**Newly builds.** Platform Admin only, all hubs; the organisation must be `ACTIVE`; a reason mandatory both ways (`REASON_REQUIRED`); **no probation threshold is evaluated**; the state is a flag and the call is refused `STATE_CONFLICT` when the flag already holds; **disabling reprices and reverses nothing**: a test with confirmed itemized orders and an outstanding obligation shows every `commercial_state` and every obligation unchanged; `vendor.allowance.enabled` and `.disabled` (enhanced).
**Does not.** Read the global limit's exposure (the statement slices'), change an order, or move on suspension or reactivation (`AC-VSUSP-13`: the flag is untouched by both).
**Stop if.** The commercial machine's branch on the flag (state-machines §8) reads a column other than the allowance row.

#### S8.10 — `getVendorOperationalEligibility` and the reads of the flag

| | |
|---|---|
| **Needs**| S8.9; the answer to S8.1 item 1 |
| **Run**| B, D |
| **Operations**| `getVendorOperationalEligibility` |
| **Criteria**| `AC-VENDOR-11`, `-12` |

**Builds on.** The allowance row, the organisation's status, `vendor_financial_standing`, and (Stage 4) the security hold. **What exists today (read on 29 November 2026): `SLICE-001` reads no allowance flag.** Its commercial gate (`itemization.service.ts`, `order-confirmation.ts`) resolves an order to `NO_VENDOR_CHARGE` or `PAYMENT_REQUIRED` from the vendor's portion alone, **for every vendor, as if every allowance were disabled**; the `CREDIT_RESERVED` branch of [state-machines.md](../../contracts/state-machines.md) §8 (allowance enabled, not `OVERDUE`, exposure within the global limit) has no builder in this repository.
**Newly builds.** The derived projection that says *may this vendor book today* and *does the vendor-paid portion need prepayment*, **lossy on purpose**: no field, code or message says which of the four conditions holds, and none says a security hold exists. `AC-VENDOR-11` (a vendor portion above zero with the allowance **disabled** resolves `PAYMENT_REQUIRED` and the order cannot reach `READY_FOR_DISPATCH` until it is settled) is **already true of the code and is proved here on the real route against a vendor with the allowance row `DISABLED_PREPAYMENT_ONLY`**. **The enabled side is not built by this task and is not built by this slice's features**: enabling the allowance moves the flag, and what an enabled allowance changes (`CREDIT_RESERVED`, the exposure against the GH₵200 limit, the statement it creates) belongs to the credit and statement machinery. Until it exists, an enabled allowance **changes no order**; D-08-10 asks the owner whether that is acceptable or where it is built.
**Files.** the vendor module, the pricing and pickup readers of the flag (named by S8.1), tests.
**Does not.** Restate the commercial machine; build `CREDIT_RESERVED` or the exposure; expose the projection's inputs; treat `OVERDUE` as suspension or as the flag.
**Stop if.** A reader of the vendor's standing is found that the plan did not name, or the proof of `AC-VENDOR-11` needs a change to a price or a state `SLICE-001`'s tests pin.

**Gate 2.** Platform Admin enables and disables with reasons; Senior Ops cannot; the eligibility reads as the four-condition table says and discloses none of them; disabling touches no confirmed order.

### Stage 3 — Saved pickup locations

#### S8.11 — Manage a vendor's saved locations (Ops, and the vendor's own)

| | |
|---|---|
| **Needs**| S8.4 |
| **Run**| B, D |
| **Operations**| `createVendorPickupLocation`, `updateVendorPickupLocation`, `setDefaultVendorPickupLocation`, `deactivateVendorPickupLocation` |
| **Criteria**| `AC-VLOC-01` to `-08`, `-10`, `-11` |

**Builds on.** `vendor_pickup_location` and `listVendorPickupLocations`; the pickup request that copies the location it books (`resolved_pickup_location`).
**Newly builds.** The four operations: **the first location of a vendor becomes the default and a later one does not; exactly one default, moved in one act** (a partial unique index and the move in one transaction); **editing a location never rewrites a request already booked** (it keeps its own resolved copy: a test edits the location after booking and reads the request); a deactivated location is kept, cannot become the default, and the default cannot be retired while others are active (the last one may be); **serviceability is not evaluated at save** (it is judged at booking, as before); Ops acts at their own hub, Platform Admin at all, and a vendor at its own record.
**Files.** `apps/api/src/vendor/vendor-pickup-locations.*`, `vendor-pickup-location.schema.ts` (the constraint), one migration if the index is not in `0045`, tests.
**Does not.** Geocode or validate a place; change the booking's own choice of destination.
**Stop if.** The default's invariant cannot be a database constraint.

#### S8.12 — The vendor's own reach

| | |
|---|---|
| **Needs**| S8.11 |
| **Run**| B, D |
| **Operations**| the four of S8.11, as the vendor |
| **Criteria**| `AC-VLOC-09` |

**Newly builds.** The tests, with the vendor's own session, that a vendor manages only its own locations and that another vendor's location id is answered **exactly as one that does not exist**; the vendor's half of each operation verified at API level, its screen being `SLICE-015`'s.
**Does not.** Build a Vendor PWA screen.

**Gate 3.** The criteria `AC-VLOC-01` to `-11` pass on the real routes, the pickup request still books on a saved location, and no booked request changed.

### Stage 4 — Suspension and its consequences

*Needs Stage 1 and Stage 2, and the owner's answers to D-08-01 and D-08-02.*

#### S8.13 — The tables of suspension and holds

| | |
|---|---|
| **Needs**| S8.2; D-08-01 |
| **Run**| B, D |
| **Criteria**| none (the tables) |

**Newly builds.** Per S8.2: the suspension record (who, at which tier, grounds, reason), `vendor_suspension_hold` (one row for each held item: the order, the accountable hub, the custody location, the state, the snapshotted grounds and reason, the deciding actor and reason) and `security_risk_hold` (open or cleared, with who and why each way), each with forced row-level security, the registry rows (**the hold reads are all-hub `vendor.read` and never ordinary hub staff's**, and the vendor has no row) and the posture and allow-list lines.
**Does not.** Give the vendor any grant on a hold.

#### S8.14 — `suspendVendor`

| | |
|---|---|
| **Needs**| S8.13 |
| **Run**| B, D |
| **Operations**| `suspendVendor` |
| **Criteria**| `AC-VSUSP-01` to `-07` |

**Newly builds.** Under the organisation's and the account's locks: one of the four grounds and a reason (`VALIDATION_FAILED`, `REASON_REQUIRED`), the organisation and its account `SUSPENDED`, **every live session ended with reason `SUSPENDED`** in the same transaction, a later `vendorSignIn` refused in the one wording of D-08-07; **one hold for each non-terminal item of D-08-01, each with the hub that answers for it and where it is** (an item out for delivery records rider custody and is **held as a record, never recalled**); **nothing is charged, reversed or repriced and no `ReturnRecord` exists afterwards** (`AC-VSUSP-05`); own hub for Senior Ops and all hubs for Platform Admin; `STATE_CONFLICT` on an already suspended vendor; `vendor.suspension.created` (enhanced).
**Does not.** Change the allowance, the financial standing or any order's state; notify.
**Stop if.** An item's location cannot be derived from a record that exists (`custody_location` would be invented).

#### S8.15 — `decideHeldParcelDisposition`, `escalateHeldParcel` and the hold reads

| | |
|---|---|
| **Needs**| S8.14; D-08-02 |
| **Run**| B, D |
| **Operations**| `decideHeldParcelDisposition`, `escalateHeldParcel` |
| **Criteria**| `AC-VSUSP-08` to `-10` (`AC-VSUSP-17` per D-08-02) |

**Newly builds.** `CONTINUE_HOLD` with a reason (the hold stays `HELD`, **no expiry**, audited), the scope being **the order's accountable hub and never its custody** (a test holds a parcel on a rider's run and shows Senior Ops of its accountable hub accepted and another hub refused); escalation by Platform Admin only to `AUTHORIZED_EXCEPTION_DISPOSITION`; the all-hub reads of the holds. **The return outcome is built only if D-08-02 says so**, and then commits through `SLICE-006`'s record; otherwise the request enum omits it, as the feature says, and `AC-VSUSP-17` is owed.
**Does not.** Move an order's fulfilment state other than as D-08-02 decides; notify the vendor or the recipient (`SLICE-010`).

#### S8.16 — `reactivateVendor`

| | |
|---|---|
| **Needs**| S8.14 |
| **Run**| B, D |
| **Operations**| `reactivateVendor` |
| **Criteria**| `AC-VSUSP-11` to `-13` |

**Newly builds.** **Symmetric or higher**: Senior Ops lifts only a suspension a hub Senior Ops made, at their hub; a Platform Admin's suspension only Platform Admin lifts (`INSUFFICIENT_AUTHORITY`); one act resumes **every** `HELD` hold; the account returns to `ACTIVE`; **the allowance is untouched**; exactly one `vendor.suspension.lifted` carrying both actors.
**Does not.** Resume an item singly; enable the allowance.

#### S8.17 — `terminateVendor`

| | |
|---|---|
| **Needs**| S8.15, S8.16 |
| **Run**| B, D |
| **Operations**| `terminateVendor` |
| **Criteria**| `AC-VSUSP-14`, `-15` |

**Newly builds.** Platform Admin only; from `SUSPENDED` only and **only with no hold `HELD`** (`STATE_CONFLICT` otherwise); a reason; **the debt is untouched** (a test with an unpaid obligation); and **in the same transaction, under the account's lock, the account's outstanding recovery requests and setup grants end and their delivery jobs are cancelled**, so that a terminated organisation's account cannot recover.
**Does not.** Close, write off or zero any balance; decide offboarding retention (`OQ-028`).

#### S8.18 — The security holds

| | |
|---|---|
| **Needs**| S8.10, S8.13 |
| **Run**| B, D |
| **Operations**| `listSecurityRiskHolds`, `openSecurityRiskHold`, `clearSecurityRiskHold` |
| **Criteria**| `AC-VSUSP-18`, `-19` |

**Newly builds.** Platform Admin opens and clears with a reason each way; the eligibility reads `mayCreatePickup` and `mayConfirmVendorPaidOrder` false while **any** hold is open and recovers only when the last is cleared; an item out for delivery continues, **the vendor still signs in and cannot read the hold, and no suspension hold is created**; Senior Ops is `PERMISSION_DENIED`; clearing a cleared hold is `STATE_CONFLICT`; the cleared holds stay on the record with who and why.
**Does not.** Disclose the hold to the vendor, or move the organisation's status.

**Gate 4.** The criteria of Stage 4 pass on the real routes with the arranged orders named *fixture verified*; the separation of the four conditions is tested pairwise; `AC-VSUSP-17` is either built or named as owed.

### Stage 5 — Ops Portal

*Needs the inventory of S8.3 approved and the operations the screen calls.* Each task reads [PRODUCT_DESIGN_DIRECTION.md](../../design/PRODUCT_DESIGN_DIRECTION.md) first, composes a screen from one of its page templates, takes its words from one table of copy the Product Owner approves, judges every answer through a shape guard held to the contract, never hand-writes an API type, and ends with a browser test on the real stand-in and axe at the verified widths.

| Task | Screens | Operations | Needs |
|---|---|---|---|
| **S8.19** | Vendors (list and record), new vendor | `listVendorAccounts`, `getVendorAccount` or its extension, `createVendorOrganization` | S8.6, S8.8 |
| **S8.20** | Vendor approvals and the decision | `decideVendorOrganization` | S8.7 |
| **S8.21** | The allowance, suspension, reactivation and termination acts on the record | S8.9, S8.14, S8.16, S8.17 | those |
| **S8.22** | Held items and security holds | S8.15, S8.18 | those |
| **S8.23** | A vendor's saved locations | S8.11 | S8.11 |

**Does not.** Draw a credential, a secret or a setup grant (**no page may have a field capable of displaying one**); name a role or a permission key; present a figure that was not read; offer an act the held keys do not allow (the server decides, the screen only follows).

### Stage 6 — Close

| Task | Does | Evidence |
|---|---|---|
| **S8.24** | **Journeys** of the demonstration script on the real stack (the real worker, a browser, the vendor's own sign-in), each citing the criteria it walks | The integrated run **on a day the hub works**; an arranged order where a state belongs to a later slice |
| **S8.25** | **The citation inventory** for the 44 criteria, reusing `scripts/slice-001-citations.ts` generalised to a slice name, with `AC-VSUSP-17` owed unless built | A root test: every criterion cited by a test that runs or named as owed |
| **S8.26** | **Negative access at the five surfaces** (a vendor never reads a hold, a security hold or another vendor; no log, event, metric or export carries a secret or a grant) and **concurrency**: two approvers, an approval racing a suspension, two suspensions, a lift racing a termination, an allowance flip racing a decision, each with one winner and no deadlock | Database tests, the alone project |
| **S8.27** | **Metrics and alerts** for the slice's failure modes (a setup grant not delivered after an approval, a decision refused as stale, a suspension that held nothing) with runbook sections | The metric catalogue test and the rehearsal |
| **S8.28** | **Documentation sweep and the acceptance record**, generated from the repository as `SLICE-001-ACCEPTANCE.md` is | A record the **owner walks and signs**; the signature is theirs |

**Gate 6.** The record is complete; every open obligation is named; Stages 8 and 9 of `SLICE-001` are not part of it.

## 6. Traceability

| Criteria | Task |
|---|---|
| `AC-VENDOR-01`, `-02` | S8.6 |
| `AC-VENDOR-03` to `-06`, `-13`, `-14`; `AC-VSUSP-16` | S8.7 |
| `AC-VENDOR-07` | S8.7 (the approval leaves the flag), re-proved at S8.9 |
| `AC-VENDOR-08` to `-10` | S8.9 |
| `AC-VENDOR-11`, `-12` | S8.10 |
| `AC-VLOC-01` to `-08`, `-10`, `-11` | S8.11 |
| `AC-VLOC-09` | S8.12 |
| `AC-VSUSP-01` to `-07` | S8.14 |
| `AC-VSUSP-08` to `-10` | S8.15 |
| `AC-VSUSP-11` to `-13` | S8.16 |
| `AC-VSUSP-14`, `-15` | S8.17 |
| `AC-VSUSP-17` | **owed to `SLICE-006`** (D-08-02) |
| `AC-VSUSP-18`, `-19` | S8.18 |

## 7. Findings of the reading, for S8.1 to settle

1. The suspension feature says the return disposition cannot be built because §9 has no transition for it. **§9 now has them** (`MSC-DEC-400`). The remaining obstacle is the record the disposition commits.
2. `AC-VSUSP-04` and `-09` name an order out for delivery and a rider's run; **no such order exists until `SLICE-003`** (D-08-01).
3. The domain model has no record of **who suspended** and at which tier, yet the lift is symmetric (`vendor.suspension.lift`); S8.2 proposes one.
4. The Ops surface has no vendor-organisation inventory and `listVendorAccounts` may not serve an approval queue (S8.1 item 2).
5. Duplicate detection is downstream ([§18.2](../../PROJECT_MASTER_SPECIFICATION.md)); two organisations of one legal name can be created (D-08-06).
6. **The contract and the domain model disagree about the scope of a disposition.** `decideHeldParcelDisposition`'s description says *at the hub where the item physically is*; the domain model §6.17, the feature (`AC-VSUSP-09`) and the permission catalogue say the order's **accountable** hub, *authority, not custody*. The plan follows the domain model and the criterion (the stricter and the later), and S8.1 corrects the operation's text, which is a contract text change the owner confirms.
7. **The operation's text also says `RETURN_TO_VENDOR` is absent because §9 has no transition**; §9 now has them. If D-08-02 builds the return, the enum gains the value and the text changes with it.
8. **`SLICE-001` reads no allowance flag** (§5, S8.10): `AC-VENDOR-11` is already true and the enabled branch has no builder (D-08-10).

## 8. Stop conditions and the task handoff

The stop conditions and the handoff format of [the runbook](BOOTSTRAP_B0_RUNBOOK.md#7-stop-conditions) and of [the SLICE-001 plan §9](SLICE-001-IMPLEMENTATION-PLAN.md#9-stop-conditions-and-the-task-handoff) apply. Add: a task that would let one act imply another of the three; a read that discloses one of the four conditions; and a build against a machine whose table is unsigned.

## 9. Owner decisions

*Each is the Product Owner's. None is answered by this plan, and the plan states what it assumes if the owner does not answer.*

| ID | Decision | The plan's recommendation |
|---|---|---|
| **D-08-01** | **What a suspension holds at this place in the sequence.** The domain model holds *an order* (`order_id` is non-null), but after `SLICE-001` an order is at most awaiting recipient confirmation, and a suspended vendor also has pickup requests, a manifest stop and an intake in flight that are not orders. Hold orders only, or also hold (or refuse to continue) those earlier items? | **Hold the orders that exist and prove the later states on arranged orders (fixture verified).** For the earlier items, the **suspension blocks new work and a continued pickup is refused at its next step** (a check on the vendor's status), which needs no new record. Decide before S8.13 |
| **D-08-02** | **The return-to-vendor disposition.** Build it now (it needs a `ReturnRecord`, which is `SLICE-006`'s), or build `CONTINUE_HOLD` and escalation now and name `AC-VSUSP-17` as owed to `SLICE-006`? | **The second.** The contract's request enum omits the outcome today; the feature says so |
| **D-08-03** | **Review the three transition tables** (`OQ-132`) and approve the record of who suspended. **Not a gate**: §1.1 of the state machines makes the written tables the current specification, and a correction you ask for is made | Written in S8.2 |
| **D-08-04** | **Approve the Ops page inventory**, and whether a new read for the approval queue is added to the contract | Drafted in S8.3; extend the vendors entry |
| **D-08-05** | **Which bundles hold which keys.** The catalogue says; the seeded bundles hold two | As the catalogue names them (S8.4) |
| **D-08-06** | **Duplicates.** Two organisations of one legal name and hub can be created; the feature leaves detection downstream | Allow, as written; record it. A non-blocking warning at creation would be a product change |
| **D-08-07** | **The words a suspended, rejected or terminated vendor sees at sign-in** | The one wording the vendor's sign-in already uses for every refusal, so that nothing is disclosed; the owner approves any other |
| **D-08-08** | **When it starts.** `SLICE-001`'s walk and the signature of its Gate 10 are not done; `SLICE-008` builds on its committed code | Start Stage 0 now (documents only); start Stage 1 once the branch of PR #65 is merged or the owner says to branch from it |
| **D-08-09** | **Blocking a sender** (`vendor.sender_block.create`, `AdHocSenderBlock`): the key and the entity exist and no operation does | Not in this slice; name the slice that builds the operation |
| **D-08-10** | **What an enabled allowance changes before the credit machinery exists.** After this slice the flag can be moved, and no order reads it: every vendor still pays before dispatch, as in `SLICE-001`. Accept that until the slice that builds `CREDIT_RESERVED` and the exposure against the GH₵200 limit, or build the reservation here? | **Accept**, and name the slice that builds it; the flag, its audit and its separation from approval are what this slice owes |
