# Rider administration — onboarding and standing

> **Status:** DRAFT SPECIFICATION — written 4 December 2026 with `SLICE-009`; implementation status is stated at §16
> **Domain:** identity
> **Owns:** the behaviour and acceptance criteria of how a rider comes into existence (created by one officer, approved by another), how its availability and standing change (available, unavailable, suspended, reactivated) and how it leaves (offboarded): the authority, the effects on its sessions and device, and what a suspension never refuses
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §30.2, §30.4, §30.6, §30.8 to §30.10, §11.6, §37.2, §37.3
> **Slice:** `SLICE-009`, Milestones A and B

> **Link paths in this document use `../../`** — correct from `features/identity/<name>.md`.

## 1. Purpose and scope

A hub needs real riders without a database edit. Until this feature a rider is a seeded fixture: the API can read the roster, bind a handset and sign a rider in, and **can write none of the rider's record** (the table gives it the PIN's columns alone). This feature specifies the rider's whole administrative life: **created by one officer and approved by another** (§30.8, the same rule as a staff profile), **set available or unavailable by hand** (§30.6), **suspended for one of four grounds** (§30.9), **reactivated**, and **offboarded** (§30.10).

**Two things it settles that no document had.** A rider's approval has a state to occupy (the status list had five values and none was pending), and **a status change ends the rider's live session in the same transaction** — the obligation [IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433) records against this slice and [rider-authentication.md §5.3](rider-authentication.md) leaves to it.

**In scope:** `createRiderIdentity`, `approveRiderIdentity`, `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider` and the reads that serve them (the roster, a rider's record and its version).

**Out of scope:** the device binding, the enrolment, the replacement and the revocation of a rider's handset, which are [rider-authentication.md](rider-authentication.md)'s and built in `SLICE-000`; **a rider's employment, service-area, shift and training fields** (§30.4, no entity: D-09-12); **correcting a rider's name, phone or hub** (D-09-12); the motorcycle of an offboarded rider (`SLICE-011`); the notice to a hub's Senior Ops when another hub's officer replaces a rider's device (a later task of the Product Owner's of 6 November 2026); a count of riders awaiting approval on *My work* (D-09-18); the Rider app's screens (`SLICE-016`).

## 2. Governing requirements

