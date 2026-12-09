# SLICE-009 local acceptance record (Gate E, S9.34)

**Status: not walked. The Product Owner decided on 7 December 2026 to skip the walk entirely (D-09-24 as amended that day); Gates A to E stay open until the owner decides them, and the record is not signed.** The scripts below stay as the map from each step to the tests that prove it, and the owner's column stays empty. This page was prepared as what the owner walks and signs: [SLICE-009.md](../slices/SLICE-009.md) §6 (the four scripts, one for each milestone) from a clean environment, with what to expect at each step and where the evidence of each step runs today. It states no more than the tests and the walk show, and it **signs nothing on the owner's behalf**: the walk of each gate and the release approval are the owner's (the owner approved the words below on 6 December 2026, and ordered the commit, the push and the merge of the same day). The Rider app is not part of this slice's build: its halves of the scripts (marked *(Rider app)*) are walked at API level, with the rider's own handset key, and are listed in section 4 among what is not claimed. **The slice has run on hosted CI**: it was merged into main on 6 December 2026 (PR #80), after the full manual run and then on main's push run, green on all three engines; the evidence below is the local, targeted evidence of the build and that hosted run, as the plan's [current position](SLICE-009-IMPLEMENTATION-PLAN.md#10-current-position) lists.

The tables of section 1 and the summary and table of section 2 are **made from the repository** by `scripts/slice-009-acceptance.ts` (`node scripts/slice-009-acceptance.ts --write` rewrites them; a test fails when they are not what it gives), so the kinds and the counts below cannot drift from the tests. The citation inventory behind them is `scripts/slice-009-citations.ts`: every criterion the slice defines is cited by a test that runs, but the one that section 4 names as owed. **A citation is an inventory, not a proof.**

## 1. The walk: the four demonstration scripts, from a clean environment

