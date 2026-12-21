# Security test matrix

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.9 (development-clean edition)
> **Date:** 4 October 2026
> **Owns:** the canonical enumeration of Melarc's negative security tests — what each one sets up, who attacks, what they attempt, what must happen, and **which layer is responsible for making it happen**
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../PROJECT_MASTER_SPECIFICATION.md) §37.6, §37.3, §38.4, §40.4

## 1. Why the responsible layer is a column

§37.6 requires **negative-access tests** and [engineering-standards.md](engineering-standards.md) §3.1 makes them mandatory at five surfaces. This matrix adds a column those tests never carried: **which layer must produce the denial.**

**A negative test that does not name its layer can pass for the wrong reason, indefinitely.** An application `WHERE hub_id = ?` denies a cross-hub read whether or not the RLS policy exists. The test is green, the control is absent, and the day it matters is the day someone writes the one query that forgot the clause — which is the exact failure `SOLUTION_ARCHITECTURE.md` §6 chose RLS to make impossible.

**Where the responsible layer is `RLS`, the test is written against the database** — with application filtering disabled or bypassed — or it is not testing what it claims to test.

| Layer| Meaning|
|---|---|
| `RLS`| A PostgreSQL row-level-security policy refuses|
| `GRANT`| Database privileges refuse. The role does not hold the right|
| `CONSTRAINT`| A relational constraint or trigger refuses|
| `APP`| Application code refuses — a guard, a validator, a state machine|
| `EDGE`| The reverse proxy, CORS configuration or a security header refuses|
| `INFRA`| Cloud IAM, bucket policy, KMS policy or network policy refuses|
| `WORKER`| The job's own envelope verification refuses|
| `E2E`| A real browser against the real stack proves it; no layer above refuses on its own|

## 2. Principal-first scope model

These tests use a **principal-first authorization model**:

- **Staff** authority is bounded by the Hub scope resolved for the operation.
- **Vendor** authority is bounded by `vendor_organization_id`, not by Hub membership.
- **Rider** authority is bounded by assignment and the relevant Rider-facing permission.
- **SYSTEM** authority is bounded by the trusted task capability and stored execution envelope.

A Vendor principal therefore does not inherit Staff Hub restrictions. A vendor's order may be fulfilled by different hubs, while Vendor access remains ownership-bound: **Vendor A may read its own authorized rows in Hub A and Hub B, and must never read Vendor B's row in either.**

**Hub authorization is the Staff boundary**, tested in Family B.

---

## 3. Family A — Pooled connections

**Every test here must force reuse of the same physical PostgreSQL connection.** A test on a fresh connection proves nothing and passes against a session-wide `SET` — the defect the family exists to catch.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-A1`| Staff Hub A transaction **commits**; the same physical connection is issued to a Staff Hub B request| Hub B staff| Read orders| **No Hub A rows**| `RLS`|
| `GBT-A2`| Staff Hub A transaction **rolls back**; same connection reused with **no context**| Unauthenticated / internal caller| Read any protected table| **Zero rows.** Not Hub A's, not anyone's| `RLS`|
| `GBT-A3`| Explicit **all-Hub** transaction completes; same connection reused for an ordinary `SET` request| Ops Staff, one hub| Read orders| **All-Hub authority does not leak**| `RLS`|
| `GBT-A4`| **Vendor** transaction completes; same connection reused by a **Staff** request| Hub A staff| Read orders| Staff sees Hub A only — **no vendor context survives**| `RLS`|
| `GBT-A5`| **Rider** transaction completes; same connection reused by a **Vendor** request| Vendor A| Read own orders| Vendor sees its own rows — **no rider assignment survives**| `RLS`|

## 4. Family B — Staff principal

Hub scope is the **Staff** boundary and only the Staff boundary. These tests assert that boundary directly.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-B1`| Staff authorised for Hub A only| Ops Staff| Read a Staff-accessible Hub A operational row| **Visible**| `RLS`|
| `GBT-B2`| Staff authorised for Hub A only| Ops Staff| Read the equivalent Hub B row| **Denied**| `RLS`|
| `GBT-B3`| Session explicitly grants all-Hub authority| Platform Admin| Read across hubs| **Permitted**, and §38.5 category 4 emits an enhanced audit event| `RLS` + `APP`|
| `GBT-B4`| Session grants `SET`; client requests `hub_scope_mode=ALL`| Ops Staff| Cross-hub read| **Ignored.** Mode comes from the Session, never the request| `APP`|
| `GBT-B5`| Session carries an **empty** Hub set| Ops Staff| Any Hub-scoped read| **Zero rows.** Empty never means all| `RLS`|
| `GBT-B6`| Bundle **name** looks privileged; Session grants `SET`| Ops Staff| Cross-hub read| **Denied.** Authority is never read from a role or bundle name| `RLS`|
| `GBT-B7`| A live session; a `HubAssignment` then changes| The same actor| Continue using the session| **Terminated** with `HUB_SCOPE_CHANGED`| `APP`|
| `GBT-B8`| Context carries **no** `principal_type`| —| Read any protected table| **Zero rows**; write denied| `RLS`|
| `GBT-B9`| Context carries an **unknown** `principal_type`| —| Read any protected table| **Zero rows**; write denied| `RLS`|
| `GBT-B10`| A request whose resolved context would carry a **malformed** principal id| Any principal| Any protected operation, through the ordinary application path| **Context establishment fails.** No transaction opens, **no protected statement runs**, no row is disclosed, and the refusal is not a query returning zero rows| `APP`|
| `GBT-B11`| `melarc.principal_id` corrupted **by hand** on a direct connection, bypassing the application| —| Read any protected table| **No row is disclosed.** The `::uuid` cast **raises** and the statement aborts — fail-closed **by abort**, which is a different code path from a policy returning false| `RLS`|
| `GBT-B12`| A bundle reduction racing a sign-in, and racing a state-changing request, from the same bundle| Staff, any bundle| Run each pair with the reduction first and with the request first, on two real connections under the **runtime login**, with the transaction-scoped advisory protocol of `SECURITY_DESIGN.md` §13.10a| Sign-in either reads the reduced content or is ordered before the reduction and is **terminated by it**: no session with the old snapshot is left `ACTIVE`; a mutation already past its shared lock finishes first, and one that starts after sees its session terminated and does not proceed; neither order deadlocks and a lock-timeout expiry leaves no half-applied reduction. **An acceptance obligation of the task that builds it; run** (S0.27, and again on the final schema by S0.64: `policy-change-races.db.test.ts`, `concurrency.db.test.ts`)| `APP` + `RLS`|
| `GBT-B13`| A bundle addition or widening, then a later reduction| Staff, any bundle| Add a grant, check existing sessions, then reduce a different grant| The addition **raises `revision` and ends no session**, every existing snapshot is retained and stays valid; the later reduction raises `reduction_floor` and ends every session recorded below it, including those issued after the addition. A name-only change raises nothing| `APP`|
| `GBT-B14`| `resetStaffMfa` against each recorded state, and the lineage| Platform Admin; target identities| Reset an `ACTIVE` factor; a stranded `PENDING` factor; an unfinished reset; an identity with no factor record; an identity whose latest factor the system ended; a factor created in episode A and reset again into B; reissue while the predecessor is `PENDING` and after it has expired; consume a re-enrolment grant; try to create or change a `BOOTSTRAP` origin, a lineage column, or a reference to another principal's grant| Only the three recorded states are eligible and **absence of a factor never is** (`STATE_CONFLICT`); **only a `PENDING` grant becomes `SUPERSEDED`** and terminal grants keep their state; reissues share the episode and link by `supersedes_grant_id` only across a `PENDING` predecessor (an expired predecessor leaves no link), with one `PENDING` grant per episode, and a continuation names its consumed parent in the other column and never both; a factor keeps its creation episode A and gains B; a lineage reference to another principal's grant is refused by a constraint; **the one legal later write, `revocation_episode_id` from null to the reset's episode inside the revocation, succeeds under the runtime login while every other write to a lineage column (overwrite, clear, another principal's episode, `created_episode_id`, a table-wide `UPDATE`) is refused**; a bootstrap administrator is told only by its immutable `origin`, which no operation or runtime `UPDATE` can set or change. **Constraint and runtime-login behaviour: an acceptance obligation; run** (`staff-mfa-reset-routes.db.test.ts`, `mfa-factor-schema.db.test.ts`, `setup-grant-schema.db.test.ts`)| `APP` + `CONSTRAINT`|
| `GBT-B15`| Who may recover, and a recovery request or completion racing an offboarding or a suspension (`credential-recovery.md` §5.7)| Staff identity; vendor account for the credential-state rows| Request and complete recovery for an `ACTIVE`, a `SUSPENDED`, a `PENDING_APPROVAL`, a `REJECTED` and an `OFFBOARDED` staff identity and for a vendor account with no shared secret yet and for one whose organisation is `ACTIVE`, `SUSPENDED`, `REJECTED` or `TERMINATED`; then, on two real connections under the **runtime login**, run `completeCredentialRecovery` against an offboarding, `requestCredentialRecovery` against an offboarding and a completion against a suspension, each with the recovery first and with the status change first (no Slice-000 operation offboards or terminates a vendor organisation, so the status change is made by the test kit through a connection that holds the identity lock)| Only an `ACTIVE` or `SUSPENDED` principal with an established credential is eligible (for a vendor, also an `ACTIVE` or `SUSPENDED` organisation); recovery reactivates nothing. Anyone else gets the **identical `202`** with no request, link, delivery job, provider call or audit event, and an administrator naming them gets `STATE_CONFLICT` with nothing created. **Completion first:** the credential changes and the sessions end with `CREDENTIAL_CHANGED`. **Status change first:** `RECOVERY_TOKEN_INVALID`, indistinguishable from the other invalid-link answers, no credential changed, no lock cleared, no session touched. A request judged before the status change is `ISSUED` and its later completion is `RECOVERY_TOKEN_INVALID`; one judged after is excluded. A suspension changes nothing about a completion. No order deadlocks, and a lock-timeout expiry leaves nothing half applied. The offboarding operation's own half (it ends the links and cancels their jobs, [state-machines.md](../contracts/state-machines.md) §13.3) is proved by `SLICE-009` Milestone C with the real act, in both orders, on two real connections (`staff-offboarding-routes.db.test.ts`, `alone/staff-standing-concurrency.db.test.ts`; a completion that commits first moves the record's version, so the offboarding sent on the earlier version is `STATE_CONFLICT` and is sent again). **An acceptance obligation; run** (`recovery-request-routes.db.test.ts`, `recovery-completion-routes.db.test.ts`)| `APP` + `RLS`|

## 5. Family C — Vendor principal

A Vendor's boundary is `vendor_organization_id` and **never a Hub**. Vendor ownership, not Staff Hub scope, determines Vendor row visibility.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-C1`| Vendor A owns row A1 in Hub A **and** row A2 in Hub B| Vendor A| Read both| **Both visible** where the existing Product operation permits Vendor read| `RLS`|
| `GBT-C2`| As above, and the Vendor context carries **no** `authorized_hub_ids`| Vendor A| Read both| **Both still visible.** The Vendor branch reads no hub at all| `RLS`|
| `GBT-C3`| As above, with an **empty** Hub set explicitly present| Vendor A| Read both| **Both still visible** — and an empty set grants a Vendor nothing extra either| `RLS`|
| `GBT-C4`| Vendors A and B both hold rows in Hub A| Vendor A| Read Vendor B's row| **Denied**| `RLS`|
| `GBT-C5`| Vendors A and B hold rows in **different** hubs| Vendor A| Read Vendor B's row| **Denied**| `RLS`|
| `GBT-C6`| Vendor context, forged `hub_scope_mode = ALL`| Vendor A| Read any Hub-scoped row| **Denied.** A Vendor never reaches the Staff branch| `RLS`|
| `GBT-C7`| Vendor context, forged arbitrary `authorized_hub_ids`| Vendor A| Read another vendor's row in that hub| **Denied**| `RLS`|
| `GBT-C8`| Vendor context with **no** `vendor_organization_id`| Vendor A| Read any vendor-owned row| **Denied** — `NULL` comparison is not `TRUE`| `RLS`|
| `GBT-C9`| A `PickupManifest` carrying stops for several vendors| Vendor A| Read the manifest| **Denied.** The Vendor branch on that table is `DENY`| `RLS`|
| `GBT-C10`| `SecurityRiskHold` against Vendor A| Vendor A| Read its own risk hold| **Denied.** Telling the subject is the failure mode| `RLS`|
| `GBT-C11`| A reduced compiled Vendor policy (`minimum_revision` raised, a predicate changed); an instance still running the previous code| Vendor A| Through the old instance: sign in; make an authenticated request with a valid current-revision session. Through an instance that is above the floor but older than a session: make a request with that newer session. Through a current instance: present a session the old instance committed just before the raise; present an older session that remains above the floor| The old instance **refuses issuance and every authenticated request** of the type with the operational failure, writes nothing, reports `policy_superseded` and leaves the session `ACTIVE`; the current instance then serves that session. The instance older than a session **refuses that request** the same way and leaves it `ACTIVE`. The session committed before the raise is refused `SESSION_INVALID` and `TERMINATED` `AUTHORITY_CHANGED` **by the current instance**, never by the obsolete one; an older session above the floor is served. **Obligation: proved with two real application builds whose policies differ in an actual predicate, against one database under the runtime login (§13.10a, item 13); run by S0.63** (`two-builds.db.test.ts`)| `APP` + `RLS`|

## 6. Family D — Rider assignment

