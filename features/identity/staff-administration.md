# Staff administration — standing and bundle change

> **Status:** DRAFT SPECIFICATION — written 4 December 2026 with `SLICE-009`; implementation status is stated at §16
> **Domain:** identity
> **Owns:** the behaviour and acceptance criteria of what happens to a staff member after the profile exists: suspension, reactivation and offboarding (the authority, the tiering, and everything an offboarding must end), the retirement of the two bootstrap administrators, and the change of a staff member's role bundle by proposal and approval
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §30.3, §30.8 to §30.10, §11.6, §37.3, §38.5
> **Slice:** `SLICE-009`, Milestones C and D

> **Link paths in this document use `../../`** — correct from `features/identity/<name>.md`.

## 1. Purpose and scope

`SLICE-000` made a staff profile, approved it and let the person sign in. **It built no way to stop them, to retire them or to change what they may do**, and it recorded five debts for the slice that does ([IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433)). This feature pays the staff half of them: **suspension and reactivation** (§30.9), **offboarding** (§30.10), including the transaction that must leave **no recovery link, setup grant, delivery job, trusted browser or session behind**, **the retirement of a bootstrap administrator** only against two proven successors, and **the bundle change** that §30.3 requires and §30.8 does not reach.

**In scope:** `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`, `proposeBundleChange`, `approveBundleChange` and one read of a person's bundle changes (the *permission-review history*).

**Out of scope:** creating and approving the profile, the credential setup, the recovery, the MFA reset and the sessions (built, [staff-authentication.md](staff-authentication.md), [credential-recovery.md](credential-recovery.md)); **editing the contents of a role bundle** (held: D-09-10; `AC-STAFFADM-25` is owed); temporary hub assignment (held: D-09-11); a staff member's leave and archival, and correcting a name, phone, email or hub (D-09-12); per-user permission overrides (`OQ-047`); offboarding retention (`OQ-028`); the motorcycle of an offboarded rider (`SLICE-011`).

## 2. Governing requirements