**Not walked (the Product Owner's decision of 7 December 2026, D-09-24 as amended): each row names the criteria it is made of and the tests that prove them, and the steps that need a second hub (A2, BE4, CE2, DE9: no second hub can be made until `SLICE-014`) are proved by those tests alone.** What follows is how a walk would be made, kept for the day the owner decides the gates.

The commands are [DEVELOPMENT.md](../../DEVELOPMENT.md)'s; this page names the sections and gives none, so that they cannot drift. A clean environment means a database that nothing has used.

1. **Make it clean** ([reset](../../DEVELOPMENT.md#8-reset-to-a-known-state)), then build, migrate, seed and run the bootstrap ([sections 4 and 5](../../DEVELOPMENT.md#4-build-and-migrate)) with the two custodians, and start the three processes; open the portal at `http://127.0.0.1:5172`. **The migrations of this slice (`0157` to `0170`, and the contract at 5.139.0) are applied by the owner's migrate step: no agent has applied them to the owner's local database.**
2. **The Ops legs** are walked in the Ops Portal by the people each script names: Ops Staff and a Senior Ops of one hub, a second Senior Ops of it, a Senior Ops of another hub and a Platform Admin (a maker is never their own checker, and the rules being proved are about who is who). The pages are *Riders*, *New rider* and the rider's record (the decision and the *Standing* panel), and *Staff* and a staff member's record (the *Standing* and *Authority* panels), under *People and access* ([the Ops surface](../../surfaces/ops-portal.md#rider-standing--slice-009-milestone-b)).
3. **The Rider legs** (marked *(Rider app)*) are walked **at API level, with the rider's own handset key**, by the integrated journeys (`pnpm run test:e2e`: the API handset test kit scans the enrolment QR the Ops screen draws, sets the PIN, signs in, starts the run and accepts a custody handover). The Rider app's screens are `SLICE-016`'s, and no screen of it exists to walk. **Every act of an officer is the real Ops workflow in a browser.**
4. **Nothing is delivered by message for a rider** (the officer shows the enrolment QR), and where a staff member's setup link and recovery link go is the worker's setup ([DEVELOPMENT.md section 5](../../DEVELOPMENT.md#5-run-the-applications)): with the real providers set up (since 6 December 2026: email through Resend, texts through Hubtel) they reach the person's real inbox or phone, and without them they reach the capture folder, in clear. "The person is sent a link" means the one or the other, as the run was set up; production delivery stays release gate G3's.
5. **A run in progress** (Milestone B) is made as `SLICE-001` makes one, and the rider starts it from the handset, so that the rider is responsible for a run in progress (no stop is worked, so none of the walk's steps claims that goods are held; the case of a stop collected, a suspension and a handover accepted with a count moving responsibility only on acceptance is run at the route level against a real PostgreSQL, `apps/api/test/database/rider-standing-run.db.test.ts`); the bootstrap administrators and their two successors (Milestone C) are made by the real flows (created, approved, a password set from the link, an authenticator enrolled, a sign-in made), as the journey makes them.
6. **Every word on the screens and every refusal was approved by the owner on 6 December 2026** (D-09-17), and so were the vocabularies (D-09-04): the rejection reasons, the four suspension grounds, the termination reasons, the trusted-browser causes `SUSPENDED` and `OFFBOARDED`, the three reasons of a bundle change and the audit codes.

Each row below gives the criteria it is made of and where each runs, and has a column for the result: **the owner writes it**.

### 1.1 Milestone A: rider onboarding

*Who:* Ops Staff and a Senior Ops of hub H1, a second Senior Ops of H1, a Senior Ops of hub H2 and a Platform Admin: five people. **One rider is carried through steps A1 to A5**, made in the portal and not by the fixture.

<!-- script-a:begin (written by scripts/slice-009-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| A1| Ops Staff of H1 opens *New rider* and gives the full name, the phone and the hub; one act makes the rider, `PENDING_APPROVAL`: it has no PIN, no device and no session, the roster shows it as awaiting approval, it can be neither assigned to a run nor bound to a handset, and nobody can sign in as it| `AC-RIDER-01` (database, browser, journey); `AC-RIDER-02` (database, screen, browser, journey); `AC-RIDER-03` (database, journey); `AC-RIDER-10` (database, journey)| |
| A2| Ops Staff cannot decide it (they hold no approval: `PERMISSION_DENIED`), and Senior Ops of H2 cannot (another hub: `HUB_SCOPE_VIOLATION`)| `AC-RIDER-04` (database, journey); `AC-RIDER-13` (database, journey)| |
| A3| Senior Ops of H1, in another browser after a reload, finds the rider in the roster’s *awaiting approval* view: the record is read from the server with its status and its version and, because Senior Ops may decide it, who made it (Ops Staff reading the same record see its status and not the officers); they approve, and the rider is `ACTIVE` and nothing else exists: no PIN, no device, no session, no message| `AC-RIDER-06` (database, screen, browser, journey); `AC-RIDER-12` (database, screen, browser, journey)| |
| A4| Senior Ops of H1 binds a handset to the rider in person (the existing device binding: the QR is drawn on the Ops screen), and the rider enrols on it and sets a PIN *(Rider app)*| `AC-RIDER-06` (database, screen, browser, journey)| |
| A5| Ops assigns the rider to a run of H1: the existing assignment accepts it, and the rider signs in *(Rider app)*| `AC-RIDER-06` (database, screen, browser, journey)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| AE1| Self-approval, three people: Ops Staff who made a rider cannot decide it (`PERMISSION_DENIED`); a Senior Ops who made one cannot (`SELF_APPROVAL_FORBIDDEN`), the second Senior Ops of H1 or a Platform Admin can; a Platform Admin may decide one they made, and the record shows both actors, who are then one| `AC-RIDER-04` (database, journey); `AC-RIDER-05` (database)| |
| AE2| A phone held by a live rider or by an ad-hoc sender, in either direction, in either order and at once: refused, `VALIDATION_FAILED`, the rule named; nothing is written; two entries at once leave one| `AC-RIDER-09` (database, screen, browser, journey)| |
| AE3| A rejected rider’s phone, used again: free again; Ops creates the rider anew with the same phone, another officer approves, a handset is bound and enrolled, and a sign-in with that phone is the new rider’s, never the rejected one’s; the rejected record is unchanged and still read by its own identifier| `AC-RIDER-07` (database, screen, browser, journey)| |
| AE4| A field that must not exist (a PIN, a device, a status, an approver): refused by the schema, `VALIDATION_FAILED`| `AC-RIDER-02` (database, screen, browser, journey)| |
| AE5| A hub outside the grant: `HUB_SCOPE_VIOLATION`| `AC-RIDER-03` (database, journey)| |
| AE6| Rejection without a reason, and with one: `REASON_REQUIRED`; then `REJECTED`, terminal, readable, nothing issued| `AC-RIDER-07` (database, screen, browser, journey)| |
| AE7| A record not pending, a stale version, a second approver after the first: `STATE_CONFLICT`; the record is decided once| `AC-RIDER-08` (database, journey)| |
| AE8| A pending or rejected rider: it cannot be assigned (`RIDER_UNAVAILABLE`), cannot be bound (`STATE_CONFLICT`), and a sign-in is refused as any wrong credential is| `AC-RIDER-10` (database, journey)| |

<!-- script-a:end -->

### 1.2 Milestone B: rider standing

*Who:* Ops Staff and a Senior Ops of H1, a Senior Ops of H2 and a Platform Admin; **the rider of Milestone A**, with its handset and **a pickup run in progress**. *Decided by the Product Owner on 4 December 2026 (D-09-05 to D-09-07):* every move out of `ACTIVE` ends the rider's session in the same transaction and none is restored on the way back; no standing act is refused because the rider holds a run in progress, and custody moves only by the existing handover Ops opens; the authority of the suspension lifts it.

<!-- script-b:begin (written by scripts/slice-009-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| B1| Ops Staff sets an `ACTIVE` rider `TEMPORARILY_UNAVAILABLE`, with or without a one-line note: the roster says so, the rider’s live session ends in the same transaction (the next call is `SESSION_INVALID`), the rider cannot be assigned or dispatched, and a sign-in is refused as any wrong credential is; setting it `ACTIVE` again restores no session: the rider signs in afresh *(Rider app)*| `AC-RIDER-14` (database, screen, journey); `AC-RIDER-15` (database, screen, browser, journey); `AC-RIDER-17` (database, journey)| |
| B2| Senior Ops of H1 suspends the rider citing one of the four grounds and a reason: the session ends with `SUSPENDED`, the device binding stays, and the rider can neither sign in nor be assigned; the suspension is not refused because the rider holds a run in progress: the record says that the rider holds one, Ops opens a custody handover to a replacement rider (the existing act), the replacement accepts it, and nothing moves by itself *(Rider app)*| `AC-RIDER-17` (database, journey); `AC-RIDER-18` (database, screen, browser, journey); `AC-RIDER-19` (database, unit, screen, browser, journey)| |
| B3| Reactivation, with a reason, by Senior Ops of H1 or a Platform Admin (the suspension’s own authority): the rider is `ACTIVE`, no session is restored, and the rider signs in afresh on the bound handset; Ops Staff cannot lift it *(Rider app)*| `AC-RIDER-20` (database, screen, browser, journey); `AC-RIDER-24` (database)| |
| B4| Senior Ops of H1 offboards a rider, with a reason: access ends immediately and for good: the sessions end with `OFFBOARDED`, the device binding ends, a pending enrolment grant ends, the record stays queryable, and a later binding is refused| `AC-RIDER-21` (database, screen, browser, journey); `AC-RIDER-22` (database, screen, browser, journey)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| BE1| A grounds value outside the four: `VALIDATION_FAILED`, judged before the record is read| `AC-RIDER-18` (database, screen, browser, journey)| |
| BE2| An act with no reason (suspension, reactivation, offboarding): `REASON_REQUIRED`, judged before the record is read| `AC-RIDER-18` (database, screen, browser, journey); `AC-RIDER-20` (database, screen, browser, journey); `AC-RIDER-21` (database, screen, browser, journey)| |
| BE3| Ops Staff suspends, lifts or offboards: `PERMISSION_DENIED`| `AC-RIDER-24` (database)| |
| BE4| Senior Ops of H2 acts on a rider of H1: `HUB_SCOPE_VIOLATION`| `AC-RIDER-15` (database, screen, browser, journey); `AC-RIDER-24` (database)| |
| BE5| A pair the machine refuses (suspend a suspended rider, offboard a rejected one, set a suspended rider available): `STATE_CONFLICT`; nothing is written, no session is touched| `AC-RIDER-16` (database); `AC-RIDER-23` (database)| |
| BE6| A stale version, or two officers at once: one wins; the other is `STATE_CONFLICT`; no deadlock| `AC-RIDER-25` (database)| |
| BE7| A rider with a run in progress is suspended or offboarded: accepted; the answer and the record say the rider holds a run; the handover opened by Ops moves custody and nothing else does| `AC-RIDER-19` (database, unit, screen, browser, journey)| |

<!-- script-b:end -->

### 1.3 Milestone C: staff standing

*Who:* an Ops Staff member, a Senior Ops of H1 and a Platform Admin; **the two bootstrap administrators and two successor Platform Admins** who have each been approved, credentialed, enrolled and have signed in. *Decided on 4 December 2026 (D-09-07, D-09-08, D-09-14):* the tier is the target's bundle's; an officer cannot suspend or offboard their own account, and the last active Platform Admin cannot be suspended or offboarded.

<!-- script-c:begin (written by scripts/slice-009-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| C1| Senior Ops of H1 suspends the Ops Staff member of H1 citing one of the four grounds and a reason: every live session ends with `SUSPENDED` in the same transaction, the person’s trusted browsers end, and a later sign-in is refused as a wrong password is; reactivation, with a reason, restores no session and no trusted browser| `AC-STAFFADM-01` (database, journey); `AC-STAFFADM-03` (database, journey); `AC-STAFFADM-04` (database, journey); `AC-STAFFADM-05` (database, journey)| |
| C2| A Senior Ops cannot suspend a Senior Ops (`INSUFFICIENT_AUTHORITY`); a Platform Admin can| `AC-STAFFADM-02` (database, journey)| |
| C3| Senior Ops of H1 offboards an Ops Staff member who has a recovery link outstanding: in one transaction the sessions and trusted browsers end, the recovery request and any setup grant end, their delivery jobs are cancelled, and the record stays; the old recovery link is `RECOVERY_TOKEN_INVALID`| `AC-STAFFADM-04` (database, journey); `AC-STAFFADM-07` (database, journey); `AC-STAFFADM-08` (database, journey); `AC-STAFFADM-09` (database, journey)| |
| C4| A bootstrap administrator is offboarded: refused while fewer than two proven successors exist, accepted with two; `auth.bootstrap.succeeded` is written once, and the record is never deleted| `AC-STAFFADM-11` (database, journey); `AC-STAFFADM-12` (database, journey); `AC-STAFFADM-13` (database, journey)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| CE1| A grounds value outside the four; no reason: `VALIDATION_FAILED`; `REASON_REQUIRED`| `AC-STAFFADM-01` (database, journey)| |
| CE2| Ops Staff or another hub’s Senior Ops acts: `PERMISSION_DENIED`; `HUB_SCOPE_VIOLATION`| `AC-STAFFADM-14` (database)| |
| CE3| A recovery completion racing an offboarding, in both orders: one order or the other; never a usable link, a session or a pending delivery job left (an offboarding sent on a version a completion moved is `STATE_CONFLICT` and is sent again)| `AC-STAFFADM-10` (database)| |
| CE4| A successor missing one condition (not approved, no credential, no active authenticator, not active and able to sign in, never signed in): the offboarding of a bootstrap administrator is refused, naming the first condition that fewer than two candidates meet (`STATE_CONFLICT`, the rule `bootstrap_successor_*`); a suspended candidate counts for none| `AC-STAFFADM-12` (database, journey)| |
| CE5| An officer acts on their own account; the last Platform Admin who can sign in (another counts only if they can: active, a password set and a proved authenticator, since 7 December 2026): `STATE_CONFLICT`, the rule `act_on_oneself`; `STATE_CONFLICT`, the rule `last_platform_admin` (a Platform Admin included, for a suspension and an offboarding alike)| `AC-STAFFADM-15` (database)| |
| CE6| An act on a pending or rejected profile, or a second offboarding: `STATE_CONFLICT`| `AC-STAFFADM-06` (database)| |

<!-- script-c:end -->

### 1.4 Milestone D: staff bundle change

*Who:* a Senior Ops and a second Senior Ops of H1, a Platform Admin, and a staff member with a live session. *As built, said before the walk:* **Senior Ops is a privileged bundle**, so a Senior Ops proposes any change in their hub but decides only the changes between the two bundles that are not (Ops Staff and Finance/Reconciliation); every change to or from Senior Ops or Platform Admin is a Platform Admin's, and a Platform Admin may decide a change they proposed. **Row DE7 shows a refusal, not a feature:** whether an officer may change their own role is no source's decision and is not enabled (D-09-21, decided 6 December 2026: it stays refused). *An approval ends the person's sessions and nothing else of theirs:* their trusted browsers, their credential and their authenticator stand.

<!-- script-d:begin (written by scripts/slice-009-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| D1| Senior Ops proposes moving the staff member to another bundle they may name, with a reason: the proposal changes nothing: the bundle in force and the live session are as they were| `AC-STAFFADM-16` (database, screen, browser, journey); `AC-STAFFADM-22` (database, screen); `AC-STAFFADM-24` (database, journey)| |
| D2| The second Senior Ops (or a Platform Admin) approves the exact proposal they read, on the version they read: the bundle changes, every live session of the person ends with `AUTHORITY_CHANGED`, the next call is `SESSION_INVALID`, and a fresh sign-in carries the new bundle’s snapshot; the permission-review history shows both actors, both bundles by name, the reason and the moments, and no note| `AC-STAFFADM-18` (database, journey); `AC-STAFFADM-19` (database, browser, journey); `AC-STAFFADM-23` (database, screen, journey)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| DE1| A stale version; a second proposal while one is open: `STATE_CONFLICT`| `AC-STAFFADM-17` (database, journey)| |
| DE2| The proposer approves: `SELF_APPROVAL_FORBIDDEN` (a Platform Admin excepted)| `AC-STAFFADM-18` (database, journey)| |
| DE3| A privileged bundle on either side, approved by a Senior Ops: `INSUFFICIENT_AUTHORITY`; a Platform Admin can| `AC-STAFFADM-20` (database, screen, journey)| |
| DE4| A bundle that is not assignable, or the bundle already in force: `VALIDATION_FAILED`| `AC-STAFFADM-22` (database, screen)| |
| DE5| A refused proposal: nothing changes; it stays on the record| `AC-STAFFADM-21` (database, journey)| |
| DE6| A decision on a proposal that has been replaced or decided, or on a version that moved: `STATE_CONFLICT`; the page keeps its controls unavailable until a read of the same profile succeeds, and the decision is made again on purpose| `AC-STAFFADM-15` (database); `AC-STAFFADM-19` (database, browser, journey)| |
| DE7| An officer proposes or decides a change of their own role (a Platform Admin included): `STATE_CONFLICT`, the rule `act_on_oneself`: **not enabled** (the owner decided on 6 December 2026, D-09-21, that it stays refused)| `AC-STAFFADM-18` (database, journey)| |
| DE8| A demotion of an administrator while the other is suspended or offboarded (and the reverse): only the one served first commits; the other is `STATE_CONFLICT`, the rule `last_platform_admin`, its account unchanged and no success event written| `AC-STAFFADM-15` (database)| |
| DE9| A Senior Ops of another hub: `HUB_SCOPE_VIOLATION`, for the proposal, the decision and the history| `AC-STAFFADM-23` (database, screen, journey); `AC-STAFFADM-24` (database, journey)| |

<!-- script-d:end -->

## 2. The criteria: every one the slice defines, and where it runs

<!-- summary:begin (written by scripts/slice-009-acceptance.ts) -->

**55 criteria: 54 cited by a test that runs, 1 owed (`AC-STAFFADM-25`) and not counted as evidenced.** The criteria each kind of test cites (a criterion may be cited by several kinds): database 54, unit 1, screen 20, browser 17, journey 41.

The rows of the four scripts name every criterion but `AC-RIDER-11`, `AC-RIDER-26`, `AC-RIDER-27`, `AC-STAFFADM-25`, `AC-STAFFADM-26`, `AC-STAFFADM-27`, `AC-STAFFADM-28`, which only the tests of the table below prove.

<!-- summary:end -->

<!-- criteria:begin (written by scripts/slice-009-acceptance.ts) -->

| AC| Feature| Criterion| In the walk| Kinds of test| Files|
|---|---|---|---|---|---|
| `AC-RIDER-01`| rider-administration| creation lands unapproved and grants nothing| A1| database, browser, journey| 3|
| `AC-RIDER-02`| rider-administration| creation accepts no PIN, device, status or approver| A1, AE4| database, screen, browser, journey| 6|
| `AC-RIDER-03`| rider-administration| creation is own-hub for Ops Staff and Senior Ops and every hub for a Platform Admin| A1, AE5| database, journey| 2|
| `AC-RIDER-04`| rider-administration| a creator below tier P cannot decide their own record| A2, AE1| database, journey| 2|
| `AC-RIDER-05`| rider-administration| a Platform Admin may decide a record they made| AE1| database| 2|
| `AC-RIDER-06`| rider-administration| approval activates the rider and issues nothing| A3, A4, A5| database, screen, browser, journey| 6|
| `AC-RIDER-07`| rider-administration| rejection is reasoned, terminal and queryable, and releases the phone| AE3, AE6| database, screen, browser, journey| 5|
| `AC-RIDER-08`| rider-administration| a decision on a record not pending, or on a stale version, is `STATE_CONFLICT`| AE7| database, journey| 3|
| `AC-RIDER-09`| rider-administration| a phone held by a live rider or an ad-hoc sender is refused at creation| AE2| database, screen, browser, journey| 5|
| `AC-RIDER-10`| rider-administration| a pending or rejected rider cannot be assigned, bound or signed in| A1, AE8| database, journey| 3|
| `AC-RIDER-11`| rider-administration| a retry of the creation makes one rider| —| database, screen, browser| 4|
| `AC-RIDER-12`| rider-administration| an approver finds the record and its version from the server| A3| database, screen, browser, journey| 5|
| `AC-RIDER-13`| rider-administration| only staff holding the rider's keys reach a rider's record or acts| A2| database, journey| 2|
| `AC-RIDER-14`| rider-administration| a status change to `INACTIVE`, `TEMPORARILY_UNAVAILABLE` or `SUSPENDED` ends the rider's session in the same transaction| B1| database, screen, journey| 4|
| `AC-RIDER-15`| rider-administration| availability is set by Ops Staff, Senior Ops and Platform Admin at their hubs, and restores no session| B1, BE4| database, screen, browser, journey| 5|
| `AC-RIDER-16`| rider-administration| availability moves only among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE`| BE5| database| 1|
| `AC-RIDER-17`| rider-administration| an unavailable rider cannot be assigned, dispatched or signed in| B1, B2| database, journey| 2|
| `AC-RIDER-18`| rider-administration| suspension cites one of four grounds and a reason| B2, BE1, BE2| database, screen, browser, journey| 5|
| `AC-RIDER-19`| rider-administration| a suspension never refuses the recording of what the rider holds| B2, BE7| database, unit, screen, browser, journey| 7|
| `AC-RIDER-20`| rider-administration| reactivation restores no session and needs a reason| B3, BE2| database, screen, browser, journey| 5|
| `AC-RIDER-21`| rider-administration| offboarding is reasoned, immediate, terminal and not maker-checker| B4, BE2| database, screen, browser, journey| 6|
| `AC-RIDER-22`| rider-administration| offboarding ends the sessions and the device binding| B4| database, screen, browser, journey| 4|
| `AC-RIDER-23`| rider-administration| every other pair of a status and an act is `STATE_CONFLICT`| BE5| database| 1|
| `AC-RIDER-24`| rider-administration| the standing acts are served to the holders of their key, at their hubs only| B3, BE3, BE4| database| 1|
| `AC-RIDER-25`| rider-administration| a stale version, or two officers at once, has one winner| BE6| database| 1|
| `AC-RIDER-26`| rider-administration| a sign-in racing a status change never leaves a live session for a rider who may not have one| —| database| 1|
| `AC-RIDER-27`| rider-administration| nothing secret appears at the five surfaces| —| database, screen| 4|
| `AC-STAFFADM-01`| staff-administration| suspension cites one of four grounds and a reason| C1, CE1| database, journey| 2|
| `AC-STAFFADM-02`| staff-administration| a privileged target needs a Platform Admin| C2| database, journey| 2|
| `AC-STAFFADM-03`| staff-administration| suspension ends every live session with `SUSPENDED` in the same transaction| C1| database, journey| 2|
| `AC-STAFFADM-04`| staff-administration| suspension and offboarding end the person's trusted browsers in the same transaction| C1, C3| database, journey| 3|
| `AC-STAFFADM-05`| staff-administration| reactivation needs a reason and restores no session| C1| database, journey| 2|
| `AC-STAFFADM-06`| staff-administration| every other pair of a status and an act is `STATE_CONFLICT`| CE6| database| 2|
| `AC-STAFFADM-07`| staff-administration| offboarding is reasoned, immediate, terminal and not maker-checker| C3| database, journey| 2|
| `AC-STAFFADM-08`| staff-administration| offboarding ends the sessions, the trusted browsers, the recovery requests and the setup grants, and cancels their jobs, in one transaction| C3| database, journey| 2|
| `AC-STAFFADM-09`| staff-administration| an offboarded identity cannot recover| C3| database, journey| 2|
| `AC-STAFFADM-10`| staff-administration| offboarding racing a recovery request or completion is decided in one order or the other| CE3| database| 1|
| `AC-STAFFADM-11`| staff-administration| a bootstrap administrator is offboarded only after two qualifying successors| C4| database, journey| 2|
| `AC-STAFFADM-12`| staff-administration| each successor condition is a separate refusal| C4, CE4| database, journey| 2|
| `AC-STAFFADM-13`| staff-administration| `auth.bootstrap.succeeded` is written once for each bootstrap identity retired, and neither is deleted| C4| database, journey| 2|
| `AC-STAFFADM-14`| staff-administration| the standing acts are served to the holders of their key, at their hubs only| CE2| database| 3|
| `AC-STAFFADM-15`| staff-administration| a stale version, or two officers at once, has one winner| CE5, DE6, DE8| database| 2|
| `AC-STAFFADM-16`| staff-administration| a proposal changes nothing| D1| database, screen, browser, journey| 5|
| `AC-STAFFADM-17`| staff-administration| a proposal takes its version from the record, and one is open at a time| DE1| database, journey| 2|
| `AC-STAFFADM-18`| staff-administration| the proposer cannot approve, a Platform Admin excepted| D2, DE2, DE7| database, journey| 2|
| `AC-STAFFADM-19`| staff-administration| approval changes the bundle and ends the person's sessions with `AUTHORITY_CHANGED`| D2, DE6| database, browser, journey| 4|
| `AC-STAFFADM-20`| staff-administration| a privileged bundle on either side needs a Platform Admin approver| DE3| database, screen, journey| 3|
| `AC-STAFFADM-21`| staff-administration| a refused proposal changes nothing and stays on the record| DE5| database, journey| 3|
| `AC-STAFFADM-22`| staff-administration| a proposal names an assignable bundle, for an `ACTIVE` identity| D1, DE4| database, screen| 2|
| `AC-STAFFADM-23`| staff-administration| the permission-review history lists every proposal| D2, DE9| database, screen, journey| 4|
| `AC-STAFFADM-24`| staff-administration| every holder of the proposing key can read the version it needs| D1, DE9| database, journey| 3|
| `AC-STAFFADM-25`| staff-administration| OWED: removing a permission from a bundle takes effect with no code change| —| **owed**| —|
| `AC-STAFFADM-26`| staff-administration| the link to a first authenticator is sent by an officer of the person's hub, and changes nothing else| —| database, screen, browser, journey| 5|
| `AC-STAFFADM-27`| staff-administration| the person proves it is them with the link, their current password and a code| —| database, screen, browser, journey| 4|
| `AC-STAFFADM-28`| staff-administration| once the person holds an authenticator, a role that needs one can be given| —| database, journey| 2|

<!-- criteria:end -->

## 3. The other evidence of the close

| What| Where| What it shows|
|---|---|---|
| The citation inventory (S9.31)| `scripts/slice-009-citations.ts`, held by `scripts/slice-009-citations.test.ts` in `test:root`; the inventory is `scripts/slice-001-citations.ts` (S1.52) taken to a slice by its identifiers| every criterion cited by a test that runs, or named as owed; a running test that cites the owed one fails it; removing the only citation of another fails it|
| The integrated journeys (S9.10, S9.19, S9.25, S9.30)| `e2e/harness/journeys/rider-onboarding-journey.ts`, `e2e/harness/journeys/rider-standing-journey.ts`, `e2e/harness/journeys/staff-standing-journey.ts` and `e2e/harness/journeys/staff-bundle-change-journey.ts`| the four milestones on the real stack, in the real Ops Portal: a rider made, approved, bound to a handset, signed in and given a run; then made unavailable, suspended while holding the run, its custody handed over by the existing handover, reactivated and offboarded; a staff member suspended, reactivated and offboarded with a recovery link outstanding, a remembered browser ended, and a bootstrap administrator retired only against two proven successors; a staff member's role changed by proposal and approval, a privileged change decided by a Platform Admin only, a stale decision read again before anything is decided|
| The Ops Portal's screens (S9.9, S9.18, S9.24, S9.29)| `apps/ops-web/src/app/pages/riders/` and `apps/ops-web/src/app/pages/staff/` (the tests beside each page and panel), with the browser specs `apps/ops-web/test/browser/riders.spec.ts` and `apps/ops-web/test/browser/staff.spec.ts`| each screen with the API's answers captured: what it shows, what it never draws (a PIN, a key, a credential, a link, a note), the words it uses, and, for every act, that a conflict makes the page out of date until the record and the history are read again|
| The write paths (S9.5, S9.14, S9.21, S9.27)| `apps/api/test/database/rider-write-path.db.test.ts`, `apps/api/test/database/rider-standing-write-path.db.test.ts`, `apps/api/test/database/staff-standing-write-path.db.test.ts` and `apps/api/test/database/bundle-change-write-path.db.test.ts`| the machines are the database's for every writer (every ordered pair of two statuses is accepted or refused as the table of the state machines says, proved against the table and not through the API), each act's key and hub, and the one door through which a bundle moves: an approved change decided in the same transaction|
| A suspension adds no refusal (S9.14)| `apps/api/src/staff/rider-standing-adds-no-refusal.test.ts`| the code of the pickup, fleet and hub domains reads a rider's standing nowhere to refuse a record of goods Melarc holds: a tripwire on the sources that names the file when one appears|
| Negative access at the five surfaces (S9.32)| `apps/api/test/database/rider-onboarding-negative-access.db.test.ts`, `apps/api/test/database/rider-standing-negative-access.db.test.ts`, `apps/api/test/database/staff-standing-negative-access.db.test.ts` and `apps/api/test/database/bundle-change-negative-access.db.test.ts`, with the sweep `apps/api/test/database/negative-access-sweep.db.test.ts`; the rows of [security-test-matrix §31.2d](../../standards/security-test-matrix.md), held by `scripts/security-matrix-rows.test.ts`| each act accepted only for the holders of its key whose grant reaches the hub (a table the test derives from the catalogue), a Vendor and a Rider refused every act and told nothing of whether the identity exists, no PIN hash, device key, password, recovery link or phone in an answer, an audit event, the queue, the log or the metrics, and a note in the audit event of its act and nowhere else|
| Races, pair by pair (S9.19, S9.25, S9.30, S9.32)| `apps/api/test/database/alone/rider-standing-concurrency.db.test.ts`, `apps/api/test/database/alone/staff-standing-concurrency.db.test.ts`, `apps/api/test/database/alone/bundle-change-concurrency.db.test.ts` and, for the two approvers of a pending rider, `apps/api/test/database/rider-onboarding-negative-access.db.test.ts`| every pair of the acts two officers can meet on one version, from each status they start in, with one winner, a `STATE_CONFLICT` for the other, one resulting state and one event for each accepted act, no deadlock (the server's own count); a sign-in racing each act in both orders; an offboarding racing a recovery request and a completion in both orders; the two administrators and the last-administrator rule in both orders, with the officer's own authority judged again after every lock; the list of the pairs is in security-test-matrix §31.2d|
| The audit of a long list (the corrections of 5 December 2026)| `apps/api/test/database/audit-write-all.db.test.ts`, `apps/api/test/database/staff-suspension-routes.db.test.ts` and `apps/api/test/database/staff-offboarding-routes.db.test.ts`| a suspension or an offboarding of a person with 300 sessions commits inside the transaction's budget and writes one event for each session, browser and grant: the writer's one statement for each hundred rows|
| Failure modes, metrics, alerts and runbook (S9.33)| `apps/api/src/platform/auth/identity-administration/identity-administration-metrics.ts` (what the acts count) with its tests, `apps/api/src/staff/identity-administration-counts.test.ts` (a tripwire on the four services), `apps/api/src/platform/metrics/metric-catalogue.ts` and `apps/api/src/platform/metrics/alert-rules.ts` with their tests, the rehearsal `apps/api/test/database/identity-administration-alerts.db.test.ts`, and [OBSERVABILITY_AND_RECOVERY.md](../../architecture/OBSERVABILITY_AND_RECOVERY.md) (the *Identity administration* row of sections 3 and 3.2, and the runbook of section 4.3f)| four counters with no identifier in any label: a decision refused as stale (by act, ten of them), the retirement of a bootstrap administrator refused for want of two successors (by the rule it names), **an act that ends a person's access and failed operationally, so that the person keeps the access it was to end** (by act; this is how the plan's *a status change that ended no session it should have* is read), and a sign-in refused for the person's standing (by principal and standing: counted, **not paged**: the refusal is the rule working). Three rules (five stale decisions in 15 minutes, SEV-3; any retirement refused, SEV-3; any failed act that ends access, SEV-2: provisional launch defaults, this task's reading), the runbook, and a rehearsal on the real routes and a real PostgreSQL in which each act is counted under its own name, a refusal by a rule is not counted as stale, each act that ends access is made to fail by a refused audit event and leaves the person's access, and a sign-in refused for a standing is answered exactly as a wrong credential is; thirty-three mutations of the wiring, each caught|

## 4. What is not claimed, and what is owed

- **One criterion is owed, and is not counted as evidenced:** `AC-STAFFADM-25` (removing a permission from a bundle takes effect with no code change). The function that edits a bundle's contents is executable by the migration login alone, and how the API may reach it is a security decision nobody has taken (`SECURITY_DESIGN.md` §13.10a): it is held by the Product Owner (D-09-10).
- **The held parts of §30 are not built** (D-09-10 to D-09-12): the editing of a role bundle's contents, temporary hub assignment (its rules are open, `OQ-044`, and it needs the primary hub carried on the session, `OB-S1-37`), the rider's employment, service-area, shift and training fields, a staff member's leave and archival, and the correction of a person's name, phone, email or primary hub.
- **An officer's own role** is not enabled (D-09-21, decided 6 December 2026: it stays refused): a proposal or a decision on the officer's own account is refused with `STATE_CONFLICT`, the rule `act_on_oneself`, a Platform Admin included, and the table refuses it for every writer.
- **The Rider app** (`SLICE-016`): every row marked *(Rider app)* is walked at API level, with the handset test kit and the substitute attestation verifier; its screens, what a suspended rider is told on the handset, and a real Android device are not claimed.
- **A real delivery provider is release gate G3's.** A staff member's setup link and recovery link reach the capture folder only; a rider is sent no message. The email service is part of G3 and is not chosen.
- **The motorcycle of an offboarded rider** is `SLICE-011`'s formal transfer, and **the reassignment of a dispatched run whose rider can no longer start it** (a breakdown before the start) is `SLICE-011`'s too: until then the supported way out is to cancel the run and plan its requests again.
- **Not yet approved by the owner:** the page rows and transition tables of Milestones B, C and D (D-09-15, D-09-16). Every word of every screen and refusal (D-09-17) and the vocabularies (D-09-04: the rejection reasons, the four suspension grounds, the termination reasons, the two trusted-browser causes, the three reasons of a bundle change and the audit codes `staff.identity.reactivated` and `permission.bundle.change_refused`) were approved on 6 December 2026.
- **Findings the owner decides** (each is in the plan's [current position](SLICE-009-IMPLEMENTATION-PLAN.md#10-current-position)): who a Platform Admin is (both authorities of recovery, at tier `P` for all hubs); what a successor's *ready* and *signed in* mean; that a reactivation takes no lock on the set of administrators and is judged once the person's row is locked; that **an approval of a bundle change ends a person's sessions and not their trusted browsers**; that **an open proposal for a person who is then suspended or offboarded stays `PROPOSED`** until the person is active again; that a Senior Ops decides only the changes between Ops Staff and Finance/Reconciliation; and the key of the bundle change that Ops Staff no longer hold (D-09-09 (c)).
- **A rider awaiting approval is counted on *My work*** since 9 December 2026 (D-09-18, built with SLICE-008's D-08-12 as `RIDER_AWAITING_APPROVAL`; its criteria are `AC-QSUM-02` and `-04`, outside this slice's walk).
- **The thresholds and the severity of the alert rules of S9.33 are provisional launch defaults** that telemetry recalibrates, and the rule on a sign-in refused for a standing is not written (the refusal is the rule working).
- **Hosted evidence is the owner's:** the hosted run of the final tree (the full run: Firefox, WebKit, the HTTPS journeys), the development-server variants of the browser specs and the owner's walk. **The release gates G1 to G5 are not waived.**
- **The signature** of this record, and the passing of Gates A to E, are the Product Owner's.