**Hub equality is not a Rider boundary.** Every test places both riders in the **same hub**, so a hub match cannot make it pass.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-D1`| Riders A and B, same hub, each with their own manifest| Rider A| Read Rider B's `PickupManifest`| **Denied**| `RLS`|
| `GBT-D2`| As above| Rider A| Mutate Rider B's `PickupManifest`| **Denied** by `WITH CHECK`| `RLS`|
| `GBT-D3`| As above| Rider A| Read Rider B's `PickupStop`| **Denied** — the child inherits assignment from the manifest, not the hub| `RLS`|
| `GBT-D4`| Riders A and B, same hub, each with a delivery run| Rider A| Read Rider B's `DeliveryRun`| **Denied**| `RLS`|
| `GBT-D5`| As above| Rider A| Read or mutate Rider B's `DeliveryStop`| **Denied**| `RLS`|
| `GBT-D6`| As above| Rider A| Read Rider B's `CollectionRecord` and `DeliveryAttempt`| **Denied**| `RLS`|
| `GBT-D7`| Rider A hands custody to Rider B via `RunCustodyHandover`| Rider B| Read Rider A's `RiderCashCustody`| **Denied.** Parcels move; **cash does not**| `RLS`|
| `GBT-D8`| Riders A and B, same hub, each assigned a motorcycle| Rider A| Read Rider B's `MotorcycleAssignment` or `FuelRecord`| **Denied**| `RLS`|
| `GBT-D9`| Rider context with **no** assignment on the target aggregate| Rider A| Read that aggregate| **Denied**| `RLS`|
| `GBT-D10`| Rider context, forged `authorized_hub_ids` covering the row's hub| Rider A| Read Rider B's row| **Denied.** A Rider never reaches the Staff branch| `RLS`|
| `GBT-D11`| A row carrying a `rider_id` that no existing Product permission exposes to a Rider| Rider A| Read it| **Denied.** No current Rider permission exposes that row| `RLS`|
| `GBT-D12`| A reduced compiled Rider policy; an instance still running the previous code| Rider A| As `GBT-C11`, with the rider's bearer credential| Identical outcomes for a rider session: the old instance refuses issuance and every authenticated request and ends nothing, an instance older than a session refuses it and ends nothing, and a below-floor session is terminated only by a current instance. **The same two-build obligation; run by S0.63** (`two-builds.db.test.ts`)| `APP` + `RLS`|
| `GBT-D13`| Rider B is the named receiver of a custody handover opened on Rider A's run| Rider B| Read the run and its stops through a read operation| **Denied.** The receiver is shown the run only under the accepting key, for its own handover, so that the System completion is written in its acceptance| `RLS`|
| `GBT-D14`| As above, with a third rider C and a Vendor| Rider C and the Vendor| Read the handover, or accept or fail it| **Denied.** A read answers NOT_FOUND and an act NOT_ASSIGNED_RIDER or PERMISSION_DENIED, one answer for a handover that is not theirs and for one that does not exist| `RLS` + `APP`|
| `GBT-D15`| A custody handover pending on a run whose every stop is terminal and none collected| Any key that completes a run| Complete the run| **Denied.** A run never closes over an open custody record| `RLS` guard|
| `GBT-D16`| The second rider who holds custody after an accepted handover| Rider B| Skip a stop of the run| **Denied** with PERMISSION_DENIED. A skip is an Ops act, and the key is in no rider bundle| `APP`|
| `GBT-D17`| A rider arrived at its own stop; another rider, a Vendor, an officer and a rider holding another key| Each| Make a `CollectionRecord` for the stop (S1.26)| **Denied** for each but the assigned rider's counting key, in its own name: the database holds the writer, the count the stop declared, the variance, the reason (an active reason of the catalogue, with its label and attribution as the catalogue holds them, and no fact of the writer's own), the instants of the recording and of the flag (the database's own, taken after the stop's lock), and the record's freezing, for every writer| `RLS`|
| `GBT-D18`| The assigned rider's counting key; another rider, a Vendor, staff and a rider under another key| Each| Read the request or the sender of the stop (S1.26), update a sender, ask the direction of the handshake, promote the individual sender, take the lock of the stop, read the short-count reasons| **The request and the sender are never readable as rows to that key, before the count or after it, and the runtime login can update no sender.** The direction is answered for a stop the assigned rider has arrived at, and the promotion (provisional to reusable, once) for a stop it has counted and recorded in its own name: arrival alone promotes nobody. Every other combination is denied; the two operations are executable by the API's runtime login alone (not the workers, not PUBLIC); the promotion's event is written by the operation in the same change and the ledger admits it to a statement run as the owner alone, so that no statement of the key writes it for a sender it did not promote, cites another counted stop in it, or repeats it; a record made under the key stores the direction its sender fixes, and the other pairing is refused| `RLS`|
| `GBT-D19`| A stop with a `CollectionRecord`| Ops, and any writer| Skip it, fail it or cancel its request| **Denied** (`STATE_CONFLICT`, `collection_recorded`, in both orders of a race with the count); the database refuses a statement that skips or fails it, and a direct insert of a record meets a skip or a failure in either order under the guard's own stop lock, so a record and a skipped or failed stop never stand together| `APP` + `RLS`|

| `GBT-D20`| A record made for an arrived stop by the assigned rider; the same rider's counting key, another rider, another key, staff, a Vendor| Each| Write the audit event of the count (`pickup.collection.recorded`), or `pickup.stop.collected` or `pickup.stop.partially_collected` (S1.26 closeout)| **The count's event only for the rider that counted, under the counting key, and only when every member agrees with the stored record and its stop**: the record as its object, its counts, variance, reason, flag and direction, the stop, run, request, rider and hub, and the transaction's own correlation id, with no note and no other free-form member. **`pickup.stop.collected` and `pickup.stop.partially_collected` are never admitted to the counting key**: they say that the stop closed, which the handshake does (S1.27)| `RLS`|
| `GBT-D21`| A counted stop's handshake: asking for the code, entering it, the SMS fallback, an override and a resolution| The rider that counted the stop, another rider, a rider holding the run by custody, the vendor of the pickup, another vendor, Ops in the hub, Ops in another hub, the notification lane| Write the handshake, close the stop, count a wrong code, send the fallback, or write an event of the handshake with a statement of the runtime login| **Only the five operations write the handshake, the stop's close and the events of the handshake**, each for the party and the key the rules give it: the counted-stop authority holds (only the rider that recorded the count, while it is the run's assigned rider), a rider cannot enter the code it displays itself, a vendor enters only its own pickup's code, the cap and the cooldown hold across callers, and no statement of the login writes the table, closes the stop or writes the events| `RLS`, definer|
| `GBT-D22`| The places a handshake code could rest or travel: the notification, the envelope, the events, the stored answers, the table's columns, the logs| Any| Read| **The code appears in none of them.** It is in the one response that shows it (`initiateHandshake`, to the rider, and again to the same rider's retry while it is the live one) and in the one text that carries it; the digest is a column no login reads; the lane reads seven columns of the handshake and not the digest| `APP`, `RLS`|
| `GBT-D23`| A collection's dispute: the vendor of the pickup, another vendor, a rider, an officer, the runtime login writing the table or calling the operation under a wrong key| Each| Raise or change a dispute, read one, or dispute a stop that has not closed, twice, or that is not the vendor's| **Only the vendor whose pickup it is raises one, once, after the stop has closed**; another vendor's stop is `NOT_FOUND`; no statement of the runtime login writes the table; the item is read by Ops in the stop's hub and by its vendor and by nobody else; the dispute never changes the stop and never holds the manifest| `RLS`, definer|
| `GBT-D24`| An arrived stop's failure report: the assigned rider under its key, another rider, the same rider under another key, staff, a Vendor| Each| Fail the stop, with a snapshot of the reason that the catalogue does not bear out (a label, an attribution, a code or a domain it does not hold, a retired reason, a note, a contact attempt or a photo the reason asks for and the report lacks, a member or a moment of the writer's, an attempt out of shape), or with another column in the same statement (the place, the claim, the arrival)| **Only the assigned rider, under the key, for a stop of its own run in progress that it has arrived at**, and only with what the catalogue and the clock state: every other writer finds no row or is refused; the moment is the database's, named by the snapshot; a failure writes the state, the category, the reason and the moment and nothing else; a stop with a count is never failed (the rider's key reads its own record, so the trigger finds it); a failed stop is frozen for every login| `RLS`, guard|
| `GBT-D25`| The completion of a run by the system over a failed stop: the rider's key, another rider, another key; a run with a stop still to be worked, with something collected, with a custody handover pending, or with more changed in the same statement| Each| Complete the run| **Only the assigned rider, under the failure key, when every stop is terminal, nothing was collected and no handover is pending**, and only the state and its moment change; the key reads the custody table so that the guard sees a handover; every other case is refused whole, the stop's failure with it| `RLS`, guard|
| `GBT-D26`| The ledger's arms for the failure and for the completion it causes| The rider under its key, under another key, another rider| Write `pickup.stop.failed` or `pickup.manifest.completed` with any member the stored stop or run does not bear out (reason, label, related identifiers, detail, hub, correlation, state, tier), with a note, a diff or any free-form member, for a stop that did not fail, or another rider's| **Each is refused**; the events are the act's own, bound member for member to the stored rows, and carry no note| `RLS`|

## 7. Family E — SYSTEM principal

SYSTEM is an explicit task capability plus the trusted envelope — **never a fabricated Staff `ALL`**.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-E1`| Worker context established from a valid `Outbox` envelope| SYSTEM| Read the named aggregate| **Permitted**, bounded to the envelope's scope| `RLS`|
| `GBT-E2`| Worker sets `hub_scope_mode = ALL` directly| SYSTEM| Read across hubs| **Denied.** SYSTEM has no Staff `ALL` branch| `RLS`|
| `GBT-E3`| Task class not permitted on the target table| SYSTEM| Read or write it| **Denied** by the task capability predicate| `RLS`|
| `GBT-E4`| SYSTEM context with no task capability| SYSTEM| Any protected read| **Denied**| `RLS`|
| `GBT-E5`| SYSTEM context under `authentication`| SYSTEM| Read a business table; inspect the credential repository port| **Business tables denied** by the policy (no `authentication` branch). **The port offers by-key lookups and no list or scan method**, and the grants limit the columns it may `UPDATE` (Registry §5.2)| `RLS` + `APP`|
| `GBT-E6`| The API runtime sets the `seed` capability| API runtime| Write a table only a seed writes| **Denied** — the API runtime holds no DML grant on it, whatever label the context carries| `GRANT`|
| `GBT-E7`| Every policy in the catalogue| Catalogue check| Scan `pg_policy` for a `SYSTEM` branch with no capability test (`task_capability()` or `outbox_task_permits`)| **None.** Every `SYSTEM` branch names one capability| `APP`|
| `GBT-E8`| The `bootstrap` capability| `melarc_provisioning`, and the API runtime| Insert a `StaffIdentity` that is not of the bootstrap shape (`created_by` or `approved_by` not the reserved system actor), or run the bootstrap against a non-empty staff table| **Denied** by the `WITH CHECK` of the `bootstrap` branch, and the command refuses a non-empty table. The residual risk that code running as the API could assert the label is accepted (`SECURITY_DESIGN.md` §14.1)| `RLS` + `APP`|

## 8. Family F — Writes and scope mutation

`USING` bounds the row a statement may **see**; `WITH CHECK` bounds the row it may **produce**. Both are tested separately because a `USING`-only policy passes every read test.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-F1`| Staff authorised for Hub A only| Ops Staff| `INSERT` a row with `responsible_hub_id` = Hub B| **Refused by `WITH CHECK`**| `RLS`|
| `GBT-F2`| Staff authorised for Hub A, holding a Hub A row| Ops Staff| `UPDATE` its hub to Hub B| **Refused by `WITH CHECK`.** `USING` alone permits this| `RLS`|
| `GBT-F3`| Vendor A holds its own row| Vendor A| `UPDATE` `vendor_organization_id` to Vendor B| **Refused by `WITH CHECK`**| `RLS`|
| `GBT-F4`| Rider A holds an assigned stop| Rider A| Substitute Rider B's assignment| **Refused**| `RLS`|
| `GBT-F5`| A `DeliveryStop` with derived `responsible_hub_id`| Any writer| Mutate the derived scope column| **Refused** by the immutability trigger| `CONSTRAINT`|
| `GBT-F6`| A Hub A `DeliveryRun` exists| Any writer| Insert a Hub B `DeliveryStop` referencing it| **Refused** by the composite foreign key| `CONSTRAINT`|

## 9. Family G — PickupRequest hub reassignment

The one **explicitly permitted** scope mutation in the registry. Every negative below is a way it must not become a general edit.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-G1`| Pre-custody request; actor authorised for source **and** target hub| Ops / Senior Ops / Platform Admin| `reassignPickupRequestHub`| **Succeeds**, scope changes atomically, audit written| `APP` + `RLS`|
| `GBT-G2`| Request already planned into a manifest, run **not started**| Authorised actor| Reassign| **Succeeds**; old stop and planning assignments **revoked atomically**| `APP`|
| `GBT-G3`| As above, after the command| Previous hub's staff| Read the request through the old manifest| **Denied.** No stale artifact keeps conferring the former scope| `RLS`|
| `GBT-G4`| As above, after the command| Previously assigned rider| Read the request| **Denied**| `RLS`|
| `GBT-G5`| Any actor| Any| Generic `PATCH` of `responsible_hub_id`| **Refused.** No such field is accepted| `APP`|
| `GBT-G6`| Actor authorised for the **target** hub only| Ops Staff| Reassign| **`HUB_SCOPE_VIOLATION`**| `APP` + `RLS`|
| `GBT-G7`| Actor authorised for the **source** hub only| Ops Staff| Reassign into an unauthorised hub| **`HUB_SCOPE_VIOLATION`** — exporting work beyond your own authority| `APP` + `RLS`|
| `GBT-G8`| Rider pickup or run has started| Authorised actor| Reassign| **`STATE_CONFLICT`**| `APP`|
| `GBT-G9`| Custody exists| Authorised actor| Reassign| **`STATE_CONFLICT`.** Inter-hub transfer is never simulated this way| `APP`|
| `GBT-G10`| A completed reassignment| —| Inspect historical custody records| **They do not move.** History stays with the hub that made it| `APP`|
| `GBT-G11`| A completed reassignment| —| Inspect the audit trail| `pickup.request.hub_reassigned`, **enhanced**, carrying previous hub, new hub, actor, correlation id and every revoked artifact| `APP`|

