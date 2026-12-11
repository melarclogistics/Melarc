# Staff administration — standing and bundle change

> **Status:** DRAFT SPECIFICATION — written 4 December 2026 with `SLICE-009`; implementation status is stated at §16
> **Domain:** identity
> **Owns:** the behaviour and acceptance criteria of what happens to a staff member after the profile exists: suspension, reactivation and offboarding (the authority, the tiering, and everything an offboarding must end), the retirement of the two bootstrap administrators, and the change of a staff member's role bundle by proposal and approval
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §30.3, §30.8 to §30.10, §11.6, §37.3, §38.5
> **Slice:** `SLICE-009`, Milestones C and D

> **Link paths in this document use `../../`** — correct from `features/identity/<name>.md`.

## 1. Purpose and scope

`SLICE-000` made a staff profile, approved it and let the person sign in. **It built no way to stop them, to retire them or to change what they may do**, and it recorded five debts for the slice that does ([IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433)). This feature pays the staff half of them: **suspension and reactivation** (§30.9), **offboarding** (§30.10), including the transaction that must leave **no recovery link, setup grant, delivery job, trusted browser or session behind**, **the retirement of a bootstrap administrator** only against two proven successors, and **the bundle change** that §30.3 requires and §30.8 does not reach.

**In scope:** `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`, `proposeBundleChange`, `approveBundleChange` and one read of a person's bundle changes (the *permission-review history*); and, since D-09-22 (designed and approved 8 December 2026), **the link to a first authenticator** that makes a bundle change possible for a person who has none: `enrolStaffMfa`, and the link page's `checkMfaFirstEnrolmentLink` and `beginMfaFirstEnrolment`.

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
| Melarc Ops | **Hub Senior Ops**, Platform Admin | **Send the link to a first authenticator** to a person in a role that signs in without one, who has a password and none (D-09-22) | `staff.mfa.enrol` — own hub · all hubs |
| Melarc Ops | Holders of `staff.read` | Read a staff record, its version and its review history | `staff.read` |
| Melarc Staff | the person | **Opens the link to a first authenticator** sent to their work email, proves it is them with their current password and sets the authenticator up with a code (D-09-22). Nothing else here: a suspended or offboarded person is refused at sign-in as a wrong password is, and their sessions end with the act | the link and their password |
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

