# `SLICE-009` — Rider and staff administration

> **Status:** DRAFT SPECIFICATION — written 4 December 2026 for the Product Owner's review; **nothing is built** ([the plan's current position](../planning/SLICE-009-IMPLEMENTATION-PLAN.md#10-current-position)). The scope and the order of its milestones were confirmed by the Product Owner on 4 December 2026.
> **Version:** 0.1
> **Date:** 4 December 2026
> **Owns:** the scope, readiness verdict and demonstration scripts of rider and staff administration
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §30, §11.6, §37.2 to §37.4, §38.5, §44, §45

## 1. Scope

How a rider comes into existence, keeps its standing and leaves it, and how a staff member's standing and authority change once the profile exists: **riders created by Ops and approved by someone other than the creator (a Platform Admin may decide what they made); a rider's availability, suspension, reactivation and offboarding; the same three standing acts for staff; and a staff member's role bundle changed by proposal and approval.** `SLICE-000` built the staff profile's creation and approval, the credential setup and recovery, the sessions and the rider's device binding and sign-in; `SLICE-001` runs on **seeded** riders. This slice is how a hub gets a real rider and how a person leaves or changes without a database edit (the Product Owner's decision of 5 November 2026, [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §3: *rider creation is brought forward so that a hub can be set up without database access*; and the five obligations that [§4c](../IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433) records against this slice).

**It is built in four milestones, each demonstrable on its own** ([the plan §4](../planning/SLICE-009-IMPLEMENTATION-PLAN.md#4-milestones-gates-and-the-order-of-work)), in the order the Product Owner confirmed on 4 December 2026. **Milestone A is the decision of 5 November 2026 and nothing more: Ops creates a rider, another officer approves, and the existing device binding and run assignment then work for that rider.** Rider standing (B), staff standing (C) and the staff bundle change (D) follow; none holds up A.

| Milestone | Feature | Criteria |
|---|---|---|
| **A** — rider onboarding | [rider-administration](../../features/identity/rider-administration.md) | `AC-RIDER-01` to `-13` (13) |
| **B** — rider standing | [rider-administration](../../features/identity/rider-administration.md) | `AC-RIDER-14` to `-27` (14) |
| **C** — staff standing | [staff-administration](../../features/identity/staff-administration.md) | `AC-STAFFADM-01` to `-15` (15) |
| **D** — staff bundle change | [staff-administration](../../features/identity/staff-administration.md) | `AC-STAFFADM-16` to `-25` (10, of which `-25` is held and owed) |
| **Total** | two features, **written with this slice** | **52** |

**Operations.** In the contract already, **unbuilt**: `proposeBundleChange` and `approveBundleChange` ([openapi.yaml](../../contracts/openapi.yaml)). **Not in the contract, and each a deliberate change the owner approves first** (the plan's S9.4, S9.12, S9.20 and S9.26): `createRiderIdentity`, `approveRiderIdentity`, `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider`, `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`, and one read of a person's bundle changes (the *permission-review history* of §30.3). Already built and **reused, not rebuilt**: the roster (`listRiders`, `getRider`), the rider's device acts (`registerRiderDevice`, `reregisterRiderDevice`, `revokeRiderDevice`, the enrolment and the sign-in), the staff profile's creation and approval, the credential re-issue and recovery, the sessions and trusted browsers (`SLICE-000`), the run assignment and the run custody handover (`SLICE-001`).

**Surfaces:** the [Ops Portal](../../surfaces/ops-portal.md): the slice is accepted at API and Ops Portal level, as `SLICE-001` and `SLICE-008` were. The Rider app's halves (the enrolment on the handset, the sign-in, what a suspended rider is told) are verified at API level with the rider's own credentials and their screens are `SLICE-016`'s ([IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §3). The Vendor is a party to nothing here.

**Out of scope, and why.** Each of these is **held for the Product Owner's rules, not planned** (the plan's [§9](../planning/SLICE-009-IMPLEMENTATION-PLAN.md#9-owner-decisions)):

- **Temporary hub assignment** ([§30.5](../../PROJECT_MASTER_SPECIFICATION.md)): its duration, overlap, extension, emergency and permanent-transfer rules are open (`OQ-044`), and it changes how a session carries a hub (`OB-S1-37` of [the SLICE-001 plan](../planning/SLICE-001-IMPLEMENTATION-PLAN.md)). The keys `staff.assignment.request` and `.approve` stay unused. D-09-11.
- **Editing the contents of a role bundle** (the second criterion owed by [§4c](../IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433): *removing a permission needs no code change*): the one function that does it is executable by the migration login alone, and how the API may reach it is a security decision nobody has taken ([SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.10a). `AC-STAFFADM-25` is **owed and not counted as evidenced**. D-09-10.
- **The rider's employment, service-area, shift and training fields** ([§30.4](../../PROJECT_MASTER_SPECIFICATION.md)) and a staff member's leave and archival ([§30.3](../../PROJECT_MASTER_SPECIFICATION.md)): no entity holds them and the section classes the HR capabilities *unclassified*. D-09-12.
- **Correcting a person's name, phone, email or primary hub:** a change of hub ends sessions with `HUB_SCOPE_CHANGED` and no feature specifies it. A wrongly entered pending rider is rejected and made again. D-09-12.
- **The motorcycle of an offboarded rider** (§30.10): the formal transfer is `SLICE-011`'s.
- **Per-user permission overrides** (`OQ-047`), **offboarding retention** (`OQ-028`), **payroll**, and **the Rider app's and Vendor PWA's screens** (`SLICE-016`, `SLICE-015`).
- **A count of riders awaiting approval on *My work***: it changes `getQueueSummary` and needs a definition in the reporting data dictionary first (D-09-18).

## 2. Why this thread

1. **It removes the last database-only steps of running a hub's people.** After `SLICE-008` a hub can have vendors; after this it can have riders, and a person who must stop working, or work with other authority, no longer needs a database edit (the disqualifier of [definition-of-done.md](../../standards/definition-of-done.md) §0).
2. **It pays the debts the earlier slices wrote down:** a rider's status change must end the rider's session in the same transaction, an offboarding must outlive no recovery link, a bootstrap administrator is retired only against two proven successors, and `proposeBundleChange` needs a reader. Each is stated, with its Given/When/Then, at [IMPLEMENTATION_PLAN.md §4c](../IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433).
3. **Most of the contract is already written**: the staff machine ([state-machines.md §13.3](../../contracts/state-machines.md)) has every staff transition, the permission keys exist, and two audit events exist. **It is not all written**: no operation performs the transitions, the rider has no machine, no key covers a reactivation or an availability change, and no table holds a bundle change. The plan adds what is missing deliberately, and the open items are few and named.
4. **It reuses what `SLICE-000`, `SLICE-001` and `SLICE-008` proved**: the maker-checker of a staff profile, the identity lock and the session termination of a device revocation, the credential-recovery race, the run custody handover, the write-path pattern of a vendor organisation and the symmetric authority of a vendor suspension.

## 3. Definition of Ready — assessed 4 December 2026

Apply [definition-of-ready.md](../../standards/definition-of-ready.md) to the bounded task. The assessment below is **a reading of the documents and the code on 4 December 2026, checked against the migrations and the sources it cites; no test was run**.

| Area | Finding |
|---|---|
| Scope and criteria | **Present, written with this slice**: 52 criteria in two new features, each with its governing section and the four properties of definition-of-ready §G. [§30](../../PROJECT_MASTER_SPECIFICATION.md) and [§4c](../IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433) were the only text before; **no feature document existed for either half**. |
| Contract | The staff machine, the keys `staff.identity.offboard`, `staff.suspension.create`, `permission.bundle.assign` and `.approve`, the audit events `staff.identity.suspended`, `.offboarded`, `permission.bundle.assign_requested` and `.assigned`, and the schemas `BundleChange*` exist. **Missing, found by the reading:** every operation of §1 but the two bundle-change ones; **a machine for `RiderIdentity`** (state-machines §13.3 says so, `OQ-089`) and **a state for a rider awaiting approval** (the status has five values and none is pending); a key for reactivation and one for availability; a reason domain for a rider's rejection, one for a bundle change, a vocabulary for the suspension grounds of staff and riders, a cause for a trusted browser ended by a suspension or an offboarding, and a termination reason for a rider made `INACTIVE`; the audit events of every rider act; **no entity or table for a bundle change** or for an assignment. The plan proposes each of these (S9.2, S9.4, S9.12, S9.20, S9.26), for the owner's approval. **Two sources disagree and are surfaced, not chosen** (the plan's §7): the master specification and `audit.md` still call the authority to offboard *open*, while the state machine and the permission catalogue decided it; and `MSC-DEC-248` is `PROPOSED` in two documents and `CONFIRMED` in two others. |
| Code | **The API can write no rider**: it may update a rider's PIN columns and nothing else, only the seed inserts (`+999` fixtures), and the table has no maker, no checker and no machine (migration `0040`). **The database refuses the API any change of a staff status but the approval of a pending profile** (migration `0029`: *the offboarding slice gives those their own keys and their own clause*). `staff.suspension.create`, `staff.identity.offboard`, `permission.bundle.*` and `staff.assignment.*` are in the catalogue and in **no seeded bundle**. `change_role_bundle` is executable by the migration login alone. There is no table for a bundle change, and `HubAssignment` is referenced as *not built* in the gating code. The write path, the grants and the session arms of each act belong to the first task that needs them (the plan's §3). |
| Ops Portal | The staff and rider screens of `SLICE-000` exist (the lists, the records, the profile form, the device acts) and already draw all five rider statuses and every staff status. **No page exists for a new rider, an approval, an availability change, a suspension, a reactivation, an offboarding or a bundle change**, and the Ops surface says so in four places (*and later New rider*; *the bundle-change screens are not here*). There is no page inventory for them (`OQ-030`): the plan drafts the rows in S9.3 and S9.12, S9.20, S9.26 for the owner's approval. |
| Dependencies | `SLICE-000` (built). **The build base is the branch of PR #73** (`SLICE-001` Stages 7 to 10 and `SLICE-008`), because its migrations (to `0156`) and its contract version (5.132.0) are the one history this slice extends: the slice cannot merge before it. `SLICE-001`'s run assignment and dispatch judge a rider `ACTIVE` and of the manifest's hub (`RIDER_UNAVAILABLE`); its run custody handover is the mechanism §30.9 names for a suspended rider's run. **No credential message is sent for a rider**: the enrolment grant reaches the handset by a QR the officer shows. |
| **Order of the sequence** | **No criterion here needs a later slice's record**, with one exception: an offboarded rider's motorcycle goes through the formal transfer, which is `SLICE-011`'s. Where a criterion names a run in progress (`AC-RIDER-19`), `SLICE-001`'s pickup runs make one, so it is proved on a real run and not on a fixture. |

## 4. Verdict

Specification scope is retained; implementation and verification remain to be performed. **The slice as a whole is not `READY`**: three answers of the Product Owner govern its milestones — how a rider's approval is represented (D-09-02, before A), what ends a rider's session and what happens to goods a rider holds (D-09-05 and D-09-06, before B) and the meaning of a bundle change and the reader it needs (D-09-09, before D) — and the rider's machine, the staff machine's new rows and the page inventory are written milestone by milestone. **Milestone A is blocked only by D-09-02.** It becomes `READY` when the owner has answered D-09-02, reviewed the `RiderIdentity` table (S9.2), approved the page rows and the contract additions of S9.3 and S9.4, and said when it starts (D-09-20). [The plan](../planning/SLICE-009-IMPLEMENTATION-PLAN.md) stages the work, records every decision it needs and what is still awaited. Do not infer a passing build, integration or release from this document.

## 5. What would make it `READY`

- **Milestone A:** the owner's answer to D-09-02, the review of the rider table (S9.2), the approval of the page rows (S9.3) and of the contract additions (S9.4), and the start (D-09-20). **Nothing else.**
- **Milestone B:** the answers to D-09-05 and D-09-06, the keys and vocabularies of D-09-03 and D-09-04, and the review of the rider table's standing rows (S9.12). It needs A.
- **Milestone C:** the keys and vocabularies of D-09-03 and D-09-04, the reading of who may lift a suspension (D-09-07), the answer to D-09-08 (an act on oneself, the last Platform Admin) and the review of the staff machine's additions. It does not need B.
- **Milestone D:** the answers to D-09-09 (what a bundle change is, the reader gap, the privileged-bundle rule) and its reason codes (D-09-04). It does not need B or C.

Each is a review of a drafted artifact or a decision that changes what is built ([the plan §0.4](../planning/SLICE-009-IMPLEMENTATION-PLAN.md#04-the-four-decisions-that-change-what-is-built)).

## 6. Demonstration scripts

§45.1 requires the Product Owner to **demonstrate the normal and material exception paths**. One script for each milestone, walked at its gate. Steps marked *(Rider app)* are performed at API level with the rider's own credentials here (the screens are `SLICE-016`'s). **In Local and Staging nothing is delivered by message for a rider**: the officer shows the enrolment QR on the Ops Portal, and the walk scans it with the API-level handset of the test kit.

### 6.1 Milestone A — rider onboarding

*Who:* an Ops Staff member and a Senior Ops of hub H1, a second Senior Ops of H1, a Senior Ops of hub H2 and a Platform Admin. **Five people, because the rule being proved is about who is who.**

**Normal path**

1. Ops Staff of H1 opens *New rider* and gives the full name, the phone and the hub. **One act makes the rider, `PENDING_APPROVAL`:** it has no PIN, no device and no session, the roster shows it as awaiting approval, and it can be neither assigned to a run nor bound to a handset, and nobody can sign in as it.
2. Ops Staff cannot decide it (they hold no approval: `PERMISSION_DENIED`), and Senior Ops of H2 cannot (another hub: `HUB_SCOPE_VIOLATION`).
3. Senior Ops of H1, in another browser after a reload, finds the rider in the roster (*awaiting approval*): **the record is read from the server with its status, its creator and its version.** They approve. **The rider is `ACTIVE`; nothing else exists**: no PIN, no device, no session, no message.
4. Senior Ops of H1 binds a handset to the rider in person (the existing device binding), and the rider enrols on it and sets a PIN. *(Rider app)*
5. Ops assigns the rider to a run of H1: the existing assignment accepts it, and the rider signs in. *(Rider app)*

**Exception paths, each of which must be demonstrated**

| Path | What must be seen |
|---|---|
| Self-approval, three people | **(a)** Ops Staff who made a rider cannot decide it: `PERMISSION_DENIED`, because they hold no approval. **(b)** A Senior Ops who made one cannot: `SELF_APPROVAL_FORBIDDEN`; the second Senior Ops of H1 or a Platform Admin can. **(c)** A Platform Admin, whose grant is at tier P, can decide one they made: accepted, and the record shows both actors, who are then one |
| A phone held by a live rider or by an ad-hoc sender | Refused, `VALIDATION_FAILED`; nothing is written. The phone of a rejected rider is free again |
| A field that must not exist (a PIN, a device, a status, an approver) | Refused by the schema, `VALIDATION_FAILED` |
| A hub outside the grant | `HUB_SCOPE_VIOLATION` |
| Rejection without a reason, and with one | `REASON_REQUIRED`; then `REJECTED`, terminal, readable, nothing issued |
| A record not pending, a stale version, a second approver after the first | `STATE_CONFLICT`; the record is decided once |
| A pending or rejected rider | It cannot be assigned (`RIDER_UNAVAILABLE`), cannot be bound (`STATE_CONFLICT`), and a sign-in is refused as any wrong credential is |

### 6.2 Milestone B — rider standing

*Who:* Ops Staff and a Senior Ops of H1, a Senior Ops of H2 and a Platform Admin; a rider with a handset and **a pickup run in progress** (made with the run of `SLICE-001`).

**Normal path**

1. Ops Staff sets an `ACTIVE` rider `TEMPORARILY_UNAVAILABLE`: the roster says so, **the rider's live session ends in the same transaction** (the next call is `SESSION_INVALID`), the rider cannot be assigned, and a sign-in is refused as any wrong credential is. Setting it `ACTIVE` again **restores no session**: the rider signs in afresh.
2. Senior Ops of H1 suspends the rider citing **one of the four grounds** and a reason: the session ends with `SUSPENDED`, the device binding stays, and the rider can neither sign in nor be assigned. **The suspension is not refused because the rider holds a run in progress.** The record says that the rider holds one, Ops opens a custody handover to a replacement rider (the existing act), and the replacement accepts it; **nothing moves by itself**.
3. Reactivation, with a reason, by the authority D-09-07 settles: the rider is `ACTIVE`, and no session is restored.
4. Senior Ops of H1 offboards a rider, with a reason: **access ends immediately and for good**: the sessions end with `OFFBOARDED`, the device binding ends, a pending enrolment grant ends, the record stays queryable, and a later binding is refused.

| Path | What must be seen |
|---|---|
| A grounds value outside the four | `VALIDATION_FAILED` |
| An act with no reason (suspension, reactivation, offboarding) | `REASON_REQUIRED` |
| Ops Staff suspends or offboards | `PERMISSION_DENIED` |
| Senior Ops of H2 acts on a rider of H1 | `HUB_SCOPE_VIOLATION` |
| A pair the machine refuses (suspend a suspended rider, offboard a rejected one, set a suspended rider available) | `STATE_CONFLICT`; nothing is written |
| A stale version, or two officers at once | One wins; the other is `STATE_CONFLICT`; no deadlock |

### 6.3 Milestone C — staff standing

*Who:* an Ops Staff member, a Senior Ops of H1 and a Platform Admin; **the two bootstrap administrators and two non-bootstrap successor Platform Admins** who have each been approved, credentialed, enrolled and have signed in.

**Normal path**

1. Senior Ops of H1 suspends the Ops Staff member of H1 citing one of the four grounds and a reason: **every live session ends with `SUSPENDED` in the same transaction**, the person's trusted browsers end, and a later sign-in is refused as a wrong password is. Reactivation, with a reason, restores **no session and no trusted browser**.
2. A Senior Ops cannot suspend a Senior Ops (`INSUFFICIENT_AUTHORITY`); a Platform Admin can.
3. Senior Ops of H1 offboards an Ops Staff member who has a recovery link outstanding: **in one transaction** the sessions and trusted browsers end, the recovery request and any setup grant end, their delivery jobs are cancelled, and the record stays. The old recovery link is `RECOVERY_TOKEN_INVALID`.
4. A bootstrap administrator is offboarded: **refused** while fewer than two proven successors exist, **accepted** with two; `auth.bootstrap.succeeded` is written once, and the record is never deleted.

| Path | What must be seen |
|---|---|
| A grounds value outside the four; no reason | `VALIDATION_FAILED`; `REASON_REQUIRED` |
| Ops Staff or another hub's Senior Ops acts | `PERMISSION_DENIED`; `HUB_SCOPE_VIOLATION` |
| A recovery completion racing an offboarding, in both orders | One order or the other; **never a usable link, a session or a pending delivery job left** |
| A successor missing one condition (not approved by maker-checker, no credential, no active factor, never signed in) | The offboarding of a bootstrap administrator is refused, naming the condition |
| An act on a pending or rejected profile, or a second offboarding | `STATE_CONFLICT` |

### 6.4 Milestone D — staff bundle change

*Who:* a Senior Ops and a second Senior Ops of H1, a Platform Admin, and a staff member with a live session.

1. Senior Ops proposes moving the staff member to another bundle they may name, with a reason: **the proposal changes nothing**: the bundle in force and the live session are as they were.
2. The second Senior Ops (or a Platform Admin) approves: **the bundle changes, every live session of the person ends with `AUTHORITY_CHANGED`**, the next call is `SESSION_INVALID`, and a fresh sign-in carries the new bundle's snapshot. The permission-review history shows both actors, both bundles by name, the reason and the moments.

| Path | What must be seen |
|---|---|
| A stale version; a second proposal while one is open | `STATE_CONFLICT` |
| The proposer approves | `SELF_APPROVAL_FORBIDDEN` (a Platform Admin excepted) |
| A privileged bundle on either side, approved by a Senior Ops | `INSUFFICIENT_AUTHORITY`; a Platform Admin can |
| A bundle that is not assignable, or the bundle already in force | `VALIDATION_FAILED` |
| A refused proposal | Nothing changes; it stays on the record |

## 7. Test obligations

Per [engineering-standards.md](../../standards/engineering-standards.md) §3. Seven carry unusual weight:

- **The maker-checker rule with three people, not two**, for riders as for vendors: an Ops Staff creator, a Senior Ops creator and a Platform Admin creator each meet `approveRiderIdentity` and the table's own rule, with the outcomes of §6.1, so that neither the application nor the database can pass for the other.
- **The status machines are the database's for every writer**: a test of every refused pair of a status and an act, written against the table and not through the API, and mutated once to show it fails.
- **A status change and the end of the person's sessions are one transaction**: a test with two real connections in which a sign-in races each act (a suspension, an availability change, an offboarding), in both orders, and **no live session is ever left for a person who may not have one**.
- **An offboarding leaves nothing that works** ([GBT-B15](../../standards/security-test-matrix.md)): both orders of its race with a recovery completion and a request, a pending setup grant and its delivery job, a trusted browser and a device binding.
- **A suspension adds no refusal to the recording of what Melarc holds**: a rider with a started run is suspended and the handover of that run still lands; a tripwire on the sources of the pickup, fleet and hub domains names the file that reads a rider's standing where it should not (as `suspension-adds-no-refusal.test.ts` does for vendors).
- **The bootstrap succession, one condition at a time**: each of the five conditions missing in turn is a refusal, and the two together are an acceptance.
- **The tests that pin today's denials change in the task that lifts them, with the grant**: the API cannot write a rider and cannot move a staff status today, and the tests that assert it (`rider-identities`, `staff-maker-checker`) fail by design the day the grant arrives.

And, as always, **negative access at the five §37.6 surfaces**: a vendor and a rider never reach a rider or staff record or act; a hub's officer never acts outside the hubs of their grant; no read, event, log, export or message carries a PIN, a key, a credential, a recovery link or a token.

## 8. Related

- **Plan:** [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md), and [the slice's own plan](../planning/SLICE-009-IMPLEMENTATION-PLAN.md)
- **Features:** the two at §1, and [rider-authentication](../../features/identity/rider-authentication.md), [staff-authentication](../../features/identity/staff-authentication.md), [credential-recovery](../../features/identity/credential-recovery.md) and [permission-enforcement](../../features/identity/permission-enforcement.md), which own what a status change ends
- **Gates:** [definition-of-ready.md](../../standards/definition-of-ready.md) · [definition-of-done.md](../../standards/definition-of-done.md)

## 9. Normative dependencies

| Kind | Document | Role |
|---|---|---|
| `standard` | `standards/definition-of-ready.md` | readiness and completion authority |
| `standard` | `standards/definition-of-done.md` | readiness and completion authority |
| `feature` | `features/identity/rider-administration.md` | implementation input |
| `feature` | `features/identity/staff-administration.md` | implementation input |
| `feature` | `features/identity/rider-authentication.md` | the sign-in refusals and the session end a status change owes (§5.3, §5.4) |
| `feature` | `features/identity/staff-authentication.md` | the sign-in refusals, the trusted browser an offboarding ends (§5.8) |
| `feature` | `features/identity/credential-recovery.md` | §5.7: the recovery that must not outlive an offboarded identity |
| `feature` | `features/identity/permission-enforcement.md` | what a bundle change ends |
| `surface` | `surfaces/ops-portal.md` | interaction contract |
| `surface` | `surfaces/rider-android.md` | the rider's enrolment and sign-in, at API level here |
| `contract` | `contracts/openapi.yaml` | interface and state authority |
| `contract` | `contracts/domain-model.md` | §6.8 (`StaffIdentity`, `RiderIdentity`), §5.8 (`HubAssignment`, held) |
| `contract` | `contracts/state-machines.md` | §13.3 (`StaffIdentity`), §13 (the termination reasons), §4.1 (`RunCustodyHandover`), the new `RiderIdentity` table |
| `contract` | `contracts/permissions.md` | §6 (maker-checker and its Platform Admin exception) and §7 |
| `contract` | `contracts/audit.md` | §5.6 |
| `contract` | `contracts/errors-and-enums.md` | the codes the features name, the reason domains and the closed lists |
| `contract` | `contracts/data-scope-registry.md` | the rows of `StaffIdentity` and `RiderIdentity` |
| `architecture` | `architecture/MIGRATION_AND_SEEDING.md` | §3.4: the bootstrap succession |
| `architecture` | `architecture/SECURITY_DESIGN.md` | §13.10a, §15.3: the identity lock and the session termination |
| `slice_predecessor` | `delivery/slices/SLICE-000.md` | build dependency: the identity, the sessions, the device binding |
| `slice_predecessor` | `delivery/slices/SLICE-001.md` | build dependency for the run assignment and the custody handover |
| `slice_predecessor` | `delivery/slices/SLICE-008.md` | build base: the migrations and the contract version this slice extends, and the pattern of its write paths |