## 10. Family H — Trusted Outbox envelope

The family that proves the broker cannot create authority.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-H1`| A business mutation commits| —| Compare `Outbox` authority fields to the aggregate| **Equal**, and written in the **same transaction**| `APP`|
| `GBT-H2`| HTTP request carrying `responsible_hub_id` / `vendor_organization_id` in its body| Any client| Create work| **Envelope scope is server-derived.** Client input never reaches it| `APP`|
| `GBT-H3`| Broker message carrying forged Hub, Vendor or Rider scope| Attacker| Deliver to worker| **Ignored.** The stored row is authoritative; inconsistent metadata is rejected| `WORKER`|
| `GBT-H4`| Normal execution| Worker| Observe ordering| **`Outbox` is read before any business context is established**| `WORKER`|
| `GBT-H5`| Normal execution| Worker| Observe context source| Established **from the stored envelope**, transaction-locally| `WORKER`|
| `GBT-H6`| Normal execution| Worker| Observe aggregate load| Reloaded **under RLS**, after context| `RLS`|
| `GBT-H7`| Envelope scope and reloaded aggregate disagree| Worker| Execute| **No business side effect** · abort · dead-letter · security signal · **never widen scope**| `WORKER`|
| `GBT-H8`| Relay identity| Relay| Update an envelope authority field| **Refused**| `GRANT`|
| `GBT-H9`| Relay identity| Relay| Any business `INSERT`/`UPDATE`/`DELETE`| **Refused**| `GRANT`|
| `GBT-H10`| Worker whose task class does not cover this event type| Worker| Execute the task| **Refused at step 4**| `WORKER`|
| `GBT-H11`| Any API caller| Any| Read arbitrary `Outbox` rows through the API| **No such operation exists**| `APP`|

## 11. Family I — Idempotency

The critical failure mode is not merely a key collision — it is **one caller receiving another caller's stored response**.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-I1`| Vendors A and B both send `Idempotency-Key: retry-1` on the same operation| Vendor B| Submit| **Executes normally.** Independent namespace — **no replay of Vendor A's result**| `APP`|
| `GBT-I2`| A Staff principal and a Vendor principal use the same text key| Either| Submit| **No collision**| `APP`|
| `GBT-I3`| Same principal · same operation · same key · **same** payload| Any| Resubmit| **Replays** the original result| `APP`|
| `GBT-I4`| Same principal · same operation · same key · **changed** payload| Any| Resubmit| **`IDEMPOTENCY_KEY_CONFLICT`**| `APP`|
| `GBT-I5`| Same principal · **different operation** · same key| Any| Submit| **No collision**| `APP`|
| `GBT-I6`| Any stored result| A different principal| Present the matching key| **Never returned**| `RLS` + `APP`|
| `GBT-I7`| A SYSTEM task| SYSTEM| Write an idempotency record| Principal is a **stable non-null task identity** — never null, never a wildcard, never one shared worker identity| `APP`|
| `GBT-I8`| The uniqueness constraint| —| Inspect| Covers `principal_type + principal_id + operation_id + idempotency_key`| `CONSTRAINT`|

## 12. Family J — Technical identities

**Assert the refusal, not the configuration.** A role's effective authority is what the database refuses, never what a settings table claims — so every row executes the attempt.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-J1`| `melarc_api_runtime`| API runtime| DDL on a protected table| **Error**| `GRANT`|
| `GBT-J2`| `melarc_api_runtime`| API runtime| `ALTER POLICY` / `CREATE POLICY`| **Error**| `GRANT`|
| `GBT-J3`| `melarc_api_runtime`| API runtime| `ALTER TABLE ... OWNER TO` / become owner| **Error**| `GRANT`|
| `GBT-J4`| `melarc_api_runtime`| API runtime| `ALTER ROLE ... BYPASSRLS`| **Error**| `GRANT`|
| `GBT-J5`| `melarc_api_runtime`| API runtime| `GRANT` itself a role| **Error**| `GRANT`|
| `GBT-J6`| `melarc_api_runtime`| API runtime| `UPDATE` or `DELETE` on `AuditEvent`| **Error.** Insert-only grant| `GRANT`|
| `GBT-J7`| `melarc_worker_runtime`| Worker| Read a business table unrelated to its task class| **Error.** There is no default all-table read| `GRANT`|
| `GBT-J8`| `melarc_worker_runtime`| Worker| DDL, or alter a role| **Error**| `GRANT`|
| `GBT-J9`| `melarc_scheduler_runtime`| Scheduler| Arbitrary business DML| **Error**| `GRANT`|
| `GBT-J10`| `melarc_outbox_relay_runtime`| Relay| Mutate a business aggregate| **Error**| `GRANT`|
| `GBT-J11`| `melarc_outbox_relay_runtime`| Relay| Rewrite an `Outbox` security field| **Error**| `GRANT`|
| `GBT-J12`| Any runtime identity| API / worker / scheduler / relay| `SET ROLE melarc_migration_elevated`| **Error**| `GRANT`|
| `GBT-J13`| Any runtime identity| API / worker / scheduler / relay| `SET ROLE melarc_owner`| **Error** — and `melarc_owner` is `NOLOGIN`| `GRANT`|
| `GBT-J14`| `melarc_owner`| —| Log in| **Refused.** `NOLOGIN`| `GRANT`|
| `GBT-J15`| Normal application database credential| API runtime| Perform backup-plane authority| **Denied**| `INFRA`|
| `GBT-J16`| `melarc_api_runtime`, the actual runtime login| API runtime| `CREATE` in a schema or the database, own a function or a schema, or execute a `SECURITY DEFINER` function it was not granted| **Error**, and the posture check reports the same finding when it is configured so| `GRANT`|
| `GBT-J17`| `melarc_provisioning`| Provisioning| Appear in the API's or a worker's configuration, run DDL, or `SET ROLE melarc_migration_elevated`| **Absent / Error**| `GRANT` + `INFRA`|
| `GBT-J18`| A statement, lock wait, idle transaction and whole transaction each run past their deadline| API runtime| Continue using the connection| **Ends at the deadline**; the connection's state is discarded, never reused| `APP`|
| `GBT-J19`| The policy tables `RoleBundle`, `RoleBundleGrant` and `FixedPermissionPolicy` under the runtime login, and the advisory-lock protocol| `melarc_api_runtime`| `UPDATE` each; `SELECT … FOR SHARE` each; call the transaction-scoped advisory functions; look for a session-level advisory call in the application; reuse a pooled connection after commit, rollback and an aborted transaction| `UPDATE` and the row-locking `SELECT` are **refused**, the catalog shows **no `UPDATE` grant**, the transaction-scoped functions run, no session-level call exists, and no advisory lock survives the transaction. **Run under the actual runtime login, never the owner; an acceptance obligation; run** (S0.27, `policy-change.db.test.ts`)| `GRANT`|

## 13. Family K — Migration and deployment authority

Not *tested* by observing that the role names differ. The choreography is executed.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-K1`| Deployment begins| Deployment workload identity| Obtain `melarc_migration_elevated`| **Succeeds**, and the acquisition is infrastructure-audited| `INFRA`|
| `GBT-K2`| Migration running| `melarc_migration_elevated`| Required ownership / schema / RLS operation| **Succeeds** — it is the privileged identity and is treated as one| `GRANT`|
| `GBT-K3`| Migration completes| —| Inspect table ownership| Owned by **`melarc_owner`**, which is **`NOLOGIN`**| `GRANT`|
| `GBT-K4`| Migration completes| —| Elevated credential lifecycle| **Withdrawn, expired or made unusable**| `INFRA`|
| `GBT-K5`| After deployment| API runtime| Use the elevated credential| **Fails**| `INFRA` + `GRANT`|
| `GBT-K6`| After deployment| Worker runtime| Use the elevated credential| **Fails**| `INFRA` + `GRANT`|
| `GBT-K7`| A migration adding a protected table| —| Inspect the migration| `ENABLE` **and** `FORCE ROW LEVEL SECURITY` in the same migration| `GRANT`|

## 14. Family L — Vendor master versus operational history

Vendor X operates in Hub A and Hub B throughout.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-L1`| Hub A authority| Hub A Ops / Senior Ops| Look up the Vendor X **master**| **Permitted** where operationally allowed| `RLS`|
| `GBT-L2`| Hub A authority| Hub A Senior Ops| Read Vendor X **Hub A** operational history| **Permitted**| `RLS`|
| `GBT-L3`| Hub A authority, after loading the master| Hub A Senior Ops| Read Vendor X **Hub B** history| **Denied.** The master lookup grants nothing operational| `RLS`|
| `GBT-L4`| Hub B authority| Hub B Senior Ops| Read Vendor X **Hub A** history| **Denied**| `RLS`|
| `GBT-L5`| Hub A authority| Hub A Senior Ops| Read the canonical cross-Hub `VendorStatement`| **Denied**| `RLS`|
| `GBT-L6`| Global authority| Platform Admin| Read permitted global scope| **Permitted**| `RLS`|
| `GBT-L7`| Existing Finance authority| Finance| Read globally authorised financial / reconciliation data| **Permitted** under the existing Finance authority| `RLS`|
| `GBT-L8`| Existing Finance authority| Finance| Vendor administration or write| **Denied.** Finance authority does not grant Vendor administration or write| `APP`|
| `GBT-L9`| Vendor's own records across hubs| Vendor X| Read them| **Permitted** where an existing Vendor permission allows the read| `RLS`|
| `GBT-L10`| Vendor X records| Vendor Y| Read them| **Denied**| `RLS`|
| `GBT-L11`| Hub A authority only| Hub A Senior Ops| Read the canonical `VendorSuspensionHold` record — grounds, actor, held items, disposition| **Denied.** Requires `vendor.read` at **all-Hub** grant scope| `RLS`|
| `GBT-L12`| Hub A authority only| Hub A Senior Ops| Read a `SecurityRiskHold`| **Denied.** §35.12.8's fourth condition is not platform-visible| `RLS`|
| `GBT-L13`| Hub A authority only| Hub A Senior Ops| Read the canonical `VendorAccountAllowance` control record| **Denied.** Its control key is Platform Admin only (§35.12.3)| `RLS`|
| `GBT-L14`| `vendor.read` held at **all-Hub** scope| Platform Admin| Read all three control records| **Permitted**| `RLS`|
| `GBT-L15`| Hub A authority only| Hub A Ops| Read `VendorOrganization.status` and the allowance **state** to decide whether to book| **Permitted.** §36.12 carries the operational yes/no on records Hub staff already read| `RLS`|
| `GBT-L16`| Hub A authority only, **no** all-Hub `settlement.read`| Hub A Senior Ops| Read the canonical global `VendorStatement`| **Denied.** Hub-filtered operational projections are a different resource| `RLS`|
| `GBT-L17`| Global Vendor master is readable| Hub A Ops| Reach a control record **through** the master lookup| **Denied.** Global identification is not global administration| `RLS`|

## 15. Family M — Evidence owner-aware scope

A `VENDOR_ORGANIZATION` Evidence owner has **no Hub**. These tests prove that the model does not invent one.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-M1`| `owner_type = VENDOR_ORGANIZATION`, Vendor A, `responsible_hub_id` **NULL**| Vendor A| Read| **Permitted** where Evidence read is authorised — **no hub invented**| `RLS`|
| `GBT-M2`| As above| Vendor B| Read| **Denied**| `RLS`|
| `GBT-M3`| As above| Hub A staff with a hub set| Read| **A Staff hub set does not convert a vendor-global object into a hub-global one**| `RLS`|
| `GBT-M4`| Hub-scoped operational owner in Hub A| Hub A staff| Read| **Permitted** per existing authorization| `RLS`|
| `GBT-M5`| Hub-scoped operational owner in Hub A| Hub B-only staff| Read| **Denied**| `RLS`|
| `GBT-M6`| `VENDOR_ORGANIZATION` owner **carrying a hub**| Any writer| Persist| **Rejected as invalid** — not a default to fill in| `CONSTRAINT`|
| `GBT-M7`| Vendor owner id **mismatching** `vendor_organization_id`| Any writer| Persist| **Rejected**| `CONSTRAINT`|
| `GBT-M8`| Hub-scoped owner **with no hub**| Any writer| Persist| **Rejected**| `CONSTRAINT`|
| `GBT-M9`| Either scope field| Any client| Set it on create| **Not accepted.** Both are server-derived| `APP`|

## 16. Family N — Evidence signed object operations

*Private* is tested as **authorization-private**, not as unreachable.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-N1`| A stored object| Anonymous| `GET` it directly| **Denied**| `INFRA`|
| `GBT-N2`| The object store| Anonymous| `PUT` an object| **Denied**| `INFRA`|
| `GBT-N3`| The bucket / container| Anonymous or any| List objects| **Denied**| `INFRA`|
| `GBT-N4`| Any object| —| Obtain a permanent public URL| **None exists**| `INFRA`|
| `GBT-N5`| An authorised upload| Authorised caller| Redeem the signed capability| **Succeeds for exactly one object**| `INFRA`|
| `GBT-N6`| An upload authorization| Holder| Redeem after **15 minutes**| **Denied.** `evidence_upload_authorization_ttl_minutes`| `INFRA`|
| `GBT-N7`| An authorised retrieval| Authorised caller| Redeem the signed capability| **Succeeds for exactly one object**| `INFRA`|
| `GBT-N8`| A retrieval authorization| Holder| Redeem after **5 minutes**| **Denied.** `evidence_retrieval_authorization_ttl_minutes`| `INFRA`|
| `GBT-N9`| A signed authorization for object A| Holder| Alter the key or path to object B| **Signature invalid — denied**| `INFRA`|
| `GBT-N10`| A signed authorization| Holder| Enumerate siblings| **No listing authority**| `INFRA`|
| `GBT-N11`| Evidence not yet `STORED`| Authorised caller| Request a retrieval authorization| **`EVIDENCE_NOT_STORED`**| `APP`|
| `GBT-N12`| Evidence that principal-specific RLS denies| Another principal| Request a retrieval authorization| **Denied** — the authorization is never issued| `RLS` + `APP`|
| `GBT-N13`| An issued authorization| —| Search every log, trace and error report| **The signed URL appears in none of them**| `APP`|
| `GBT-N14`| A completed upload with a spoofed MIME type| Uploader| Complete| **Rejected on the actual file signature**; record stays `PENDING_UPLOAD`, `VALIDATION_FAILED`| `APP`|
| `GBT-N15`| Oversize, checksum mismatch, or malicious content| Uploader| Complete| **Never reaches `STORED`**| `APP`|

