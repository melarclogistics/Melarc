# SLICE-008 local acceptance record (Gate E, S8.31)

**Status: not walked. The Product Owner decided on 7 December 2026 to skip the walk entirely (D-08-14 as amended that day, with SLICE-009's D-09-24); Gates A to E stay open until the owner decides them, and the record is not signed.** The scripts below stay as the map from each step to the tests that prove it, and the owner's column stays empty. This page was prepared as what the owner walks and signs: [SLICE-008.md](../slices/SLICE-008.md) §6 (the four scripts, one for each milestone) from a clean environment, with what to expect at each step and where the evidence of each step runs today. It states no more than the tests and the walk show, and it **signs nothing on the owner's behalf**: the walk of each gate and the release approval are the owner's (the owner approved the words below on 6 December 2026, D-08-04). The Vendor PWA is not part of this slice's build: its halves of the scripts (marked *(Vendor PWA)*) are walked at API level, with the vendor's own credentials, and are listed in section 4 among what is not claimed.

The tables of section 1 and the summary and table of section 2 are **made from the repository** by `scripts/slice-008-acceptance.ts` (`node scripts/slice-008-acceptance.ts --write` rewrites them; a test fails when they are not what it gives), so the kinds and the counts below cannot drift from the tests. The citation inventory behind them is `scripts/slice-008-citations.ts`: every criterion the slice defines is cited by a test that runs, but the one that section 4 names as owed. **A citation is an inventory, not a proof.**

## 1. The walk: the four demonstration scripts, from a clean environment

**Not walked (the Product Owner's decision of 7 December 2026, D-08-14 as amended): each row names the criteria it is made of and the tests that prove them.** What follows is how a walk would be made, kept for the day the owner decides the gates.

The commands are [DEVELOPMENT.md](../../DEVELOPMENT.md)'s; this page names the sections and gives none, so that they cannot drift. A clean environment means a database that nothing has used.

1. **Make it clean** ([reset](../../DEVELOPMENT.md#8-reset-to-a-known-state)), then build, migrate, seed and run the bootstrap ([sections 4 and 5](../../DEVELOPMENT.md#4-build-and-migrate)) with the two custodians, and start the three processes; open the portal at `http://127.0.0.1:5172`.
2. **The Ops legs** are walked in the Ops Portal by the people each script names: an Ops Staff member and a Senior Ops of one hub, a Senior Ops of another, and a Platform Admin (a maker is never their own checker). The pages are *Vendors* and *New vendor*, *Vendor approvals* and the application, the vendor's record (its locations, its allowance, its standing) and *Held items*, under *People and access* ([the Ops surface](../../surfaces/ops-portal.md#vendor-onboarding-routes--slice-008-milestone-a)).
3. **The Vendor legs** (marked *(Vendor PWA)*) are walked **at API level, with the vendor's own credentials**, by the integrated journey (`pnpm run test:e2e`: the vendor's browser client opens its setup link, sets its secret, signs in and works its own locations). The Vendor PWA's screens are SLICE-015's, and no screen of it exists to walk.
4. **Where the setup link and the notice of an escalation go is the worker's setup** ([DEVELOPMENT.md section 5](../../DEVELOPMENT.md#5-run-the-applications)): with the real providers set up (since 6 December 2026: email through Resend, texts through Hubtel) they reach the vendor's real inbox or phone, and without them they reach the capture folder, in clear, where the walk reads them. "The vendor is sent its link" means the one or the other, as the run was set up; production delivery stays release gate G3's.
5. **Orders in the states of a delivery run exist only in later slices** (`READY_FOR_DISPATCH` and `ASSIGNED` are SLICE-002's, `OUT_FOR_DELIVERY` is SLICE-003's): the rows of Milestone D that need one (`AC-VSUSP-04` and `AC-VSUSP-09`) are walked on the orders the test kit arranges, and are named *fixture verified* below. An owner walking by hand sees a suspension hold the orders the local database holds, in the states it holds them. *Updated 21 December 2026 (SLICE-002, Batch 12, Part G1): SLICE-002 now makes all three states (the rider's receipt of an approved load makes `ASSIGNED`, its start of the run makes `OUT_FOR_DELIVERY`), and those rows are proved on orders its routes made, but for the delivered order of `AC-VSUSP-04` (section 4). The approval of the load is a fixture authority, because no bundle holds `dispatch.run.dispatch`: an owner walking by hand cannot make such an order.**

Each row below gives the criteria it is made of and where each runs, and has a column for the result: **the owner writes it**.

### 1.1 Milestone A: onboarding

*Who:* an Ops Staff member and a Senior Ops of hub H1, a Senior Ops of hub H2 and a Platform Admin: four people, because the rule being proved is about who is who.

<!-- script-a:begin (written by scripts/slice-008-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| A1| Ops Staff of H1 opens *New vendor* and gives the legal name, the responsible hub, a business contact and, separately, a recovery channel; one act makes the organisation, its shared portal account and its allowance record, disabled; the organisation is `PENDING_SENIOR_OPS_REVIEW`, the vendor cannot sign in, and the booking form lists it as awaiting approval and does not let it be chosen| `AC-VENDOR-01` (database, journey); `AC-VENDOR-02` (database, journey)| |
| A2| Ops Staff cannot decide it (no approval held: `PERMISSION_DENIED`), and Senior Ops of H2 cannot (another hub: `PERMISSION_DENIED`)| `AC-VENDOR-03` (database, journey); `AC-VENDOR-13` (database, unit)| |
| A3| Senior Ops of H1, in another browser after a reload, opens *Vendor approvals*: the application is read from the server with its status, its creator and its version; they approve and choose the registered channel the link goes to; the organisation is `ACTIVE`, exactly one setup grant is queued to that channel, and the allowance still reads `DISABLED_PREPAYMENT_ONLY`| `AC-VENDOR-04` (database, journey); `AC-VENDOR-07` (database, journey)| |
| A4| The vendor opens the link, sets its own secret and signs in *(Vendor PWA)*; no administrator ever saw the secret| `AC-VENDOR-02` (database, journey); `AC-VENDOR-04` (database, journey)| |
| A5| Ops Staff books a pickup for the vendor: it can now be chosen in the booking form, the pickup location is given on the request and the booking is accepted; nothing about payment changes| `AC-VENDOR-07` (database, journey); `AC-VENDOR-11` (database, unit)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| AE1| Self-approval, three people: Ops Staff who made an application cannot decide it (`PERMISSION_DENIED`); a Senior Ops who made one cannot (`SELF_APPROVAL_FORBIDDEN`), another Senior Ops of H1 or a Platform Admin can; a Platform Admin may decide one they made, and the record shows both actors| `AC-VENDOR-03` (database, journey)| |
| AE2| No business contact, or no recovery channel: each alone is refused, `VALIDATION_FAILED` naming the missing one; nothing is written| `AC-VENDOR-01` (database, journey); `AC-VENDOR-02` (database, journey)| |
| AE3| Rejection without a reason: refused, `REASON_REQUIRED`; the record stays pending| `AC-VENDOR-06` (database, journey)| |
| AE4| Rejection with a reason: `REJECTED`, terminal, readable, no grant issued; reapplying is a new record| `AC-VENDOR-05` (database, journey); `AC-VENDOR-14` (database, journey); `AC-VSUSP-16` (database, journey)| |
| AE5| Decision on a record not pending, on a stale version, or by a second approver after the first: `STATE_CONFLICT`; the record is decided once| `AC-VENDOR-04` (database, journey); `AC-VENDOR-05` (database, journey)| |
| AE6| The chosen channel cannot be delivered to: `CREDENTIAL_DELIVERY_FAILED`; no grant exists and the decision is not recorded; the approver may decide again| `AC-VENDOR-04` (database, journey)| |
| AE7| A vendor awaiting approval cannot sign in or recover, cannot be chosen in the booking form, and a booking that names it is refused| `AC-VENDOR-01` (database, journey)| |

<!-- script-a:end -->

### 1.2 Milestone B: saved pickup locations

<!-- script-b:begin (written by scripts/slice-008-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| B1| The vendor (or Ops for it) saves two pickup locations: the first is the default and the second is not; Ops moves the default in one act; a deactivated location cannot be the default *(Vendor PWA)*| `AC-VLOC-01` (database, journey); `AC-VLOC-02` (database, journey); `AC-VLOC-03` (database, journey); `AC-VLOC-08` (database, journey)| |
| B2| Ops books a pickup for the vendor on a saved location; editing the location afterwards does not rewrite the booked request| `AC-VLOC-04` (database, journey)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| BE1| Retiring the default location while others exist: refused; the last location may be retired; a retired location is kept| `AC-VLOC-05` (database, journey); `AC-VLOC-06` (database, journey); `AC-VLOC-07` (database, journey)| |
| BE2| A vendor reading another vendor’s locations: answered as for a record that does not exist| `AC-VLOC-09` (database, journey)| |

<!-- script-b:end -->

### 1.3 Milestone C: the eligibility and the allowance

*The allowance acts record a decision and change nothing else* (the owner's decision of 30 November 2026, D-08-10 option (b)): no code reads an allowance, every vendor prepays, and the screen says so. Credit that can be reserved against the limit is downstream (section 4).

<!-- script-c:begin (written by scripts/slice-008-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| C1| The eligibility of a new vendor reads *may book; prepayment required* and discloses none of the four conditions: it says what the commercial gate does, never more| `AC-VENDOR-11` (database, unit); `AC-VENDOR-12` (database, unit, journey)| |
| C2| Platform Admin records the allowance decision with a reason; Senior Ops cannot, in either direction; the screen says what the decision changes and what it does not (no order changes, and every vendor-paid portion is still paid before dispatch until credit can be reserved); the eligibility still reads *prepayment required*| `AC-VENDOR-08` (database, journey); `AC-VENDOR-09` (database, journey); `AC-VENDOR-11` (database, unit)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| CE1| Allowance call with no reason: `REASON_REQUIRED`| `AC-VENDOR-09` (database, journey); `AC-VENDOR-10` (database, journey)| |
| CE2| Disabling an allowance with confirmed orders and obligations: nothing is repriced or reversed| `AC-VENDOR-10` (database, journey)| |

<!-- script-c:end -->

### 1.4 Milestone D: suspension and its consequences

*Step D3 and the screens of this milestone rest on words the owner has not approved:* the escalation notice and the words of the screens are drafts, and a real provider is handed none of them (`WORDING_NOT_APPROVED`, section 4).

<!-- script-d:begin (written by scripts/slice-008-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| D1| Senior Ops suspends the vendor citing one of the four grounds and a reason: the login is blocked, live sessions end, every non-terminal item is held and says where it is, and nothing is charged, reversed or repriced| `AC-VSUSP-01` (database, journey); `AC-VSUSP-03` (database, journey); `AC-VSUSP-04` (database; fixture verified (the DELIVERED clause only)); `AC-VSUSP-05` (database); `AC-VSUSP-06` (database, unit)| |
| D2| Senior Ops of the hub that answers for an item finds it in their own worklist and continues the hold with a reason; it has no end date| `AC-VSUSP-08` (database)| |
| D3| Platform Admin escalates one held item: the vendor’s contact is told, and the recipient too where a delivery attempt had started; an escalation whose required notice cannot be recorded is refused| `AC-VSUSP-10` (database)| |
| D4| A return to vendor is asked for a held item: refused with the stated answer, and nothing changes (the return record is SLICE-006’s)| `AC-VSUSP-17` (owed (section 4))| |
| D5| Reactivation, by an authority at least as high as the suspender’s, resumes every held item in one act and does not restore the allowance| `AC-VSUSP-11` (database, journey); `AC-VSUSP-12` (database, journey); `AC-VSUSP-13` (database)| |
| D6| Platform Admin terminates a suspended vendor with no hold still `HELD`: the debt is not touched, and the account’s recovery requests and setup grants end in the same transaction| `AC-VSUSP-14` (database, journey); `AC-VSUSP-15` (database, journey)| |

| Row| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| DE1| A grounds value outside the four: `VALIDATION_FAILED`| `AC-VSUSP-02` (database, journey)| |
| DE2| Suspending a suspended vendor: `STATE_CONFLICT`| `AC-VSUSP-01` (database, journey)| |
| DE3| Hub Senior Ops disposing of an item accountable to another hub: `PERMISSION_DENIED`; the disposition is scoped by the accountable hub, not by where the parcel is| `AC-VSUSP-09` (database)| |
| DE4| Hub Senior Ops escalating a held item: `PERMISSION_DENIED`; Platform Admin only| `AC-VSUSP-10` (database)| |
| DE5| Reactivating a Platform Admin’s suspension as Senior Ops: refused; symmetric or higher| `AC-VSUSP-11` (database, journey)| |
| DE6| Terminating with a hold still `HELD`, or from `ACTIVE`: `STATE_CONFLICT`| `AC-VSUSP-14` (database, journey)| |
| DE7| A security hold opened by Platform Admin: new business stops, an item out for delivery continues, the vendor still signs in and cannot read the hold, no suspension hold is created; clearing the last open hold restores booking| `AC-VSUSP-18` (database, unit, journey); `AC-VSUSP-19` (database, journey)| |

<!-- script-d:end -->

## 2. The criteria: every one the slice defines, and where it runs

<!-- summary:begin (written by scripts/slice-008-acceptance.ts) -->

**44 criteria: 43 cited by a test that runs, 1 owed (`AC-VSUSP-17`) and not counted as evidenced.** The criteria each kind of test cites (a criterion may be cited by several kinds): database 43, unit 5, journey 31.

The rows of the four scripts name every criterion but `AC-VLOC-10`, `AC-VLOC-11`, `AC-VSUSP-07`, which only the tests of the table below prove.

<!-- summary:end -->

<!-- criteria:begin (written by scripts/slice-008-acceptance.ts) -->

| AC| Feature| Criterion| In the walk| Kinds of test| Files|
|---|---|---|---|---|---|
| `AC-VENDOR-01`| vendor-onboarding-and-allowance| creation lands unapproved and grants nothing| A1, AE2, AE7| database, journey| 2|
| `AC-VENDOR-02`| vendor-onboarding-and-allowance| one act creates the organisation and its shared portal account| A1, A4, AE2| database, journey| 2|
| `AC-VENDOR-03`| vendor-onboarding-and-allowance| a creator below the Platform Admin tier cannot decide their own record| A2, AE1| database, journey| 2|
| `AC-VENDOR-04`| vendor-onboarding-and-allowance| approval activates and issues exactly one setup grant| A3, A4, AE5, AE6| database, journey| 3|
| `AC-VENDOR-05`| vendor-onboarding-and-allowance| rejection is reasoned, terminal and queryable| AE4, AE5| database, journey| 3|
| `AC-VENDOR-06`| vendor-onboarding-and-allowance| a reason is mandatory on rejection| AE3| database, journey| 2|
| `AC-VENDOR-07`| vendor-onboarding-and-allowance| approval does not enable the allowance| A3, A5| database, journey| 2|
| `AC-VENDOR-08`| vendor-onboarding-and-allowance| only Platform Admin moves the allowance, in either direction| C2| database, journey| 3|
| `AC-VENDOR-09`| vendor-onboarding-and-allowance| enabling requires a reason and evaluates no probation threshold| C2, CE1| database, journey| 2|
| `AC-VENDOR-10`| vendor-onboarding-and-allowance| disabling is reasoned and never retroactive| CE1, CE2| database, journey| 3|
| `AC-VENDOR-11`| vendor-onboarding-and-allowance| the commercial gate reads the flag; this feature does not restate it| A5, C1, C2| database, unit| 2|
| `AC-VENDOR-12`| vendor-onboarding-and-allowance| the four conditions are four records, never one flag| C1| database, unit, journey| 3|
| `AC-VENDOR-13`| vendor-onboarding-and-allowance| the approval decision is own-hub| A2| database, unit| 2|
| `AC-VENDOR-14`| vendor-onboarding-and-allowance| reapplication is a new record, never a reopened one| AE4| database, journey| 2|
| `AC-VLOC-01`| vendor-pickup-locations| the first saved location becomes the default| B1| database, journey| 2|
| `AC-VLOC-02`| vendor-pickup-locations| a later location does not become the default| B1| database, journey| 2|
| `AC-VLOC-03`| vendor-pickup-locations| exactly one default, moved in one act| B1| database, journey| 2|
| `AC-VLOC-04`| vendor-pickup-locations| editing a location does not rewrite a booked request| B2| database, journey| 2|
| `AC-VLOC-05`| vendor-pickup-locations| deactivation retains the record| BE1| database, journey| 2|
| `AC-VLOC-06`| vendor-pickup-locations| the default cannot be retired while alternatives exist| BE1| database, journey| 2|
| `AC-VLOC-07`| vendor-pickup-locations| the last location may be retired| BE1| database, journey| 2|
| `AC-VLOC-08`| vendor-pickup-locations| a deactivated location cannot become the default| B1| database, journey| 2|
| `AC-VLOC-09`| vendor-pickup-locations| a vendor reaches only its own locations| BE2| database, journey| 3|
| `AC-VLOC-10`| vendor-pickup-locations| Ops acts within their own hubs only| —| database| 1|
| `AC-VLOC-11`| vendor-pickup-locations| serviceability is not evaluated at save| —| database| 1|
| `AC-VSUSP-01`| vendor-suspension| suspension cites one of four grounds and a reason| D1, DE2| database, journey| 3|
| `AC-VSUSP-02`| vendor-suspension| a grounds value outside the four is refused| DE1| database, journey| 2|
| `AC-VSUSP-03`| vendor-suspension| suspension blocks the login| D1| database, journey| 2|
| `AC-VSUSP-04`| vendor-suspension| every non-terminal work item is held, and located| D1| database; **fixture verified** (the DELIVERED clause only)| 2|
| `AC-VSUSP-05`| vendor-suspension| suspension charges, reverses and reprices nothing| D1| database| 1|
| `AC-VSUSP-06`| vendor-suspension| a hub Senior Ops suspension is own-hub| D1| database, unit| 2|
| `AC-VSUSP-07`| vendor-suspension| Platform Admin may suspend directly, at any hub| —| database| 1|
| `AC-VSUSP-08`| vendor-suspension| continuing a hold is reasoned, audited and unbounded| D2| database| 1|
| `AC-VSUSP-09`| vendor-suspension| a disposition is refused outside the item's own hub| DE3| database| 2|
| `AC-VSUSP-10`| vendor-suspension| escalation is Platform Admin only| D3, DE4| database| 1|
| `AC-VSUSP-11`| vendor-suspension| reactivation is symmetric or higher| D5, DE5| database, journey| 3|
| `AC-VSUSP-12`| vendor-suspension| reactivation resumes every held item in one act| D5| database, journey| 2|
| `AC-VSUSP-13`| vendor-suspension| reactivation does not restore the allowance| D5| database| 1|
| `AC-VSUSP-14`| vendor-suspension| termination requires SUSPENDED and no open hold| D6, DE6| database, journey| 3|
| `AC-VSUSP-15`| vendor-suspension| termination ends the relationship, not the debt| D6| database, journey| 2|
| `AC-VSUSP-16`| vendor-suspension| a rejected vendor reapplies as a new record| AE4| database, journey| 2|
| `AC-VSUSP-17`| vendor-suspension| a suspension return charges the same fee as any other| D4| **owed**| —|
| `AC-VSUSP-18`| vendor-suspension| a security/risk hold stops new business and nothing else| DE7| database, unit, journey| 5|
| `AC-VSUSP-19`| vendor-suspension| only Platform Admin opens and clears, and the last open hold lifts the restriction| DE7| database, journey| 3|

<!-- criteria:end -->

## 3. The other evidence of the close

| What| Where| What it shows|
|---|---|---|
| The citation inventory (S8.28)| `scripts/slice-008-citations.ts`, held by `scripts/slice-008-citations.test.ts` in `test:root`; the inventory is `scripts/slice-001-citations.ts` (S1.52) taken to a slice by its identifiers| every criterion cited by a test that runs, or named as owed; a running test that cites the owed one fails it; removing the only citation of one fails it|
| The integrated journey (S8.13 to S8.27)| `e2e/harness/journeys/vendor-onboarding-journey.ts` and the portal's browser spec `apps/ops-web/test/browser/vendor-onboarding.spec.ts`| the four milestones on the real stack: an officer adds a vendor, another approves it, the link reaches the channel the approver chose through the real worker, the vendor signs in, saves locations, Ops books on one; the allowance, a suspension, a lift, a termination and a security hold; a rejected application stays rejected while the same business applies again as a new one|
| The Ops Portal's screens (S8.12, S8.16, S8.19, S8.22, S8.27)| `apps/ops-web/src/app/pages/vendors/` (the tests beside each page and panel)| each screen with the API's answers captured: what it shows, what it never draws (a credential, a link, a recipient's number, the reason of a suspension on the worklist), and the words it uses|
| The suspension adds no refusal (S8.21)| `apps/api/src/vendor/suspension-adds-no-refusal.test.ts`| the code of the pickup, fleet and hub domains reads a vendor's standing in two places only, the creation and the confirmation of a request (the start of work, never the record of goods Melarc holds): a tripwire on the sources that names the file when a third reader appears|
| The notice of an escalation (S8.23)| `apps/api/test/database/vendor-held-items-escalation-routes.db.test.ts`, with the adapter tests of `apps/api/src/platform/notifications/`| the notice is recorded in the escalation's own transaction or the escalation is refused; the lane sends it to the vendor's contact (a phone preferred, else an email) and, where a delivery attempt had started, to the recipient; an email is counted in no text limit and keeps no hint of the address|
| The two fixture-verified criteria, re-proved on orders the delivery day made (21 December 2026, SLICE-002, Batch 12, Part G1)| `apps/api/test/database/vendor-suspension-delivery-states.db.test.ts`| a vendor whose orders reach `READY_FOR_DISPATCH` (the officer's call that confirms the recipient), `ASSIGNED` (the rider's receipt of an approved load) and `OUT_FOR_DELIVERY` (the assigned rider's start of the run) is suspended through `suspendVendor`: a hold `HELD` for each of the three, each accountable to the order's hub and located where the item is (read from the worklist and from a second connection), and none for the delivered order, which stays fixture-only; for the hold at rider custody on a run in progress, the Senior Ops authorised at the second hub alone is refused `PERMISSION_DENIED` and the hold stays `HELD` with nothing written, and the Senior Ops of the accountable hub continues the hold although the parcel is with the rider, which moves no row of the delivery. The approval of the load is a fixture authority, used in one place and labelled|
| Negative access at the five surfaces (S8.29)| `apps/api/test/database/vendor-administration-negative-access.db.test.ts`| a vendor reaches only its own and reads no security hold or suspension; no log, event, metric or export carries a secret, a setup link or a grant|
| Races (S8.29)| `apps/api/test/database/alone/vendor-administration-concurrency.db.test.ts`| two approvers, an approval racing a suspension, two suspensions, a lift racing a termination and an allowance flip racing a decision, each with one winner and no deadlock|
| Failure modes, metrics, alerts and runbook (S8.30)| `apps/api/src/vendor/vendor-administration-metrics.ts` (what the acts count) and its test, `apps/api/src/platform/metrics/metric-catalogue.ts` and `apps/api/src/platform/metrics/alert-rules.ts` with their tests, the rehearsal `apps/api/test/database/vendor-administration-alerts.db.test.ts`, and [OBSERVABILITY_AND_RECOVERY.md](../../architecture/OBSERVABILITY_AND_RECOVERY.md) (the *Vendor administration* row of sections 3 and 3.2, and the runbook of section 4.3e)| a decision refused as stale (counted by act), a suspension that held nothing, an escalation refused for want of its notice (by rule) and an email recorded and not delivered: each counted, each with a rule (SEV-3, approved on 6 December 2026 as a launch default) and the runbook section; a refusal by a rule of the act is not counted as stale. **A setup link that is never delivered after an approval has no rule of its own**: it is the delivery job’s outcome and never the approval’s, the *Credential delivery* alert fires for it alone, and the rehearsal shows that on a real worker whose provider refuses, with the approval standing and the link re-issued as the runbook says|

## 4. What is not claimed, and what is owed

- **One criterion is owed, and is not counted as evidenced:** `AC-VSUSP-17` (a suspension return charges the same fee as any other). The return record is SLICE-006's (D-08-02): until it exists the disposition refuses `RETURN_TO_VENDOR` with `STATE_CONFLICT`, rule `return_not_available`, and writes nothing, so no test of this slice can show the fee. Step D4 shows the refusal and nothing more.
- **One criterion is fixture verified, for one clause:** the delivered order of `AC-VSUSP-04` is arranged by the test kit, because no doorstep completion exists (and none is built to make one). **The rest was re-proved on 21 December 2026 on orders the delivery day's routes made** (SLICE-002, Batch 12, Part G1; `apps/api/test/database/vendor-suspension-delivery-states.db.test.ts`): the holds of the orders that are `READY_FOR_DISPATCH` (the officer's call that confirms the recipient), `ASSIGNED` (the rider's receipt of an approved load) and `OUT_FOR_DELIVERY` (the assigned rider's start of the run), each accountable to its hub and located where the item is, and `AC-VSUSP-09` whole (for a hold at rider custody on a run in progress, the Senior Ops of another hub is refused and the hold stays `HELD`, and the Senior Ops of the accountable hub continues it). The approval of a load is a fixture authority (`dispatch.run.dispatch` is granted to no bundle), used in one place and labelled; `CONTINUE_HOLD` is the one disposition the rules accept for any held item, a return being refused until the return record exists. The earlier tests (`vendor-suspension-routes.db.test.ts`, `vendor-held-items-routes.db.test.ts`) stay as they were. **What the hold records:** `custody_location` is the text `With a rider` for an order `ASSIGNED` or `OUT_FOR_DELIVERY` and null where the hub holds it; it names neither the rider nor the run, which is all it could say when no run existed (the domain model's example, *with rider on run R*, is not what the function writes), and naming them is the owner's to ask for.
- **The Vendor PWA** (SLICE-015): every row marked *(Vendor PWA)* is walked at API level only. Its screens, its offline behaviour and a real handset are not claimed, and nothing here shows a vendor reading its own suspension (D-08-07: a vendor reads nothing of it).
- **Production delivery is release gate G3's.** Since 6 December 2026 the worker can send real email (Resend) and texts (Hubtel) where a deployment sets them up, and the notices of an escalation are approved (D-08-04), so a real provider is given them. A deployment that sends real texts and has no email provider holds an email back (`CHANNEL_NOT_AVAILABLE`, the fourth rule of S8.30): the escalation stands and its notice is recorded, and a vendor whose only business contact is an email is then not told.
- **Credit reservation is not built** (D-08-10 option (b)): no code reads an allowance. A decision to enable it changes no order, and nothing tells a vendor it can use credit. The ledger and the reservation against the limit are the statement slices'.
- **The words:** every word of the screens and the refusals, and of the three notices of an escalation, was approved by the owner on 6 December 2026 (D-08-04); the words of the locations and of the allowance on 29 and 30 November 2026.
- **Booking refuses a vendor under an open security hold** (D-08-13, built 7 December 2026, contract 5.143.0): `createPickupRequest` answers `SENDER_NOT_ELIGIBLE` with no reason, for the office and for the vendor, and a pickup booked before the hold goes ahead. The vendor's half is shown at API level only, until the Vendor PWA (SLICE-015); the booking picker still lists such a vendor as *Active*, and the refusal comes when the booking is sent.
- **The `OVERDUE` standing** is a financial state and not a suspension; the statement slices write it, and a vendor with no standing row has never been overdue. A sample figure is not a result.
- **Hosted evidence is the owner's:** the HTTPS origin and Firefox and WebKit for the journey, the hosted run of the final tree and the Staging walk. **The release gates G1 to G5 are not waived.** The thresholds of the alert rules of S8.30 are launch defaults, approved on 6 December 2026, that telemetry recalibrates.
- **Stages 8 and 9 of SLICE-001** (the Vendor PWA's and the Rider app's halves of the pickup) are not part of this slice.
- **The signature** of this record, and the passing of Gates A to E, are the Product Owner's, after the walk during UAT (D-08-14).
