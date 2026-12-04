# SLICE-009 implementation plan — rider and staff administration

> **Status:** DRAFT FOR THE PRODUCT OWNER'S REVIEW. Written 4 December 2026 on `feat/slice-009-rider-staff-administration`; **nothing is built**. The owner holds the approval of this plan, the answer to each decision of [§9](#9-owner-decisions), the walk of Gates A to E and the signature of the acceptance record that S9.34 will make. [§10](#10-current-position) says where it stands.
> **Owns:** the order of work, the tasks and the owner's open decisions for [SLICE-009](../slices/SLICE-009.md).
> **Reads with:** [the slice](../slices/SLICE-009.md), the two features it builds ([rider administration](../../features/identity/rider-administration.md) and [staff administration](../../features/identity/staff-administration.md)), and [the SLICE-008 plan](SLICE-008-IMPLEMENTATION-PLAN.md) and [the SLICE-001 plan](SLICE-001-IMPLEMENTATION-PLAN.md), whose method this plan keeps.

## 0. For the reviewer

**Read, in this order:** the slice's [§4 verdict](../slices/SLICE-009.md#4-verdict) and [§6 demonstration scripts](../slices/SLICE-009.md#6-demonstration-scripts) (§6.1 is Milestone A), then this section, [§4 the milestones](#4-milestones-gates-and-the-order-of-work), the tasks of Milestone A and [§9 the decisions](#9-owner-decisions). Everything else is the method and the later tasks.

**What this plan is.** On 4 December 2026 the Product Owner confirmed the scope and the order of the slice: **A rider onboarding, B rider standing, C staff standing, D staff bundle change**, with temporary hub assignment, the editing of a bundle's contents and the rider's HR fields held for the owner's rules (D-09-01, decided). The plan keeps the lesson of `SLICE-008`: **Milestone A is the decision of 5 November 2026 and nothing more** (*Ops creates a rider, another officer approves, and the existing device binding and run assignment then work for that rider*), and no later milestone holds it up. B, C and D do not wait for one another, except where a task says so; the owner orders them after A.

### 0.1 What the reading found, and where it is decided

A reading of the documents and the code on 4 December 2026, each point checked against the migration or the source it cites. **No test was run.**