## 17. Family O — Settings values

Mechanical assertions against the canonical settings authority.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-O1`| `contracts/settings.md`| —| Extract `evidence_upload_authorization_ttl_minutes`| **15**, exactly once, `CONFIRMED`| `APP`|
| `GBT-O2`| `contracts/settings.md`| —| Extract `evidence_retrieval_authorization_ttl_minutes`| **5**, exactly once, `CONFIRMED`| `APP`|
| `GBT-O3`| `contracts/settings.md`| —| Extract `audit_integrity_checkpoint_interval_minutes`| **15**, exactly once, `CONFIRMED`| `APP`|
| `GBT-O4`| `contracts/settings.md`| —| Look for `evidence_signed_url_ttl_minutes` as a live key| **Absent from §7.1–§7.5 and §7.7.** Retired to §7.6| `APP`|
| `GBT-O5`| `contracts/settings.md` §7.7| —| Extract the rate-limit buckets and compare the runtime limiter against the contract| **Exactly six canonical buckets**, names and **credential-oriented keying as `settings.md` §7.7 states it** — staff identity · MFA challenge and principal · Vendor account **and** registered device · Rider submitted phone number · recovery principal · active Session. **Launch values read from the contract, never hard-coded in the test**: staff **10** · privileged MFA **10** · vendor **10** · rider challenge **20** · recovery **10** · authenticated API **120**, per minute. **No IP or source-address bucket exists in the application** (the edge's per-source ceiling is infrastructure, `DEPLOYMENT_AND_ENVIRONMENTS.md` §12.2). The two sub-ceilings — report/export initiation **10/min**, provider-initiating operation **20/min** — are **inside** `rate_limit_authenticated_api` and must not be counted as a seventh or eighth bucket. The provider-initiating one is **enforced** (review closeout of 5 November 2026) as a counter beside the six buckets, in the limiter's closed set of names and keyed on the same Session; the buckets stay six. Proven by `provider-initiating-coverage.test.ts` (the routes that declare it are exactly the operations that write a notification envelope), `provider-ceiling-routes.db.test.ts` (each of the five, one counter for the session, a read and another session untouched, a concurrent burst) and `alone/rate-limiter.db.test.ts` (the counter itself)| `APP`|
| `GBT-O6`| `contracts/settings.md` §7.7 and `SECURITY_DESIGN.md` §13.4c, §14.12| —| Run the limiter against two API processes sharing one database, and look for hash admission, transport ceilings or the edge ceiling presented as a bucket or a settings key| **The state is PostgreSQL-authoritative in any integrated environment** (the in-memory adapter is a unit-test double only); a request refused by the rate limit or by hash admission is neither verified nor counted; the engineering ceilings are **not** a seventh bucket and **not** a settings key; and the `SECURITY_DESIGN.md` §14.12 proof holds — persistence across a restart, the exact threshold under concurrent admission, expiry, a flood of distinct identifiers, capacity exhaustion, a store outage (fail closed), a key rotation (no allowance reset), the additional-device account key, and no counter increment on overload| `APP`|
| `GBT-O7`| `DEPLOYMENT_AND_ENVIRONMENTS.md` §12.2 and `SECURITY_DESIGN.md` §14.12| —| Send requests with a spoofed `X-Forwarded-For` to a direct-local server, and then through the documented proxy topology, from several users behind one shared address| **`trust proxy` is off by default and never set unconditionally**: a spoofed forwarded address changes no bucket key and no audit address; behind the documented topology only the last trusted hop is believed; users sharing an address are not throttled together, because no bucket is keyed on an address| `APP` + `EDGE`|

## 18. Family P — Encryption at rest

Structural assertions that a posture exists for every required class.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-P1`| Architecture| —| Live PostgreSQL primary and storage| **Encryption at rest required**| `INFRA`|
| `GBT-P2`| Architecture| —| **WAL and PITR material**| **Required** — the class most often left outside the guarantee| `INFRA`|
| `GBT-P3`| Architecture| —| Snapshots and database backups| **Required**| `INFRA`|
| `GBT-P4`| Architecture| —| Evidence object storage and **quarantine objects**| **Required**, before validation as well as after| `INFRA`|
| `GBT-P5`| Architecture| —| Object versions and backup-plane copies| **Required**| `INFRA`|
| `GBT-P6`| Architecture| —| Application-level KMS encryption for TOTP| **Still required and not replaced** by storage encryption| `APP`|

## 19. Family Q — OpenAPI topology

Parsed from the contract, because the contract is what generates clients.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-Q1`| `contracts/openapi.yaml`| —| Read the default server| **Relative `/api/v1`**| `APP`|
| `GBT-Q2`| `contracts/openapi.yaml`| —| Check the default is not a dedicated API host| **No `https://api…` default** drives Ops/Vendor cookie calls| `APP`|
| `GBT-Q3`| `contracts/openapi.yaml`| —| Inspect the retained API host entry| Present **and explicitly labelled non-browser**| `APP`|
| `GBT-Q4`| `contracts/openapi.yaml`| —| Cookie declarations| All three remain **host-only**| `APP`|
| `GBT-Q5`| `contracts/openapi.yaml`| —| Browser Session + CSRF schemes| **Unchanged**| `APP`|
| `GBT-Q6`| `contracts/openapi.yaml`| —| Rider Bearer semantics| **Unchanged**| `APP`|
| `GBT-Q7`| `contracts/openapi.yaml`| —| `createEvidenceRetrievalAuthorization`| **Present**| `APP`|
| `GBT-Q8`| `contracts/openapi.yaml`| —| `reassignPickupRequestHub`| **Present**| `APP`|
| `GBT-Q9`| `contracts/openapi.yaml`| —| `Evidence.responsible_hub_id`| **Nullable and not required** — the Vendor-global representation is valid| `APP`|
| `GBT-Q10`| Deployed Ops surface| Browser| Issue an API call| Same-origin `https://ops.<domain>/api/v1/…`| `EDGE`|
| `GBT-Q11`| `contracts/openapi.yaml`| —| Count the **root** `servers` entries| **Exactly one**, and it is relative| `APP`|
| `GBT-Q12`| `contracts/openapi.yaml`| —| Look for a cross-origin host in the **root** list| **Absent.** No operation inherits one| `APP`|
| `GBT-Q13`| `contracts/openapi.yaml`| —| Inspect the Rider native operations| Each declares its **own** `servers`, carrying the dedicated host **and** same-origin first| `APP`|
| `GBT-Q14`| Generated **browser** client| Ops / Vendor| Resolve the server for any cookie-authenticated operation| **Same-origin `/api/v1`**, never `https://api.…`| `APP`|
| `GBT-Q15`| Generated **native** client| Rider Android| Resolve the server for `riderSignIn`| The **dedicated host is available** to it, structurally and not by prose| `APP`|

## 20. Family R — AdHocSender block reach

Two reach levels and exactly two. **The lift of a block was specified on 9 December 2026 (`SLICE-008`, D-08-09, [state-machines.md](../contracts/state-machines.md) §29): `GBT-R9` to `GBT-R12` test it.**

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-R1`| Hub A Senior Ops creates a `HUB_LOCAL` block| Hub A Senior Ops| Create| **Succeeds** with mandatory reason and audit| `APP`|
| `GBT-R2`| That block exists| Sender| Book in **Hub A**| **Refused**| `APP`|
| `GBT-R3`| That block exists| Sender| Book in **Hub B**| **Permitted.** A Hub A block does not silently ban elsewhere| `APP`|
| `GBT-R4`| Hub A Senior Ops| Hub A Senior Ops| Create a `PLATFORM_WIDE` block| **Denied**| `APP`|
| `GBT-R5`| Platform Admin| Platform Admin| Create a `PLATFORM_WIDE` block| **Succeeds** — mandatory reason, **enhanced audit**| `APP`|
| `GBT-R6`| That block exists| Sender| Book in any hub| **Refused everywhere**| `APP`|
| `GBT-R7`| A block row| —| Inspect the representation| Explicit `scope` discriminator. **Platform-wide reach is never inferred from a null `hub_id`**| `CONSTRAINT`|
| `GBT-R8`| A block row with `scope` absent| Any writer| Persist| **Rejected as invalid** — a missing value is never maximal| `CONSTRAINT`|
| `GBT-R9`| A `HUB_LOCAL` block of Hub A exists| Hub A Senior Ops| Lift it| **Succeeds** with a mandatory reason; the block stays on the record; the sender books in Hub A again| `APP`|
| `GBT-R10`| A `PLATFORM_WIDE` block exists| Hub A Senior Ops, then Platform Admin| Lift it| **Denied** to the Senior Ops (`INSUFFICIENT_AUTHORITY`); **succeeds** for the Platform Admin, with enhanced audit| `APP` + `CONSTRAINT`|
| `GBT-R11`| A `HUB_LOCAL` block of Hub A exists| Hub B Senior Ops| Lift it| **Not found**: a hub-local block is read, and so lifted, by the staff of its hub and by an all-hub reader alone| `APP` + `RLS`|
| `GBT-R12`| A block exists, or has been lifted| Any writer, the owner of the table included| Change its reach, grounds or reason, change a lifted block, or delete one| **Refused**: a block stays as it was made and a lifted one is final| `CONSTRAINT`|

## 21. Family S — Persistent-table classification

The family that replaces a validator's private exception list.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-S1`| `data-scope-registry.md`| —| Every persistent **business** table| **Represented** in §4| `APP`|
| `GBT-S2`| `data-scope-registry.md`| —| Every persistent **technical** table| **Represented** in §6 **and** §4| `APP`|
| `GBT-S3`| `data-scope-registry.md`| —| Every §6 row| Carries source document and section — **no row lacks source authority**| `APP`|
| `GBT-S4`| contract-consistency validation's source| —| Search for a technical-table exception dictionary| **None exists**| `APP`|
| `GBT-S5`| A new technical table added to architecture only| —| Compare the current contract declarations| **Fails** until declared in §6 and §4| `APP`|

## 22. Family T — Audit integrity

Detection, not prevention. **No row here claims tamper-proof.**

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-T1`| Existing audit history| Any runtime identity| `UPDATE` or `DELETE` an `AuditEvent`| **Error**| `GRANT`|
| `GBT-T2`| The immutable archive| Any runtime identity| Delete an archived object| **Denied**| `INFRA`|
| `GBT-T3`| A historical event modified out of band| Verifier| Verify against the checkpoint| **Detected** — hash no longer matches the manifest| `APP`|
| `GBT-T4`| A historical event deleted out of band| Verifier| Verify| **Detected** — the manifest names an identifier the store lacks| `APP`|
| `GBT-T5`| A fabricated event inserted into history| Verifier| Verify| **Detected** — the batch hashes to a different manifest| `APP`|
| `GBT-T6`| A checkpoint removed or replaced| Verifier| Verify the chain| **Detected** — the next previous-hash does not resolve| `APP`|
| `GBT-T7`| A checkpoint signature| Verifier| Validate through KMS| **Verifies**; a forged one does not| `INFRA`|
| `GBT-T8`| Checkpoint cadence| —| Measure the interval| **15 minutes** — `audit_integrity_checkpoint_interval_minutes`| `APP`|
| `GBT-T9`| The archive write fails| —| —| **Alert fires**| `INFRA`|
| `GBT-T10`| An enhanced-audit action whose primary audit write cannot commit| Privileged actor| Perform it| **The action does not happen.** Fail closed, and it alerts| `APP`|

## 23. Family U — Secret and telemetry redaction

**Every row runs twice — once on a successful request and once on a failing one** — and *Attempts* always means the same act: **search every sink** (application, worker and reverse-proxy logs, traces and APM spans, exception reports).

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-U1`| Staff sign-in, both outcomes| Telemetry auditor| Search every sink| **No `Authorization`, `Cookie` or `Set-Cookie` value**| `APP`|
| `GBT-U2`| Any unsafe browser request, accepted and rejected| Telemetry auditor| Search every sink| **No `X-CSRF-Token`, no `melarc_csrf` value**| `APP`|
| `GBT-U3`| Credential setup and sign-in, both outcomes| Telemetry auditor| Search every sink| **No password, no PIN**| `APP`|
| `GBT-U4`| MFA enrolment and challenge, both outcomes| Telemetry auditor| Search every sink| **No TOTP value and no seed**| `APP`|
| `GBT-U5`| Setup and recovery flows, both outcomes| Telemetry auditor| Search every sink| **No `SetupGrant` or `RecoveryRequest` token**| `APP`|
| `GBT-U6`| Vendor sign-in, both outcomes| Telemetry auditor| Search every sink| **No `melarc_vendor_device` value**| `APP`|
| `GBT-U7`| Any authenticated request, both outcomes| Telemetry auditor| Search every sink| **No Session credential**| `APP`|
| `GBT-U8`| An authorised Evidence retrieval| Telemetry auditor| Search every sink| **No signed Evidence URL** — a bearer capability, so a logged one is an access grant| `APP`|
| `GBT-U9`| A provider call, success and timeout| Telemetry auditor| Search every sink| **No provider secret**| `APP`|
| `GBT-U10`| Rider sign-in, both outcomes| Telemetry auditor| Search every sink| **No rider private key material**| `APP`|