| Section | What it governs here |
|---|---|
| §30.8 | Creating and activating a rider profile is maker-checker: Ops Staff, Senior Ops or Platform Admin creates, Senior Ops or Platform Admin independently approves, the creator cannot approve their own unless a Platform Admin |
| §11.6, [permissions.md](../../contracts/permissions.md) §6 | The one uniform maker-checker shape and the Platform Admin exception (the tier of the acting grant, the Product Owner's decision of 25 October 2026) |
| §30.2 | Riders must be active before assignment or action; a rider can act only on owned runs; **inactive status blocks dispatch and action**; a rider's phone must not collide with an ad-hoc sender |
| §30.4 | The rider lifecycle: onboarding, the active, inactive and temporarily unavailable state (manually set), the assigned device and phone, suspension and offboarding. The employment, service-area, shift and training items are **not specified** and are not built |
| §30.6 | The availability that the dispatcher sees is **set by hand** in Version 1: no shift, run or location computes it |
| §30.9 | Hub Senior Ops may suspend a rider within their own hub, with a mandatory reason and audit; **the reason cites one of four categories**; a suspended rider's run in progress is transferred through the custody-handover mechanism |
| §30.10 | Offboarding **revokes access and credentials immediately**, preserves every historical record and never deletes |
| §37.2, §37.3 | A rider's recovery is Ops identity verification and a device, never a self-service link; a rider reaches only assigned work |

**Decisions and rulings that shape it:** the creation of a rider is brought forward (Product Owner, 5 November 2026); the Platform Admin works the floor at every hub and keeps the maker-checker exception (5 and 6 November, 25 October 2026); the first binding is Senior Ops or a Platform Admin whose grant reaches the hub and a replacement is Senior Ops at their own hub or a Platform Admin at every hub (8 October and 6 November 2026, [rider-authentication.md](rider-authentication.md) §4); offboarding is not maker-checker and mirrors the suspension's tiering ([state-machines.md](../../contracts/state-machines.md) §13.3). **Where the sources disagree** (the master specification still says the authority to offboard is *open*, and the state machine and the permission catalogue decided it) the later, specific text governs and the disagreement is surfaced in [the plan](../../delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md#7-findings-of-the-reading).

## 3. Actors and surfaces

| Surface | Actor | Can do | Gated by |
|---|---|---|---|
| Melarc Ops | **Ops Staff, Senior Ops** at their hub; **Platform Admin** at every hub | **Create** a rider, `PENDING_APPROVAL` | `staff.identity.create` |
| Melarc Ops | **Senior Ops** at the rider's hub, **not its creator** unless a Platform Admin; **Platform Admin** at every hub | **Approve or reject** a pending rider | `staff.identity.approve` |
| Melarc Ops | **Ops Staff, Senior Ops, Platform Admin** | Set a rider **available, inactive or temporarily unavailable** | a key for availability (D-09-03; proposed `staff.rider.availability.set`: A S P, own hub · P all hubs) |
| Melarc Ops | **Senior Ops** at the rider's hub; **Platform Admin** at every hub | **Suspend** a rider, with one of the four grounds and a reason | `staff.suspension.create` |
| Melarc Ops | **Senior Ops** at the rider's hub; **Platform Admin** | **Reactivate** a suspended rider | a key for the lift (D-09-03; proposed `staff.suspension.lift`); who may lift is D-09-07's |
| Melarc Ops | **Senior Ops** at the rider's hub; **Platform Admin** | **Offboard** a rider, with a reason | `staff.identity.offboard` |
| Melarc Ops | Holders of `dispatch.read` | Read the roster and a rider's record, with the version an act takes | `dispatch.read` |
| Melarc Rider | the rider | **Nothing here.** A rider with a status that forbids it is refused at sign-in as any wrong credential is, and its live session ends with the act | — |
| Melarc Vendor | Vendor account | **N/A**, and refused every operation | — |

## 4. Preconditions

The acting staff member holds the key of the act **at the rider's hub**. A decision needs a rider in `PENDING_APPROVAL` and its current version. A standing act needs the status its row of the machine names. Every act that changes a status takes the rider's **identity lock first** ([SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.10a), compares `If-Match` against the version recomputed after the lock, and revalidates.

---

## 5. Behaviour

*This section and §13 are the only sections with original content. Everything else points elsewhere.*

### 5.1 Onboarding

1. **An officer creates the rider** (`createRiderIdentity`): a full name, a phone in E.164 and the hub. The request has **no field for a PIN, a device, a status or an approver**, and none can be sent. The rider is `PENDING_APPROVAL`, **grants nothing**, and holds no PIN, no device and no session. `created_by` is the caller.
2. **The phone is checked at creation**: it must be held by no rider that is not `REJECTED` and by no ad-hoc sender (§30.2), in the one canonical form (§3.4 of the domain model), and it must not be in the range the fixtures use. A refusal is `VALIDATION_FAILED` ([rider-authentication.md](rider-authentication.md) §5.3) and writes nothing.
3. **Another officer approves** (`approveRiderIdentity`, `approved: true`), on the version they read. The decider is not the creator **unless the acting grant is at tier P** (permissions §6). The rider is `ACTIVE`. **Nothing is issued**: no setup grant, no message, no PIN. The rider becomes authentication-ready only when Senior Ops binds a handset in person and the rider enrols and sets a PIN (the existing flow, [rider-authentication.md](rider-authentication.md) §4), so *approved* and *able to sign in* are two conditions, as for a staff profile.
4. **Or the officer rejects** (`approved: false`) **with a reason** of the rider-profile-rejection domain. The rider is `REJECTED`, terminal, queryable, and **its phone is free again**. A wrongly entered pending rider is rejected and made again: no edit of a name, a phone or a hub exists (D-09-12).

### 5.2 Standing

1. **Availability** (`setRiderAvailability`): an officer sets an `ACTIVE`, `INACTIVE` or `TEMPORARILY_UNAVAILABLE` rider to one of the other two or back to `ACTIVE` (§30.6). A rider that is not available **cannot be assigned or dispatched** and **cannot sign in**. **The live session ends in the same transaction** as any move out of `ACTIVE` (D-09-05); a move back restores no session.
2. **Suspension** (`suspendRider`): hub Senior Ops at the rider's hub or a Platform Admin, with **one of the four grounds categories** of §30.9 and **a reason** (§30.9). The status is `SUSPENDED`, the session ends with `SUSPENDED`, and **the device binding stays**, so that a reactivation lets the rider sign in again on the same handset. **A suspension never refuses the recording of what the rider holds** (§5.4): a rider with a run in progress is suspended, the record says so, and the run's custody moves only when Ops opens the existing custody handover and a replacement accepts it (§30.9, §30.7).
3. **Reactivation** (`reactivateRider`): a reason is mandatory; the status is `ACTIVE`; **no session is restored**. A rider never recovers a credential by a link (§37.2), so no recovery lifts a suspension.
4. **Offboarding** (`offboardRider`): hub Senior Ops or a Platform Admin, with a reason, **not maker-checker** (a security dismissal cannot wait for a second person). The status is `OFFBOARDED`, terminal. **In the same transaction** every live session ends with `OFFBOARDED`, the `ACTIVE` device ends `REVOKED` and a pending enrolment grant ends `SUPERSEDED`. **Nothing is deleted** (§30.10): the record, its devices, its history and its runs stay, and a later binding is refused. The motorcycle assigned to the rider goes through the formal transfer of §30.7 (`SLICE-011`).

### 5.3 Exception paths

| Situation | Behaviour |
|---|---|
| A body naming a PIN, a device, a status or an approver; a phone in the fixture range | Refused by the schema — `VALIDATION_FAILED` |
| A phone held by a live rider or an ad-hoc sender | Refused — `VALIDATION_FAILED`; nothing is written. A rejected rider's phone is free |
| A hub outside the caller's grant | Refused — `HUB_SCOPE_VIOLATION` |
| The creator decides their own record, below tier P | Refused — `SELF_APPROVAL_FORBIDDEN`; an Ops Staff creator holds no approval and is `PERMISSION_DENIED` |
| Rejection without a reason; a reason of another domain or an unknown one | Refused — `REASON_REQUIRED`; `REASON_NOT_ACTIVE` |
| A decision on a record not pending, on a stale or missing version, or by a second approver | Refused — `STATE_CONFLICT`; the record is decided once |
| A grounds value outside the four; no reason | Refused — `VALIDATION_FAILED`; `REASON_REQUIRED`, checked before the record is read |
| An act the status refuses (suspend a suspended rider, offboard a pending one, set a suspended rider available) | Refused — `STATE_CONFLICT`; **nothing is written and no session is touched** |
| An officer without the key, or of another hub | Refused — `PERMISSION_DENIED`; `HUB_SCOPE_VIOLATION` |
| Two officers act on one version | One wins; the other is `STATE_CONFLICT` |
| A pending, rejected, unavailable or suspended rider is named for a run | Refused — `RIDER_UNAVAILABLE` (existing) |
| A sign-in by a rider whose status forbids it | `INVALID_CREDENTIALS`, nothing counted, nothing disclosed ([rider-authentication.md](rider-authentication.md) §5.3) |
| A retry of the creation under the same `Idempotency-Key` | Replays the first answer; a different body under the key is `IDEMPOTENCY_KEY_CONFLICT` |
| A cancellation | **Does not apply**: no act here is a booking, and a refused or reversed standing is another act (reactivation) |

### 5.4 What this feature must never do

- **Never leave a session for a rider who may not have one.** A status change and the end of the sessions are one transaction; there is no cache, no blocklist and no interval in which the old token works ([rider-authentication.md](rider-authentication.md) §5.4).
- **Never refuse the recording of what Melarc physically holds.** A suspension or an offboarding stops a rider from *starting or taking* work; it never stops a hand-over, a hub's check-in or a close of a stop that records goods already in someone's hands. The run is moved by the existing custody handover and by nobody else.
- **Never accept, display, log or return a PIN**, a key, a challenge or a token; never let the registering officer see or choose a PIN.
- **Never let the creator and the approver be one person below tier P, and never decide it by a role's name.** The tier is the acting grant's.
- **Never treat approval as the ability to sign in**, and never issue anything at approval.
- **Never delete or rewrite history**; a correction is a forward act.
- **Never say more than the platform does**: the sign-in of a rider whose status forbids it is answered as a wrong credential, and no screen tells a rider, a vendor or another officer a status they may not read.

## 6. Entities — *pointer*

`RiderIdentity` is at [domain-model.md](../../contracts/domain-model.md) §6.8 and **gains**, with the plan's task S9.2, the two actors of the maker-checker (`created_by`, `approved_by`), the moment and the reason of a decision, and the two statuses below. `RegisteredDevice` and `SetupGrant` gain no field.

## 7. States — *pointer*

[state-machines.md](../../contracts/state-machines.md) §13.3 says that rider onboarding *has no machine here* (`OQ-089`) and gives it to this slice. **The table is written by task S9.2 of [the `SLICE-009` plan](../../delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md) as a new section of that document and is the Product Owner's to review** (D-09-02): the seven statuses `PENDING_APPROVAL` · `ACTIVE` · `INACTIVE` · `TEMPORARILY_UNAVAILABLE` · `SUSPENDED` · `OFFBOARDED` · `REJECTED` (terminal: `REJECTED`, `OFFBOARDED`), and every pair another act refuses. Until it is written, §5 and §13 are the proposal.

## 8. Permissions — *pointer*

[permissions.md](../../contracts/permissions.md) §7 and §6. **Proposed, for the Product Owner's approval (D-09-03):** `staff.identity.create` and `staff.identity.approve` also gate the rider's creation and decision, their notes corrected (they say they gate the staff operation *and nothing else*); `staff.suspension.create` and `staff.identity.offboard` already cover *an Ops Staff member or Rider* (§30.9, §30.10) and are **in no seeded bundle** (a migration grants them: Senior Ops at their hub, Platform Admin at every hub); **two keys are new**, one for availability and one for the lift. The data scope of `RiderIdentity` is [data-scope-registry.md](../../contracts/data-scope-registry.md), whose row gains the new writes. Negative access at the five surfaces is each criterion's.

## 9. Settings — *pointer*

**None.** No duration, count or threshold governs an act here; **a missing value is therefore not a state of this feature.**

## 10. Errors — *pointer*

[errors-and-enums.md](../../contracts/errors-and-enums.md). **No code is proposed.** `VALIDATION_FAILED`, `HUB_SCOPE_VIOLATION`, `PERMISSION_DENIED`, `SELF_APPROVAL_FORBIDDEN`, `REASON_REQUIRED`, `REASON_NOT_ACTIVE`, `STATE_CONFLICT`, `RIDER_UNAVAILABLE`, `IDEMPOTENCY_KEY_CONFLICT`, `SESSION_INVALID` and `INVALID_CREDENTIALS` carry every refusal above. **Vocabularies proposed for approval (D-09-04):** a reason domain for a rider's rejection, the four suspension grounds as one enum shared with staff, and the termination reason of a session ended by a move to `INACTIVE` or `TEMPORARILY_UNAVAILABLE`.

## 11. Audit and side effects — *pointer*

[audit.md](../../contracts/audit.md) §5.6 and §5.6's own note: *rider onboarding emits nothing here (`OQ-089`)*. **Proposed codes (D-09-04):** `staff.rider.created` (ordinary: the maker half), `staff.rider.approved` and `staff.rider.rejected` (**enhanced**, both actors), `staff.rider.availability_set` (ordinary, the states either side), `staff.rider.suspended`, `staff.rider.reactivated` and `staff.rider.offboarded` (**enhanced**, §38.5 category 6), and one `auth.session.terminated` for each session an act ends. **No message is sent to a rider or to a vendor by any act here** (a rider is told nothing beyond a refused sign-in), and **no credential-delivery job is involved**, since a rider's enrolment grant is shown as a QR and never sent.

## 12. API operations — *pointer*

`createRiderIdentity`, `approveRiderIdentity`, `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider` — **not in [openapi.yaml](../../contracts/openapi.yaml) today**, and each a deliberate contract change the owner approves first (the plan's S9.4 and S9.12). Reused: `listRiders` (gains a status filter and the actors), `getRider` (the `ETag` every act takes as `If-Match`), `assignRider`, `dispatchManifest`, `registerRiderDevice`, `reregisterRiderDevice`, `revokeRiderDevice`, `initiateRunCustodyHandover` and `acceptRunCustodyHandover`. **Every required identifier has a producer**: the creation returns the rider's id, the roster finds a pending rider for an approver, and `getRider` gives the version.

---

## 13. Acceptance criteria

*§43.1 form. Every criterion cites its governing § and names its surface and test level.*

### `AC-RIDER-01` — creation lands unapproved and grants nothing

```text
Given Ops Staff of hub H1 holding staff.identity.create at H1,
When createRiderIdentity is called with a full name, an E.164 phone nobody holds and primary_hub_id H1,
Then a RiderIdentity exists with status PENDING_APPROVAL, created_by the caller, approved_by null, no PIN and no device,
And listRiders returns it with pin_established false and has_active_device false,
And registerRiderDevice for it is refused with STATE_CONFLICT and assignRider naming it is refused with RIDER_UNAVAILABLE,
And staff.rider.created is written at ordinary level, recording the maker.
```
**Governs:** §30.8, §30.2 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-RIDER-02` — creation accepts no PIN, device, status or approver

```text
Given Ops Staff holding staff.identity.create,
When createRiderIdentity is called with a body that also names pin, status, registered_device_id, created_by or approved_by (one at a time),
Then each call is refused with VALIDATION_FAILED naming the property and nothing is written,
And the request schema declares additionalProperties false and has no such property,
And a phone in the range the fixtures use is refused with VALIDATION_FAILED.
```
**Governs:** §11.2 (the registering officer never chooses the PIN), engineering-standards §2.1 · **Surface:** API, contract · **Test level:** contract, integration

### `AC-RIDER-03` — creation is own-hub for Ops Staff and Senior Ops and every hub for a Platform Admin

```text
Given Ops Staff of hub H1 and a Platform Admin whose grant reaches every hub,
When Ops Staff names hub H2 in createRiderIdentity,
Then the call is refused with HUB_SCOPE_VIOLATION and nothing is written,
And when the Platform Admin names H2, the rider is created with primary_hub_id H2.
```
**Governs:** §30.8, permissions §5 and §7 · **Surface:** API · **Test level:** integration

### `AC-RIDER-04` — a creator below tier P cannot decide their own record

```text
Given a RiderIdentity in PENDING_APPROVAL created by a Senior Ops of H1 whose grant is at tier S,
When that Senior Ops calls approveRiderIdentity with the version they read,
Then the call is refused with SELF_APPROVAL_FORBIDDEN and the rider is still PENDING_APPROVAL,
And when a second Senior Ops of H1 calls it the rider becomes ACTIVE,
And when the creator was Ops Staff, their call is refused with PERMISSION_DENIED because they hold no approval,
And the database refuses the same decision by any other writer.
```
**Governs:** §30.8, §11.6, permissions §6 · **Surface:** API, database · **Test level:** integration

### `AC-RIDER-05` — a Platform Admin may decide a record they made

```text
Given a RiderIdentity in PENDING_APPROVAL created by a Platform Admin,
When the same Platform Admin calls approveRiderIdentity with approved true, and, on another rider, with approved false and a reason,
Then both decisions are accepted, because the acting grant is at tier P,
And each event records both actors, who are then one identity.
```
**Governs:** permissions §6 (the decision of 25 October 2026), §30.8 · **Surface:** API · **Test level:** integration

### `AC-RIDER-06` — approval activates the rider and issues nothing

```text
Given a RiderIdentity in PENDING_APPROVAL and a Senior Ops of its hub who is not its creator,
When approveRiderIdentity is called with approved true and the current If-Match,
Then status reads ACTIVE, approved_by and the moment of the decision are recorded,
And staff.rider.approved is written as an enhanced event carrying both actors,
And no PIN, device, session, setup grant, delivery job or message exists for the rider,
And the rider is not authentication-ready until the existing binding and enrolment complete,
And assignRider can now name the rider for a manifest of its hub.
```
**Governs:** §30.8, §30.2, domain-model §6.8 (authentication readiness) · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-RIDER-07` — rejection is reasoned, terminal and queryable, and releases the phone

```text
Given a RiderIdentity in PENDING_APPROVAL,
When approveRiderIdentity is called with approved false and no reason,
Then the call is refused with REASON_REQUIRED and the rider stays pending,
And when it is called with a reason_code of the rider-profile-rejection domain, status reads REJECTED (terminal), staff.rider.rejected is written as an enhanced event with the reason, and getRider still returns the record,
And an unknown, retired or foreign-domain code is refused with REASON_NOT_ACTIVE,
And createRiderIdentity with the same phone then succeeds.
```
**Governs:** §30.8, domain-model §3.9, staff-authentication §5.7 (the same rule for staff) · **Surface:** API · **Test level:** integration

### `AC-RIDER-08` — a decision on a record not pending, or on a stale version, is `STATE_CONFLICT`

```text
Given a RiderIdentity that is ACTIVE or REJECTED, and a PENDING_APPROVAL one whose version has moved,
When approveRiderIdentity is called with a missing, stale or current version on the decided record, or with a stale version on the pending one, or by a second approver after the first,
Then each call is refused with STATE_CONFLICT and nothing is written,
And the record has been decided once.
```
**Governs:** state-machines §27 (task S9.2), staff-authentication §5.6 · **Surface:** API · **Test level:** integration

### `AC-RIDER-09` — a phone held by a live rider or an ad-hoc sender is refused at creation

```text
Given a rider whose status is not REJECTED holding a phone, and an ad-hoc sender holding another,
When createRiderIdentity is called with either phone in any spelling that normalises to the same E.164 number,
Then each call is refused with VALIDATION_FAILED and nothing is written,
And two creations of one phone made at once make one rider.
```
**Governs:** §30.2, rider-authentication §5.3, domain-model §6.8 · **Surface:** API, database · **Test level:** integration

### `AC-RIDER-10` — a pending or rejected rider cannot be assigned, bound or signed in

```text
Given a RiderIdentity in PENDING_APPROVAL and one in REJECTED,
When assignRider names each for a manifest of its hub, registerRiderDevice is called for each, and a sign-in is attempted for each phone,
Then assignRider is refused with RIDER_UNAVAILABLE, registerRiderDevice with STATE_CONFLICT,
And the sign-in is answered exactly as for a phone no rider holds and nothing is counted.
```
**Governs:** §30.2, rider-authentication §5.3 · **Surface:** API · **Test level:** integration

### `AC-RIDER-11` — a retry of the creation makes one rider

```text
Given createRiderIdentity called with an Idempotency-Key,
When the same request is retried under the same key, and then a different body is sent under it,
Then the retry replays the first answer and makes no second rider,
And the different body is refused with IDEMPOTENCY_KEY_CONFLICT.
```
**Governs:** the idempotency convention of `createStaffIdentity` (SLICE-000), plan §6 · **Surface:** API · **Test level:** integration

### `AC-RIDER-12` — an approver finds the record and its version from the server

```text
Given a RiderIdentity in PENDING_APPROVAL made by another officer,
When Senior Ops, in a new session, calls listRiders with the status PENDING_APPROVAL and then getRider,
Then the list returns it among the riders of the officer's hubs only,
And getRider returns the status, created_by with its name and an ETag, which is the If-Match approveRiderIdentity takes and which moves when the status moves,
And no PIN, key or credential is represented.
```
**Governs:** staff-authentication §5.6, domain-model §6.8, §30.8 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-RIDER-13` — only staff holding the rider's keys reach a rider's record or acts

```text
Given a Vendor session, a Rider session, a staff member holding neither dispatch.read nor the act's key, and a Senior Ops of another hub,
When each calls createRiderIdentity, approveRiderIdentity, listRiders or getRider,
Then a Vendor, a Rider and a staff member without the key are refused with PERMISSION_DENIED,
And the Senior Ops of another hub who names a record is refused with HUB_SCOPE_VIOLATION,
And no refusal discloses whether the record exists to a caller who may not know.
```
**Governs:** §37.3, [engineering-standards.md](../../standards/engineering-standards.md) §3.1 · **Surface:** API · **Test level:** integration (the five surfaces)

### `AC-RIDER-14` — a status change to `INACTIVE`, `TEMPORARILY_UNAVAILABLE` or `SUSPENDED` ends the rider's session in the same transaction

```text
Given a rider with a live session and a valid access token,
When an authorised officer sets the rider's status to INACTIVE, to TEMPORARILY_UNAVAILABLE or to SUSPENDED,
Then every live session of that rider is terminated in the same transaction as the status change,
And the rider's next API call returns 401 SESSION_INVALID,
And no later sign-in succeeds while the status stands.
```
**Governs:** [IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433) (the obligation), rider-authentication §5.4, SECURITY_DESIGN §15.3 · **Surface:** API, database · **Test level:** integration

### `AC-RIDER-15` — availability is set by Ops Staff, Senior Ops and Platform Admin at their hubs, and restores no session

```text
Given Ops Staff of H1 and an ACTIVE rider of H1,
When setRiderAvailability sets it TEMPORARILY_UNAVAILABLE and later ACTIVE, each on the current version,
Then both are accepted, the roster shows each state, and the second restores no session,
And staff.rider.availability_set is written with the states either side,
And Ops Staff of H2 is refused with HUB_SCOPE_VIOLATION and a Platform Admin is accepted at any hub.
```
**Governs:** §30.6, §30.4 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-RIDER-16` — availability moves only among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE`

```text
Given riders in PENDING_APPROVAL, REJECTED, SUSPENDED and OFFBOARDED,
When setRiderAvailability is called on each, and a status outside the three is named,
Then the first four calls are refused with STATE_CONFLICT and the last with VALIDATION_FAILED,
And nothing is written and no session is touched.
```
**Governs:** state-machines §27 (task S9.2) · **Surface:** API, database · **Test level:** integration

### `AC-RIDER-17` — an unavailable rider cannot be assigned, dispatched or signed in

```text
Given riders that are INACTIVE, TEMPORARILY_UNAVAILABLE and SUSPENDED,
When assignRider and dispatchManifest name each, and a sign-in with a valid signature is tried,
Then assignment and dispatch are refused with RIDER_UNAVAILABLE,
And the sign-in is refused with INVALID_CREDENTIALS, nothing is counted, and the answer discloses neither the status nor the roster.
```
**Governs:** §30.2, §30.6, rider-authentication §5.3 and §5.4 · **Surface:** API · **Test level:** integration

### `AC-RIDER-18` — suspension cites one of four grounds and a reason

```text
Given an ACTIVE rider of H1 and a Senior Ops of H1,
When suspendRider is called with a grounds value among the four of §30.9 and a reason,
Then status reads SUSPENDED, the session ends with SUSPENDED, the device binding is kept,
And staff.rider.suspended is written as an enhanced event with the grounds category and the reason,
And a grounds value outside the four is refused with VALIDATION_FAILED and a missing reason with REASON_REQUIRED, before the record is read,
And a Platform Admin may suspend at any hub and Ops Staff are refused with PERMISSION_DENIED.
```
**Governs:** §30.9, §29.6 (the same structure), permissions §7 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-RIDER-19` — a suspension never refuses the recording of what the rider holds

```text
Given a rider with a pickup run in progress holding collected parcels,
When Senior Ops suspends the rider, and, on another such rider, offboards them,
Then each act is accepted and the record says that the rider holds a run in progress,
And Ops opens a run custody handover on that run and a replacement rider accepts it with the existing operations, and custody moves only then,
And no source of the pickup, fleet or hub domains reads the rider's standing to refuse a record of goods Melarc holds (a tripwire names the file that does).
```
**Governs:** §30.9, §30.7, state-machines §4.1 · **Surface:** API · **Test level:** integration, tripwire

### `AC-RIDER-20` — reactivation restores no session and needs a reason

```text
Given a SUSPENDED rider,
When reactivateRider is called without a reason, and then with one by the authority D-09-07 settles,
Then the first is refused with REASON_REQUIRED, and the second makes the rider ACTIVE, issues no session and writes staff.rider.reactivated,
And the rider signs in afresh on its bound handset,
And a caller without the authority is refused and an ACTIVE rider is refused with STATE_CONFLICT.
```
**Governs:** state-machines §13.3 (reactivation restores no session), §30.9, credential-recovery §5.7 (a rider never recovers by a link) · **Surface:** API · **Test level:** integration

### `AC-RIDER-21` — offboarding is reasoned, immediate, terminal and not maker-checker

```text
Given a rider that is ACTIVE, INACTIVE, TEMPORARILY_UNAVAILABLE or SUSPENDED, and a Senior Ops of its hub,
When offboardRider is called with a reason,
Then status reads OFFBOARDED at once, no second approver is needed, and staff.rider.offboarded is written as an enhanced event with the reason,
And a call with no reason is refused with REASON_REQUIRED, Ops Staff with PERMISSION_DENIED and a Senior Ops of another hub with HUB_SCOPE_VIOLATION, while a Platform Admin is accepted at any hub,
And no record is deleted and no history is lost.
```
**Governs:** §30.10, §30.9, state-machines §13.3, permissions §7 · **Surface:** API, Melarc Ops · **Test level:** integration

### `AC-RIDER-22` — offboarding ends the sessions and the device binding

```text
Given a rider with a live session, an ACTIVE device and a PENDING enrolment grant,
When offboardRider is accepted,
Then in the same transaction every live session ends with OFFBOARDED, the ACTIVE device ends REVOKED and the PENDING grant ends SUPERSEDED,
And a later registerRiderDevice or reregisterRiderDevice is refused with STATE_CONFLICT and a sign-in is answered as for a wrong credential,
And the device and PIN records are kept as history.
```
**Governs:** §30.10, domain-model §6.8 (`RegisteredDevice`) · **Surface:** API, database · **Test level:** integration

### `AC-RIDER-23` — every other pair of a status and an act is `STATE_CONFLICT`

```text
Given a rider in each status,
When each act that the machine does not allow from that status is called (suspend a SUSPENDED, OFFBOARDED, PENDING_APPROVAL or REJECTED rider; reactivate any but a SUSPENDED one; offboard a PENDING_APPROVAL, REJECTED or OFFBOARDED one),
Then each call is refused with STATE_CONFLICT, nothing is written and no session is touched,
And the database refuses each pair for any writer, proved by a test written against the table.
```
**Governs:** state-machines §27 (task S9.2), [engineering-standards.md](../../standards/engineering-standards.md) §3 · **Surface:** API, database · **Test level:** integration

### `AC-RIDER-24` — the standing acts are served to the holders of their key, at their hubs only

```text
Given Ops Staff, Senior Ops and Platform Admin of H1, a Senior Ops of H2, a Finance user, a Vendor session and a Rider session,
When each calls setRiderAvailability, suspendRider, reactivateRider and offboardRider on a rider of H1,
Then each act is accepted only for the holders of its key whose grant reaches H1, and is otherwise refused with PERMISSION_DENIED or HUB_SCOPE_VIOLATION,
And a Vendor and a Rider are refused every act,
And the table of who may do what is the test's own, derived from the catalogue and not from a role's name.
```
**Governs:** permissions §7, §5, [engineering-standards.md](../../standards/engineering-standards.md) §7 · **Surface:** API · **Test level:** integration (the five surfaces)

### `AC-RIDER-25` — a stale version, or two officers at once, has one winner

```text
Given two officers acting on one rider on the same version (a suspension and an offboarding; two availability changes),
When both calls are made at once,
Then exactly one is accepted and the other is refused with STATE_CONFLICT,
And no deadlock occurs, and the rider is in one resulting status with one set of ended sessions and one event for each accepted act.
```
**Governs:** SECURITY_DESIGN §13.10a (the lock order), staff-authentication §5.6 · **Surface:** database · **Test level:** integration (the alone project)

### `AC-RIDER-26` — a sign-in racing a status change never leaves a live session for a rider who may not have one

```text
Given a rider whose handset signs in while an officer suspends the rider, makes the rider inactive or unavailable, or offboards the rider,
When both run on two real connections, in both orders,
Then either the sign-in commits first and the act ends its session in the same transaction as the status, or the act commits first and the sign-in is refused,
And no live session ever stands against a status that forbids one.
```
**Governs:** SECURITY_DESIGN §13.10a, rider-authentication §5.4 · **Surface:** database · **Test level:** integration (the alone project)

### `AC-RIDER-27` — nothing secret appears at the five surfaces

```text
Given the acts of this feature,
When their answers, audit events, outbox rows, logs, metrics and exports are read, with a planted PIN, key and phone in the test data,
Then none carries a PIN, a public key, a challenge, a token or a credential,
And a rider's phone appears only where the registry allows it,
And a Vendor or Rider session reads no event of these acts.
```
**Governs:** §38.2, §37.6, [engineering-standards.md](../../standards/engineering-standards.md) §3.1 · **Surface:** API, audit, logs · **Test level:** integration (the five surfaces)

---

## 14. Unresolved requirements

| ID | What is missing | What it blocks |
|---|---|---|
| **D-09-02** | **How a rider's approval is represented.** The status has five values and none is pending (`OQ-089`). The plan recommends adding `PENDING_APPROVAL` and `REJECTED` to the one status, as a staff profile has, and replacing the unique index of the phone so that a rejection releases it | Milestone A |
| **D-09-03**, **D-09-04** | The keys of the availability and the lift, the grants, and the vocabularies (the rejection reason domain, the suspension grounds, the termination reason of an inactive rider, the audit codes) | Milestones A and B |
| **D-09-05** | **Whether `TEMPORARILY_UNAVAILABLE` ends a live session.** The sign-in refuses it, [§5.4](rider-authentication.md) names `INACTIVE` and `SUSPENDED` only, and a session otherwise outlives a status the sign-in refuses. The plan recommends that every move out of `ACTIVE` ends it | Milestone B |
| **D-09-06** | **Goods in a rider's hands when a status changes.** The plan recommends that no act is refused for them and that the existing custody handover stays Ops's act | Milestone B |
| **D-09-07** | **Who may lift a suspension.** The state machine says *the same authority* (hub Senior Ops, a Platform Admin where privileged); the vendor's lift is *symmetric or higher* | Milestone B |
| **D-09-13** | The ad-hoc sender's side of the phone rule: a sender created with a rider's phone. Refused at the rider's creation only, in this slice | Milestone A |
| — | **An offboarded rider's phone stays reserved**, and no document says how a person who returns is taken on again. Not specified, not built | — |
| — | **The offboarded rider's device ends `REVOKED`.** §30.10 says *access and credentials are revoked immediately*; a PIN and a key cannot be erased (the generation never moves back), so this feature reads it as the status, the ended sessions and the ended device. **A reading for the owner to confirm with the table** (S9.12) | Milestone B |
| — | **What distinguishes `INACTIVE` from `TEMPORARILY_UNAVAILABLE`** is stated nowhere: §30.6 names *active, available, unavailable* and the contract five values. The plan gives them the same effects and a different label on the roster | Milestone B |
| — | What the Rider app says to a rider who is refused ([rider-android.md](../../surfaces/rider-android.md) tells an inactive rider to contact Ops); the API answers every case alike | `SLICE-016` |
| D-09-12 | A rider's employment, service-area, shift and training fields, and the correction of a name, phone or hub | — |

## 15. Related documents

- [rider-authentication.md](rider-authentication.md) — owns the device, the PIN, the sign-in and the refusals this feature relies on
- [staff-administration.md](staff-administration.md) — the same acts for staff, and the bundle change
- [credential-recovery.md](credential-recovery.md) — a rider never recovers by a link (§5.7)
- [pickup-manifest.md](../pickup/pickup-manifest.md) — the assignment and the custody handover a suspension meets
- [`SLICE-009`](../../delivery/slices/SLICE-009.md) and [its plan](../../delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md)

## 16. Implementation status

| Surface | Status | Gap |
|---|---|---|
| Backend and database | ⚪ not built | No operation, no write path, no machine and no grant exists for any act here; the roster, the device acts and the sign-in are built (`SLICE-000`) |
| Melarc Ops | ⚪ not built | The roster and a rider's record exist; no page for a new rider, a decision, an availability change, a suspension, a reactivation or an offboarding |
| Melarc Rider | ⚪ not built | The enrolment and sign-in are built at API level (`SLICE-000`); the screens are `SLICE-016`'s |
| Melarc Vendor | N/A | A vendor is a party to nothing here |