| Section | What it governs here |
|---|---|
| §30.3 | The staff lifecycle: role assignment *and changes*, suspension, termination and archival, permission-review history, audit of privileged changes |
| §30.9 | Hub Senior Ops may suspend an Ops Staff member within their own hub, with a mandatory reason and audit; **suspending a Senior Ops or a Platform Admin requires a Platform Admin**; the reason cites one of **four** categories; a suspended Ops Staff member's in-progress queue items simply become unavailable to them |
| §30.10 | Offboarding **revokes access and credentials immediately**; all history is preserved and never deleted |
| §30.8, §11.6, [permissions.md](../../contracts/permissions.md) §6 | The maker-checker shape and the Platform Admin exception, which the bundle change uses and offboarding deliberately does not |
| [state-machines.md](../../contracts/state-machines.md) §13.3 | **The staff machine, signed**: every transition below, with its actor, guard, effects and failure codes, and the rule that **offboarding is not maker-checker** |
| [MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §3.4 | **Succession**: a bootstrap identity is retired only after two non-bootstrap Platform Admin successors, and never deleted |
| [credential-recovery.md](credential-recovery.md) §5.7 | The recovery eligibility of a suspended and an offboarded identity, and **the race of a completion with an offboarding**, owed to this slice |
| [staff-authentication.md](staff-authentication.md) §5.8 | **A task that suspends or offboards must end the person's trusted browsers in the transaction that changes the status**, with a cause it adds; owed to this slice with a criterion of its own |

**Decisions and rulings that shape it:** the authority to offboard and the tiering of every standing act are decided in the state machine and the permission catalogue (offboarding mirrors the suspension, is not maker-checker, and needs a Platform Admin where the target holds a privileged bundle); the exclusion of the decider and the Platform Admin exception (Product Owner, 25 October 2026); the Platform Admin holds every key at every hub (5 and 6 November 2026); `MSC-DEC-248` for the bundle change. **Where the sources disagree** (the master specification and `audit.md` still say the authority to offboard is *open*; `MSC-DEC-248` is `PROPOSED` in two documents and `CONFIRMED` in two others) the later, specific text governs and the disagreement is surfaced in [the plan](../../delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md#7-findings-of-the-reading).

## 3. Actors and surfaces

| Surface | Actor | Can do | Gated by |
|---|---|---|---|
| Melarc Ops | **Hub Senior Ops** | **Suspend** an Ops Staff member **within their own hub**, with one of four grounds and a reason | `staff.suspension.create` — own hub |
| Melarc Ops | **Platform Admin** | Suspend anyone, **and only a Platform Admin may suspend a Senior Ops or a Platform Admin** | `staff.suspension.create` — all hubs, **P required** where the target holds a privileged bundle |
| Melarc Ops | **Hub Senior Ops**, Platform Admin | **Reactivate** a suspended staff member, with a reason | a key for the lift (D-09-03; proposed `staff.suspension.lift`), with the tiering of the suspension; who may lift is D-09-07's |
| Melarc Ops | **Hub Senior Ops**, Platform Admin | **Offboard**, with a reason, **not maker-checker** | `staff.identity.offboard` — own hub · all hubs, **P required** where the target holds a privileged bundle |
| Melarc Ops | Ops Staff, Senior Ops, Platform Admin | **Propose** a change of a staff member's bundle | `permission.bundle.assign` — and the reader gap (D-09-09) |
| Melarc Ops | Senior Ops, Platform Admin | **Approve or refuse** a proposal; the proposer may not, unless a Platform Admin | `permission.bundle.approve` — **P required** where a bundle is privileged |
| Melarc Ops | Holders of `staff.read` | Read a staff record, its version and its review history | `staff.read` |
| Melarc Staff | the person | **Nothing here.** A suspended or offboarded person is refused at sign-in as a wrong password is, and their sessions end with the act | — |
| Melarc Vendor, Melarc Rider | — | **N/A**, and refused every operation | — |

## 4. Preconditions

The acting staff member holds the key **at the target's hub**. A standing act needs the status its row of [state-machines.md](../../contracts/state-machines.md) §13.3 names. Every act that changes a status or a bundle **takes the target's identity lock first** ([SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.10a), compares `If-Match` (from `getStaffIdentity`) against the version recomputed after the lock, and revalidates. The tier a target needs is read from the target's bundle's `privileged` flag, never from a name.

---

## 5. Behaviour

*This section and §13 are the only sections with original content. Everything else points elsewhere.*

### 5.1 Standing

1. **Suspension** (`suspendStaffIdentity`): one of §30.9's four grounds categories and **a mandatory reason**. The status is `SUSPENDED`; **every live session ends with `SUSPENDED` in the same transaction**; **the person's trusted browsers end in it too**, with a cause this feature adds. A later sign-in is refused as a wrong password is ([staff-authentication.md](staff-authentication.md) §5.3). The person's recovery stays possible and **lifts nothing** ([credential-recovery.md](credential-recovery.md) §5.2). What the person made stays: a profile they created pending approval, a proposal they made.
2. **Reactivation** (`reactivateStaffIdentity`): a reason is mandatory, the status is `ACTIVE`, and **no session and no trusted browser is restored**: the person signs in afresh, with their second factor if their bundle is privileged.
3. **Offboarding** (`offboardStaffIdentity`): the status is `OFFBOARDED`, terminal, with a mandatory reason, **not maker-checker** (a security dismissal cannot wait for a second person; the control on the way out is that it is reasoned and audited). **In one transaction, the identity locked first:** every session ends with `OFFBOARDED`, every trusted browser ends, **every outstanding `RecoveryRequest` and `SetupGrant` of the identity is `SUPERSEDED` and its delivery job is cancelled** (its sealed payload erased), and the identity is no longer eligible for recovery. **Nothing is deleted** (§30.10): the record, its credential's history and every event stay, so the credential is made unusable by the status and by everything above, and not by erasing it.
4. **A bootstrap administrator** (`origin` `BOOTSTRAP`) is offboarded only when **two non-bootstrap Platform Admin successors** each were created through the §30.8 maker-checker and approved, **have a permanent credential established, hold an `ACTIVE` MFA factor, are authentication-ready, and have completed a successful normal privileged MFA sign-in** ([MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §3.4). The condition is the two successors **and is not multiplied** by the number of bootstrap identities retired. The refusal names the unmet condition. `auth.bootstrap.succeeded` is written once for each bootstrap identity retired, and **neither identity is ever deleted**; the bootstrap resume refuses an offboarded identity.

### 5.2 The bundle change

1. **A proposal** (`proposeBundleChange`) names an assignable bundle and a reason on an `ACTIVE` staff member, on the version `getStaffIdentity` gave. **The bundle in force is read from the record and never sent** (the request has no origin field). **Proposing changes nothing**: the bundle, the sessions and the authority are as they were. At most one proposal is open for a person.
2. **An approval** (`approveBundleChange`, `approved: true`) is another officer's, **a Platform Admin's where either bundle is privileged**, and it carries no bundle field: an approver who could alter what they approve would not be a checker. It changes the person's bundle, **ends every live session of the person with `AUTHORITY_CHANGED` in the same transaction**, and the next sign-in carries the new bundle's snapshot. **The moment authority changes hands is audited as an enhanced event naming both bundles.** A refusal (`approved: false`) changes nothing and stays on the record.
3. **The review history** is every proposal of a person, with both actors, both bundles by name, the reason and the moments, and it is the record §30.3 calls the *permission-review history*.

### 5.3 Exception paths

| Situation | Behaviour |
|---|---|
| A grounds value outside the four; no reason | Refused — `VALIDATION_FAILED`; `REASON_REQUIRED`, checked before the record is read |
| A Senior Ops suspends or offboards a Senior Ops or a Platform Admin | Refused — `INSUFFICIENT_AUTHORITY` |
| An officer without the key; of another hub | Refused — `PERMISSION_DENIED`; `HUB_SCOPE_VIOLATION` |
| An act the status refuses (suspend a suspended person, reactivate an active one, offboard a pending, rejected or offboarded profile) | Refused — `STATE_CONFLICT`; nothing is written and no session is touched |
| A stale or missing version; two officers at once | `STATE_CONFLICT` for the loser |
| A recovery completion racing an offboarding | Decided in one order or the other ([credential-recovery.md](credential-recovery.md) §5.7); **never a usable link, a session or a pending job left** |
| A bootstrap administrator offboarded against fewer than two proven successors | Refused — `STATE_CONFLICT`, the rule names the unmet condition; nothing is written |
| A second proposal while one is open; a proposal for a person who is not `ACTIVE` | Refused — `STATE_CONFLICT` |
| A proposal naming a bundle that is not assignable, does not exist or is the one in force | Refused — `VALIDATION_FAILED` |
| The proposer approves, below tier P | Refused — `SELF_APPROVAL_FORBIDDEN` |
| A privileged bundle on either side, approved by a Senior Ops | Refused — `INSUFFICIENT_AUTHORITY` |
| A cancellation | **Does not apply**: a proposal is refused by `approved: false`, and an act of standing is reversed by reactivation |

### 5.4 What this feature must never do

- **Never leave a session, a trusted browser, a recovery request, a setup grant or a pending delivery job for an offboarded identity**, whichever of a completion and the offboarding commits first.
- **Never let a recovery lift a suspension, and never let a reactivation restore a session or a trusted browser.**
- **Never offboard a bootstrap administrator against fewer than two proven successors**, and never count a bootstrap identity, a non-Platform-Admin, an unapproved profile or an unproven sign-in as a successor.
- **Never delete or rewrite history**: an offboarded identity's record, its events and its approval trail stay.
- **Never change a person's bundle without ending their sessions**, and never let an approver change the bundle they approve.
- **Never decide a tier by a role's name or a bundle's name**: a privileged target is the bundle's flag.
- **Never let one act imply another**: a suspension is not an offboarding, a proposal is not an assignment, and neither moves a credential.

## 6. Entities — *pointer*

`StaffIdentity` is at [domain-model.md](../../contracts/domain-model.md) §6.8 and gains no field (its `permission_review_history` is the read of §5.2). **A bundle change has no entity or table today**: `BundleChange` is a contract schema only, and the plan's S9.26 adds the record. `RoleBundle` is at the model's §6.9 and is changed by no operation of this slice.

## 7. States — *pointer*

[state-machines.md](../../contracts/state-machines.md) §13.3, **signed**: `PENDING_APPROVAL` · `ACTIVE` · `REJECTED` · `SUSPENDED` · `OFFBOARDED`; the transitions exercised here are `ACTIVE → SUSPENDED`, `SUSPENDED → ACTIVE` and `ACTIVE`/`SUSPENDED → OFFBOARDED`, and every other pair of an act and a status is `STATE_CONFLICT`. The `BundleChange` states `PROPOSED` · `APPROVED` · `REJECTED` are written by task S9.26 as a table for the Product Owner's review. The termination reasons `SUSPENDED`, `OFFBOARDED` and `AUTHORITY_CHANGED` exist (§13 of the same document).

## 8. Permissions — *pointer*

[permissions.md](../../contracts/permissions.md) §7 and §6. **`staff.suspension.create`, `staff.identity.offboard`, `permission.bundle.assign` and `permission.bundle.approve` exist in the catalogue and are held by no seeded bundle**: a migration grants them (the pattern of `SLICE-008`'s grants). **Proposed for approval (D-09-03, D-09-09):** a key for the lift, `staff.suspension.lift`, with the suspension's tiering; and `permission.bundle.assign` held by Senior Ops and Platform Admin only, so that every holder can read the version the proposal needs. The scope of `StaffIdentity` is [data-scope-registry.md](../../contracts/data-scope-registry.md).

## 9. Settings — *pointer*

**None.** No duration or threshold governs an act here (§30.9 fixes no maximum suspension).

## 10. Errors — *pointer*

[errors-and-enums.md](../../contracts/errors-and-enums.md). **No code is proposed.** `VALIDATION_FAILED`, `REASON_REQUIRED`, `INSUFFICIENT_AUTHORITY`, `PERMISSION_DENIED`, `HUB_SCOPE_VIOLATION`, `SELF_APPROVAL_FORBIDDEN`, `STATE_CONFLICT`, `RECOVERY_TOKEN_INVALID` and `SESSION_INVALID` carry every refusal above; the refusal of an offboarding against missing successors is `STATE_CONFLICT` with a rule that names the condition. **Vocabularies proposed for approval (D-09-04):** the four suspension grounds as one enum shared with riders, a reason domain for a bundle change, and two causes for a trusted browser ended by a suspension and by an offboarding.

## 11. Audit and side effects — *pointer*

[audit.md](../../contracts/audit.md) §5.6. **Exist:** `staff.identity.suspended` and `staff.identity.offboarded` (enhanced), `permission.bundle.assign_requested` (ordinary) and `permission.bundle.assigned` (enhanced, both bundles by name), `auth.session.terminated`, `auth.trusted_browser.revoked` and `auth.bootstrap.succeeded`. **Proposed (D-09-04):** `staff.identity.reactivated` (enhanced) and `permission.bundle.change_refused` for a refused proposal. **No message is sent to the person by any act here**, and no new asynchronous effect is introduced: the delivery jobs an offboarding cancels are the credential messages of [BACKGROUND_JOBS_AND_EVENTS.md](../../architecture/BACKGROUND_JOBS_AND_EVENTS.md).

## 12. API operations — *pointer*

In [openapi.yaml](../../contracts/openapi.yaml) and **not built**: `proposeBundleChange`, `approveBundleChange`. **Not in the contract, and each a deliberate change the owner approves first** (the plan's S9.20 and S9.26): `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity` and the read of a person's bundle changes. Reused: `listStaffIdentities`, `getStaffIdentity` (the `ETag` every act takes as `If-Match`), `listAssignableStaffRoleBundles`, `requestCredentialRecovery`, `completeCredentialRecovery`, `recoverStaffCredential`. **Every required identifier has a producer.**

---

## 13. Acceptance criteria

*§43.1 form. Every criterion cites its governing § and names its surface and test level.*

### `AC-STAFFADM-01` — suspension cites one of four grounds and a reason

```text
Given an ACTIVE Ops Staff member of H1 and a Senior Ops of H1,
When suspendStaffIdentity is called with the current version, a grounds value among the four of §30.9 and a reason,
Then status reads SUSPENDED and staff.identity.suspended is written as an enhanced event carrying the grounds category and the reason,
And a grounds value outside the four is refused with VALIDATION_FAILED and a missing reason with REASON_REQUIRED, before the record is read.
```
**Governs:** §30.9, state-machines §13.3 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-STAFFADM-02` — a privileged target needs a Platform Admin

```text
Given ACTIVE staff holding a privileged bundle (a Senior Ops and a Platform Admin), an Ops Staff member of H1, a Senior Ops of H1, and a Platform Admin,
When the Senior Ops calls suspendStaffIdentity or offboardStaffIdentity on each of them,
Then the call on the Senior Ops and on the Platform Admin is refused with INSUFFICIENT_AUTHORITY and nothing is written, and the call on the Ops Staff member is accepted,
And the Platform Admin is accepted on every target, an Ops Staff caller is refused with PERMISSION_DENIED, and a Senior Ops of another hub is refused with HUB_SCOPE_VIOLATION,
And the tier follows the target's bundle flag and never a role's name.
```
**Governs:** §30.9, §30.10, permissions §5 and §7 · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-03` — suspension ends every live session with `SUSPENDED` in the same transaction

```text
Given an ACTIVE staff member with two live sessions,
When suspendStaffIdentity is accepted,
Then both sessions are terminated with SUSPENDED in the same transaction as the status change,
And the next call of either returns 401 SESSION_INVALID,
And a sign-in with the correct password is answered as a wrong password is.
```
**Governs:** state-machines §13 and §13.3, staff-authentication §5.3 · **Surface:** API, database · **Test level:** integration

### `AC-STAFFADM-04` — suspension and offboarding end the person's trusted browsers in the same transaction

```text
Given a Senior Ops with two valid trusted browsers,
When suspendStaffIdentity is accepted, and, on another such person, offboardStaffIdentity,
Then every ACTIVE trusted browser of the person ends REVOKED in the same transaction with the cause of that act, and auth.trusted_browser.revoked is written,
And after a reactivation inside the seven days the old browser's cookie is not honoured and the ordinary 202 challenge is answered.
```
**Governs:** staff-authentication §5.8 (the audit of 26 October 2026, decision 7), state-machines §23 · **Surface:** API, database · **Test level:** integration

### `AC-STAFFADM-05` — reactivation needs a reason and restores no session

```text
Given a SUSPENDED staff member,
When reactivateStaffIdentity is called without a reason, and then with one by the authority D-09-07 settles,
Then the first is refused with REASON_REQUIRED, and the second makes the person ACTIVE, issues no session and no trusted browser, and writes staff.identity.reactivated,
And the person signs in afresh with their password and, for a privileged bundle, a code,
And a recovery of the credential never lifts a suspension.
```
**Governs:** state-machines §13.3, credential-recovery §5.2 · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-06` — every other pair of a status and an act is `STATE_CONFLICT`

```text
Given staff in each status,
When each act the machine does not allow is called (suspend a person who is not ACTIVE; reactivate one who is not SUSPENDED; offboard a PENDING_APPROVAL, REJECTED or OFFBOARDED one),
Then each call is refused with STATE_CONFLICT, nothing is written and no session is touched,
And the database refuses each pair for any writer, proved by a test written against the table.
```
**Governs:** state-machines §13.3, [engineering-standards.md](../../standards/engineering-standards.md) §3 · **Surface:** API, database · **Test level:** integration

### `AC-STAFFADM-07` — offboarding is reasoned, immediate, terminal and not maker-checker

```text
Given an ACTIVE or SUSPENDED staff member and a Senior Ops of their hub (a Platform Admin where the target is privileged),
When offboardStaffIdentity is called with a reason,
Then status reads OFFBOARDED at once, no second approver is needed, and staff.identity.offboarded is written as an enhanced event with the reason,
And a call with no reason is refused with REASON_REQUIRED,
And every session ends with OFFBOARDED and a sign-in is answered as a wrong password is,
And no record is deleted.
```
**Governs:** §30.10, state-machines §13.3, permissions §7 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-STAFFADM-08` — offboarding ends the sessions, the trusted browsers, the recovery requests and the setup grants, and cancels their jobs, in one transaction

```text
Given an ACTIVE staff member with a live session, a trusted browser, a PENDING recovery request, a PENDING setup grant and their queued delivery jobs,
When offboardStaffIdentity is accepted,
Then in the same transaction the sessions end with OFFBOARDED, the trusted browsers end, every PENDING request and grant ends SUPERSEDED, and every delivery job is CANCELLED with its sealed payload erased,
And a message already in flight arrives as a link that is dead,
And the identity record, its credential's history and its events remain.
```
**Governs:** state-machines §13.3, credential-recovery §5.7, [BACKGROUND_JOBS_AND_EVENTS.md](../../architecture/BACKGROUND_JOBS_AND_EVENTS.md) · **Surface:** API, database · **Test level:** integration

### `AC-STAFFADM-09` — an offboarded identity cannot recover

```text
Given an OFFBOARDED staff identity and, for contrast, a SUSPENDED one,
When requestCredentialRecovery names the offboarded identity's address, completeCredentialRecovery presents a link issued before the offboarding, and a Platform Admin calls recoverStaffCredential,
Then the request is answered exactly as for an unknown identifier (the same 202, no request, no job, no event), the completion is refused with RECOVERY_TOKEN_INVALID and changes nothing, and the administrator's call is refused with STATE_CONFLICT,
And the SUSPENDED identity remains eligible and its recovery lifts nothing.
```
**Governs:** credential-recovery §5.7 and §5.2 · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-10` — offboarding racing a recovery request or completion is decided in one order or the other

```text
Given a staff identity with a PENDING recovery request and an outstanding link,
When the offboarding and completeCredentialRecovery run on two real connections, in both orders, and likewise the offboarding and requestCredentialRecovery,
Then with the completion first the credential changes, the sessions end with CREDENTIAL_CHANGED and the other links end, and the offboarding then ends what is left; with the offboarding first the completion is refused with RECOVERY_TOKEN_INVALID and changes nothing,
And with the request first it is ISSUED and the offboarding then ends it and cancels its job; with the offboarding first the request is excluded and writes no event,
And a lock timeout leaves nothing half applied.
```
**Governs:** credential-recovery §5.7 (the orders), SECURITY_DESIGN §13.10a, [security-test-matrix.md](../../standards/security-test-matrix.md) `GBT-B15` · **Surface:** database · **Test level:** integration (the alone project)

### `AC-STAFFADM-11` — a bootstrap administrator is offboarded only after two qualifying successors

```text
Given a bootstrap Platform Admin (origin BOOTSTRAP) and fewer than two qualifying successors,
When a Platform Admin calls offboardStaffIdentity on it,
Then the call is refused with STATE_CONFLICT, the rule names the unmet condition, and nothing is written,
And once two qualifying successors exist the call is accepted, the sessions end with OFFBOARDED, and the enhanced offboarding event is written,
And the condition is the two successors, not two for each bootstrap identity.
```
**Governs:** [MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §3.4, [IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433) · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-12` — each successor condition is a separate refusal

```text
Given candidate successors, each missing exactly one condition: not created through the maker-checker and approved, no established credential, no ACTIVE MFA factor, not authentication-ready, or no successful normal privileged MFA sign-in,
When the offboarding of a bootstrap administrator is attempted against a pair that includes one of them,
Then each is refused and names its condition,
And a pair that meets all five is accepted,
And a bootstrap identity, a staff member who is not a Platform Admin, an unapproved or an offboarded profile never counts.
```
**Governs:** MIGRATION_AND_SEEDING §3.4 · **Surface:** API, database · **Test level:** integration (a table of cases)

### `AC-STAFFADM-13` — `auth.bootstrap.succeeded` is written once for each bootstrap identity retired, and neither is deleted

```text
Given two bootstrap identities and two proven successors,
When each bootstrap identity is offboarded in turn,
Then auth.bootstrap.succeeded is written once for each, as an enhanced event,
And both rows remain with status OFFBOARDED and their creation and approval events with the reserved system actor survive,
And the bootstrap resume mechanism refuses to operate for an offboarded identity.
```
**Governs:** MIGRATION_AND_SEEDING §3.4, [audit.md](../../contracts/audit.md) · **Surface:** API, database · **Test level:** integration

### `AC-STAFFADM-14` — the standing acts are served to the holders of their key, at their hubs only

```text
Given Ops Staff, Senior Ops and Platform Admin of H1, a Senior Ops of H2, a Finance user, a Vendor session and a Rider session,
When each calls suspendStaffIdentity, reactivateStaffIdentity and offboardStaffIdentity on an Ops Staff member of H1,
Then each act is accepted only for the holders of its key whose grant reaches H1, and is otherwise refused with PERMISSION_DENIED or HUB_SCOPE_VIOLATION,
And a Vendor and a Rider are refused every act,
And no event, outbox row, log line, metric or export of these acts carries a credential, a token, a recovery link or an address.
```
**Governs:** permissions §7, [engineering-standards.md](../../standards/engineering-standards.md) §3.1 and §7 · **Surface:** API, audit, logs · **Test level:** integration (the five surfaces)

### `AC-STAFFADM-15` — a stale version, or two officers at once, has one winner

```text
Given two officers acting on one staff member on the same version (a suspension and an offboarding; a suspension and the approval of a bundle change),
When both calls are made at once,
Then exactly one is accepted and the other is refused with STATE_CONFLICT,
And no deadlock occurs, and the person is in one resulting state with one set of ended sessions.
```
**Governs:** SECURITY_DESIGN §13.10a, staff-authentication §5.6 · **Surface:** database · **Test level:** integration (the alone project)

### `AC-STAFFADM-16` — a proposal changes nothing

```text
Given an ACTIVE staff member with a live session and bundle B1 in force, and a Senior Ops,
When proposeBundleChange names an assignable bundle B2 with a reason code, on the version getStaffIdentity gave,
Then a BundleChange in PROPOSED is returned, its from_role_bundle_id read from the record and not sent,
And the person's bundle is still B1, their session continues and nothing is ended,
And permission.bundle.assign_requested is written at ordinary level.
```
**Governs:** [openapi.yaml](../../contracts/openapi.yaml) `proposeBundleChange`, §30.3 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-STAFFADM-17` — a proposal takes its version from the record, and one is open at a time

```text
Given an ACTIVE staff member,
When proposeBundleChange carries a stale or missing If-Match, and when a second proposal arrives while one is PROPOSED,
Then each call is refused with STATE_CONFLICT and nothing is written,
And the request schema has no origin bundle property.
```
**Governs:** openapi `BundleChangeProposal`, staff-authentication §5.6 · **Surface:** API, contract · **Test level:** integration

### `AC-STAFFADM-18` — the proposer cannot approve, a Platform Admin excepted

```text
Given a change proposed by a Senior Ops,
When that Senior Ops calls approveBundleChange, and then another Senior Ops of the hub does, and an Ops Staff member does,
Then the first is refused with SELF_APPROVAL_FORBIDDEN, the second is accepted, and the third is refused with PERMISSION_DENIED,
And a change proposed by a Platform Admin may be approved by the same Platform Admin, with both actors recorded as one identity.
```
**Governs:** permissions §6, openapi `approveBundleChange` · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-19` — approval changes the bundle and ends the person's sessions with `AUTHORITY_CHANGED`

```text
Given a Senior Ops user with an ACTIVE session issued four hours ago and a PROPOSED change of their bundle,
When another officer approves the change,
Then the person's bundle is the proposed one and every live session of that person is terminated with AUTHORITY_CHANGED in the same transaction,
And the next request returns 401 SESSION_INVALID,
And a fresh sign-in receives a snapshot carrying the new bundle,
And permission.bundle.assigned is written as an enhanced event naming both bundles.
```
**Governs:** [IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433), [permission-enforcement.md](permission-enforcement.md) §5.5, state-machines §13 · **Surface:** API, database · **Test level:** integration

### `AC-STAFFADM-20` — a privileged bundle on either side needs a Platform Admin approver

```text
Given a change whose target bundle is privileged and another whose current bundle is privileged,
When a Senior Ops approves each,
Then each is refused with INSUFFICIENT_AUTHORITY and nothing changes, and a Platform Admin is accepted,
And the privileged flag is read from the bundle and never from its name.
```
**Governs:** permissions §7 (`permission.bundle.approve`), openapi `approveBundleChange` · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-21` — a refused proposal changes nothing and stays on the record

```text
Given a PROPOSED change,
When approveBundleChange is called with approved false,
Then the change is REJECTED, the bundle and the sessions are untouched, and the record stays with both actors,
And a later proposal for the same person may be made.
```
**Governs:** openapi `BundleChangeApproval`, §30.3 · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-22` — a proposal names an assignable bundle, for an `ACTIVE` identity

```text
Given staff who are SUSPENDED, PENDING_APPROVAL, REJECTED and OFFBOARDED, and an ACTIVE one,
When proposeBundleChange names a bundle that is not assignable to human staff (a fixed Rider or Vendor bundle), one that does not exist, or the one already in force,
Then each is refused with VALIDATION_FAILED and nothing is written,
And a proposal for any person who is not ACTIVE is refused with STATE_CONFLICT.
```
**Governs:** openapi `proposeBundleChange`, permissions §7 (`permission.assignable_bundle.read`) · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-23` — the permission-review history lists every proposal

```text
Given three changes of one person: one approved, one refused and one proposed,
When a holder of staff.read reads their bundle changes,
Then each is returned with its proposer, its decider (null while proposed), both bundles by name, its reason code and its moments,
And the read is scoped to the hubs of the caller's grant, is refused to Ops Staff, a Vendor and a Rider, and carries no credential.
```
**Governs:** §30.3, openapi `BundleChange` · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-STAFFADM-24` — every holder of the proposing key can read the version it needs

```text
Given the holders of permission.bundle.assign as D-09-09 settles them,
When each calls getStaffIdentity for a staff member of their hub,
Then each receives the record and its ETag, so that no holder of the key is left unable to read what the operation requires,
And a caller who does not hold the key is refused with PERMISSION_DENIED when it proposes.
```
**Governs:** [permissions.md](../../contracts/permissions.md) §7 (`permission.bundle.assign`: the recorded gap), openapi `proposeBundleChange` · **Surface:** API · **Test level:** integration

### `AC-STAFFADM-25` — OWED: removing a permission from a bundle takes effect with no code change

```text
Given a bundle holding a permission,
When an approved bundle change removes that permission,
Then every live session issued from that bundle ends with AUTHORITY_CHANGED in the same transaction, and a session created after the edit is refused with PERMISSION_DENIED,
And no deployment or code change was required.
```
**Governs:** [IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433), [permission-enforcement.md](permission-enforcement.md) §5.5 · **Surface:** API · **Test level:** integration · **Status:** **owed and not counted as evidenced.** No operation edits a bundle's contents, and how the API may reach the primitive that does (`melarc.change_role_bundle`, executable by the migration login alone) is the Product Owner's decision (D-09-10). The principle is proved today by `AC-SLICE-000-05` and `-06`.

---

## 14. Unresolved requirements

| ID | What is missing | What it blocks |
|---|---|---|
| **D-09-03**, **D-09-04** | The keys (the lift) and the grants, and the vocabularies (the four grounds, the trusted-browser causes, the bundle-change reason domain, the audit codes) | Milestones C and D |
| **D-09-07** | **Who may lift a suspension.** The machine says the same authority as the suspension; the vendor's lift is *symmetric or higher* | Milestone C |
| **D-09-08** | **An act on oneself, and the last Platform Admin.** No source says whether a person may suspend or offboard themselves, or whether the last active Platform Admin may be offboarded; only the bootstrap identities are protected. The plan recommends refusing both with `STATE_CONFLICT` | Milestone C |
| **D-09-09** | **What a bundle change is built as:** the identity's re-assignment alone (the contract's `BundleChange`); whether it ends sessions **always** or only on a reduction; whether the privileged rule looks at the **current** bundle too (the contract is silent); the discovery of a proposal by its approver; and the **reader gap** (Ops Staff hold `permission.bundle.assign` and not `staff.read`) | Milestone D |
| **D-09-10** | **The door to editing a bundle's contents** (`AC-STAFFADM-25`): an `EXECUTE` grant to the API's login, or a path that stays with the release | held |
| **D-09-11**, **D-09-12** | Temporary hub assignment; leave, archival and the correction of a profile | held |
| — | The master specification and `audit.md` still call the authority to offboard *open*; the state machine and the catalogue decided it. `MSC-DEC-248` is `PROPOSED` in `state-machines.md` §13.3 and `audit.md` and `CONFIRMED` in the contract and the catalogue. **Corrected in the owning documents by task S9.1, for the owner's confirmation** | — |
| — | §30.9 says a suspended Ops Staff member's *in-progress queue items become unavailable to them*. **No per-person queue exists** (the queues are a hub's), so nothing is built and nothing is invented | — |

## 15. Related documents

- [rider-administration.md](rider-administration.md) — the same standing acts for riders
- [staff-authentication.md](staff-authentication.md) — the sign-in refusals, the profile's creation and approval, the trusted browser (§5.8)
- [credential-recovery.md](credential-recovery.md) — the recovery eligibility and the race with an offboarding (§5.7)
- [permission-enforcement.md](permission-enforcement.md) — what a reduction or a change of bundle ends (§5.5)
- [`SLICE-009`](../../delivery/slices/SLICE-009.md) and [its plan](../../delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md)

## 16. Implementation status

| Surface | Status | Gap |
|---|---|---|
| Backend and database | ⚪ not built | No operation performs a transition of §13.3 beyond the approval; the database refuses the API every other status change; the four keys are in no bundle; no table holds a bundle change; `proposeBundleChange` and `approveBundleChange` are contracted and unbuilt |
| Melarc Ops | ⚪ not built | The staff list, the profile and its form exist; no page for a suspension, a reactivation, an offboarding or a bundle change (*the bundle-change screens are not here*) |
| Melarc Staff (the person) | N/A | The person is refused at sign-in as a wrong password is |
| Melarc Vendor, Melarc Rider | N/A | Parties to nothing here |