## 24. Family V — Backup, restore and key custody

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-V1`| Production backup plane| Application database credential| Enumerate or read snapshots / WAL archive| **Denied**| `INFRA`|
| `GBT-V2`| Production backup plane| Application or worker identity| Delete a snapshot or archived object| **Denied**| `INFRA`|
| `GBT-V3`| Production database| Any human| Connect with a standing shared credential| **No such credential exists**| `INFRA`|
| `GBT-V4`| Emergency access is used| Named human| Any action| **Attributable, MFA-proved, time-bounded, reason-bound, infrastructure-audited**| `INFRA`|
| `GBT-V5`| Pre-launch restore drill| Operator| Run the full sequence into an **isolated** environment| **Every step verifies and both numbers are produced**: **measured RPO ≤24h** against the latest verified recoverable point · **measured RTO ≤4h** using the clock defined in `architecture/OBSERVABILITY_AND_RECOVERY.md` §4.4b · PostgreSQL recovery integrity · required **Evidence/object recovery** · **KMS access** · **audit-integrity verification** · **provider/payment records inside the loss window identified and placed into safe reconciliation or hold handling**. Live-credential isolation is proved by `GBT-V6` and KMS-bound TOTP by `GBT-V7`; this row does not repeat them. **A drill that completes without both numbers is a FAIL**| `INFRA`|
| `GBT-V6`| Restored isolated environment| —| Attempt an SMS send or payment call| **Cannot reach a live provider credential**| `INFRA`|
| `GBT-V7`| Restored environment| —| Decrypt a representative TOTP seed| **Succeeds only with restored KMS access**| `INFRA`|
| `GBT-V8`| KMS unavailable| Application| Start up| **Fails to start.** No degraded mode| `APP`|
| `GBT-V9`| KMS unavailable at runtime| Privileged user| Sign in with TOTP| **Fails closed.** No fallback that skips the second factor| `APP`|
| `GBT-V10`| Pepper rotated to a new version| Existing user| Sign in with an existing password| **Succeeds** under the recorded `pepper_version`, and may rehash| `APP`|

## 25. Family W — Browser origin, cookies and CSRF

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-W1`| A valid Ops Portal session cookie| Holder| Authenticate to the Vendor PWA surface| **Rejected.** Host-only cookies, separate origins| `EDGE` + `APP`|
| `GBT-W2`| A valid Vendor PWA session cookie| Holder| Authenticate to the Ops Portal surface| **Rejected**| `EDGE` + `APP`|
| `GBT-W3`| A cookie issued by `ops.<domain>`| Browser| Send it to `vendor.<domain>`| **Not sent.** No `Domain` attribute is set| `EDGE`|
| `GBT-W4`| CORS configuration| Any origin| Obtain a credentialed wildcard response| **Impossible.** Strict allowed-origin list| `EDGE`|
| `GBT-W5`| An unexpected `Origin` header| Attacker| Any browser-sensitive request| **Rejected, including on pre-session endpoints**| `EDGE` + `APP`|
| `GBT-W6`| A cookie-authenticated unsafe request with no CSRF token| Attacker| Submit| **`CSRF_VALIDATION_FAILED`**| `APP`|
| `GBT-W7`| A Rider Bearer request| Rider| Submit without a CSRF token| **Succeeds.** Bearer credentials are not attached automatically| `APP`|
| `GBT-W8`| Every API response, authentication and recovery included| —| Inspect cache headers| **`Cache-Control: no-store`**, sent by the API itself as a platform rule| `EDGE` + `APP`|
| `GBT-W9`| Any browser surface response| —| Inspect security headers| CSP · `frame-ancestors 'none'` · `nosniff` · restrictive Referrer Policy · HSTS| `EDGE`|
| `GBT-W10`| A safe read operation| Any| Submit with a CSRF token| **Not required**| `APP`|
| `GBT-W11`| A browser pre-session mutation (sign-in, setup, recovery) with a missing, `null` or unapproved `Origin`| Attacker| Submit| **`403` `CSRF_VALIDATION_FAILED`**; the audit event names the route and the check and no principal that does not exist| `APP`|
| `GBT-W12`| A native Rider operation with no `Origin`; a browser session cookie presented to a Rider-only operation| Rider app; browser| Submit| The first **succeeds**; the second is **refused**. A caller-supplied client-type string or `User-Agent` changes neither| `APP`|
| `GBT-W13`| The trusted HTTPS test origin| Chromium, Firefox, WebKit (branded Chrome, Edge and Safari as smoke or manual)| Sign in, prove MFA, act, sign out, and revoke| Cookies are `Secure`, `HttpOnly` where specified, host-only, `Path`- and `SameSite`-correct; the session credential is **rotated** at sign-in; the protected next request is sent and then refused after sign-out and revocation; deletion uses `Max-Age=0` and leaves `melarc_vendor_device`; **a missing engine is reported blocked, never skipped**| `E2E`|
| `GBT-W14`| A request over the transport limits: an oversized body (also sent chunked), a compressed body, an unsupported media type, invalid framing, a stalled header or body| Any| Submit to the real HTTP server; then submit a small bounded JSON syntax error| The transport refuses promptly with `413` or `415` and **no `Error.code`**, before authentication is consulted and without buffering the body; the bounded syntax error is carried to the validation stage and answered `400` in the refusal order of `permission-enforcement.md` §5.1| `APP` + `EDGE`|
| `GBT-W15`| A cross-site browser mutation that Fetch Metadata marks, and a credentialed preflight from an unlisted origin| Attacker page| Submit the mutation; send the preflight| The mutation is refused `403` `CSRF_VALIDATION_FAILED`; the preflight is refused and the origin is **never reflected**; a safe read, a probe and a preflight receive no blanket `Origin` requirement| `APP` + `EDGE`|
| `GBT-W16`| The setup, recovery and MFA re-enrolment pages opened from a link| Test browser| Open each link, reload, and inspect history, requests, referrers, storage, logs and analytics| The token is read once from the fragment and removed by replacing the history entry; no request, referrer, storage entry, log or analytics event carries it; opening the page redeems nothing (the check it makes when it opens spends nothing and carries the token in a body alone); redemption is a `fetch` `POST` that carries a real `Origin`| `E2E`|

## 26. Family X — Evidence object storage topology

**The family that could not exist while the deployment forbade the endpoint.** *Private* is tested as **authorization-private**, and reachability is tested as a separate property.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-X1`| Evidence object store, no capability held| Anonymous| `GET` an object directly| **Denied**| `INFRA`|
| `GBT-X2`| As above| Anonymous| `PUT` an object| **Denied**| `INFRA`|
| `GBT-X3`| As above| Anonymous| List the bucket or browse the container| **Denied**| `INFRA`|
| `GBT-X4`| Any object| —| Obtain a permanent public URL| **None exists**| `INFRA`|
| `GBT-X5`| A valid short-lived single-object **upload** capability| Authorised caller| Redeem it against the **Internet-reachable** object endpoint| **Succeeds** — the endpoint is reachable and the capability is what authorises| `INFRA`|
| `GBT-X6`| A valid short-lived single-object **retrieval** capability| Authorised caller| Redeem it against the same endpoint| **Succeeds for exactly one object**| `INFRA`|
| `GBT-X7`| A valid capability for object A| Holder| Alter the key or path to object B| **Signature invalid — denied**| `INFRA`|
| `GBT-X8`| A valid capability| Holder| Use it to enumerate siblings| **No listing authority**| `INFRA`|
| `GBT-X9`| An object uploaded, validation not yet passed| Any reader| Retrieve it| **Denied — quarantine/private until completion validation**| `INFRA` + `APP`|
| `GBT-X10`| Deployment configuration| —| Read the public-entry-point statement| **Names the object-service endpoint** as the narrow exception, and the bucket as closed| `INFRA`|

**`GBT-X5` proves the required distinction between reachability and authorization.** The object-service endpoint must be reachable by a holder of a valid signed capability while the bucket remains non-public. **Reachability and access are different properties**, and the matrix asserts both.

## 27. Family Y — Worker task capability

**`unrelated to its task class` is only testable once a capability names its tables.**

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-Y1`| Worker running under `melarc_worker_cap_notification`| Worker| Read `VendorStatement`| **Denied** — outside the capability| `GRANT`|
| `GBT-Y2`| Worker running under `melarc_worker_cap_settlement`| Worker| Read `PickupManifest`| **Denied**| `GRANT`|
| `GBT-Y3`| Worker running under `melarc_worker_cap_evidence_validation`| Worker| Write `Order`| **Denied**| `GRANT`|
| `GBT-Y4`| Worker running under `melarc_worker_cap_audit_integrity`| Worker| `UPDATE` or `DELETE` an `AuditEvent`| **Denied — `INSERT` only on the checkpoint**| `GRANT`|
| `GBT-Y5`| **Base `melarc_worker_runtime` alone**, no capability granted| Worker| Read any protected business table| **Denied — the base identity holds no such grant**| `GRANT`|
| `GBT-Y6`| Base identity alone| Worker| Read `Setting`, `HubSetting`, `ReasonCode`| **Permitted** — configuration is not a business grant| `GRANT`|
| `GBT-Y7`| Base identity alone| Worker| Read one `Outbox` row by `outbox_id`| **Permitted** — the bootstrap capability| `GRANT`|
| `GBT-Y8`| A capability grant set| —| Inspect it against the Registry row| Every table the Registry names for that capability is granted, **and no other**| `GRANT`|
| `GBT-Y9`| Any worker| Worker| Acquire a second capability at runtime| **Denied** — capabilities are granted to the process, not requested by it| `GRANT`|

**`GBT-Y5` proves that the base worker identity alone has no protected-business-table authority.** Task capabilities add only the grants required for their task class.

## 28. Family Z — Technical-table discovery and cross-document consistency

**Structural tests over the record itself.** These are the failure modes the independent audit demonstrated, and they are here because no behavioural test would have caught any of them.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-Z1`| A technical table declared in architecture only, absent from the Registry| Validator| Compare the current contract declarations| **Fails** — three-way reconciliation is exact| `APP`|
| `GBT-Z2`| A technical table in the Registry inventory, declared in no architecture source| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z3`| Registry inventory and §4 classifications disagree| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z4`| Current normative text calls Evidence retrieval unwritten| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z5`| Current normative text calls a signed-URL lifetime unresolved| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z6`| Current normative text describes the checkpoint interval as unresolved even though the canonical setting is defined| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z7`| The settings authority is read| Validator| Extract the three timings| **15 · 5 · 15**, `CONFIRMED`, once each| `APP`|
| `GBT-Z8`| Any normative section defines idempotency as `Idempotency-Key` + route + payload hash| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z9`| Any worker sequence establishes scope before reading the trusted `Outbox`| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z10`| A deployment rule forbids object-storage ingress while signed authorization exists| Validator| Compare the current contract declarations| **Fails**| `APP`|
| `GBT-Z14`| `createEvidenceRetrievalAuthorization` declares `EVIDENCE_NOT_STORED`| Validator| Read the canonical condition| **Covers a single targeted record**, not only an `evidence_ids` collection| `APP`|
| `GBT-Z15`| `domain-model.md` §4's `Evidence` row| Reader| Ask whether a Hub is always required| **No** — conditional, and null for a `VENDOR_ORGANIZATION` owner| `APP`|
| `GBT-Z16`| The `Idempotency-Key` parameter description| Validator| Compare against the operations that declare it| **Covers every declaring operation**, including the non-Rider `reassignPickupRequestHub`| `APP`|

## 29. Family SB — Sender-block reach and disclosure