*As built (Milestone D, 5 December 2026; contract 5.137.0, migrations `0167` to `0169`; [state-machines.md](../../contracts/state-machines.md) §28):* **a decision names the exact proposal and carries the version of the record the checker read** (`bundle_change_id` and `If-Match`; a proposal that has been decided or replaced, and a record that has moved, are `STATE_CONFLICT`, and the checker reads again and decides again on purpose); **the decision carries no bundle**, and the bundle that takes effect is the one the proposal recorded; **the proposer decides only where the deciding grant is at tier P**, and a privileged bundle on either side needs a Platform Admin for an approval and for a refusal alike (the operation's tier, asked before the body is read); **an approval is one transaction** (the decision, the person's bundle, the end of every live session of theirs with `AUTHORITY_CHANGED` and the audit events) **and cannot be applied twice**; **a change that takes administrator authority from the last active administrator is refused as an offboarding of one is** (the lock on the set of administrators, then the person's: `last_platform_admin`; since 7 December 2026 another administrator counts only if they can sign in, `ACTIVE`, a password set and a proved authenticator, the Product Owner's ruling on the slice's findings, migration `0177`); and **nobody proposes or decides a change on their own account: not enabled, because no source says it may be (D-09-21, decided 6 December 2026: it stays refused)**. The notes of a proposal and a decision are on their audit events and nowhere else; the history carries a code and a label.

*As corrected (the review of 6 December 2026, finding 1, contract 5.138.0, migration `0170`; **D-09-22 is decided (6 December 2026)**):* **a role that needs an authenticator is given only to a person who already holds a proven one.** A proposal and an approval into a privileged bundle for a person with no `ACTIVE` factor are `STATE_CONFLICT` with the rule `authenticator_required`, before anything is written: no proposal is made, or the approval changes no bundle, ends no session and leaves the proposal open. Without it a person who had set a password in an ordinary role would be promoted, signed out, and left with a password that leads to a second step they can never take (initial setup needs a credential of generation zero, a reset needs a factor or an unfinished reset, a recovery leaves factors alone). **The Product Owner decided on 6 December 2026 (D-09-22) that an already-credentialed person's first authenticator is enrolled by a new act, and approved its design on 8 December 2026 (below)**; a person who held a privileged role and was moved down keeps their authenticator and can be moved back up. **The reason of a proposal is held by the table (finding 8):** of the proposal's domain, active and permitted for it when it is proposed (the application answers first); a reason retired afterwards changes neither a decision nor the words of the history.

*As built (D-09-22, the Product Owner's design of 8 December 2026: "a Platform Admin and Senior Ops in their respective hub" send it; the person proves it with the link, their current password and a code; the act has its own key; contract 5.150.0, migrations `0184` to `0186`; its words approved by the owner the same day):* **the link to a first authenticator** (`enrolStaffMfa`). A Senior Ops for a person of their own hub, or a Platform Admin for a person of any hub (`staff.mfa.enrol`, granted by `0186` by addition), sends an `ACTIVE` person in a role that signs in without an authenticator, who has a password and holds no `ACTIVE` factor (the record says so: `StaffIdentity.mfa_first_enrolment_state` `ELIGIBLE`), the link to a first one, with a reason of the `STAFF_MFA_ENROLMENT` domain, on the version the officer read. **It issues one `MFA_FIRST_ENROLMENT` setup grant, its message goes to the person's verified work email and nowhere else, and the answer carries no grant, token or link**; nothing else about the person changes (no factor, no session, no role), and a second send while the link is usable sends nothing new. **The person proves it is them with the link and their current password** (`beginMfaFirstEnrolment`, the page `/setup/authenticator`): the mailbox alone can already reset a password, so the link alone would let whoever reads it attach an authenticator to an account about to be given more. The password is checked as the sign-in checks it: a wrong one is counted toward the sign-in's lock and refused as `INVALID_CREDENTIALS` with the link still usable, and a lock is never told apart from a wrong password. The right one spends the link and provisions a `PENDING` factor and its continuation, and **a code from the new authenticator proves it** (`completeMfaEnrolment`, as for everyone). No session is issued and the person's sessions stay as they are: the sign-in asks for a code by the role, so they sign in as they did until a role that needs one is given. **Once the factor is `ACTIVE`, a role that needs an authenticator can be given** (`authenticator_required` admits it), and the refusal of that rule points to the act.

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
| A decision on a proposal that is no longer the person's open one, or on a stale version, or on a person who is no longer `ACTIVE` | Refused — `STATE_CONFLICT`; nothing is written |
| A proposal or a decision on the officer's own account (any spelling of their identifier), a Platform Admin included | Refused — `STATE_CONFLICT`, the rule `act_on_oneself` (**not enabled: the Product Owner decided on 6 December 2026, D-09-21, that it stays refused**) |
| A change from a bundle that makes an administrator to one that does not, when no other administrator can sign in (`ACTIVE`, a password set and a proved authenticator: the Product Owner's ruling of 7 December 2026) | Refused — `STATE_CONFLICT`, the rule `last_platform_admin` (an approval only: a refusal changes no one's authority) |
| The proposer approves, below tier P | Refused — `SELF_APPROVAL_FORBIDDEN` |
| A privileged bundle on either side, approved by a Senior Ops | Refused — `INSUFFICIENT_AUTHORITY` |
| A role that needs an authenticator, proposed or approved for a person who holds no `ACTIVE` one | Refused — `STATE_CONFLICT`, the rule `authenticator_required`, before anything is written; its words point to the link to a first authenticator (D-09-22) |
| The link to a first authenticator sent by Ops Staff; by a Senior Ops for a person of another hub, or of none | Refused — `PERMISSION_DENIED`; `HUB_SCOPE_VIOLATION` |
| The link sent to oneself; to a person who is not `ACTIVE`, in a role that needs an authenticator, with no password or with an `ACTIVE` factor; on a stale version; with no reason or another act's | Refused — `STATE_CONFLICT` (the rule `act_on_oneself` for oneself); `REASON_REQUIRED`; `REASON_NOT_ACTIVE`; nothing is written |
| The link opened with a wrong password, or by a person the sign-in has locked | Refused — `INVALID_CREDENTIALS`, counted toward the lock; the link stays usable |
| A link that is expired, used or replaced, or whose person has changed since it was sent (suspended, offboarded, an `ACTIVE` factor now) | Refused — `SETUP_GRANT_INVALID`, one error whichever it is. A password changed since (a recovery) is no bar: the password asked is the one the person holds now |
| A cancellation | **Does not apply**: a proposal is refused by `approved: false`, and an act of standing is reversed by reactivation |

### 5.4 What this feature must never do

- **Never leave a session, a trusted browser, a recovery request, a setup grant or a pending delivery job for an offboarded identity**, whichever of a completion and the offboarding commits first.
- **Never let a recovery lift a suspension, and never let a reactivation restore a session or a trusted browser.**
- **Never offboard a bootstrap administrator against fewer than two proven successors**, and never count a bootstrap identity, a non-Platform-Admin, an unapproved profile or an unproven sign-in as a successor.
- **Never delete or rewrite history**: an offboarded identity's record, its events and its approval trail stay.
- **Never change a person's bundle without ending their sessions**, and never let an approver change the bundle they approve.
- **Never decide a tier by a role's name or a bundle's name**: a privileged target is the bundle's flag.
- **Never let one act imply another**: a suspension is not an offboarding, a proposal is not an assignment, and neither moves a credential.
- **Never show the link to a first authenticator to the officer who sends it, and never let the link alone begin an enrolment**: the person's current password, and then a code, are asked too.

## 6. Entities — *pointer*

`StaffIdentity` is at [domain-model.md](../../contracts/domain-model.md) §6.8 and gains no field (its `permission_review_history` is the read of §5.2). **A bundle change is the table `bundle_change`** (Milestone D, migration `0167`; [domain-model.md](../../contracts/domain-model.md) §6.8.2): one human decision on one person's bundle, at most one `PROPOSED` for a person, decided once and never edited. `RoleBundle` is at the model's §6.9 and is changed by no operation of this slice.

## 7. States — *pointer*

[state-machines.md](../../contracts/state-machines.md) §13.3, **signed**: `PENDING_APPROVAL` · `ACTIVE` · `REJECTED` · `SUSPENDED` · `OFFBOARDED`; the transitions exercised here are `ACTIVE → SUSPENDED`, `SUSPENDED → ACTIVE` and `ACTIVE`/`SUSPENDED → OFFBOARDED`, and every other pair of an act and a status is `STATE_CONFLICT`. The `BundleChange` states `PROPOSED` · `APPROVED` · `REJECTED` are written by task S9.26 as a table for the Product Owner's review. The termination reasons `SUSPENDED`, `OFFBOARDED` and `AUTHORITY_CHANGED` exist (§13 of the same document).

## 8. Permissions — *pointer*

[permissions.md](../../contracts/permissions.md) §7 and §6. **`staff.suspension.create`, `staff.identity.offboard`, `permission.bundle.assign` and `permission.bundle.approve` existed in the catalogue and were held by no seeded bundle.** **Milestone C needs no new grant** (D-09-03, decided 4 December 2026): migration `0160` (Milestone B) granted `staff.suspension.create`, `staff.suspension.lift` (new) and `staff.identity.offboard` to Senior Ops at their hub and to the Platform Admin at every hub, and the same three keys serve the staff acts; the tier is read from the person's bundle. **Recorded by D-09-09 (c) and granted by migration `0169` (Milestone D):** `permission.bundle.assign` and `permission.bundle.approve` held by Senior Ops (at their hub) and Platform Admin (every hub) only, so that every holder can read the version the proposal needs; Ops Staff hold neither. **`staff.mfa.enrol` is new (D-09-22, 8 December 2026)**: Senior Ops at their hub (tier `S`) and the Platform Admin at every hub (tier `P`), granted by migration `0186` by addition and held by nobody else; the person it is sent to is never in a privileged bundle, so the act asks no `P` of the officer. The scope of `StaffIdentity` is [data-scope-registry.md](../../contracts/data-scope-registry.md).

## 9. Settings — *pointer*

**None.** No duration or threshold governs an act here (§30.9 fixes no maximum suspension).

## 10. Errors — *pointer*

[errors-and-enums.md](../../contracts/errors-and-enums.md). **No code is proposed.** `VALIDATION_FAILED`, `REASON_REQUIRED`, `INSUFFICIENT_AUTHORITY`, `PERMISSION_DENIED`, `HUB_SCOPE_VIOLATION`, `SELF_APPROVAL_FORBIDDEN`, `STATE_CONFLICT`, `RECOVERY_TOKEN_INVALID` and `SESSION_INVALID` carry every refusal above; the refusal of an offboarding against missing successors is `STATE_CONFLICT` with a rule that names the condition. **Rules (as built, [errors-and-enums.md](../../contracts/errors-and-enums.md) §5.3b):** `act_on_oneself`, `last_platform_admin`, `authenticator_required` and the five `bootstrap_successor_*`, each a `details.rule` of a `STATE_CONFLICT`. **The link to a first authenticator (D-09-22) adds no code:** its page refuses with `INVALID_CREDENTIALS` (a wrong password, or a locked account) and `SETUP_GRANT_INVALID` (a link that cannot be used), and the act with the codes above. **Vocabularies (D-09-04, approved by the Product Owner on 6 December 2026):** the four suspension grounds as one enum shared with riders, a reason domain for a bundle change, and (built) two causes for a trusted browser ended by a suspension and by an offboarding.

## 11. Audit and side effects — *pointer*

[audit.md](../../contracts/audit.md) §5.6. **Exist:** `staff.identity.suspended` and `staff.identity.offboarded` (enhanced), `permission.bundle.assign_requested` (ordinary) and `permission.bundle.assigned` (enhanced, both bundles by name), `auth.session.terminated`, `auth.trusted_browser.revoked` and `auth.bootstrap.succeeded`. **Added by Milestone C (5 December 2026; approved with D-09-04 on 6 December 2026):** `staff.identity.reactivated` (enhanced). **Added by Milestone D (5 December 2026; approved with D-09-04 on 6 December 2026):** `permission.bundle.change_refused` (**Enhanced**) for the checker's refusal of a proposal; and the approval writes one enhanced `auth.session.authority_revoked` for each session it ends, naming the bundle the session was issued from with its revision and reduction floor as they stand (the shape the writer holds that event to). **No message is sent to the person by any act here but one**, and no new asynchronous effect is introduced: the delivery jobs an offboarding cancels are the credential messages of [BACKGROUND_JOBS_AND_EVENTS.md](../../architecture/BACKGROUND_JOBS_AND_EVENTS.md). **The one (D-09-22):** the link to a first authenticator is a credential message of that kind (`MFA_FIRST_ENROLMENT`, e-mail only, to the verified work email), **whose words the Product Owner approved on 8 December 2026**. **Added by D-09-22:** `auth.mfa.enrolment_sent` (enhanced: the officer, the person, the reason, issued or coalesced), `auth.mfa.first_enrolment_begun` (enhanced: the person, the factor) and `auth.mfa.first_enrolment_refused` (a wrong password or a lock, with no actor, as a failed sign-in names none).

## 12. API operations — *pointer*

In [openapi.yaml](../../contracts/openapi.yaml) and **built (Milestone C, contract 5.135.0, 5 December 2026)**: `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity` (`POST /staff-identities/{id}/suspend`, `/reactivate`, `/offboard`, each on the `If-Match` of `getStaffIdentity`, answering the record and its new ETag). **Built (Milestone D, contract 5.137.0, 5 December 2026):** `proposeBundleChange` (`POST /staff-identities/{id}/bundle`), `approveBundleChange` (`POST /staff-identities/{id}/bundle/approve`, which now takes `bundle_change_id` and the `If-Match`) and the read of a person's bundle changes, `listStaffBundleChanges` (`GET /staff-identities/{id}/bundle-changes`, `staff.read`). **Built (D-09-22, contract 5.150.0, 8 December 2026):** `enrolStaffMfa` (`POST /ops/staff/{id}/mfa/enrol`, on the `If-Match` of `getStaffIdentity`, answering whether a link was issued or one was already on its way, and until when, and never the link), `checkMfaFirstEnrolmentLink` (`POST /auth/staff/setup/authenticator/check`, a read that spends nothing) and `beginMfaFirstEnrolment` (`POST /auth/staff/setup/authenticator/begin`, the link and the current password), and the field `StaffIdentity.mfa_first_enrolment_state`. Reused: `listStaffIdentities`, `getStaffIdentity` (the `ETag` every act takes as `If-Match`), `listAssignableStaffRoleBundles`, `requestCredentialRecovery`, `completeCredentialRecovery`, `recoverStaffCredential`, `completeMfaEnrolment`. **Every required identifier has a producer.**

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
*As built (5 December 2026):* **a completion that commits first replaces the credential, and that moves the record's version**, so the offboarding, which the officer sent on the version they read before it, is `STATE_CONFLICT` and is sent again on the new version; it then ends what is left (`alone/staff-standing-concurrency.db.test.ts`). The other order is as written. **What the officer is told is the same story** (decided 5 December 2026): an offboarding that did not complete because the profile changed says *"Offboarding was not completed. Reload the profile and confirm again."*; the person is still `ACTIVE` until an offboarding succeeds; the page keeps every standing act unavailable until a read of that profile succeeds (a reload that is started or that fails lifts nothing), keeps the reason the officer typed, and sends nothing again until the officer confirms again on the version of the fresh read; and if the other officer completed the offboarding first, the fresh read shows the person offboarded and offers no act. If the offboarding commits first, the old recovery link is unusable (the other order, as written).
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
*As built, corrected after the owner's review (5 December 2026; migration `0165`):* **a successor is a Platform Admin by both authorities of recovery** (`staff.mfa.reset` and `staff.credential.recover`, each at tier `P` and for all hubs; a person with one of them, or with either for their own hub alone, is no candidate); **"authentication-ready" also means not locked out at this moment** (the sign-in refuses a credential whose lock is in force; a lock that has run out is none); and **"a successful normal privileged MFA sign-in" is a consumed MFA challenge on the credential and the authenticator the person holds now** (a privileged session records neither, so a session from before a recovery or a reset is no proof). Cases: `staff-bootstrap-succession.db.test.ts` (a lock in force, a lock run out, a session only, a sign-in on a credential since replaced, a sign-in before the authenticator held now, a challenge never completed, five people who are nearly administrators) and the facts of `staff-standing-write-path.db.test.ts`. **The refusal still names the first condition that fewer than two meet, and the officer is told what that condition is, in words, never who the candidates are or anything of their credentials.**

### `AC-STAFFADM-13` — `auth.bootstrap.succeeded` is written once for each bootstrap identity retired, and neither is deleted

```text
Given two bootstrap identities and two proven successors,
When each bootstrap identity is offboarded in turn,
Then auth.bootstrap.succeeded is written once for each, as an enhanced event,
And both rows remain with status OFFBOARDED and their creation and approval events with the reserved system actor survive,
And the bootstrap resume mechanism refuses to operate for an offboarded identity.
```
**Governs:** MIGRATION_AND_SEEDING §3.4, [audit.md](../../contracts/audit.md) · **Surface:** API, database · **Test level:** integration
*As built (5 December 2026):* the retirement of both identities against the same two successors, the once-written event and the rows that stay are `staff-bootstrap-succession.db.test.ts`; **the resume's refusal of an offboarded identity is the existing function's** (`condition 2`, `reason=OFFBOARDED`, proved by `bootstrap-functions.db.test.ts`), which this milestone leaves as it is.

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
*As built, corrected after the owner's review (5 December 2026):* **an officer who is suspended or offboarded while a decision of theirs waits for the lock on the set of administrators or for the person's row is refused as the session it is (`SESSION_INVALID`) and the decision changes nothing, writes no event and reveals nothing of the person** (the acting session is judged again after the last lock; with three administrators, so that the last-administrator rule decides nothing), for the suspension, the offboarding and the reactivation, and for a rider's standing acts; the decision that is served first commits, and the suspension that follows changes nothing already done. **The rule about one's own account is about the account, not the text of the address**: the contract accepts an identifier in either case, and an officer is refused (`act_on_oneself`) whatever spelling of their own identifier the address carries. **What an act ends is counted on its event and recorded one by one in the events of the sessions, trusted browsers and setup grants themselves**, so that no person can be left with access by the number of sessions they accumulated (a staff member's sessions have no cap and end lazily; the audit writer lists at most 64 entries and 4096 bytes in a field). Proved by `alone/staff-standing-concurrency.db.test.ts`, `staff-suspension-routes.db.test.ts` and `staff-offboarding-routes.db.test.ts`.

### `AC-STAFFADM-16` — a proposal changes nothing

```text
Given an ACTIVE staff member with a live session and bundle B1 in force, and a Senior Ops,
When proposeBundleChange names an assignable bundle B2 with a reason code, on the version getStaffIdentity gave,
Then a BundleChange in PROPOSED is returned, its from_role_bundle_id read from the record and not sent,
And the person's bundle is still B1, their session continues and nothing is ended,
And permission.bundle.assign_requested is written at ordinary level.
```
**Governs:** [openapi.yaml](../../contracts/openapi.yaml) `proposeBundleChange`, §30.3 · **Surface:** API, Melarc Ops · **Test level:** integration
*As built (Milestone D, 5 December 2026):* the proposal is recorded against the bundle read under the person's lock, answers the `BundleChange` with both bundles and both officers **by name**, changes neither the bundle nor the person's version nor a session, and writes `permission.bundle.assign_requested` (ordinary) with the optional note, which is kept nowhere else. Proved by `bundle-change-routes.db.test.ts` and, for the table's own rules, `bundle-change-write-path.db.test.ts`.

### `AC-STAFFADM-17` — a proposal takes its version from the record, and one is open at a time

```text
Given an ACTIVE staff member,
When proposeBundleChange carries a stale or missing If-Match, and when a second proposal arrives while one is PROPOSED,
Then each call is refused with STATE_CONFLICT and nothing is written,
And the request schema has no origin bundle property.
```
**Governs:** openapi `BundleChangeProposal`, staff-authentication §5.6 · **Surface:** API, contract · **Test level:** integration
*As built:* a missing `If-Match` is `VALIDATION_FAILED` before the act begins (the contract declares the header, as for every act on a staff record) and a stale one is `STATE_CONFLICT`; the open proposal is held twice, by the person's lock and by a partial unique index; a body that names an origin or any field it must not is `VALIDATION_FAILED`. The race of two proposals at once is `alone/bundle-change-concurrency.db.test.ts`.

### `AC-STAFFADM-18` — the proposer cannot approve, a Platform Admin excepted

```text
Given a change proposed by a Senior Ops,
When that Senior Ops calls approveBundleChange, and then another Senior Ops of the hub does, and an Ops Staff member does,
Then the first is refused with SELF_APPROVAL_FORBIDDEN, the second is accepted, and the third is refused with PERMISSION_DENIED,
And a change proposed by a Platform Admin may be approved by the same Platform Admin, with both actors recorded as one identity.
```
**Governs:** permissions §6, openapi `approveBundleChange` · **Surface:** API · **Test level:** integration
*As built:* the refusal is `SELF_APPROVAL_FORBIDDEN` (`422`) for a refusal as for an approval, the exception is the tier of the acting grant and never a role's name, and **the table holds the same exclusion for every writer** (a trigger reads the decider's own grant). **That is the decision of one's own proposal; changing one's own account is a different rule and is not lifted by it** (D-09-21, decided 6 December 2026: it stays refused).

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
*As built:* one transaction records the decision, moves `role_bundle_id` (admitted by this approval and by nothing else), ends every live session of the person with `AUTHORITY_CHANGED` and writes `permission.bundle.assigned` (enhanced, both bundles by name, both actors) and one enhanced `auth.session.authority_revoked` for each session; if any part fails the old assignment stays (proved with an audit event the database refuses, and with a person who holds 150 sessions). A retry is `STATE_CONFLICT` and writes and ends nothing more, and a session issued after the commit carries the new bundle's snapshot. A trusted browser, the credential and the factor are not touched.

### `AC-STAFFADM-20` — a privileged bundle on either side needs a Platform Admin approver

```text
Given a change whose target bundle is privileged and another whose current bundle is privileged,
When a Senior Ops approves each,
Then each is refused with INSUFFICIENT_AUTHORITY and nothing changes, and a Platform Admin is accepted,
And the privileged flag is read from the bundle and never from its name.
```
**Governs:** permissions §7 (`permission.bundle.approve`), openapi `approveBundleChange` · **Surface:** API · **Test level:** integration
*As built:* the tier is the operation's (`bundle_change_either_side`), asked before the body is read and again under the lock, for an approval and a refusal alike; the flag is the bundle's `privileged` column, and a bundle called *Senior Ops* that is not privileged needs no Platform Admin while one called *Reports* that is does.

### `AC-STAFFADM-21` — a refused proposal changes nothing and stays on the record

```text
Given a PROPOSED change,
When approveBundleChange is called with approved false,
Then the change is REJECTED, the bundle and the sessions are untouched, and the record stays with both actors,
And a later proposal for the same person may be made.
```
**Governs:** openapi `BundleChangeApproval`, §30.3 · **Surface:** API · **Test level:** integration
*As built:* the refusal leaves the bundle and every session as they were, keeps the record with both actors, writes `permission.bundle.change_refused` (enhanced) and frees the one open slot.

### `AC-STAFFADM-22` — a proposal names an assignable bundle, for an `ACTIVE` identity

```text
Given staff who are SUSPENDED, PENDING_APPROVAL, REJECTED and OFFBOARDED, and an ACTIVE one,
When proposeBundleChange names a bundle that is not assignable to human staff (a fixed Rider or Vendor bundle), one that does not exist, or the one already in force,
Then each is refused with VALIDATION_FAILED and nothing is written,
And a proposal for any person who is not ACTIVE is refused with STATE_CONFLICT.
```
**Governs:** openapi `proposeBundleChange`, permissions §7 (`permission.assignable_bundle.read`) · **Surface:** API · **Test level:** integration
*As built:* a bundle that does not exist, a fixed Rider or Vendor bundle and the bundle in force are `VALIDATION_FAILED`; the reason is a code of the `BUNDLE_CHANGE` domain (`REASON_REQUIRED`, `REASON_NOT_ACTIVE`); a person who is not `ACTIVE` is `STATE_CONFLICT` for a proposal and for a decision.

### `AC-STAFFADM-23` — the permission-review history lists every proposal

```text
Given three changes of one person: one approved, one refused and one proposed,
When a holder of staff.read reads their bundle changes,
Then each is returned with its proposer, its decider (null while proposed), both bundles by name, its reason code and its moments,
And the read is scoped to the hubs of the caller's grant, is refused to Ops Staff, a Vendor and a Rider, and carries no credential.
```
**Governs:** §30.3, openapi `BundleChange` · **Surface:** API, Melarc Ops · **Test level:** integration
*As built:* `listStaffBundleChanges` reads every change of the person, newest first, in the caller's own context under `staff.read` (a person outside the caller's hubs is `HUB_SCOPE_VIOLATION`; Ops Staff, a Vendor and a Rider are refused), with both bundles, both officers and the reason by name, and **no free text and no credential** (one definer function; the officers' names are read under the capability of migration `0106`).

### `AC-STAFFADM-24` — every holder of the proposing key can read the version it needs

```text
Given the holders of permission.bundle.assign as D-09-09 settles them,
When each calls getStaffIdentity for a staff member of their hub,
Then each receives the record and its ETag, so that no holder of the key is left unable to read what the operation requires,
And a caller who does not hold the key is refused with PERMISSION_DENIED when it proposes.
```
**Governs:** [permissions.md](../../contracts/permissions.md) §7 (`permission.bundle.assign`: the recorded gap), openapi `proposeBundleChange` · **Surface:** API · **Test level:** integration
*As built:* `permission.bundle.assign` is held by Senior Ops and Platform Admin alone, both of which hold `staff.read` (a test reads the grants and asks every holder of the key for the version); Ops Staff hold neither key and are `PERMISSION_DENIED`.

### `AC-STAFFADM-25` — OWED: removing a permission from a bundle takes effect with no code change

```text
Given a bundle holding a permission,
When an approved bundle change removes that permission,
Then every live session issued from that bundle ends with AUTHORITY_CHANGED in the same transaction, and a session created after the edit is refused with PERMISSION_DENIED,
And no deployment or code change was required.
```
**Governs:** [IMPLEMENTATION_PLAN.md §4c](../../delivery/IMPLEMENTATION_PLAN.md#4c-what-slice-000-retired-and-who-owes-it-now--msc-dec-433), [permission-enforcement.md](permission-enforcement.md) §5.5 · **Surface:** API · **Test level:** integration · **Status:** **owed and not counted as evidenced.** No operation edits a bundle's contents, and how the API may reach the primitive that does (`melarc.change_role_bundle`, executable by the migration login alone) is the Product Owner's decision (D-09-10). The principle is proved today by `AC-SLICE-000-05` and `-06`.

### `AC-STAFFADM-26` — the link to a first authenticator is sent by an officer of the person's hub, and changes nothing else

```text
Given an ACTIVE staff member in a role that signs in without an authenticator, who has set a password and holds no ACTIVE factor,
When a Senior Ops of their hub, or a Platform Admin, sends them the link to a first authenticator with a reason, on the version they read,
Then one MFA_FIRST_ENROLMENT setup grant is issued, its message is queued to the person's verified work email only, and the answer carries no grant, token or link,
And no factor is created, no session ends and the role is unchanged, and a second send while the link is usable sends nothing new,
And the act is refused to Ops Staff (PERMISSION_DENIED), to a Senior Ops for a person of another hub or of none (HUB_SCOPE_VIOLATION), on the officer's own account (STATE_CONFLICT, the rule act_on_oneself), and for a person who is not ACTIVE, in a role that needs an authenticator, without a password or with an ACTIVE factor (STATE_CONFLICT), with nothing written.
```
**Governs:** D-09-22 (the Product Owner's design, 8 December 2026), [permissions.md](../../contracts/permissions.md) §7 (`staff.mfa.enrol`), openapi `enrolStaffMfa` · **Surface:** API, database, Melarc Ops · **Test level:** integration
*As built:* the act takes the person's identity lock first and reads the facts under it in the caller's own scope (migration `0185`'s arms, bound to the locked person and the exact shape of the act); the profile offers it only where `mfa_first_enrolment_state` is `ELIGIBLE` and the session holds the key, and the page has no place that could show the link.

### `AC-STAFFADM-27` — the person proves it is them with the link, their current password and a code

```text
Given a usable link to a first authenticator,
When the person opens it, the link is checked without being spent; and when they give their current password,
Then a wrong password is refused with INVALID_CREDENTIALS, is counted toward the sign-in's lock, and leaves the link usable; a locked account is refused the same way, the right password included,
And the right password spends the link and provisions a PENDING factor and its continuation, which a code from the authenticator makes ACTIVE,
And no session is issued and the person's sessions are as they were; the password asked is the one they hold now (after a recovery, the new one); and a link whose person was suspended or proved an authenticator since it was sent is refused with SETUP_GRANT_INVALID.
```
**Governs:** D-09-22, [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.9 (the setup grants), [staff-authentication.md](staff-authentication.md) §5.3 (the password check and the lock) · **Surface:** API, database, Melarc Ops · **Test level:** integration
*As built:* the password is checked by the sign-in's own derivation and lock (`StaffPasswordCheck`), and a refusal is committed with its audit event before the answer; the page keeps the password in its field until the server answers and hands the material over in memory to `/setup/mfa`.

### `AC-STAFFADM-28` — once the person holds an authenticator, a role that needs one can be given

```text
Given a person in a role that signs in without an authenticator, whose promotion to a role that needs one is refused with the rule authenticator_required,
When they set up a first authenticator from the link,
Then the same promotion is accepted, it ends their sessions with AUTHORITY_CHANGED as every approval does,
And they sign in with their password and a code from the authenticator they set up.
```
**Governs:** D-09-22, `AC-STAFFADM-19` · **Surface:** API, database, Melarc Ops · **Test level:** integration
*As built:* the refusal's words point to the act ("Send them an authenticator link from their profile first.", approved on 8 December 2026); the journey walks the whole way, from the refusal to the sign-in with a code.

---

## 14. Unresolved requirements

| ID | What is missing | What it blocks |
|---|---|---|
| **D-09-04** | The vocabularies: the four grounds (shared with riders), the two trusted-browser causes, the bundle-change reason domain, the audit codes (`staff.identity.reactivated`). **Approved by the owner on 6 December 2026** (built in Milestones B, C and D) | none |
| ~~**D-09-03**, **D-09-07**, **D-09-08**~~ | **Decided on 4 December 2026 and built in Milestone C**: the keys (reused, granted by `0160`), the lift (the suspension's own authority, from the target's bundle) and the refusal of an act on oneself and of the last active Platform Admin (`STATE_CONFLICT`, a rule that names it) | — |
| — | **Readings of Milestone C for the owner** (found by building it; each is in the contract and the code): a Platform Admin is told by its grants (**both** `staff.mfa.reset` and `staff.credential.recover`, each at tier `P` and for all hubs: corrected after the owner's review of 5 December 2026); a successor's sign-in is proved by a consumed MFA challenge on the credential and the authenticator held now (a privileged session cannot say which: corrected the same day); a suspended successor, or one whose credential is locked out now, does not count; the refusal names the first condition that fewer than two meet; the grounds and the reason are on the audit event and not on the staff record | the owner's review at Gate C |
| **D-09-09** | **What a bundle change is built as, recorded 5 December 2026 and built in Milestone D (local, uncommitted):** one open proposal per staff member; Senior Ops or Platform Admin propose within their scope (`permission.bundle.assign` held by them alone, which closes the reader gap); a Platform Admin approves where either bundle is privileged; the approval is bound to the exact proposal and the version the checker reviewed; an approval ends the affected person's sessions; **and a demotion that removes administrator authority uses the same administrator protection as an offboarding** (the lock on the set, then the identity's lock; refused with `last_platform_admin` when no other active administrator would remain) | Milestone D |
| **D-09-21** | **Whether an officer may propose or decide a change of their own role (a self-promotion), found by building Milestone D, 5 December 2026. Decided by the owner on 6 December 2026: keep it refused, as built.** [permissions.md](../../contracts/permissions.md) §6 separates the exclusion of the proposer (which a Platform Admin is excepted from) from a rule that a person may not act on themselves (*not lifted*: nobody resets their own authenticator), D-09-08 refuses a suspension or an offboarding of oneself, and **no source says anything of a bundle change whose person is the acting officer**. **Not enabled:** both acts are refused with `STATE_CONFLICT` and the rule `act_on_oneself`, and the table refuses it for every writer (`bundle_change_not_on_oneself`). *Options:* **keep it refused** (a Platform Admin who wants to step down is demoted by another; a Senior Ops is promoted on another's proposal); **allow a proposal on oneself and refuse only the decision** (a request is still judged by two people); **allow both below tier P** (never a Platform Admin, whose exception already lifts the proposer's exclusion). A Platform Admin who may propose and decide a change of their own role has no second person at all | decided 6 December 2026; nothing waits on it |
| **D-09-22** | **A first authenticator for a person who already has a password** (found by the review of 6 December 2026, finding 1). **Decided on 6 December 2026 (a new act); its design approved on 8 December 2026 and built the same day (`AC-STAFFADM-26` to `-28`)**: a Senior Ops for their hub or a Platform Admin sends the link (`staff.mfa.enrol`); the person proves it with the link, their current password and a code. **The words were approved by the owner on 8 December 2026**, with the order to commit, push and open its pull request: the reason (`MFA_ROLE_NEEDS_AUTHENTICATOR`, *A role that needs an authenticator is planned*), the e-mail, the act's page, the link page and the refusal `authenticator_required` | none |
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
| Backend and database | 🟡 Milestones C and D built and merged into main (PR #80, 6 December 2026), not yet walked | `suspendStaffIdentity`, `reactivateStaffIdentity` and `offboardStaffIdentity` (migrations `0163` and `0164`; the tests of `AC-STAFFADM-01` to `-15` are listed in [the plan](../../delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md#10-current-position)); **Milestone D: `proposeBundleChange`, `approveBundleChange` and `listStaffBundleChanges` (migrations `0167` to `0169`, contract 5.137.0; the tests of `AC-STAFFADM-16` to `-24` are listed in the plan)**; `AC-STAFFADM-25` stays owed (D-09-10, held). **D-09-22 (8 December 2026, on its pull request): `enrolStaffMfa`, `checkMfaFirstEnrolmentLink` and `beginMfaFirstEnrolment` (migrations `0184` to `0186`, contract 5.150.0; `AC-STAFFADM-26` to `-28`)** |
| Melarc Ops | 🟡 the *Standing* and *Authority* panels of the staff record built and merged into main (Milestones C and D), not yet walked by the owner (Gates C and D) | The staff list, the profile and its form exist; the three standing acts are the *Standing* panel's ([the surface](../../surfaces/ops-portal.md#staff-standing--slice-009-milestone-c)) and the proposal, the decision and the history of a change of role are the *Authority* panel's ([the surface](../../surfaces/ops-portal.md#staff-authority--slice-009-milestone-d)); the words were approved by the owner on 6 December 2026 (D-09-17). The close of the slice (the criteria's citation inventory, the races and negative access, the metrics and alerts) is in [the acceptance record](../../delivery/planning/SLICE-009-ACCEPTANCE.md) |
| Melarc Ops, the act of D-09-22 | 🟡 built (8 December 2026, on its pull request), its words approved by the owner the same day | *Send authenticator link* on the profile of a person who may be sent it, its page (`/admin/staff/{id}/mfa/enrol`), and the link page the person opens (`/setup/authenticator`), which hands the authenticator over to `/setup/mfa` |
| Melarc Staff (the person) | N/A | The person is refused at sign-in as a wrong password is; the link to a first authenticator is opened in the Ops Portal's pre-sign-in pages |
| Melarc Vendor, Melarc Rider | N/A | Parties to nothing here |