| # | What the reading shows | Evidence | Decided or corrected in |
|---|---|---|---|
| 1 | **No operation exists** to create a rider, set its status, suspend, reactivate or offboard a rider or a staff member, or assign across hubs. Only `proposeBundleChange` and `approveBundleChange` are contracted, and neither is built | `contracts/openapi.yaml` operation ids; `apps/api/src/tools/contract/implemented-scope.ts` | S9.4, S9.12, S9.20, S9.26 (D-09-15) |
| 2 | **The API cannot write a rider.** The runtime may update the PIN's columns and nothing else; only the seed inserts, `+999` fixtures; the table has no maker, no checker and no status machine | migration `0040` (the grants, `rider_identity_seed_insert`, `rider_identity_guard`) | S9.5 |
| 3 | **A rider's approval has no state to occupy**: `RiderIdentity.status` has five values and none is pending; the state machine says rider onboarding *has no machine here* | [domain-model.md](../../contracts/domain-model.md) §6.8 `RiderIdentity`; [state-machines.md](../../contracts/state-machines.md) §13.3, last paragraph; migration `0040` (`rider_identity_status_closed`) | **D-09-02**, S9.2 |
| 4 | **The keys exist, in no bundle**: `staff.suspension.create`, `staff.identity.offboard`, `permission.bundle.assign` and `.approve`, `staff.assignment.request` and `.approve`. No key covers a reactivation or a rider's availability | [permissions.md](../../contracts/permissions.md) §7; `apps/api/src/tools/seed/bundles.ts` | D-09-03, S9.13, S9.21, S9.27 |
| 5 | **The database refuses the API any change of a staff status but the approval of a pending profile**; its comment leaves the rest to *the offboarding slice, in its own migration* | migration `0029`, `staff_identity_transition_guard` | S9.21 |
| 6 | **The authority to offboard is called *open* in the master specification and in `audit.md`, and is decided in the state machine and the catalogue**; `MSC-DEC-248` is `PROPOSED` in two documents and `CONFIRMED` in two others | master §30.3, §30.9, §30.10; audit.md §5.6; state-machines §13.3; permissions §7; `openapi.yaml` | D-09-14, S9.1 |
| 7 | **"Bundle change" means two things**: the re-assignment of a person to another bundle (the contract's `BundleChange`) and the removal of a permission from a bundle's contents (the second criterion of §4c). The second has no operation, no key, and a function only the migration login may run | `openapi.yaml` `BundleChange*`; state-machines §13 (`AUTHORITY_CHANGED`); `apps/api/src/platform/authorization/policy-change/policy-change.ts`; SECURITY_DESIGN §13.10a | D-09-09, D-09-10 |
| 8 | **`TEMPORARILY_UNAVAILABLE` refuses the sign-in, and no source says it ends a live session**; `INACTIVE` has no termination reason of its own | [rider-authentication.md](../../features/identity/rider-authentication.md) §5.3 and §5.4; errors-and-enums (thirteen reasons) | **D-09-05**, D-09-04 |
| 9 | **A task that suspends or offboards must end the person's trusted browsers**, with a cause it adds to a closed list; owed with a criterion of its own | [staff-authentication.md](../../features/identity/staff-authentication.md) §5.8; migration `0033` (the cause's check) | D-09-04, S9.21 |
| 10 | **A suspended rider's run in progress moves by the custody handover** (§30.9), and **no source says who opens it or when** | master §30.9; state-machines §4.1 | **D-09-06** |
| 11 | **Temporary hub assignment would change how a session carries a hub**: a session holds only the primary hub, and one that holds several fails closed, until the assignment carries the primary hub on the session (`OB-S1-37`) | `apps/api/src/platform/authorization/authorized-request.ts` (`primaryHubOfSession`) | held (D-09-11) |
| 12 | **`proposeBundleChange` has a reader gap** (Ops Staff hold the key and not `staff.read`), and no read lets the approver find the proposal | `openapi.yaml` (the operation's text); permissions §7 | D-09-09 |

### 0.2 Settled by the sources — no decision is asked

| Question | Settled by |
|---|---|
| Who creates and who approves a rider, and the exception | **Ops Staff, Senior Ops or Platform Admin creates; Senior Ops or Platform Admin approves; the creator is excluded unless the acting grant is at tier P**: master §30.8, [permissions.md](../../contracts/permissions.md) §6 (the decision of 25 October 2026) |
| Who may suspend whom | **Hub Senior Ops, an Ops Staff member or a Rider within their own hub; a Platform Admin for a Senior Ops or a Platform Admin**, with one of four grounds and a mandatory reason: master §30.9, state-machines §13.3 |
| Who may offboard, and whether it is maker-checker | **The suspension's tiering, not maker-checker**: state-machines §13.3, permissions §7 (`staff.identity.offboard`) |
| What a staff suspension or offboarding does to sessions | **Every session ends, with `SUSPENDED` or `OFFBOARDED`, in the same transaction**; reactivation restores none: state-machines §13.3 and §13 |
| What an offboarding ends beyond the sessions | **Every outstanding `RecoveryRequest` and `SetupGrant` is `SUPERSEDED` and its delivery job cancelled**, under the identity lock: state-machines §13.3, [credential-recovery.md](../../features/identity/credential-recovery.md) §5.7 (both orders of the race) |
| Whether a rider recovers by a link | **Never** (§37.2): credential-recovery §5.7 |
| How a bootstrap administrator leaves | **Only against two non-bootstrap Platform Admin successors who are approved, credentialed, enrolled and have signed in; never deleted**: [MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §3.4 |
| What a rider whose status forbids it is told at sign-in | **`INVALID_CREDENTIALS`, nothing counted**: rider-authentication §5.3 |
| The refusal of a phone held by an ad-hoc sender | **`VALIDATION_FAILED`, at the rider's creation**: rider-authentication §5.3 |
| The authority to bind and to replace a rider's handset | **Senior Ops, or a Platform Admin whose grant reaches the hub; Senior Ops at their own hub and a Platform Admin at every hub to replace** (8 October and 6 November 2026): permissions §7 |
| The Platform Admin's scope | **Every key at every hub, with the maker-checker exception**: permissions §5 and §6 |

### 0.3 Found while verifying, not in the sources' text

- **A rejected rider's phone stays reserved** today: the unique index of `rider_identity.phone` covers every row (`0040`), where a rejected staff profile releases its work email. A rider's rejection releases the phone only if the index becomes partial (D-09-02, S9.5).
- **`add_rider_fixture` refuses to run while any `+999` rider exists**, and the end-to-end harness depends on *Demonstration Rider One (fixture)*; real creation must refuse the fixture range so that the two never meet (S9.6).
- **Tests pin today's denials and fail by design the day the grant arrives**: `rider-identities.db.test.ts` (*the API changes only the PIN record: no create, no delete*) and `staff-maker-checker.db.test.ts` (the approver and the authentication label cannot suspend, offboard or reactivate). The task that lifts a denial changes its test, with the grant (S9.5, S9.21).
- **Every per-key arm must be restated whole**: `melarc.rider_locked_facts` admits three device keys, `melarc.staff_locked_facts` four, `rider_identity_staff_read` lists its keys and was dropped and recreated three times, and `issuing-authority.ts` names the keys that may end a pending setup grant. A new key is a `CREATE OR REPLACE` of the whole function or policy.
- **Recovery requests end only under the authentication capability** (the update policy of `0037`), so ending them in an officer's transaction needs a staff arm or a narrow definer function, as `melarc.end_vendor_outstanding_credentials` is for a vendor (`0142`, `0153`).
- **A policy on `session` must name no other table** (`0156`'s header: a table named in a policy is locked by every request); bind to `melarc.locked_identity` or `melarc.locked_rider`.
- **A live session is never re-read against the identity's status** (the session snapshots its bundle at issue and is judged on floors): a status change must end the sessions explicitly, and the issue refuses a non-`ACTIVE` principal (`session-issuer.ts`, `rider-sign-in.service.ts`).
- **A credential cannot be cleared**: the generation never moves back and a staff context never writes the credential's columns. §30.10's *credentials revoked* is therefore the status, the ended sessions, the ended links and, for a rider, the ended device. **This is a reading, for the owner to confirm with the table.**
- **The closed lists**: audit object types and event codes, reason domains (a `CHECK` migration, seeds and a repeatable reasons migration, as `0044`, `0059`, `0099`, `0061` and `0100` did), trusted-browser causes (`0033`), and the approved definer functions (`role-posture.ts`, `bootstrap-functions.db.test.ts`, `seed-initialization.db.test.ts`).
- **The rider's `ETag` is a digest typed over the whole view** (`rider-etag.ts`): a new field of the view breaks the build until it is added to the digest.
- **Every operation needs a row of the performance catalogue** and a route in `route-inventory.test.ts`; the counts are pinned by `contract-consistency.test.ts`.
- **The next free migration is `0157` only if the branch of PR #73 adds none**: re-check before every migration. `migration-immutability.ts` compares with main, so a migration only a branch has is free until it merges.

### 0.4 The four decisions that change what is built

| Decision | Needed before | The plan recommends | Until it is answered |
|---|---|---|---|
| **D-09-02** how a rider's approval is represented | S9.2, S9.5 | **Add `PENDING_APPROVAL` and `REJECTED` to the one status**, as a staff profile has; a rejection releases the phone | **Milestone A does not start** |
| **D-09-05** and **D-09-06** what ends a rider's session, and goods in a rider's hands | S9.12 | **Every move out of `ACTIVE` ends the session; no act is refused because a run is in progress; Ops opens the existing custody handover** | Milestone B does not start |
| **D-09-09** what the bundle change is, and its reader | S9.26 | **The identity's re-assignment only; every approved change ends the person's sessions; a privileged bundle on either side needs a Platform Admin; the proposing key held by Senior Ops and Platform Admin** | Milestone D does not start |
| **D-09-10** the door to editing a bundle's contents | — | **Not planned; `AC-STAFFADM-25` stays owed** | held |

### 0.5 What the owner is asked now

1. **Approve this plan, the slice and the two features as drafts**, so that the criteria are the unit of done.
2. **Answer D-09-02**, and for Milestone A **review the `RiderIdentity` table** (S9.2, D-09-16), **approve the page rows and the contract additions** (S9.3, S9.4, D-09-15) and **say when it starts** (D-09-20).
3. **Hold the rest.** Nothing in Milestones B to E is asked for.

## 1. How to use this plan

Work on **one task at a time**, in the order of [§4](#4-milestones-gates-and-the-order-of-work). Hand a coding agent one block of [§5](#5-the-tasks), never the slice:

```text
Implement task S9.NN of delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md.
Read the block, the documents it names and nothing else.
Change only the files it lists; add no operation, table, key or dependency it does not name.
Write the failing tests first, test as the plan's §3 says, and report the actual results.
Stop at its stop conditions. Do not start another task.
```

Avoid *Implement SLICE-009* and *Build rider administration*. A coding agent executes a task; it does not decide Melarc product policy, and a value or a transition this plan calls *proposed* is the owner's to sign.

**A task block** names what it needs (tasks and owner decisions), the suites that prove it (the run codes of [the SLICE-000 plan §3](SLICE-000-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps): **B** base set, **D** database tests, **W** browser tests, **E** integrated tests, **L** Linux or CI, **M** manual or owner), the operations and the criteria it completes, what it **builds on** that exists, what it **newly builds**, its files, its **does not** and its **stop if**. A task that lists D, W or E is not done on `pnpm test` alone.

**What this plan is not.** It is not an approval, a schedule or a claim that any check ran. A criterion is met by integrated behaviour ([definition of done](../../standards/definition-of-done.md)), never by a task, a fixture or a green unit test.

### 1.1 Baseline of this plan

| Fact | Value |
|---|---|
| Written on | 4 December 2026, on `feat/slice-009-rider-staff-administration`, cut at `42fc82d`, the head that day of `feat/slice-008-vendor-administration` (PR #73, open, carrying `SLICE-001` Stages 7 to 10 and `SLICE-008`). **This slice cannot merge before PR #73 does**: its migrations and its contract version are one history |
| Contract | [openapi.yaml](../../contracts/openapi.yaml) 5.132.0. It declares `proposeBundleChange` and `approveBundleChange` (**unbuilt**) and **none** of the other operations of the slice. The plan changes the contract only where a task says so, deliberately, with the owner's approval |
| Criteria | 52: `AC-RIDER-01` to `-27`, `AC-STAFFADM-01` to `-25`. **`AC-STAFFADM-25` is held and owed** (D-09-10) |
| Starting state | Migrations to `0156`. `rider_identity` (`0040`) with its five statuses, no maker, no checker and no write path; `staff_identity` with its machine and the guard of `0029`; `role_bundle` and `role_bundle_grant` readable and changed only by `melarc.change_role_bundle` (`0017`, `0078`). **No table exists for a bundle change or an assignment** |
| Verification of the starting state | None was run for this plan. It is a reading of the documents and of `apps/api/migrations/` (`0016`, `0029`, `0030`, `0032`, `0033`, `0037`, `0038`, `0040`, `0136` to `0156`), `apps/api/src/staff/`, `apps/api/src/dispatch/`, `apps/api/src/platform/auth/`, `apps/api/src/platform/authorization/`, `apps/api/src/tools/seed/`, `apps/ops-web/src/app/pages/staff/` and `riders/`, and the contract and the registry, made on 4 December 2026 and checked line by line against the facts of §0.1 |

## 2. What exists today, and what is future behaviour

### 2.1 Existing and tested — reuse it, do not rebuild it

- **The maker-checker of a staff profile** (`SLICE-000`): `createStaffIdentity` and `approveStaffIdentity` with the lock first (`lockStaffIdentity`, `melarc.staff_locked_facts`), the `If-Match` recomputed after it, `SELF_APPROVAL_FORBIDDEN` last and not applied at tier P (`meetsTier`), and the table's own checker rule (`0032`: the maker's bundle grants `staff.identity.approve` at tier P). **The pattern S9.5 to S9.7 follow.**
- **The staff machine** ([state-machines.md](../../contracts/state-machines.md) §13.3): every transition of standing is written, and `staff_identity_transition_guard` (`0029`) already permits them for every writer while refusing the API login all but the approval.
- **The rider's device acts**: `lockRider` (`melarc.rider_locked_facts`), `revokeRiderDevice` ending the session through `SessionStore.terminate` (by principal, device or bundle; locks in id order), `registerRiderDevice`, `reregisterRiderDevice`, the enrolment and the sign-in, which already refuse a rider that is not in a status a device is bound in.
- **The roster** (`listRiders`, `getRider`, `dispatch.read`, scoped through each rider's primary hub) and the rider's `ETag`.
- **What judges a rider**: the run assignment and the dispatch need `ACTIVE` and the manifest's hub (`RIDER_UNAVAILABLE`, `pickup_manifest_guard`); the run custody handover (`SLICE-001`, S1.24, `src/fleet/`) is the mechanism §30.9 names.
- **The vendor's precedent** (`SLICE-008`): the grants through `change_role_bundle` (`0136`, `0151`), the keyed INSERT policies and the transition guard (`0137`), the checker trigger (`0138`), a narrow read function (`0140`), the audit object type (`0141`), the cleanup of an account's outstanding recovery and grants (`0142`, `0153`), suspension, reactivation and termination (`0149` to `0153`), the page rows, the screens, the journey and the citation and acceptance scripts.
- **Recovery and trusted browsers**: `SetupGrantStore.supersedePending`, `RecoveryRequestStore.endOthers`, `DeliveryQueue.cancel`, and the trusted browser with its closed causes (`0033`, `0039`).
- **Audit**: `staff.identity.suspended`, `staff.identity.offboarded`, `permission.bundle.assign_requested`, `permission.bundle.assigned`, `auth.session.terminated`, `auth.trusted_browser.revoked`, `auth.bootstrap.succeeded`, and the classification that makes the first two enhanced.
- **The Ops screens**: the staff list, profile and form, and the rider roster, record and device pages, with every status already mapped to a badge (`staff-presentation.ts`, `rider-presentation.ts`).

### 2.2 Does not exist — future behaviour

- The operations of §0.1 (1) and the reads of S9.4, S9.8 and S9.26.
- **The rider's write path**, its maker and checker, its machine, its phone check against the ad-hoc senders, and the grants of the keys it uses.
- The staff status acts' **write path and session arms**, a SQL cleanup of a staff identity's outstanding links, the succession check, and the causes of a trusted browser ended by a status.
- The table of a bundle change, the approval's write of `role_bundle_id`, and the session arm for `AUTHORITY_CHANGED`.
- The grants: `staff.suspension.create`, `staff.identity.offboard`, `permission.bundle.assign` and `.approve` are in **no** bundle; the lift and the availability keys do not exist.
- Every Ops screen of the slice (the page rows are S9.3, S9.12, S9.20, S9.26), and `OQ-030` stays open until the owner approves them.
- The rider's machine ([state-machines.md](../../contracts/state-machines.md), S9.2).

### 2.3 Statements a reader may take as true and are not

- *"The authority to offboard is open."* **Stale**: state-machines §13.3 and permissions §7 decided it; the master specification and `audit.md` were not updated (S9.1).
- *"The API can suspend or offboard staff, the guard allows it."* The guard permits the transitions for every writer and **refuses them to the API's login**; no operation exists.
- *"A rider's status machine exists."* It does not (`OQ-089`); the table has a `CHECK` of five values and no transitions.
- *"A rider can be approved: the status has `ACTIVE`."* A rider can only be **created** by the seed, as `ACTIVE`.
- *"The staff keys are granted to Senior Ops."* Four of them are in no bundle (§0.1 (4)).
- *"Offboarding clears the credential."* A credential cannot be cleared; access ends by the status and the ended links.
- *"Suspending a rider moves its run."* §30.9 says the run is transferred by the custody handover; no source says who opens it, and nothing is automatic.
- *"A bundle change edits a bundle."* Two meanings (§0.1 (7)); the contract's `BundleChange` re-assigns a person.
- *"Temporary hub assignment is a small add-on."* It changes session issue and the primary hub carried on a session (`OB-S1-37`).
- *"The rider-phone rule is enforced."* It is stated and **not built**, in either direction (`ad-hoc-sender.schema.ts`).
- *"`SLICE-009` depends on `SLICE-008`."* The sequence table says `000` alone: it **builds on the branch** of `SLICE-008` for its migrations and contract version, and needs nothing of its behaviour.

### 2.4 Traps a task author meets

- **Three acts, three authorities, three keys, and never one implying another.** Create, approve, offboard (and suspend, lift, availability) each hold their own key at their own tier; a task that lets one imply another extends authority nobody approved.
- **The tier is the acting grant's and the target's own flag**, never a role's name or a bundle's name (`staffIdentityBundleTier` reads `role_bundle.privileged`).
- **The identity lock first**, then the version, then the state, then the reason, then the rule last. A reason is checked **before the record is read**.
- **A status change and the end of the sessions are one transaction** (`sessions.terminate` inside the act's handle), and a sign-in racing it is decided in one order or the other.
- **Per-key arms** and **closed lists**, as §0.3 says. A new key, status, object type, reason domain, cause or definer function is a reviewed line in every test that lists it, changed in the same task.
- **`session` policies name no other table** (`0156`); bind to the identity lock functions.
- **The two seeded bootstrap identities are `BOOTSTRAP` by `origin`**; a rule that treats them differently reads `origin`, never the reserved actor or an address.
- **The fixture riders** (`+999`, `FIXTURE_`-named) stay test fixtures; a criterion that depends on one is *fixture verified* and says so. Real creation refuses their range.
- **A screen, a read or a message never says more than the platform does**, and a status that forbids a sign-in is never told to the person at the sign-in.

## 3. Rules every task keeps

The rules of [the SLICE-008 plan §3](SLICE-008-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps), [the SLICE-001 plan §3](SLICE-001-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps) and [the SLICE-000 plan §3](SLICE-000-IMPLEMENTATION-PLAN.md#3-rules-every-task-keeps) hold for every block without being repeated: one bounded task and a failing test first; contract-first, with the generated client regenerated and never edited; tables in the first task that reads or writes them, forward migrations only, forced row-level security and a registry row; authorization on held permissions and never on a role name; negative-access tests at the five surfaces with each operation; no secret in a log, event, label, cache or `package:source`; persisted expiries on one fresh database time after the locks; the existence rule (staff outside the hubs of a record are `HUB_SCOPE_VIOLATION`).

**Testing cadence (the owner's decision of 4 December 2026, which replaced the gate rule of 27 October).** **Hosted CI is the full run; there is no local gate.** A task runs locally only the targeted checks of what it touches: its test files (one spec, one database file), and for a changed contract, schema, migration, document or derived file the check that owns it (`contract:check`, `api-client:check`, `db:check`, the document guards: a changed `CLAUDE.md` or `DEVELOPMENT.md` is held by `node --test scripts/gate.test.ts`). Then the branch is committed and pushed so that CI runs everything, and a green "CI result" on the exact head is the verdict ([the development loop](../../DEVELOPMENT.md#the-development-loop-and-the-gate)). A handoff says which checks ran locally and that CI is the verdict.

Specific to this slice:

- **A status change and the end of the person's sessions are one transaction**, taken under the identity's lock; the database holds the machine for every writer, and a test is written against the table as well as through the API.
- **No act refuses the recording of what Melarc physically holds.** A suspension, an availability change or an offboarding stops a person *starting or taking* work; it adds no refusal to a hand-over, a check-in or a close of a stop. A tripwire on the sources holds it (as `suspension-adds-no-refusal.test.ts` does for vendors).
- **A refusal never says more than the platform does**: a person whose status forbids a sign-in is answered as a wrong credential is (`INVALID_CREDENTIALS` for a rider, a wrong password for staff), and nothing counted.
- **The decisions of a person are recorded with their actor, reason and moment**, and a reason is mandatory wherever a feature says so (`REASON_REQUIRED`), **checked before the record is read**.
- **The write path belongs to the first task that needs it.** The API holds only what a migration gave it: a task that creates or changes a row names the policy, grant or function that lets it, and the allow-list and posture tests that list it. **The grants of a key belong to the first milestone that needs the key**, as an idempotent addition (the pattern of `0136`), so that the second milestone to need it finds it.
- **The tests that pin today's denials are changed in the task that lifts the denial**, with the grant, and say so.
- **Fixtures are not product.** The seeded riders and bootstrap administrators stay non-production fixtures ([MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §4a, §4b).
- **An added table, key, status, cause, object type or reason domain is a reviewed line** in the test that lists it, changed in the same task.
- **Words are drafts** until the Product Owner approves one table of them, and a refusal is worded as the capability, never as a role or a key ([PRODUCT_DESIGN_DIRECTION.md §6.5](../../design/PRODUCT_DESIGN_DIRECTION.md)).

## 4. Milestones, gates and the order of work

Each milestone ends in a demonstration the owner can walk ([the slice §6](../slices/SLICE-009.md#6-demonstration-scripts)), and each gate is **the owner's decision**, never an agent's.

| Milestone | Tasks | Ends at | What it proves | Waits for |
|---|---|---|---|---|
| **A — Rider onboarding** | S9.1 to S9.11 | **Gate A** | `AC-RIDER-01` to `-13` | **D-09-02**, D-09-03 and D-09-04 as they touch A, D-09-14, D-09-15 (rows and contract A), D-09-16 (table A), D-09-20 |
| **B — Rider standing** | S9.12 to S9.19 | **Gate B** | `AC-RIDER-14` to `-27` | A; D-09-03, D-09-04, **D-09-05**, **D-09-06**, D-09-07, D-09-15 and D-09-16 (B) |
| **C — Staff standing** | S9.20 to S9.25 | **Gate C** | `AC-STAFFADM-01` to `-15` | D-09-03, D-09-04, D-09-07, D-09-08, D-09-14, D-09-15 and D-09-16 (C). **It does not need A or B** |
| **D — Staff bundle change** | S9.26 to S9.30 | **Gate D** | `AC-STAFFADM-16` to `-24` (`-25` owed) | **D-09-09**, D-09-04 (the reason codes), D-09-15 and D-09-16 (D). It does not need A, B or C |
| **E — Close** | S9.31 to S9.34 | **Gate E** | The slice | the milestones that were built |

Milestones B, C and D do not depend on one another except where a task says so; the owner orders them. **Rider creation depends on none of B to E.**

## 5. The tasks

### Milestone A — Rider onboarding

*The demonstration of [the slice §6.1](../slices/SLICE-009.md#61-milestone-a--rider-onboarding): Ops creates, another officer approves, and the existing device binding and run assignment then work for the rider.*

#### S9.1 — Reconcile the documents with the contract and the code

| | |
|---|---|
| **Needs**| none; **D-09-14** (which text governs) |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** §0.1 (6), §0.3 and §7.
**Newly builds.** Corrections, each a sentence that is stale and none a rule: **(1)** the three sentences of master §30.3, §30.9 and §30.10 and the row of `audit.md` §5.6 that call the authority to offboard *open* now say it is decided (state-machines §13.3, permissions §7); **(2)** `MSC-DEC-248` is `CONFIRMED`, as `openapi.yaml` and permissions say, in state-machines §13.3 and `audit.md`; **(3)** the registry row of `StaffIdentity` that says the seed grants the Platform Admin `staff.read` at its own hub (it is every hub). The other disagreements of §7 are **recorded, not edited**.
**Files.** `PROJECT_MASTER_SPECIFICATION.md` (the three sentences), `contracts/state-machines.md`, `contracts/audit.md`, `contracts/data-scope-registry.md`, this plan.
**Does not.** Change a criterion, a state, a permission or an operation; edit the master specification beyond the three sentences.
**Stop if.** The owner decides that the master specification's text governs (D-09-14): then the offboarding of S9.21 and S9.23 waits.

#### S9.2 — The `RiderIdentity` transition table (`OQ-089`)

| | |
|---|---|
| **Needs**| S9.1; **D-09-02**; **D-09-16** (this table) |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** [state-machines.md](../../contracts/state-machines.md) §13.3 (the staff machine, the pattern), §1.1 (**the written table is the current specification**), [domain-model.md](../../contracts/domain-model.md) §6.8, rider-authentication §5.3 and §5.4, permissions §6 and §7, and the features' criteria.
**Newly builds.** A new section of `state-machines.md` after §26 (**§27, `RiderIdentity`**): the statuses (as D-09-02 settles them), the creation (`→ PENDING_APPROVAL`, `created_by` the caller, no PIN and no device), `PENDING_APPROVAL → ACTIVE` and `→ REJECTED` (actor, guard *the decider is not the creator unless the acting grant is at tier P*, reason mandatory on rejection, effects, failure codes), the terminal states, and the row that refuses every other pair with `STATE_CONFLICT`. **The rows of standing are written by S9.12**, once D-09-05, D-09-06 and D-09-07 are answered. In `domain-model.md` §6.8 the `RiderIdentity` entry gains `created_by`, `approved_by`, the moment and the reason code of a decision and the invariants (`approved_by` is non-null exactly when the status has left `PENDING_APPROVAL`; it never equals `created_by` unless the acting grant was at tier P; **a rejection releases the phone**); the errors index row of `RiderIdentity.status`; the pointers in §13.3 and §14.
**Files.** `contracts/state-machines.md`, `contracts/domain-model.md`, `contracts/errors-and-enums.md`, `features/identity/rider-administration.md` (§6, §7), `delivery/IMPLEMENTATION_PLAN.md` (row 009), `delivery/slices/SLICE-009.md`, this plan.
**Does not.** Write the standing rows; invent a transition the sources do not state.
**Stop if.** A transition the features imply is not in the sources.

#### S9.3 — The Ops page rows of rider onboarding (`OQ-030`)

| | |
|---|---|
| **Needs**| S9.1; **D-09-15** (rows A); [PRODUCT_DESIGN_DIRECTION.md](../../design/PRODUCT_DESIGN_DIRECTION.md) read first |
| **Run**| B |
| **Operations**| none |
| **Criteria**| none |

**Newly builds.** Rows for [the Ops surface document](../../surfaces/ops-portal.md), each naming the reference pattern it adapts (the queue workspace, the record, the task form), the operation it calls, its key and its states: **New rider** (`/admin/riders/new`, the task form of `createRiderIdentity`: full name, phone and hub, with what each is for and **no field for a PIN or a handset**; the *New rider* entry the New menu already announces), **Riders** (the existing entry extended: a filter for *awaiting approval* and a badge for each new status, readiness kept beside the status), **a rider's record** (who made it and when, who decided it; the decision for the holder of the approve key, with the reason of the rejection domain; the words that say approval issues nothing and that the handset is bound next). The People and access group already holds *Riders*: **no sidebar entry is added**. A count on *My work* is not asked (D-09-18).
**Files.** `surfaces/ops-portal.md`.
**Does not.** Build a screen; add a dashboard section, a timer or a placeholder; present the rows as approved; draw a PIN, a key or a challenge.
**Stop if.** A screen needs an operation the contract lacks and S9.4 does not add.

#### S9.4 — The contract additions of onboarding

| | |
|---|---|
| **Needs**| S9.1, S9.2; **D-09-15** (contract A), D-09-03 and D-09-04 for onboarding |
| **Run**| B |
| **Operations**| `createRiderIdentity`, `approveRiderIdentity` (new); `listRiders`, `getRider` (additive) |
| **Criteria**| none |

**Builds on.** [openapi.yaml](../../contracts/openapi.yaml); the model of `createStaffIdentity`, `approveStaffIdentity`, `StaffIdentityCreate` and `StaffIdentityApproval`; `RiderSummary` and `RiderDetail`.
**Newly builds.** A deliberate contract change, which the owner approves before any code follows, then the client regenerated and `contract:check` and `api-client:check` passing:
1. **`createRiderIdentity`** (`POST /ops/riders`, `staff.identity.create`, `Idempotency-Key`): `RiderIdentityCreate` has a full name, a phone (E.164) and a hub, **`additionalProperties: false`, and no property for a PIN, a device, a status or an approver**; declared errors `HUB_SCOPE_VIOLATION`, `IDEMPOTENCY_KEY_CONFLICT`, `VALIDATION_FAILED`.
2. **`approveRiderIdentity`** (`POST /ops/riders/{riderId}/approve`, `staff.identity.approve`, `If-Match`): `approved` and, on a rejection, a `reason_code` of the rider-profile-rejection domain and an optional note; declared errors `HUB_SCOPE_VIOLATION`, `NOT_FOUND`, `REASON_NOT_ACTIVE`, `REASON_REQUIRED`, `SELF_APPROVAL_FORBIDDEN`, `STATE_CONFLICT`, `VALIDATION_FAILED`.
3. **`RiderSummary`** gains the two statuses (as D-09-02 settles them), `created_by` and `approved_by` with their names (the payer corrections' pattern) and the moment of the decision, **never a PIN or a key**; **`listRiders`** takes a `status` filter.
4. **The reason domain** of a rider's rejection ([domain-model.md](../../contracts/domain-model.md) §3.9, [errors-and-enums.md](../../contracts/errors-and-enums.md); the codes of D-09-04), **the audit codes** `staff.rider.created`, `staff.rider.approved` and `staff.rider.rejected` ([audit.md](../../contracts/audit.md) §5.6, closing the note *rider onboarding emits nothing here*), the notes of `staff.identity.create` and `staff.identity.approve` (they gate the rider's operations too), the registry's rider row, and one row of the performance catalogue for each operation.
5. **No error code and no key is added.**
**Files.** `contracts/openapi.yaml`, `packages/api-client` (generated), `contracts/permissions.md`, `contracts/errors-and-enums.md`, `contracts/domain-model.md` (§3.9), `contracts/audit.md`, `contracts/data-scope-registry.md`, `architecture/OBSERVABILITY_AND_RECOVERY.md`, `features/identity/rider-administration.md` (§12); **and the code `contract:check` compares**, because the two implemented reads must agree with the contract in the same task: the roster's view, schemas and `ETag` (`apps/api/src/staff/`, `rider-etag.ts`), the Ops Portal's shape guard and fixtures.
**Does not.** Add an error code or a key; carry a credential; change what the `SLICE-000` screens parse beyond the additive fields.
**Stop if.** The two new statuses change what the roster screens accept in a way their shape guard cannot be updated for in this task.

#### S9.5 — The rider's write path and its guard

| | |
|---|---|
| **Needs**| S9.2; **D-09-02** |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none (the tables) |

**Builds on.** Migration `0040` (the table, its policies, grants, `rider_identity_guard`, `rider_locked_facts` and `rider_identity_staff_read`); the staff pattern of `0029` and `0032` (a keyed INSERT policy, the transition guard for every writer and the API login's clause, the checker trigger with the tier-P exception); the vendor precedent of `0137`, `0138`, `0140` and `0141`.
**Newly builds.** In forward migrations, from the next free number: **(1)** `created_by`, `approved_by`, the moment and the reason code of a decision, the seven statuses (as D-09-02 settles them), `approved_by` non-null exactly when the status has left `PENDING_APPROVAL`, and a backfill that gives the fixture riders the reserved system actor as both actors; **(2)** the phone's unique index made partial (`status <> 'REJECTED'`); **(3)** the INSERT grant and a policy admitting a staff context under `staff.identity.create` for a `PENDING_APPROVAL` rider with the caller as maker, no PIN, a hub in scope and no number of the fixture range; **(4)** the UPDATE grant of the decision's columns and a policy admitting `staff.identity.approve` for a decision of a pending rider with the caller as checker; **(5)** `rider_identity_guard` restated with **the machine of S9.2 for every writer** and the API login's clause (a status or checker changes only in the decision of a pending rider under the approve key); **(6)** the checker trigger (the decider is not the maker unless the maker's bundle grants `staff.identity.approve` at tier P; the fixtures excepted); **(7)** `melarc.rider_locked_facts` and `rider_identity_staff_read` restated to admit the approval's key; **(8)** `melarc.rider_phone_in_use(phone)`, a definer function that reads the riders and the ad-hoc senders as the owner and answers a boolean (search path fixed, revoked from `PUBLIC`, granted to the API's login, listed in `APPROVED_DEFINER_EXECUTE`); **(9)** the reason domain's `CHECK`, its seeds and the repeatable reasons migration, and the audit object type if it is absent; and **the registry rows and the posture and allow-list lines of each**. **The tests that pin today's denials are changed here**, and a database test written against the table tries every pair the machine refuses.
**Files.** One or two migrations and their snapshot if a schema changes, `apps/api/src/platform/database/schema/` (the rider's schema file), `contracts/data-scope-registry.md`, `apps/api/src/tools/seed/reasons.ts` and the tests that list the reasons, the definer functions and the grants, `rider-identities.db.test.ts`, a new `rider-write-path.db.test.ts`.
**Does not.** Edit `0040`; give the API an `UPDATE` of the PIN's columns it does not hold today; let any writer move a rider along a pair the table refuses; write the standing rows (S9.14).
**Stop if.** The partial index cannot be made without a change of the foreign keys that name the phone, or a fixture of the end-to-end harness depends on a column this task changes.

#### S9.6 — `createRiderIdentity`

| | |
|---|---|
| **Needs**| S9.4, S9.5; D-09-13 |
| **Run**| B, D |
| **Operations**| `createRiderIdentity` |
| **Criteria**| `AC-RIDER-01`, `-02`, `-03`, `-09`, `-11` |

**Builds on.** `StaffIdentityAdministrationService.create` (scope, validation, `OperationRunner.mutate`, idempotency, the insert, the audit), the E.164 normalisation, `@RequiresPermission('staff.identity.create', …)`, `IMPLEMENTED_OPERATIONS` and `@ContractOperation`, `route-inventory.test.ts`.
**Newly builds.** A controller, a service and a provider in `apps/api/src/staff/` (the domain that holds staff and rider identities): the hub scope (`HUB_SCOPE_VIOLATION`), the schema's refusal of any property the request must not carry, the refusal of the fixture range, **the phone judged in the creation's transaction under a lock of its hash** through `melarc.rider_phone_in_use`, so that two creations of one phone make one rider, `staff.rider.created` at ordinary level, the view, and the negative-access tests.
**Files.** `apps/api/src/staff/` (three files and the module), `implemented-scope.ts`, the route inventory and the tests that list the routes, the test support (`startRiderRoutes`), `rider-create-routes.db.test.ts`.
**Does not.** Accept a PIN, a device, a status or an approver; issue a grant or a message; touch the ad-hoc sender's creation (D-09-13).
**Stop if.** The phone cannot be judged in one transaction without a read the API may not make.

#### S9.7 — `approveRiderIdentity`

| | |
|---|---|
| **Needs**| S9.6 |
| **Run**| B, D |
| **Operations**| `approveRiderIdentity` |
| **Criteria**| `AC-RIDER-04`, `-05`, `-06`, `-07`, `-08`, `-10` |

**Builds on.** `StaffIdentityAdministrationService.decide` (the lock first, the `If-Match` recomputed after it, the state, the reason checked before the record is read, the maker-checker refusal last and not applied at tier P), the reason validator's identity domains.
**Newly builds.** The decision both ways under the rider's lock (`lockRider`): approval makes the rider `ACTIVE` and **issues nothing**; rejection takes a reason of the new domain; `staff.rider.approved` and `staff.rider.rejected` as enhanced events with both actors; **the three-person test** (an Ops Staff, a Senior Ops and a Platform Admin creator each meet the decision and the table's rule); and the proof that a pending or rejected rider is neither assignable (`RIDER_UNAVAILABLE`), bindable (`STATE_CONFLICT`) nor able to sign in.
**Files.** `apps/api/src/staff/` (the service, controller and schema), `reason-validator.ts` (the operation joins `IDENTITY_OPERATION_DOMAINS`), `rider-decide-routes.db.test.ts`, the test support.
**Does not.** Let an approver name a status or a field; send a message; issue a grant.
**Stop if.** The tier-P exception cannot be read from the acting grant's snapshot at the table.

#### S9.8 — The rider reads

| | |
|---|---|
| **Needs**| S9.4, S9.5 |
| **Run**| B, D |
| **Operations**| `listRiders`, `getRider` |
| **Criteria**| `AC-RIDER-12` |

**Newly builds.** The `status` filter of `listRiders` (a count and its list call one function for the filter, as the queues do), the record's `created_by` and `approved_by` with their names read through a narrow function (the payer corrections' pattern), the `ETag` that moves with the status, `RiderView` and its digest typed over every field, the Ops Portal's shape guard.
**Files.** `apps/api/src/dispatch/` and `apps/api/src/staff/` (the reads), `rider-etag.ts`, `rider-reads-routes.db.test.ts`, `apps/ops-web/src/platform/rider/`.
**Does not.** Add a read of a pending rider to a Vendor or a Rider; represent a PIN or a key.

#### S9.9 — The Ops screens of onboarding

| | |
|---|---|
| **Needs**| S9.3 (approved), S9.6, S9.7, S9.8 |
| **Run**| B, W |
| **Operations**| `createRiderIdentity`, `approveRiderIdentity` |
| **Criteria**| none of its own; the screens of `AC-RIDER-01`, `-06`, `-07`, `-12` |

**Newly builds.** The pages S9.3 drew: *New rider* (a task form), the roster's filter and badges, and the record's application and decision; `rider-commands.ts` (`createRider`, `decideRider`) and its hooks; the words of each refusal in `capability-words.ts`; `RIDER_STATUS_MAP`; the route registry and `SPEC_AREAS`; page tests on the API's captured answers; the browser spec extended.
**Files.** `apps/ops-web/src/app/pages/riders/`, `apps/ops-web/src/platform/rider/`, `route-registry.tsx`, `capability-words.ts`, `scripts/affected.ts` (`SPEC_AREAS`), `riders.spec.ts`.
**Does not.** Draw a PIN, a key, a challenge or a link; add a count to *My work*; hold a server value in a form.

#### S9.10 — The integrated journey of onboarding

| | |
|---|---|
| **Needs**| S9.9 |
| **Run**| E |
| **Operations**| the five of Milestone A and the existing device binding and run assignment |
| **Criteria**| the real-stack evidence of `AC-RIDER-01` to `-12` |

**Newly builds.** `e2e/harness/journeys/rider-onboarding-journey.ts`: the five people of §6.1, the creation, the refused self-approval, the decision, the binding and enrolment on the API-level handset, the assignment to a run and the sign-in, and the exception paths. **It self-skips on a Sunday as the pickup journeys do** (the hub works Monday to Saturday; a skip is a skip).
**Files.** `e2e/harness/journeys/`, `e2e/harness/` registration. **Does not.** Create the rider by the fixture.

#### S9.11 — Negative access and the races of Milestone A

| | |
|---|---|
| **Needs**| S9.7, S9.8 |
| **Run**| D |
| **Operations**| the five of Milestone A |
| **Criteria**| `AC-RIDER-13`, and the second-approver race of `-08` |

**Newly builds.** The five-surface tests (a Vendor and a Rider refused every operation; a Senior Ops of another hub `HUB_SCOPE_VIOLATION`; no event, row, log or export carries a PIN, a key or a phone it may not), the two-approver race (one winner, no deadlock), the additions to `negative-access-sweep.db.test.ts` (`kindOf`) and `refusal-order-sweep.db.test.ts`, and the registry grants test.
**Files.** `apps/api/test/database/`. **Does not.** Change a production file but to fix what the sweep finds.

**Gate A.** The owner walks [the slice §6.1](../slices/SLICE-009.md#61-milestone-a--rider-onboarding) from a clean environment, approves the words, and says whether to continue. Hosted evidence (Firefox, WebKit and the final head) is CI's.

### Milestone B — Rider standing

*Needs Milestone A, and the owner's answers to D-09-05, D-09-06 and D-09-07.*

| Where the rider's goods are when a status changes | What records them today | What D-09-06 decides |
|---|---|---|
| Collected on a run in progress | the stop, the collection, the run's custody | **whether the act is refused**: the plan says never; the existing handover moves custody when Ops opens it |
| Handed to the hub, not yet checked in | the intake | nothing: the hub records it whoever the rider is |
| Assigned to a run not yet started | the manifest | the run cannot start (`RIDER_UNAVAILABLE`), Ops reassigns it with the existing operation |

#### S9.12 — The rider's standing: the table, the contract and the page rows

| | |
|---|---|
| **Needs**| Gate A; **D-09-05**, **D-09-06**, **D-09-07**, D-09-03, D-09-04; **D-09-15**, **D-09-16** (B) |
| **Run**| B |
| **Operations**| `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider` (new) |
| **Criteria**| none |

**Newly builds.** **The standing rows of §27** (availability among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE`; suspension with the four grounds and a reason; reactivation; offboarding, with the effects on sessions, the device and the pending enrolment grants, and the row that refuses every other pair); the four operations, each on `If-Match`, with `HUB_SCOPE_VIOLATION`, `PERMISSION_DENIED`, `REASON_REQUIRED`, `VALIDATION_FAILED`, `STATE_CONFLICT`; the response and the record **say that the rider holds a run in progress** (a derived fact, never an act); the two new keys and the vocabularies of D-09-03 and D-09-04; the audit codes of the standing acts; the termination reason of an inactive rider; the page rows (the record's *Standing* panel: availability, suspend, reactivate, offboard, each for the holder of its key, the words that say what a suspension does not change, and the run-in-progress notice with the way to the existing custody handover).
**Files.** `contracts/state-machines.md`, `openapi.yaml` and the client, `permissions.md`, `errors-and-enums.md`, `audit.md`, `data-scope-registry.md`, `OBSERVABILITY_AND_RECOVERY.md`, `surfaces/ops-portal.md`, the rider feature (§3, §5, §8 to §12), the slice, this plan.
**Does not.** Add an error code; invent who opens a handover.
**Stop if.** The owner answers D-09-06 with an act that refuses a status change for goods in hand: the task is then redone around that rule.

#### S9.13 — The grants of the rider's keys

| | |
|---|---|
| **Needs**| S9.12 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none |

**Builds on.** `bundles.ts` and migrations `0136` and `0151` (an addition through `change_role_bundle`, ending no session).
**Newly builds.** The keys no bundle holds (`staff.suspension.create`: Senior Ops at their hub, Platform Admin at every hub; `staff.identity.offboard`: the same) and the two new keys (the lift: Senior Ops at their hub, Platform Admin at every hub; availability: Ops Staff and Senior Ops at their hub, Platform Admin at every hub), as seed rows, **catalogue rows where a key is new**, and one forward migration for a database seeded before them, **adding only what is missing** (so that Milestone C finds the shared keys already granted); the posture and allow-list tests changed in the same task. **The tests that pin the staff denials are changed in S9.21, not here.**
**Files.** `apps/api/src/tools/seed/bundles.ts`, `permission-keys.ts`, one migration, `seed-data.test.ts`, `slice-001-grants.db.test.ts`, `platform-admin-widening-record.db.test.ts`.
**Does not.** Grant a key another task owns; give a Platform Admin a scope its grant lacks; end a session.
**Stop if.** The holders of a key differ between the catalogue and a feature.

#### S9.14 — The rider's standing: the write path and the session arms

| | |
|---|---|
| **Needs**| S9.12, S9.13 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| `AC-RIDER-23` (the table), and the first proof of `-14` |

**Builds on.** S9.5, `revokeRiderDevice` (`sessions.terminate` inside the act's handle), the session policies of `0030` and `0040`, the vendor's suspension arms (`0149`, `0156`).
**Newly builds.** The machine's standing rows in `rider_identity_guard` for every writer; the UPDATE of `status` admitted under each key of S9.13 with the hub in scope and the API login's clause extended to name them; the session arms for the rider's sessions under each key (bound to `melarc.locked_rider`, naming no other table); the end of the rider's `ACTIVE` device and of a pending enrolment grant under the offboarding key; `rider_locked_facts` and `rider_identity_staff_read` restated again; the grounds as a column or a check (D-09-04), and the **database test of every pair the machine refuses, for any writer**.
**Files.** One migration, the rider's schema file, the registry, the posture tests, `rider-write-path.db.test.ts`.
**Does not.** Delete a row, clear the PIN or a device's key; let the API write a rider's name, phone or hub.
**Stop if.** A session arm would need to name `rider_identity` in a policy of `session`.

#### S9.15 — `setRiderAvailability`

| | |
|---|---|
| **Needs**| S9.14 |
| **Run**| B, D |
| **Operations**| `setRiderAvailability` |
| **Criteria**| `AC-RIDER-14` (for the two unavailable statuses), `-15`, `-16`, `-17` |

**Newly builds.** The act under the rider's lock, on the version: the three statuses, the end of the live session in the same transaction on a move out of `ACTIVE` (D-09-05), none on a move back, `staff.rider.availability_set`; the refusals of S9.12; the proof that an unavailable rider cannot be assigned, dispatched or signed in.
**Files.** `apps/api/src/staff/`, `implemented-scope.ts`, the route inventory, `rider-availability-routes.db.test.ts`. **Does not.** Read a run; touch a PIN or a device.

#### S9.16 — `suspendRider` and `reactivateRider`

| | |
|---|---|
| **Needs**| S9.14 |
| **Run**| B, D |
| **Operations**| `suspendRider`, `reactivateRider` |
| **Criteria**| `AC-RIDER-14` (suspension), `-18`, `-19`, `-20` |

**Newly builds.** Under the rider's lock: one of the four grounds and a reason (`VALIDATION_FAILED`, `REASON_REQUIRED`, **before the record is read**), the status `SUSPENDED`, **the session ended with `SUSPENDED`**, the device binding kept, the enhanced event; the lift (the authority D-09-07 settles, a reason, **no session restored**); **a suspended rider with a started run is suspended and the run's handover still lands** (a test on a real pickup run) and **a tripwire** (`rider-standing-adds-no-refusal.test.ts`) fails if a file of the pickup, fleet or hub domains but the two that start work reads a rider's standing to refuse a record of goods Melarc holds.
**Files.** `apps/api/src/staff/`, `implemented-scope.ts`, the route inventory, `rider-suspension-routes.db.test.ts`, the tripwire. **Does not.** Move a run's custody; notify; restore a session.
**Stop if.** An act would leave a rider holding goods it cannot record or hand over.

#### S9.17 — `offboardRider`

| | |
|---|---|
| **Needs**| S9.14 |
| **Run**| B, D |
| **Operations**| `offboardRider` |
| **Criteria**| `AC-RIDER-21`, `-22` |

**Newly builds.** Under the rider's lock: a reason, `OFFBOARDED` at once and for good, not maker-checker; **in the same transaction** the sessions end with `OFFBOARDED`, the `ACTIVE` device ends `REVOKED`, a pending enrolment grant ends `SUPERSEDED`; the enhanced event; nothing deleted; a later `registerRiderDevice` or `reregisterRiderDevice` refused `STATE_CONFLICT`.
**Files.** `apps/api/src/staff/`, `rider-offboarding-routes.db.test.ts`. **Does not.** Delete a record or a device; transfer a motorcycle (`SLICE-011`).

#### S9.18 — The Ops screens of rider standing

| | |
|---|---|
| **Needs**| S9.12 (approved), S9.15, S9.16, S9.17 |
| **Run**| B, W |
| **Operations**| the four of Milestone B |
| **Criteria**| the screens of `AC-RIDER-15`, `-18`, `-20`, `-21` |

**Newly builds.** The *Standing* panel on the rider's record and its dialogs, the run-in-progress notice, the words, `rider-commands.ts`, the capability words, page tests and the browser spec. **Does not.** Say a status to the rider; draw a PIN or a key.

#### S9.19 — The integrated journey and the races of rider standing

| | |
|---|---|
| **Needs**| S9.18 |
| **Run**| D (alone), E |
| **Operations**| the four of Milestone B |
| **Criteria**| `AC-RIDER-24`, `-25`, `-26`, `-27`, and the real-stack evidence of `-14` to `-23` |

**Newly builds.** The journey of §6.2 on a real pickup run; **two real connections** in which a sign-in races each act, in both orders, and two officers act on one version (`alone/rider-standing-concurrency.db.test.ts`); the five-surface tests with a planted PIN, key and phone; the sweeps' additions.
**Files.** `e2e/harness/journeys/`, `apps/api/test/database/`. **Does not.** Change a production file but to fix what the races find.

**Gate B.** The owner walks [the slice §6.2](../slices/SLICE-009.md#62-milestone-b--rider-standing).

### Milestone C — Staff standing

*Needs the answers to D-09-03, D-09-04, D-09-07 and D-09-08. It does not need Milestone A or B.*

#### S9.20 — The staff machine's additions, the contract and the page rows

| | |
|---|---|
| **Needs**| D-09-03, D-09-04, D-09-07, D-09-08, D-09-14; **D-09-15**, **D-09-16** (C) |
| **Run**| B |
| **Operations**| `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity` (new) |
| **Criteria**| none |

**Newly builds.** The additions to [state-machines.md](../../contracts/state-machines.md) §13.3 that the table lacks: the lift's key and authority (D-09-07), the refusal of an act on oneself and of the last Platform Admin (D-09-08), **the effects of an offboarding written as the transaction it is** (sessions, trusted browsers, outstanding requests and grants, delivery jobs; the credential made unusable by the status and not erased, **a reading for the owner**), the succession check and its refusal (`STATE_CONFLICT`, a rule that names the unmet condition), the two causes of a trusted browser ended by a status (D-09-04, state-machines §23 and the closed list of errors-and-enums); the three operations on `If-Match`, `staff.read`'s record being the version's source; the audit codes (`staff.identity.reactivated`); the performance rows; the page rows (the staff record's *Standing* panel for the holders of the keys, the succession's refusal in plain words).
**Files.** `contracts/state-machines.md`, `openapi.yaml` and the client, `permissions.md`, `errors-and-enums.md`, `audit.md`, `OBSERVABILITY_AND_RECOVERY.md`, `surfaces/ops-portal.md`, the staff feature, the slice, this plan.
**Does not.** Change the signed transitions of §13.3; add an error code.
**Stop if.** The owner decides that a bootstrap administrator is offboarded by another rule than §3.4's.

#### S9.21 — The staff standing write path

| | |
|---|---|
| **Needs**| S9.20 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| `AC-STAFFADM-06` (the table), and the first proof of `-03` |

**Builds on.** Migration `0029` (the guard and the API login's clause, **to be restated**), `0030` and `0038` (the keyed arms of the session, the grant and the job), `0033` and `0039` (the trusted browser), `0142` and `0153` (the vendor's cleanup function), the grants of `0136` and `0151`.
**Newly builds.** The grants of `staff.suspension.create`, `staff.identity.offboard` and the lift where S9.13 did not add them; **the clause of the guard** for the API login under each key (status `ACTIVE → SUSPENDED`, `SUSPENDED → ACTIVE`, `ACTIVE`/`SUSPENDED → OFFBOARDED`, the tier from the target's bundle); the policy arms of `session`, `setup_grant`, `recovery_request`, `credential_delivery_job` and `trusted_browser` under each key, **bound to `melarc.locked_identity`** and naming no other table; **`melarc.end_staff_outstanding_credentials`** (the cleanup, as the vendor's is: it supersedes the identity's pending requests and grants and cancels their jobs); the trusted browser's two causes; `staff_locked_facts` and `issuing-authority.ts` restated; **the succession check as a function** (the five conditions, each answered apart); the registry rows and every list. **The tests that pin the staff denials are changed here.**
**Files.** Migrations, schema files, `issuing-authority.ts`, the registry, `staff-maker-checker.db.test.ts`, `staff-standing-write-path.db.test.ts`, the posture tests.
**Does not.** Edit an applied migration; give a staff context the credential's columns; delete a row.
**Stop if.** A policy would have to name a table another login cannot read.

#### S9.22 — `suspendStaffIdentity` and `reactivateStaffIdentity`

| | |
|---|---|
| **Needs**| S9.21 |
| **Run**| B, D |
| **Operations**| `suspendStaffIdentity`, `reactivateStaffIdentity` |
| **Criteria**| `AC-STAFFADM-01` to `-05` |

**Newly builds.** Under the identity lock, the tier from the target's bundle, one of the four grounds and a reason before the record is read: `SUSPENDED`, **every session ended with `SUSPENDED` and every trusted browser ended** in the same transaction, a later sign-in refused as a wrong password is; the lift with a reason, **no session and no trusted browser restored**; the refusals of S9.20.
**Files.** `apps/api/src/staff/`, `implemented-scope.ts`, the route inventory, `staff-suspension-routes.db.test.ts`. **Does not.** Touch a credential or a factor.

#### S9.23 — `offboardStaffIdentity`

| | |
|---|---|
| **Needs**| S9.21 |
| **Run**| B, D |
| **Operations**| `offboardStaffIdentity` |
| **Criteria**| `AC-STAFFADM-07` to `-13` |

**Newly builds.** Under the identity lock, a reason, **not maker-checker**: `OFFBOARDED`; **in the same transaction** the sessions and the trusted browsers end, every outstanding request and grant is `SUPERSEDED` and its job cancelled with its payload erased; **the succession** for a bootstrap administrator (the refusal names the unmet condition, `auth.bootstrap.succeeded` is written once, nothing is deleted, the resume refuses); the recovery eligibility already refuses an `OFFBOARDED` identity, and a test proves it with the real act; **both orders of the race** with `completeCredentialRecovery` and `requestCredentialRecovery` (`GBT-B15`).
**Files.** `apps/api/src/staff/`, `staff-offboarding-routes.db.test.ts`, `alone/staff-offboarding-race.db.test.ts`, the succession test (a table of cases). **Does not.** Delete an identity; offboard a bootstrap administrator against fewer than two proven successors.
**Stop if.** A completion racing the offboarding can leave a usable link in either order.

#### S9.24 — The Ops screens of staff standing

| | |
|---|---|
| **Needs**| S9.20 (approved), S9.22, S9.23 |
| **Run**| B, W |
| **Operations**| the three of Milestone C |
| **Criteria**| the screens of `AC-STAFFADM-01`, `-05`, `-07`, `-11` |

**Newly builds.** The *Standing* panel on the staff record (`StaffDetailPage` already has a secondary acts list and dialogs), `staff-commands.ts`, the words, the capability words, page tests and the browser spec. **Does not.** Offer an act the key does not allow; say why a person was refused at sign-in.

#### S9.25 — The integrated journey and the races of staff standing

| | |
|---|---|
| **Needs**| S9.24 |
| **Run**| D (alone), E |
| **Operations**| the three of Milestone C |
| **Criteria**| `AC-STAFFADM-14`, `-15`, and the real-stack evidence of `-01` to `-13` |

**Newly builds.** The journey of §6.3 (with the two proven successors made by the real flows), the races, and the five-surface tests. **Does not.** Change a production file but to fix what the races find.

**Gate C.** The owner walks [the slice §6.3](../slices/SLICE-009.md#63-milestone-c--staff-standing).

### Milestone D — Staff bundle change

*Needs the answers to D-09-09 and the reason codes of D-09-04. It does not need A, B or C.*

#### S9.26 — The bundle change: the table, the contract and the page rows

| | |
|---|---|
| **Needs**| **D-09-09**, D-09-04; **D-09-15**, **D-09-16** (D) |
| **Run**| B |
| **Operations**| `proposeBundleChange`, `approveBundleChange` (changed), the read of a person's bundle changes (new) |
| **Criteria**| none |

**Newly builds.** The **`BundleChange` table** of states (`PROPOSED` · `APPROVED` · `REJECTED`; transitions, actors, guards, effects, failure codes), written as a new section of [state-machines.md](../../contracts/state-machines.md), the entity in `domain-model.md`; the contract's corrections the review found: **`HUB_SCOPE_VIOLATION` declared on both operations** (both keys are hub-scoped), a body and a `400` for `approveBundleChange`, a reason domain for `reason_code`, how an approver finds the proposal (the one open proposal of a person, read through the history), and the reader gap as D-09-09 settles it (the proposing key held by Senior Ops and Platform Admin only, so that every holder reads the version); the read of a person's bundle changes under `staff.read` (§30.3's permission-review history); the audit code of a refused proposal; the performance rows; the page rows (the staff record's *Authority* panel and the history).
**Files.** `contracts/state-machines.md`, `domain-model.md`, `openapi.yaml` and the client, `permissions.md`, `errors-and-enums.md`, `audit.md`, `data-scope-registry.md`, `OBSERVABILITY_AND_RECOVERY.md`, `surfaces/ops-portal.md`, the staff feature, the slice, this plan.
**Does not.** Edit a bundle's contents (D-09-10); add an error code beyond what D-09-09 settles.

#### S9.27 — The bundle change's table and write path

| | |
|---|---|
| **Needs**| S9.26 |
| **Run**| B, D |
| **Operations**| none |
| **Criteria**| none (the tables) |

**Newly builds.** The table `bundle_change` (forced row-level security, the registry row, the audit object type `BundleChange`); the INSERT of a proposal under `permission.bundle.assign` and the decision under `permission.bundle.approve` with the maker's exclusion and the tier-P exception as a trigger, **at most one `PROPOSED` for a person**, the privileged rule read from the bundles' flags; the UPDATE of `staff_identity.role_bundle_id` admitted **only by the approval of a change** (the guard refuses it to every other writer), the session arm that ends the person's sessions with `AUTHORITY_CHANGED` bound to `melarc.locked_identity`, the grants of the two keys (Senior Ops at their hub, Platform Admin at every hub), the reason domain's `CHECK` and seeds; the posture and allow-list lines.
**Files.** Migrations, the schema files, the registry, `seed-data.test.ts`, the posture tests, `bundle-change-write-path.db.test.ts`.
**Does not.** Call `melarc.change_role_bundle`, grant the API `EXECUTE` on it, or let any writer set `role_bundle_id` outside an approved change.
**Stop if.** The change of `role_bundle_id` cannot be made without a read of a table another login cannot read.

#### S9.28 — `proposeBundleChange`, `approveBundleChange` and the read

| | |
|---|---|
| **Needs**| S9.27 |
| **Run**| B, D |
| **Operations**| `proposeBundleChange`, `approveBundleChange`, the read |
| **Criteria**| `AC-STAFFADM-16` to `-24` |

**Newly builds.** The three operations under the identity lock, on the version `getStaffIdentity` gives, with the proposal's refusals (a stale version, an open proposal, a person who is not `ACTIVE`, a bundle not assignable or in force), the approval's (the proposer, the privileged rule on either side), **the end of the person's sessions with `AUTHORITY_CHANGED` in the approval's transaction**, `permission.bundle.assign_requested` and `permission.bundle.assigned` (enhanced, both bundles by name), and the review history.
**Files.** `apps/api/src/staff/` and `apps/api/src/permission/`, `implemented-scope.ts`, the route inventory, `bundle-change-routes.db.test.ts`. **Does not.** Accept a bundle on the approval.

#### S9.29 — The Ops screens of the bundle change

| | |
|---|---|
| **Needs**| S9.26 (approved), S9.28 |
| **Run**| B, W |
| **Operations**| the three of Milestone D |
| **Criteria**| the screens of `AC-STAFFADM-16`, `-19`, `-23` |

**Newly builds.** The *Authority* panel and the history on the staff record, the proposal's form (the assignable bundles by the existing read), the decision, the words, page tests and the browser spec. **Does not.** List a bundle's permissions or its holders.

#### S9.30 — The integrated journey and the races of the bundle change

| | |
|---|---|
| **Needs**| S9.29 |
| **Run**| D (alone), E |
| **Operations**| the three of Milestone D |
| **Criteria**| the real-stack evidence of `AC-STAFFADM-16` to `-24`, and the race of `-15` with an approval |

**Gate D.** The owner walks [the slice §6.4](../slices/SLICE-009.md#64-milestone-d--staff-bundle-change).

### Milestone E — Close

| Task | Does | Evidence |
|---|---|---|
| **S9.31** | **The citation inventory** for the 52 criteria, reusing `scripts/slice-008-citations.ts` generalised, with `AC-STAFFADM-25` owed | A root test: every criterion cited by a test that runs or named as owed |
| **S9.32** | **Negative access at the five surfaces** across the slice and **concurrency**: each pair of acts on one person (suspend and offboard, availability and suspension, an approval and a suspension, two approvals), one winner and no deadlock | Database tests, the alone project, and the rows of the security test matrix |
| **S9.33** | **Metrics and alerts** for the failure modes (a decision refused as stale, an offboarding refused for want of successors, a status change that ended no session it should have, a sign-in refused for a standing) with runbook sections | The metric catalogue test and a rehearsal |
| **S9.34** | **Documentation sweep and the acceptance record**, generated from the repository as `SLICE-008-ACCEPTANCE.md` is | A record the **owner walks and signs**; the signature is theirs |

**Gate E.** The record is complete; every open obligation is named, among them the real delivery provider (G3), `AC-STAFFADM-25`, the held parts of §30 (D-09-10 to D-09-12), the Rider app (`SLICE-016`) and the motorcycle transfer (`SLICE-011`).

## 6. Traceability

| Criteria | Task |
|---|---|
| `AC-RIDER-01`, `-02`, `-03`, `-09`, `-11` | S9.6 |
| `AC-RIDER-04` to `-08`, `-10` | S9.7 |
| `AC-RIDER-12` | S9.8 |
| `AC-RIDER-13` | S9.11 |
| `AC-RIDER-14` | S9.14 (the table), S9.15, S9.16 |
| `AC-RIDER-15` to `-17` | S9.15 |
| `AC-RIDER-18` to `-20` | S9.16 |
| `AC-RIDER-21`, `-22` | S9.17 |
| `AC-RIDER-23` | S9.14 |
| `AC-RIDER-24` to `-27` | S9.19 |
| `AC-STAFFADM-01` to `-05` | S9.22 |
| `AC-STAFFADM-06` | S9.21 |
| `AC-STAFFADM-07` to `-13` | S9.23 |
| `AC-STAFFADM-14`, `-15` | S9.25 |
| `AC-STAFFADM-16` to `-24` | S9.28 |
| `AC-STAFFADM-25` | **owed** (D-09-10) |

## 7. Findings of the reading

The first twelve findings are in [§0.1 and §0.3](#01-what-the-reading-found-and-where-it-is-decided). What else the tasks carry:

1. **Four statements are stale or in conflict between retained sources**, and the plan does not choose silently (D-09-14): the authority to offboard (*open* in master §30.3, §30.9, §30.10 and `audit.md`; decided in state-machines §13.3 and permissions §7); `MSC-DEC-248` (`PROPOSED` in state-machines §13.3 and `audit.md`, `CONFIRMED` in `openapi.yaml` and permissions); the termination of a trusted browser by a status (staff-authentication §5.8 says a task must end them with a cause, state-machines §23 says a non-`ACTIVE` identity ends trust *without a transition*); and the master specification's *one primary hub for every rider and staff member* against `StaffIdentity.primary_hub_id` being nullable.
2. **The four suspension grounds are enumerated nowhere** (only the vendor's four are, in the errors index), and **no reason domain exists** for suspension, reactivation, offboarding, a bundle change or a rider's status (D-09-04).
3. **`BundleChange` is incomplete as a contract**: no `HUB_SCOPE_VIOLATION` on either operation although both keys are hub-scoped; a body and no `400` on `approveBundleChange`; the path names the identity and not the proposal; no read for the approver; `reason_code` has no domain; the privileged rule is silent when the *current* bundle is privileged (S9.26).
4. **Nothing says whether a person may suspend or offboard themselves, or whether the last Platform Admin may be offboarded**; only the two bootstrap identities are protected (D-09-08).
5. **The temporary-assignment keys are `S` only and the registry names the receiving hub as the hub source** though the request is made at the primary hub; the Platform Admin holds neither (held, D-09-11).
6. **Two documents carry references that exist nowhere else**: the runbook's *`SECURITY_INVESTIGATION`* reason for setting a status to `SUSPENDED` and its `session.revoke_all` key, and `settings.md` giving *fuel-record thresholds* (`OQ-051`) to this slice while `OQ-051` is the intake-lock TTL elsewhere and fuel is `SLICE-011`'s. **Recorded, not edited.**
7. **An offboarded rider's phone stays reserved** and nothing says how a returning person is taken on again; **nothing is built for it** (§0.3).
8. **The rider phone rule is stated in both directions and built in neither**; this slice builds the rider's side (D-09-13).
9. **The notice to a rider's hub Senior Ops when another hub's officer replaces a device** (the Product Owner's later task of 6 November 2026) is not built and not part of this slice.
10. **The suspension of a staff member makes their in-progress queue items *unavailable to them* (§30.9)**: no per-person queue exists, so nothing is built.

## 8. Stop conditions and the task handoff

The stop conditions and the handoff format of [the runbook](BOOTSTRAP_B0_RUNBOOK.md#7-stop-conditions) and of [the SLICE-001 plan §9](SLICE-001-IMPLEMENTATION-PLAN.md#9-stop-conditions-and-the-task-handoff) apply, with the runbook's [format](BOOTSTRAP_B0_RUNBOOK.md#8-task-handoff-format): *Task, Files changed, Commands run, Result, Tests, Problem*, adding the findings the Product Owner must decide and **which checks ran locally and that hosted CI is the verdict** (the owner's decision of 4 December 2026). Add: a task that would let one act imply another; **a status change that leaves a live session, a trusted browser, a usable link or a pending job**; a read that discloses a status to someone who may not know it; **an act that would refuse the recording of what Melarc physically holds**; a build against a table whose write path is unwritten; a table of a machine written after its code (the tables come first, and the code follows the table); and **a screen, a read or a message that would say more than the platform does**.

## 9. Owner decisions

*Each is the Product Owner's to answer or to confirm. The identifiers are new; the status of each is **open** unless it says otherwise. A decision recommended below is **not** taken until the owner says so.*

| ID | Decision | Status | The plan's recommendation | Needed before |
|---|---|---|---|---|
| **D-09-01** | **Scope and order of the slice** | **Decided 4 December 2026** | A rider onboarding, B rider standing, C staff standing, D staff bundle change; **held**: temporary hub assignment, the editing of a bundle's contents, the rider's HR fields | — |
| **D-09-02** | **How a rider's approval is represented.** The status has five values and none is pending (`OQ-089`) | **The owner's judgement** | **(a)** Add `PENDING_APPROVAL` and `REJECTED` to the one status (seven values), as a staff profile has; a rejection releases the phone (the unique index becomes partial). **(b)** A separate application record, with the rider made at approval: nothing added to the status, a table and a read that merges the two. **(c)** Two orthogonal fields, lifecycle and availability: the cleanest, and a refactor of the status the whole code reads | S9.2, S9.5 |
| **D-09-03** | **Which keys serve riders, and the two new keys** | **Approval** | Reuse `staff.identity.create` and `.approve` for riders (§30.8 names the staff and the rider profile in one sentence, with the same actors; **Milestone A then needs no grant**), and `staff.suspension.create` and `staff.identity.offboard`, whose rows already say *Ops Staff member or Rider*; **add** `staff.suspension.lift` (the reactivation of both) and `staff.rider.availability.set` (Ops Staff, Senior Ops at their hub, Platform Admin at every hub); grant the four that no bundle holds. *Alternative:* separate rider keys, which say more exactly which act was authorised and cost two more keys and a bundle revision each | S9.4, S9.12, S9.20 |
| **D-09-04** | **The vocabularies** | **Approval** | **Reason domain** `RIDER_PROFILE_REJECTION` with `RIDER_DETAILS_INCORRECT` and `RIDER_CREATION_NOT_AUTHORISED`; **suspension grounds** `SAFETY_VIOLATION`, `POLICY_OR_CONDUCT_VIOLATION`, `REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE`, `SECURITY_BREACH` (one enum, staff and riders; §30.9 *four starting categories, same structure as the vendor's*); **session termination reason** of a rider made `INACTIVE` or `TEMPORARILY_UNAVAILABLE`: the existing `ADMIN_REVOKED` (no new value); **trusted-browser causes** `SUSPENDED` and `OFFBOARDED`; **bundle-change reason domain** `BUNDLE_CHANGE` with `ROLE_CHANGE`, `ASSIGNMENT_CORRECTION`, `ACCESS_REDUCTION`; **audit codes** `staff.rider.created`, `.approved`, `.rejected`, `.availability_set`, `.suspended`, `.reactivated`, `.offboarded`, `staff.identity.reactivated`, `permission.bundle.change_refused`. **No error code is added** | S9.4 (A's), S9.12, S9.20, S9.26 |
| **D-09-05** | **What ends a rider's live session.** The sign-in refuses `INACTIVE`, `TEMPORARILY_UNAVAILABLE` and `SUSPENDED`; the sources name `INACTIVE` and `SUSPENDED` for the session | **The owner's judgement** | **Every move out of `ACTIVE`** ends the session in the same transaction (`SUSPENDED`, `OFFBOARDED` or `ADMIN_REVOKED`), so that no session outlives a status the sign-in refuses. *Alternative:* `TEMPORARILY_UNAVAILABLE` leaves it: a rider on a break keeps working, but cannot sign in again | S9.12 |
| **D-09-06** | **Goods in a rider's hands when a status changes** | **The owner's judgement** | **(1)** No act is refused for a run in progress. **(2)** The record and the response say the rider holds one. **(3)** Custody moves only by the existing handover, opened by Ops. *Alternatives:* refuse a suspension while a run is `IN_PROGRESS` (strands goods, against §30.9), or open the handover automatically (a rule nobody stated) | S9.12 |
| **D-09-07** | **Who may lift a suspension** | **The owner's judgement** | **The state machine's rule**: the authority of the suspension (hub Senior Ops at the hub, a Platform Admin, a Platform Admin where the target is privileged). *Alternative:* **symmetric or higher**, as a vendor's lift is (a Platform Admin's suspension lifted only by a Platform Admin), which needs a record of who suspended and at which tier | S9.12, S9.20 |
| **D-09-08** | **An act on oneself, and the last Platform Admin** | **The owner's judgement** | Refuse an officer's suspension or offboarding of **themselves** and of **the last active Platform Admin** with `STATE_CONFLICT` and a rule that names it (no new code). *Alternative:* allow both: a lockout the platform cannot recover from | S9.20 |
| **D-09-09** | **The bundle change** | **The owner's judgement** | **(a)** The identity's re-assignment alone. **(b)** Every approved change ends the person's sessions with `AUTHORITY_CHANGED` (no comparison of two bundles is specified, and ending is the safe side). **(c)** A Platform Admin approves where **either** bundle is privileged. **(d)** `permission.bundle.assign` held by **Senior Ops and Platform Admin only**, who both hold `staff.read` (the catalogue's `A S P` becomes `S P`); *alternative:* give Ops Staff a narrow read of the version. **(e)** One open proposal per person, read through the history | S9.26 |
| **D-09-10** | **The door to editing a bundle's contents** (`AC-STAFFADM-25`) | **Held** | **Not planned.** The function that does it is executable by the migration login alone, and SECURITY_DESIGN §13.10a leaves the door to this slice *and* the Product Owner. When it is wanted: one new definer function granted to the API's login, admitted only for a change record approved by a Platform Admin, after a security review; or keep it a release step | — |
| **D-09-11** | **Temporary hub assignment** (§30.5) | **Held** | Not planned: its rules are open (`OQ-044`), and it needs the primary hub carried on the session (`OB-S1-37`). The keys `staff.assignment.request` and `.approve` stay unused | — |
| **D-09-12** | **The rider's HR fields, the correction of a profile, a staff member's leave and archival** | **Held** | Not planned: no entity or rule exists (§30.4, §30.3). A wrongly entered pending rider is rejected and made again | — |
| **D-09-13** | **The ad-hoc sender's side of the phone rule** | **The owner's judgement** | The rider's creation refuses a phone held by an ad-hoc sender (the documented rule); **a sender created with a rider's phone is recorded as a finding** and left to `SLICE-001`'s code. *Alternative:* refuse it in the booking too (a change to the pickup code) | S9.6 |
| **D-09-14** | **Which text governs** where the master specification and `audit.md` say the authority to offboard is open, and the state machine and the catalogue decided it; and the status of `MSC-DEC-248` | **Confirmation** | The **decided** reading (state-machines §13.3, permissions §7, the contract): later and specific, and signed | S9.1 |
| **D-09-15** | **Approve the Ops page rows and the contract additions** | **Approval, by milestone** | A: S9.3, S9.4; B: S9.12; C: S9.20; D: S9.26. The words they quote are drafts | each |
| **D-09-16** | **Review the transition tables** and approve the records of who decided | **Review, by milestone.** **Not a gate**: §1.1 of the state machines makes a written table the current specification, and a correction you ask for is made | The rider table (S9.2, then S9.12); the staff machine's additions (S9.20); the `BundleChange` table (S9.26) | S9.2, S9.12, S9.20, S9.26 |
| **D-09-17** | **The words** of every screen and refusal | **Approval** | One table of them, by milestone | each gate |
| **D-09-18** | **Should riders awaiting approval appear on *My work*?** | **The owner's judgement; blocks nothing** | **Yes, in a later task**: it changes `getQueueSummary` and needs its definition in the reporting data dictionary first | — |
| **D-09-19** | **What the fixture riders become** once real creation exists | **Note** | They stay test fixtures, refused in production; the demonstration uses real creation ([MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §4a's *SLICE-009 replaces the fixture with the real operation* is read so) | S9.34 |
| **D-09-20** | **When it starts** | **The owner's** | **Milestone A starts on this branch** (cut from the head of PR #73) and merges only after #73; the owner's walk, the release approval and the permission to push stay the owner's | S9.5 (the first code) |

## 10. Current position

*Written 4 December 2026. Read this first when resuming: it says what is built, what is provisional and which decisions are open.*

**Nothing is built.** The slice, its two features (52 criteria) and this plan are drafts for the Product Owner's review, on `feat/slice-009-rider-staff-administration`, cut at `42fc82d` from the branch of PR #73. The scope and the order of the milestones were confirmed by the Product Owner on 4 December 2026 (D-09-01).

| Milestone | Tasks | State |
|---|---|---|
| **A**, rider onboarding | S9.1 to S9.11 | Not started. Waits for D-09-02 and the owner's approvals of §0.5 |
| **B**, rider standing | S9.12 to S9.19 | Not started. Waits for A and D-09-05, D-09-06, D-09-07 |
| **C**, staff standing | S9.20 to S9.25 | Not started. Waits for D-09-07 and D-09-08 |
| **D**, staff bundle change | S9.26 to S9.30 | Not started. Waits for D-09-09 |
| **E**, close | S9.31 to S9.34 | Not started |

**Open decisions of the owner:** D-09-02 first (it blocks A), then D-09-03 to D-09-09, D-09-13, D-09-14 and the approvals of D-09-15 to D-09-17. **Held:** D-09-10 to D-09-12. **Noted, blocking nothing:** D-09-18 and D-09-19. **When it starts:** D-09-20.

**Owed evidence, not claimed.** Every criterion: nothing has run. The owner's walk of Gates A to E and the signature of the record. A real delivery provider (release gate G3) is not needed by any act here. Hosted evidence: HTTPS, Firefox, WebKit and the run of the final head are CI's.

**What awaits the owner:** the approval of these drafts, the answer to D-09-02 and the approvals of Milestone A's table, rows and contract additions, and the date it starts.