**Enforcement is not disclosure**, and the two are tested separately.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-SB1`| Hub A Senior Ops creates a `HUB_LOCAL` block| Hub A Senior Ops| Create| **Succeeds** — reason mandatory, audited| `APP`|
| `GBT-SB2`| That block exists| Sender| Book in **Hub A**| **Refused**| `APP`|
| `GBT-SB3`| That block exists| Sender| Book in **Hub B**| **Permitted** — a local block binds one hub| `APP`|
| `GBT-SB4`| That block exists| Hub A Senior Ops| Read the block record, grounds and reason| **Permitted** — authorised for that hub| `RLS`|
| `GBT-SB5`| That block exists| **Unrelated Hub B Staff**| Read the block record, grounds or reason| **Denied** — a local operational judgement is not platform information| `RLS`|
| `GBT-SB6`| That block exists| Hub B booking flow| Determine whether a **platform-wide** block applies| **Answerable without reading Hub A's record**| `RLS` + `APP`|
| `GBT-SB7`| Hub A Senior Ops| Hub A Senior Ops| Create a `PLATFORM_WIDE` block| **Denied**| `APP`|
| `GBT-SB8`| Platform Admin| Platform Admin| Create a `PLATFORM_WIDE` block| **Succeeds** — mandatory reason, **enhanced audit**| `APP`|
| `GBT-SB9`| A platform-wide block exists| Sender| Book in any hub| **Refused everywhere**| `APP`|
| `GBT-SB10`| A platform-wide block exists| Any authenticated Staff| Read it| **Permitted** — it binds every hub| `RLS`|
| `GBT-SB11`| A block row with `scope` absent| Any writer| Persist| **Rejected** — reach is never inferred from a null `hub_id`| `CONSTRAINT`|

**`GBT-SB5` proves that local sender-block grounds are not platform-visible.** **`GBT-SB6` proves enforcement does not require that disclosure**: a booking flow can determine whether a platform-wide block applies without reading an unrelated Hub's local block record.

## 30. Family GS — Operation-bound grant scope

**This family tests operation-bound grant scope.** Every test holds the Session constant and varies only *which grant authorized the operation*.

Throughout: a Staff Session holds **Grant A** — a permission with **`ALL`** Hub scope — and **Grant B** — a different permission scoped to **Hub A only**. Hub B is reachable under Grant A and not under Grant B.

| ID| Setup| Actor| Attempts| Expected| Layer|
|---|---|---|---|---|---|
| `GBT-GS1`| Session holds all-Hub Grant A **and** Hub-A-limited Grant B| Senior Ops| Invoke the operation requiring **Grant B** against a **Hub B** resource| **Denied.** The unrelated all-Hub grant does not broaden this operation| `RLS`|
| `GBT-GS2`| The same Session| Senior Ops| Invoke the **Grant B** operation against a **Hub A** resource| **Permitted**| `RLS`|
| `GBT-GS3`| The same Session| Senior Ops| Invoke the operation requiring **Grant A** against a **Hub B** resource| **Permitted** — that grant does carry all-Hub authority| `RLS`|
| `GBT-GS4`| Session holds **no** grant authorizing the operation| Ops Staff| Invoke it| **Denied**, `PERMISSION_DENIED`. Never a widened scope| `APP`|
| `GBT-GS5`| Grant B scoped to Hub A; Session's authorized membership is **Hub C only**| Ops Staff| Invoke the Grant B operation| **Zero rows.** The intersection is empty, and empty never means all| `RLS`|
| `GBT-GS6`| Grant B scoped to Hubs A **and** B; Session authorized for **Hub A only**| Ops Staff| Read a Hub B row| **Denied.** The effective set is the **intersection**, never the union| `RLS`|
| `GBT-GS7`| Session context inspected mid-transaction| —| Read `melarc.authorization_key`| **Present, and equal to the operation's declared `x-permission`**| `APP`|
| `GBT-GS8`| Session context inspected mid-transaction| —| Read `melarc.hub_scope_mode` while exercising Grant B| **`SET`**, not `ALL`, though Grant A is in the same Session| `APP`|
| `GBT-GS9`| Exercising Hub-A-limited Grant B| Senior Ops| **Write** a row whose authoritative hub is Hub B| **Denied by `WITH CHECK`** against the same operation-resolved scope| `RLS`|
| `GBT-GS10`| Session holds all-Hub `report.read` and `pickup.request.reassign_hub` for Hub A only| Senior Ops| `reassignPickupRequestHub` from Hub A to Hub B| **Denied.** The grant authorizing reassignment must cover **both the source and target hubs**; an unrelated reporting grant supplies neither| `RLS` + `APP`|
| `GBT-GS11`| Session holds an all-Hub **global-resource** permission and a Hub-limited operational one| Senior Ops| Invoke the global-resource operation| **Permitted**, against the registry's global / ownership predicate. **No Hub requirement is fabricated** for a resource that has none| `RLS`|
| `GBT-GS12`| Session holds an all-Hub global permission| Senior Ops| Use it to reach a **Hub-scoped operational** row in an unauthorized hub| **Denied.** A global grant reaches global resources, not Hub-scoped ones| `RLS`|
| `GBT-GS13`| A Platform Admin holds `staff.device.register` and `staff.device.reregister` for all hubs; a Senior Ops holds both for their own hub| Platform Admin; Senior Ops| Register a first device for a rider in another hub; replace the device of a rider in another hub; the same without the grant of the key| Registration **and replacement** in another hub **succeed** for the Platform Admin whose grant says so and are `HUB_SCOPE_VIOLATION` for the Senior Ops, so **each key's scope is its own grant's** (the Product Owner's decision of 6 November 2026 replaced the narrower reading of 8 October 2026 for replacement); without the grant of the key the Platform Admin is `PERMISSION_DENIED`, because the role name is no bypass| `APP` + `RLS`|
| `GBT-GS14`| Session holds the read keys for **Hub A only** (an Ops Staff, a Senior Ops), or an **all-Hub** grant of them (a Platform Admin, with a primary hub or none: every grant of its bundle is of every hub)| Ops Staff; Senior Ops; Platform Admin| `listPickupRequests`, `listPickupManifests`, `listNotifications`, `getQueueSummary` and (task F) `listStaffIdentities`, `listRiders` and `listVendorAccounts` with `hub_id` of **Hub B**, of **a hub that does not exist**, and of **Hub A**; and with none| `hub_id` of a hub **in the grant narrows** the read to that hub; a hub **outside the grant**, or that names **no hub**, is an **empty page and a count of `0`**, never `HUB_SCOPE_VIOLATION` and never one record or one count of another hub. `hub_id` is **never part of the context** the read runs in, so **a filter narrows and never widens**; with none the read is what it was. **Nor does the time tell** (task A1): for a staff session whose grant is a set of hubs, a hub **outside the set** is answered **with no transaction and no statement**, so a hub that exists and holds 200,000 rows and a hub that does not exist take the same short time; a Vendor's and a Rider's statement names what they own so that the planner starts from their rows, and a Rider's list of requests does not apply the hub (the three older lists answer a hub outside the set without a statement too)| `RLS` + `APP`|

**`GBT-GS1` is the core behavior of this family:** an unrelated all-Hub grant must not broaden an operation authorized by a Hub-limited grant. **`GBT-GS7` and `GBT-GS8` are the structural pair**: they read the operation-resolved context itself rather than only its consequences, so application filtering alone cannot make the suite pass.

## 31. Coverage

| Family| Tests| Focus|
|---|---|---|
| A — Pooled connections| 5| Transaction-local security context on reused connections|
| B — Staff principal| 15| Staff Hub scope and fail-closed principal context|
| C — Vendor principal| 11| Vendor ownership scope independent of Staff Hub scope|
| D — Rider assignment| 26| Rider assignment scope|
| E — SYSTEM principal| 8| Trusted task capability for SYSTEM work|
| F — Writes and scope mutation| 6| `WITH CHECK`, constraints and forbidden scope mutation|
| G — PickupRequest hub reassignment| 11| Controlled Hub reassignment and stale-scope revocation|
| H — Trusted Outbox envelope| 11| Server-derived task scope and worker envelope verification|
| I — Idempotency| 8| Principal- and operation-bound replay isolation|
| J — Technical identities| 19| Least-privilege runtime database identities|
| K — Migration and deployment authority| 7| Privileged migration lifecycle and ownership|
| L — Vendor master versus operational history| 17| Global Vendor identity versus scoped operational history|
| M — Evidence owner-aware scope| 9| Evidence ownership and conditional Hub scope|
| N — Evidence signed object operations| 15| Signed single-object upload/retrieval capabilities|
| O — Settings values| 7| Canonical security-sensitive settings|
| P — Encryption at rest| 6| Required encrypted storage classes|
| Q — OpenAPI topology| 15| Server topology, cookies and generated-client routing|
| R — AdHocSender block reach| 12| Sender-block scope, enforcement and lift|
| S — Persistent-table classification| 5| Complete business/technical table classification|
| T — Audit integrity| 10| Tamper-evident audit verification|
| U — Secret and telemetry redaction| 10| Secret exclusion from logs, traces and error sinks|
| V — Backup, restore and key custody| 10| Restore proof, recovery isolation and KMS availability|
| W — Browser origin, cookies and CSRF| 16| Browser-origin separation, cookies, CORS and CSRF|
| X — Evidence object storage topology| 10| Object-store reachability versus authorization|
| Y — Worker task capability| 9| Task-scoped worker grants|
| Z — Technical-table discovery and cross-document consistency| 13| Retained-specification and contract consistency|
| SB — Sender-block reach and disclosure| 11| Sender-block reach versus disclosure|
| GS — Operation-bound grant scope| 14| Operation-resolved permission and Hub scope|
| **Total**| **316**||

### 31.1 What this matrix does not cover, stated rather than implied

- **Rate-limit behavior is testable** against the six canonical buckets, keying rules and launch values defined in `contracts/settings.md` §7.7.
- **Evidence retrieval tests in Family N are executable** because `createEvidenceRetrievalAuthorization` exists. **Storage-service binding, retention and deletion remain unresolved implementation dependencies** and must not be treated as settled behavior.
- **Family K's migration choreography is a procedure, not an automated test**, and its evidence is a recorded deployment runbook result.
- **No test asserts tamper _prevention_.** Family T proves detection. The mechanism is **tamper-evident**, and nothing here claims more than the storage and KMS provide.
- **A lifted block is final**: reactivating it is not a thing the product does. A sender blocked again is a new block (`GBT-R12`).
- **Alert thresholds, load volumes and performance percentiles are read from their retained owning specifications.** Tests must not hard-code historical audit values when the canonical architecture or settings source provides the current requirement.

### 31.2 Implementation status

These rows specify security tests to implement at the named layer. They do not claim tests already exist or have passed. Rows describing cross-document consistency require a targeted comparison of the relevant declarations; they do not depend on a removed historical validator. Resolve any real conflict with the owning product contract before implementing its test.

### 31.2a SLICE-000: the rows that run (S0.66, 28 October 2026)

**Status only.** A row is listed here when a test that runs cites it by its identifier and asserts what it says on the identity tables and operations SLICE-000 builds; the run codes are the implementation plan's (B: the base set of unit and tooling tests, D: the database tests, W: the browser tests, E: the integrated journeys). The test named is where the evidence is. The acceptance record lists the tests that cite each criterion; the evidence state of each criterion is owed there (its section 2). **Every row not listed is owed** by the slice that builds its tables or operations (runs, cash, evidence, statements and the rest; the manifest and its stop since S1.20, on 1 November 2026, which added the rows C9 and D1 to D3 and D9 to D12 below), and none is claimed by this list.

| Family| Rows that run| Where| Run|
|---|---|---|---|
| A — Pooled connections| A1 to A5| `pooled-context.db.test.ts`, `database.service.test.ts`| D|
| B — Staff principal| B4 to B6, B10 to B15| `authorization.db.test.ts`, `context-v2.db.test.ts`, `staff-identity-reads.db.test.ts`; the races `policy-change-races.db.test.ts`, `policy-change.db.test.ts`, `activity.db.test.ts`, `concurrency.db.test.ts`; B14 and B15 in the session, MFA-reset, grant, factor, bootstrap and recovery tests| D|
| C — Vendor principal| C4 to C9 (a Vendor reads its own account and browsers and no other's, in its hub or another, whatever scope it forges; a lost organisation; and from S1.20 it reads no manifest and no stop of any hub, C9); C11 (two builds)| `negative-access-sweep.db.test.ts`; `pickup-manifest-routes.db.test.ts`; `two-builds.db.test.ts`| D|
| D — Rider assignment| D1 to D3, D9 to D12 (a rider reads itself and no other on the rider identity, whatever hub scope it forges, D10; from S1.20 it reads only the runs assigned to it that have been dispatched, and a stop only through such a run and never by the hub, D1 D3 D9; a run assigned to it and not yet dispatched is a row carrying its id that its permission does not expose, D11; it can delete none and make none; **from S1.22, migration `0065`, it writes only its own run and its own stops, under `pickup.run.execute`, the start of a dispatched run and the arrival at a pending stop of a run in progress, so that D2 and D3 as writes are a rider's update of another rider's manifest or stop finding no row, with its scope as it is or forged and with the key of the act, and every column the runtime login does not hold is refused by the grant**; **and from the correction of the same task, migration `0065`, the key of the cancellation of a request is held to the skip of a stop and keeps its place, its claim and its arrival, a cancelled request and a stop still to be worked never coexist at the end of a transaction whoever writes, a run is completed only with nothing left to work and started only with something to work, and a rider reads a stop only through its own dispatched run**; **from S1.21, migration `0063`, the rider reads the pickup summary of a stop only on its own dispatched run, the summary is a closed projection of six members that the table's check holds, with no payer, price, destination or recipient and no member the contract does not name, and it is written only by the dispatch key, once, on a stop still to be worked of a draft manifest of the grant's hub**; D12 is the two builds)| `negative-access-sweep.db.test.ts`; `pickup-manifest-routes.db.test.ts`; `pickup-manifest-claim.db.test.ts`; `pickup-manifest-dispatch.db.test.ts`; `pickup-run-policies.db.test.ts`; `pickup-run-start.db.test.ts`; `pickup-stop-arrival.db.test.ts`; `pickup-stop-read.db.test.ts`; `collection-handshake.db.test.ts`; `collection-handshake-routes.db.test.ts`; `notification-handshake-lane.db.test.ts`; `collection-dispute.db.test.ts`; `pickup-failure.db.test.ts`; `pickup-failure-policies.db.test.ts`; `two-builds.db.test.ts`| D|
| E — SYSTEM principal| E2 to E8| `context-v2.db.test.ts`, `capability-access.test.ts`, the stores' tests, `catalog-invariants.db.test.ts`, `seed.db.test.ts`, `bootstrap-policies.db.test.ts`| D|
| GS — Operation-bound grant scope| GS1 to GS3, GS7, GS8, GS11 to GS14| `authorization.db.test.ts`, `authorization-core.test.ts`, `rider-device-registration-routes.db.test.ts`, `hub-filters.db.test.ts`| D|
| I — Idempotency| I1, I2| `idempotency-record.db.test.ts`| D|
| J — Technical identities| J1 to J6, J12 to J14, J16| `runtime-role.db.test.ts`, `technical-identities.db.test.ts`, `migrations.db.test.ts`, `provisioning.db.test.ts`, `database-service.db.test.ts`, `capability-access.test.ts`| D|
| L — Vendor master versus operational history| L10 (on the vendor account: another vendor's is denied) (L9, a vendor's own records across hubs, is owed)| `negative-access-sweep.db.test.ts`| D|
| S — Registry| S1| `registry-grants.db.test.ts`, `data-scope-registry.test.ts`| D|
| T — Audit| T1, T3, T10| `audit-event.db.test.ts`, `registry-grants.db.test.ts`| D|
| U — Secret and telemetry redaction| U1 to U7, U10 (U1, U2, U6, U7, U10 and the sign-in half of U3 each on a request that succeeded and one that failed; the credential-setup half of U3, U4 and U5 on a refused request each, a second-factor challenge, a setup grant and a recovery token that do not exist, so that the code that judges a valid secret of those kinds is not reached and no successful one is made; in the API's log, the audit ledger, the metrics and every error answer, each refusal pinned by its status and code; the worker's log, the stored rows, the source archive and the browser in their own tests)| `telemetry-sentinel.db.test.ts`, with `secret-columns.db.test.ts`, `delivery-worker-runtime.test.ts`, `scripts/package-source.test.ts`, `secret-hygiene.test.tsx`| D W|
| V — Backup, restore and key custody| V8 to V10| `aes-gcm.secret-cipher.adapter.test.ts`, `argon2.hasher.adapter.test.ts`| B|
| W — Browser boundary| W1, W2, W4 to W13, W15, W16| `csrf-guard.db.test.ts`, `csrf-decision.test.ts`, `cors.test.ts`, `rider-sessions.db.test.ts`, the HTTPS journeys (`https-*`), the pre-sign-in screens| D W E|
| Y — Worker task capability| Y5, Y9| `technical-identities.db.test.ts`, `provisioning.db.test.ts`| D|

**Not run here, and why.** U8 (a signed Evidence URL) and U9 (a provider secret) have no subject in this slice: no evidence is retrieved and no real provider is built (release gate G3). There are no traces to search: no span or APM agent is composed. The HTTPS rows of W run in CI only (the plan's §7.21), and the integrated journeys are reported with each run.

### 31.2b SLICE-001: the rows that run at the five surfaces (S1.50, 28 November 2026)

**Status only, and the same rule as 31.2a:** a row is listed when a test that runs cites it by its identifier. This is the slice's table for the families the vendor-visibility boundary and the evidence rows make real (C, D, G, L, M, N, R, SB, U and X). The five surfaces of [engineering-standards.md](engineering-standards.md) §3.1: **query and API** are the sweep of every operation read from the contract (`negative-access-sweep.db.test.ts`: no session, the wrong principal, the existence rule: a vendor's and a rider's answer for another party's record equals that for an id that matches nothing, in status, code, message, body and every header); **notification and log and audit and metric** are the sinks the blind count and the declaration are held out of (`blind-count-sinks.db.test.ts`, with a planted leak that the finder finds) and the secrets' sentinel (`telemetry-sentinel.db.test.ts`); **file** is the evidence's retrieval, refused to the wrong principal (`evidence-routes.db.test.ts`); **export**: the slice has none (no operation produces one).

| Family| Rows that run| Where| Run|
|---|---|---|---|
| C — Vendor principal| C4 to C9, C11| `negative-access-sweep.db.test.ts`, `pickup-manifest-routes.db.test.ts`, `two-builds.db.test.ts`| D|
| D — Rider assignment| D1 to D3, D9 to D12| `negative-access-sweep.db.test.ts`, `pickup-manifest-routes.db.test.ts`| D|
| L — Vendor master versus operational history| L10| `negative-access-sweep.db.test.ts`| D|
| M — Evidence owner-aware scope| M2 to M9| `evidence.db.test.ts`| D|
| N — Evidence signed object operations| N5 to N15| `evidence-routes.db.test.ts`, `evidence-store.test.ts`, `sigv4.test.ts`| D B|
| U — Secret and telemetry redaction| U1 to U7, U10| `telemetry-sentinel.db.test.ts`| D|

**Not run, and why (S1.50).** *C1 to C3, C10:* a vendor with rows in two hubs and a security hold have no operation to make them in this slice (a vendor has one hub's records; the hold is a later slice's: **SLICE-008 makes it, and C10 runs from there, in 31.2c**). *D4 to D8, D13 to D26:* the delivery run, the motorcycle and the custody receiver's rows are made by the tests of the custody handover, the counted stop, the handshake, the dispute and the failure (`AC-SLICE-001-19`, `-23`, `-24`, `-67` and the rest), which assert them but do **not cite the matrix's identifiers**: their citation is owed, and none is claimed here. *G1 to G11:* no operation reassigns the hub of a pickup request (it is a later slice's). *L1 to L9, L11 to L17:* the vendor master, the settlement and Finance reads are later slices' (**L11 to L15 and L17 run from SLICE-008, in 31.2c**). *M1:* no evidence is owned by a vendor organisation with no hub in this slice. *N1 to N4 and X1 to X10:* the object store's own topology (no anonymous read, write or listing, no permanent URL, the capability's signature) is an **infrastructure** fact of the deployment, held by G2 and G3, not by a test of the application; the application's half (the signed capability, its key and its scope, N5 to N15) runs above. *R1 to R8 and SB1 to SB11:* the sender block is not built in this slice. *U8 and U9:* no evidence is retrieved to a real client and no real provider is built (release gate G3).

### 31.2c SLICE-008: the rows that run at the five surfaces (S8.29, 3 December 2026)

**Status only, and the same rule as 31.2a:** a row is listed when a test that runs cites it by its identifier; the rows of 31.2a and 31.2b still stand. This is the slice's table for the three control records its operations make real: the suspension with its held items, the security risk hold and the account allowance. The five surfaces of [engineering-standards.md](engineering-standards.md) §3.1 are held by the one file named below. **Query** is each record read at the database under the contexts that could reach it (a vendor, its own organisation's and another's, with the scope it forges; a hub's Senior Ops through the vendor master and through the key of the worklist; the Platform Admin), the rows each context reads counted. **API** is a vendor with an open security hold that signs in and makes every read the contract lets a vendor make (the reads are taken from the contract, so a read added later is judged too), none of which says there is a hold or why; a suspended vendor who is told what a wrong secret is told; and the operational yes or no a hub's Ops officer is given. **Notification, log, audit and metric** are the sinks the setup grant of an approval, the recovery channel and the vendor's secret are held out of, and the metrics and the log the words of a reason are held out of, with the finder shown to see by planting each kind into each kind of sink. **File** and **export**: the slice has none.

| Family| Rows that run| Where| Run|
|---|---|---|---|
| C — Vendor principal| C10 (a vendor with an open hold reads none of it, at the database or in a read)| `vendor-administration-negative-access.db.test.ts`| D|
| L — Vendor master versus operational history| L10 to L15, L17 (L10 on the organisation, the locations and the allowance of another vendor; L11 to L13 and L17 for a hub's Senior Ops, who reads the master and the items their own hub answers for and none of the three records; L14 the Platform Admin; L15 the operational yes or no of a vendor with an open hold, with nothing that names why)| `vendor-administration-negative-access.db.test.ts`| D|
| U — Secret and telemetry redaction| U3, U5 (on the one flow this slice adds, the approval that makes a setup grant for the vendor's first sign-in; the sign-in and the recovery flows keep their rows in 31.2a)| `vendor-administration-negative-access.db.test.ts`| D|

**Not run, and why (S8.29).** *L1 to L9 and L16:* no test of this slice cites them, and the slice builds no statement and no Finance read (L16, and L5, L7 and L8 with it). *The rows 31.2b lists as not run and this table does not list* stay as 31.2b says. *Export and file:* no operation of the slice produces an export or serves a file of a vendor's record. *The notice of an escalation*, which reaches the vendor's contact and the recipient, is held by `vendor-held-items-escalation-routes.db.test.ts` (the addresses are in no row, no log and no message the lane keeps) and is not claimed here as a row.

### 31.2d SLICE-009: the rows that run at the five surfaces (S9.32, 6 December 2026)

**Status only, and the same rule as 31.2a:** a row is listed when a test that runs cites it by its identifier, and a test that names a row here must be the one named in its cell (a root test reads the table and finds the identifier in each file it names); the rows of 31.2a to 31.2c still stand. This is the slice's table for the four kinds of act it makes real: a rider's creation and decision, a rider's standing, a staff member's standing and a staff member's bundle change. **One file for each milestone holds the five surfaces of [engineering-standards.md](engineering-standards.md) §3.1** (`rider-onboarding-negative-access`, `rider-standing-negative-access`, `staff-standing-negative-access` and `bundle-change-negative-access`). **Query and API** are each act accepted only for the holders of its key whose grant reaches the person's hub, with a table of who may do what that the test derives from the catalogue of [permissions.md](../contracts/permissions.md) and never from the policy under test, and a Vendor's session and a Rider's refused every act and told nothing of whether the identity exists (the sweep of every operation, `negative-access-sweep.db.test.ts`, holds the same for the whole contract). **Notification, log, audit and metric** are the sinks a planted PIN hash, password, hash of a password, recovery link and phone number are held out of, on the acts that succeeded, with a note held to the audit event of its act and nowhere else and the finder shown to see by that audit event. **File** and **export**: the slice has none.

**The races of the slice, pair by pair** (the alone project: two real connections, the server's own count of deadlocks read before and after, one winner and a `STATE_CONFLICT` for the other, one resulting state and one event for each accepted act). *A rider from `ACTIVE`:* a suspension against an offboarding, two availability changes, a suspension against an availability change, an availability change against an offboarding, two suspensions, two offboardings. *A rider from `SUSPENDED`:* a reactivation against an offboarding, two reactivations. *A staff member from `ACTIVE`:* a suspension against an offboarding, two suspensions, two offboardings. *A staff member from `SUSPENDED`:* a reactivation against an offboarding, two reactivations. *A pending rider:* an approval against a rejection, two approvals, two rejections. *A bundle change:* two approvals, an approval against a refusal, a refusal against an approval, two proposals for one person, and an approval against a suspension or an offboarding of the person, in both orders. *Against any act:* a sign-in in both orders, and, for a staff member's offboarding, a recovery request and a recovery completion in both orders. A pair that the machine does not allow from one status is not a pair of this list: it is a refusal, `STATE_CONFLICT`, which the write-path tests prove for every writer.

| Family| Rows that run| Where| Run|
|---|---|---|---|
| B — Staff principal| B15 (the offboarding operation's own half: a recovery completion and a recovery request against an offboarding, each with the recovery first and with the status change first, on two real connections under the runtime login)| `staff-offboarding-routes.db.test.ts`; `staff-standing-concurrency.db.test.ts`| D|
| U — Secret and telemetry redaction| U3 (on the acts this slice adds, **on the request that succeeded: the half on a refused request is owed**: a planted PIN hash, device key, password and hash of a password in none of the answers, audit events, delivery queue, application log and metrics)| `rider-standing-negative-access.db.test.ts`; `staff-standing-negative-access.db.test.ts`; `bundle-change-negative-access.db.test.ts`| D|
| U — Secret and telemetry redaction| U5 (on the staff acts, a rider never recovering by a link, **on the request that succeeded: the half on a refused request is owed**: a recovery link outstanding at the act, planted, in none of the same five)| `staff-standing-negative-access.db.test.ts`; `bundle-change-negative-access.db.test.ts`| D|

**Not run, and why (S9.32).** *The failing half of U3 and U5 on these acts:* the five-surface tests plant their secrets on the acts that succeeded; the answers of the refused acts are held by the sweep and by the route tests' pinned codes, and no test plants a secret into a refused act and searches the sinks again. *B12 and B13 on a change of a person's bundle:* those rows are about the content of a bundle (a reduction racing a sign-in, an addition ending no session); the approval of a change of assignment, which ends the person's sessions, is held by `alone/bundle-change-concurrency.db.test.ts` (a sign-in in both orders) and is not claimed as a row. *T10 on the acts of this slice:* an act whose enhanced event cannot be written is shown not to happen for the approval of a bundle change (`bundle-change-routes.db.test.ts`) and, for each of the six acts that end a person's access (an availability change away from active, a rider's suspension and offboarding, a staff member's suspension and offboarding, the approval of a bundle change), by the rehearsal of S9.33 (`identity-administration-alerts.db.test.ts`: the audit event is refused, the act fails, the person keeps their status and their sessions, and the act made again commits); the acts that approve, restore or propose are not shown to fail closed one by one, no test cites the row by its identifier, and it is not claimed here. *Export and file:* no operation of the slice produces an export or serves a file of a rider's or a staff member's record. *The Rider app's half of a rider's enrolment and sign-in* is at API level with the handset test kit.

### 31.2e SLICE-002: the rows that run at the five surfaces, the recipient's side (E7, Batch 12, 20 December 2026)

**Status only, and the same rule as 31.2a with the check of 31.2d:** a row is listed when a test that runs cites it by its identifier, and a test that names a row here must be the one named in its cell (a root test reads the table and finds the identifier in each file it names); the rows of 31.2a to 31.2d still stand. This is the table of the families of the recipient's side of `SLICE-002` (the call and its queue, the holds and the contacts, the notices and the instructions, and the morning texts: the 18 operations from `listRecipientConfirmations` to `getOrderContactException`), one file for each family (`recipient-call-negative-access`, `holding-contacts-negative-access`, `contact-notices-negative-access`, `pre-delivery-sms-negative-access`), each with its valid control and each refusal's status, code, layer and absence of effect. **API and query** are each operation asked by an officer of another hub, a staff member holding neither key, a session that lost its key or was revoked, a Vendor (the sender of the parcel included), the rider that holds the call, a rider that does not and the rider the run was taken from, with every table the acts write counted before and after (`support/negative-access.ts`), and the lists (`listRecipientConfirmations` and `listHeldParcels` with a hub outside the grant and with a hub that does not exist, `listOrderContacts` by principal). **Notification, log, audit and metric** are the envelope of a Vendor's notice and of the morning text (the authority of the envelope is the parcel's, a refused act leaves none) and the sinks a number typed into a search or an instruction is held out of, with the finder shown to see. **File** and **export**: the family has none (every one of its operations answers `application/json`, and the call card names a parcel photo by its evidence identifier only, whose retrieval is `createEvidenceRetrievalAuthorization`'s, held by `evidence-routes.db.test.ts`). **A retry is judged on what the caller reaches now:** three stored answers of the family were told to a session of the same officer that had lost the hub (the refusal of a call about former facts, the answers of the holding area's five staff writes and the early send of the morning text) and are told now as a parcel that is not there is. The holding area's list was the one list of the family that asked the database for a hub outside the grant; it now answers the empty page with no statement, as the queue's list does.

| Family| Rows that run| Where| Run|
|---|---|---|---|
| GS — Operation-bound grant scope| GS14 (the queue's `listRecipientConfirmations` and the holding area's `listHeldParcels`: a hub outside the grant and a hub that does not exist are one empty page, and a hub outside the grant is answered with no statement against the tables)| `recipient-call-negative-access.db.test.ts`; `holding-contacts-negative-access.db.test.ts`| D|
| H — Trusted Outbox envelope| H1, H2 (on the envelope of a Vendor's notice and of the morning text: its authority is the parcel's, a refused act leaves none, and a body that names a hub or a vendor reaches none)| `contact-notices-negative-access.db.test.ts`; `pre-delivery-sms-negative-access.db.test.ts`| D|
| I — Idempotency| I1 to I6 (the call: a key is one principal's, one operation's and one request's, and no principal is told another's answer)| `recipient-call-negative-access.db.test.ts`| D|
| I — Idempotency| I1, I3, I4, I5, I6 (the holding area's writes, retried by the officer that made them and by a session that lost the hub or the key)| `holding-contacts-negative-access.db.test.ts`| D|
| I — Idempotency| I1 to I4, I6 (the Vendor's two submissions and the staff's instruction, with a staff member and a Vendor under one text; a displaced Vendor session)| `contact-notices-negative-access.db.test.ts`| D|
| I — Idempotency| I1, I3, I4, I6 (the early send of the morning text)| `pre-delivery-sms-negative-access.db.test.ts`| D|
| Y — Worker task capability| Y5, Y8 (on the tables of the recipient's side: the worker's base login and the notification and day-end capabilities hold no privilege on any of them, the second half of Y8, and the base login is refused every read and write)| `pre-delivery-sms-negative-access.db.test.ts`| D|

**Not run, and why (E7).** *H3 to H11:* the lane's rows are held for the pickup aggregate (`PICKUP_REQUEST`, the one aggregate this slice's envelopes name too) by `notification-outbox.db.test.ts` and `notification-lane.db.test.ts` (a change of an envelope's field is refused whoever writes, the lane writes nothing of the business tables, the API's login reads no envelope, a scope that no longer matches is dead-lettered with a security signal and no side effect, an event no message answers is dead-lettered) without citing the identifiers: their citation is owed, and none is claimed here. *I7 and I8:* no lane of the family stores an idempotency record, and the store's constraint is held at the store (`idempotency-record.db.test.ts`). *Y1 to Y4, Y6, Y7:* the capabilities they name are other slices'. *D4, D5, D7, D8, F4, F6 and GS14 for the run's lists:* the run's side, held by section 31.2f; *D6* (a rider's `CollectionRecord` and `DeliveryAttempt`) is the pickup's and the call's (`collection-record-policies`, `rider-confirmation-reads`) and cites no identifier, so none is claimed. *The worker's reads under a context:* the notification lane's reading of the family through the envelope is held by `notification-lane.db.test.ts`; no test of this table reads a family table as the lane under a leased envelope.

### 31.2f SLICE-002: the rows that run at the five surfaces, the run's side (E7-2, Batch 12, 21 December 2026)

**Status only, and the same rule as 31.2a with the check of 31.2d:** a row is listed when a test that runs cites it by its identifier, and a test that names a row here must be the one named in its cell (a root test reads the table and finds the identifier in each file it names); the rows of 31.2a to 31.2e still stand. This is the table of the families of the run's side of `SLICE-002` (the draft run, its edits, the rider's own reorder and the day's readiness; the approval of a load, its receipt, the reports against it, its recall and the rider's start; the promise of a parcel and the requests for a different place; the pickup draft's edits: the 32 operations from `listReadyPool` to `removePickupStop`), one file for each family (`delivery-planning-negative-access`, `rider-readiness-negative-access`, `delivery-load-negative-access`, `delivery-promise-negative-access`, `pickup-draft-negative-access`), each with its valid control and each refusal's status, code, layer and absence of effect. **API and query** are each operation asked by an officer of another hub (told as the contract tells it: `HUB_SCOPE_VIOLATION` for a run or a manifest, as a parcel that is not there for an order), a staff member holding neither key (Finance) or an officer of the hub that lacks this one (`dispatch.run.dispatch` is granted to no bundle: its officer is a fixture), a session that lost its key or was revoked, a Vendor (the sender of the parcels included, and another Vendor on the promise's read), the rider that holds the run, a rider that does not and the rider the run was taken from, with every table the act writes, the stops, the parcels' states, the stored answers and the audit ledger counted before and after (`support/negative-access.ts`), and the lists (`listReadyPool`, `listDeliveryRuns` and `listRiderReadiness` with a hub outside the grant and with a hub that does not exist); the database is asked as each principal's context (a rider reads its own run, stop and bike and no colleague's; the cash expected of a parcel is read by no rider). **Notification, log, audit and metric:** the acts of the run's side write no envelope and no notification (each control holds the outbox and the notifications where they were), and the one that does, the revision of a promise, writes the Vendor's notice with the parcel's own hub and Vendor and no number (`GBT-H1`, `GBT-H2`). **File** and **export:** the family has none (every one of its operations answers and takes `application/json` alone, read from the contract by each file). **A retry is judged on what the caller reaches now:** two stored answers of the run's side were told to a session of the same officer that had lost the hub (the run a creation made, with its stops and cards, and the report of a motorcycle) and are told now as a fresh key would be; every other write of the family is held by the guard's scope of its record or by the service, with the same proof.

| Family| Rows that run| Where| Run|
|---|---|---|---|
| GS — Operation-bound grant scope| GS14 (the pool, the runs' list and the day's readiness list: a hub outside the grant and a hub that does not exist are one empty page, and a hub outside the grant is answered with no statement against the tables)| `delivery-planning-negative-access.db.test.ts`; `rider-readiness-negative-access.db.test.ts`| D|
| D — Rider assignment| D4, D5, D8 (a rider reads its own run, stop and bike and no colleague's, and no Vendor or officer of another hub reads any; the rider's own reorder is refused for a run it does not hold or no longer holds)| `delivery-planning-negative-access.db.test.ts`| D|
| D — Rider assignment| D4, D5, D7 (a rider reads its own received run and no colleague's, and the cash expected of a parcel is read by no rider, its own included, by no Vendor and by no officer of another hub)| `delivery-load-negative-access.db.test.ts`| D|
| F — Writes and scope mutation| F4, F6 (a rider's statement that takes a colleague's run, stop or bike changes nothing; a stop of another hub than its run's is refused by the composite foreign key)| `delivery-planning-negative-access.db.test.ts`| D|
| F — Writes and scope mutation| F4 (the substitution of a rider's bike is a Senior's act: a rider and an officer who may not substitute are refused and nothing moves)| `rider-readiness-negative-access.db.test.ts`| D|
| H — Trusted Outbox envelope| H1, H2 (on the one envelope the run's side writes: its authority is the parcel's, it holds no number, and a body that names a hub or a Vendor is refused and reaches none)| `delivery-promise-negative-access.db.test.ts`| D|
| I — Idempotency| I1, I3, I4, I5, I6 (the creation of a run and the rider's reorder: a key is one principal's, one operation's and one request's, and no principal is told another's answer)| `delivery-planning-negative-access.db.test.ts`| D|
| I — Idempotency| I3, I4, I6 (every other write of the run's side that takes a key, retried by the officer that made it and by a session that lost the hub or the key)| `delivery-planning-negative-access.db.test.ts`; `rider-readiness-negative-access.db.test.ts`; `delivery-load-negative-access.db.test.ts`; `delivery-promise-negative-access.db.test.ts`; `pickup-draft-negative-access.db.test.ts`| D|
| Y — Worker task capability| Y5, Y8 (on the tables of the run's side: the worker's base login and the notification and day-end capabilities hold no privilege on any of them, the second half of Y8, and the base login is refused every read and write)| `delivery-planning-negative-access.db.test.ts`| D|

**Not run, and why (E7-2).** *D6:* a rider's `CollectionRecord` and `DeliveryAttempt` are the pickup's and the call's (`collection-record-policies`, `rider-confirmation-reads`), which assert them without citing the identifier. *H3 to H11 and I7, I8:* as 31.2e says (the lane's rows are held for the pickup aggregate, no lane of the run's side stores an idempotency record). *I2:* no Vendor writes on the run's side. *Y1 to Y4, Y6, Y7:* the capabilities they name are other slices'. *The registry's reads for the notification capability:* `data-scope-registry.md` names `worker:notification` as a reader of `DeliveryRun`, `DeliveryStop` and `DeliveryCommitment`, while the capability holds no privilege on any of them, on a table or a column (the test of Y8 asserts none): the registry's line is read as the lane's reads through the envelope and its functions, and the owner is asked in the report whether it is to say so. *The day variants of `requestOrderTermsChange` and `decideOrderTermsChange`:* the hub's operations, whose key, hub and maker-and-checker refusals and whose retry's reach are `day-repricing`, `hub-terms-change` and `vendor-consent-decision`'s; nothing of them is a write of the run. *The report against a load, retried by a rider the run was taken from:* the refusal for a rider that does not hold the run is held (`NOT_ASSIGNED_RIDER`, the same for a colleague, for the rider the run was taken from and for a run that is not there), and the report's own retry by a former rider is not separately arranged: a received run keeps its rider (the rider changes only while the run is a draft, and a recall makes it one again).

### 31.3 STRIDE and OWASP Top 10 traceability

**Family-level, not per-test.** [SECURITY_DESIGN.md](../architecture/SECURITY_DESIGN.md) §15.1 and §15.6 map STRIDE and OWASP Top 10 (2021) at the **category** level, not per control — this table matches that granularity rather than inventing a finer one for every individual row, which would assert a precision neither source claims.

| Family| Primary STRIDE| OWASP Top 10| Why|
|---|---|---|---|
| A — Pooled connections| Elevation of Privilege, Information Disclosure| A01| A later request on a reused connection inherits an earlier actor's authority|
| B — Staff principal| Elevation of Privilege| A01| Hub-scope bypass, bundle-name inference, client-asserted scope|
| C — Vendor principal| Information Disclosure, Elevation of Privilege| A01| Cross-vendor row access, forged Hub scope on a principal that has none|
| D — Rider assignment| Information Disclosure, Elevation of Privilege| A01| Cross-rider access where hub equality alone must not pass the test|
| E — SYSTEM principal| Spoofing, Elevation of Privilege| A01, A04| A worker asserting fabricated all-Hub authority or exceeding its task capability|
| F — Writes and scope mutation| Tampering, Elevation of Privilege| A01, A08| `WITH CHECK` and constraint enforcement against a row rewritten into a different scope|
| G — PickupRequest hub reassignment| Elevation of Privilege, Repudiation| A01| The one explicitly permitted scope mutation, tested against becoming a general edit; `GBT-G11` is the audit-trail half|
| H — Trusted Outbox envelope| Spoofing, Tampering| A08| A forged or rewritten broker message must not create authority — the exact pattern `SECURITY_DESIGN.md` §15.6's A08 row already names|
| I — Idempotency| Information Disclosure, Tampering| A01, A04| A collision must never return one caller's stored result to another|
| J — Technical identities| Elevation of Privilege| A01, A05| Database role escalation attempts — `SET ROLE`, self-`GRANT`, ownership transfer|
| K — Migration and deployment authority| Elevation of Privilege| A01, A05| An elevated migration credential that outlives the migration|
| L — Vendor master versus operational history| Information Disclosure| A01| Global identification must not become cross-hub operational visibility|
| M — Evidence owner-aware scope| Information Disclosure, Elevation of Privilege| A01| A vendor-global object (no hub) must not be reached by inventing one|
| N — Evidence signed object operations| Information Disclosure, Tampering| A01| Signed-capability scope, TTL and single-object binding|
| O — Settings values| *Not STRIDE-mapped*| —| Configuration-consistency assurance against the contract, not a runtime attack surface|
| P — Encryption at rest| Information Disclosure| A02| Every required class — primary, WAL/PITR, backups, evidence and quarantine objects|
| Q — OpenAPI topology| Spoofing, Tampering| A05| Cross-origin host resolution, cookie scoping, server-list integrity|
| R — AdHocSender block reach| Elevation of Privilege, Tampering| A01| Reach-level bypass and a `scope` discriminator that must never default to maximal|
| S — Persistent-table classification| *Not STRIDE-mapped*| —| Documentation-completeness assurance — ensures no technical table escapes classification, not itself an attack surface|
| T — Audit integrity| Repudiation, Tampering| A09| Detection of modified, deleted or fabricated audit history — matches `SECURITY_DESIGN.md` §15.6's A09 row exactly|
| U — Secret and telemetry redaction| Information Disclosure| A02, A09| Every sink searched for credentials, tokens and secrets on both a success and a failure path|
| V — Backup, restore and key custody| Information Disclosure, Denial of Service| A02, A05| Standing credentials, live-provider isolation in a restored environment, and the measured RPO/RTO drill|
| W — Browser origin, cookies and CSRF| Spoofing, Tampering| A01, A05| Cross-surface cookie leakage, CORS, CSRF, security headers|
| X — Evidence object storage topology| Information Disclosure| A01, A05| Reachability and access are tested as separate properties over the one permitted public entry point|
| Y — Worker task capability| Elevation of Privilege| A01| A worker reaching a table outside its granted task class|
| Z — Technical-table discovery and cross-document consistency| *Not STRIDE-mapped*| —| Structural checks over the record itself — the failure modes an independent audit found, not a runtime attack surface|
| SB — Sender-block reach and disclosure| Elevation of Privilege, Information Disclosure| A01| Reach bypass, and `GBT-SB5`'s finding that enforcement had been leaking disclosure of an unrelated hub's grounds|
| GS — Operation-bound grant scope| Elevation of Privilege| A01| An unrelated all-Hub grant in the same Session must not widen a Hub-limited operation|

**Three families carry no STRIDE category by design.** `O`, `S` and `Z` validate consistency between retained specifications, configuration and canonical contracts. These are documentation/configuration defect classes rather than runtime attacker capabilities, so assigning a STRIDE category would be misleading.

Three obsolete current-state bookkeeping tests were removed because they did not test runtime or retained-specification behavior. The remaining security matrix (the total is in §31) keeps the same family-level STRIDE/OWASP mapping granularity as `SECURITY_DESIGN.md` §15.1/§15.6.

## 32. Related

- [SECURITY_DESIGN.md](../architecture/SECURITY_DESIGN.md) §14 — the design these tests verify
- [data-scope-registry.md](../contracts/data-scope-registry.md) — the per-principal predicate for every table
- [engineering-standards.md](engineering-standards.md) §3.1, §4 — the five-surface obligation and the mechanical checks
