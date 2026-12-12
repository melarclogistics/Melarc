# SLICE-001 local acceptance record (Gate 10, S1.56)

**Status: prepared for the Product Owner's walk. It is not signed, and Gate 10 is not passed.** This page is what the owner walks and signs: [SLICE-001.md](../slices/SLICE-001.md) §6 from a clean environment, with what to expect at each step and where the evidence of each step runs today. It states no more than the tests and the walk show, and it **signs nothing on the owner's behalf**. Stages 8 and 9 (the Vendor PWA and the Rider app) are not part of this slice's build: their halves of the script are walked at API level by the integrated journeys and are listed in section 4 among what is not claimed.

The two tables of section 1 and the table of section 2 are **made from the repository** by `scripts/slice-001-acceptance.ts` (`node scripts/slice-001-acceptance.ts --write` rewrites them; a test fails when they are not what it gives), so the kinds and the counts below cannot drift from the tests. The citation inventory behind them is `scripts/slice-001-citations.ts`: every criterion the slice defines is cited by a test that runs, but for the two section 4 names as owed, and one of the rest, `57`, is cited for its first clause only (section 4). **A citation is an inventory, not a proof.**

## 1. The walk: the demonstration script, from a clean environment

The commands are [DEVELOPMENT.md](../../DEVELOPMENT.md)'s; this page names the sections and gives none, so that they cannot drift. A clean environment means a database that nothing has used.

1. **Make it clean** ([reset](../../DEVELOPMENT.md#8-reset-to-a-known-state)), then build, migrate, seed and run the bootstrap ([sections 4 and 5](../../DEVELOPMENT.md#4-build-and-migrate)) with the two custodians, and start the three processes; open the portal at `http://127.0.0.1:5172`.
2. **The Ops legs** are walked in the Ops Portal as a Senior Ops officer and a Platform Admin (a maker is never their own checker): the pickup, manifest, receiving and order screens.
3. **The Vendor and Rider legs** (marked *(Vendor PWA)* and *(Rider app)* in the table) are walked **at API level, with that actor's own credentials**, by the integrated journeys (`pnpm run test:e2e`: the rider's handset client signs in, starts a run and hands it over; the vendor's browser client signs in and holds its session). Their client halves are SLICE-015's and SLICE-016's, and no screen of those exists to walk.
4. **The booking itself** (steps 1 and 2, and the exception rows that need a booking at a chosen hour: the cutoff, the minimum) depends on what a seed does not hold (a zone alias and a saved pickup location, OB-S1-02) and on the hour of the day, so the journeys arrange the pool of confirmed requests and the walk of those rows is made by the database tests, which run the real application through its real routes with the clock in the test's hand. The owner may book at the portal by hand and see the same: the estimate is labelled provisional and no price is shown as a quote.

Each row below gives the criteria it is made of and where each runs, and has a column for the result: **the owner writes it**.

<!-- script:begin (written by scripts/slice-001-acceptance.ts) -->

| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|---|
| 1| Ops creates a request for a registered vendor (3 packages, Tuesday, recipient pays); the estimate is provisional; a declared value above GH₵500 needs the cap acknowledgement| `01` (database, screen); `56` (database); `81` (database, unit, screen)| |
| 2| Ops confirms it; it joins the unmanifested pool| `01` (database, screen); `11` (database, journey)| |
| 3| Ops builds a manifest, orders the stops, assigns a rider; vendor self-cancellation closes| `11` (database, journey); `12` (database, journey); `19` (database)| |
| 4| Ops dispatches; the rider is notified; the run has not started| `13` (database, journey)| |
| 5| The rider starts the run and works the stops out of order| `14` (database, journey); `16` (database)| |
| 6| At a stop the rider records 3 collected; the vendor enters the code in the portal; the channel is `PORTAL`| `20` (database); `23` (database); `24` (database)| |
| 7| The rider submits the hub handover with the pre-filled count, corrected before submission| `18` (database); `44` (database); `75` (database, journey)| |
| 8| A receiver opens the intake; the declared count is nowhere in the response| `37` (database, unit); `77` (database)| |
| 9| The receiver submits the physical count; the comparison is revealed| `38` (database); `40` (database)| |
| 10| Ops itemizes 3 parcels into 3 orders, choosing a size class; the server prices; the officer is recorded| `47` (database, unit, screen, journey); `58` (database, unit)| |
| 11| One parcel is bound for Kumasi; Ops transcribes the waybill charge; the server applies margin and surcharge| `49` (unit); `59` (database, unit)| |
| 12| Ops closes the intake against the hub count| `40` (database); `52` (database, screen, journey)| |

| Path| Criteria, and where each runs| Result (the owner writes it)|
|---|---|---|
| Single-package self-booking: refused, `PICKUP_MINIMUM_NOT_MET` *(Vendor PWA)*| `02` (database, unit)| |
| Corridor delivery off its batch day: priced at the corridor’s off-day fee, not refused| `48` (database)| |
| Large parcel delivered in Accra: GH₵35 flat, no size surcharge| `49` (unit)| |
| Large parcel to Kumasi: carrier cost + margin + GH₵30| `49` (unit); `59` (database, unit)| |
| Outside-Accra order, hub margin unset: refused, not priced at cost (`MARGIN_NOT_CONFIGURED`)| `50` (database, unit)| |
| Itemization with no size class: refused (`SIZE_CLASS_REQUIRED`)| `58` (database, unit)| |
| One-package exception: any holder of the key approves, recipient details mandatory, the GH₵20 fee applies| `03` (database, screen)| |
| Booking past the hub cutoff: confirms and queues for Ops review| `04` (database, unit)| |
| Short collection: `PARTIALLY_COLLECTED` with a reason, office flagged *(Rider app)*| `21` (database, unit)| |
| Zero collection: routed to failure, no completed stop, no handover *(Rider app)*| `20` (database); `36` (database)| |
| Portal down at the door: SMS fallback to the registered number only, logged *(Rider app, Vendor PWA)*| `24` (database); `73` (database)| |
| Vendor merely busy: no fallback; the ordinary failure flow after the door wait *(Rider app)*| `25` (database)| |
| Declaration 10, physical 9: closure requires 9; the 10 survives as discrepancy history| `40` (database); `52` (database, screen, journey)| |
| Damage on a matching count: recordable, `MATCH` variance, `DAMAGED` condition, senior review| `41` (database)| |
| An order in `PAYMENT_REQUIRED` counts toward parity; the intake still closes| `51` (database, screen)| |
| Two receivers on one intake: one wins, the other `STATE_CONFLICT`| `43` (database, unit)| |
| Vendor views the closed intake: summary only, no blind count, declaration, evidence or adjudication *(Vendor PWA)*| `46` (database, screen)| |

<!-- script:end -->

## 2. What the tests cite, criterion by criterion

<!-- criteria:begin (written by scripts/slice-001-acceptance.ts) -->

| AC| Feature| Criterion| Kinds of test| Files|
|---|---|---|---|---|
| `01`| pickup-request| Standard request confirms with an indicative estimate and no charge| database, screen| 3|
| `02`| pickup-request| Single package is refused| database, unit| 2|
| `03`| pickup-request| One-package exception needs the permission and recipient details| database, screen| 4|
| `04`| pickup-request| A late booking queues, it does not fail| database, unit| 3|
| `05`| pickup-request| Vendor cannot self-cancel a confirmed request| database, screen| 3|
| `06`| pickup-request| Reschedule creates a linked clone, never an edit| database, screen| 5|
| `07`| pickup-request| Attempt cap holds without Senior Ops| database, unit| 3|
| `08`| pickup-request| Suspension holds, it does not cancel| database| 1|
| `09`| pickup-request| Overrides never rewrite saved defaults| database| 1|
| `10`| pickup-request| Concurrent confirmation is rejected deterministically| database, screen, browser| 5|
| `100`| hub-intake| "Vendor told" is a record after a write-off, never a message| database| 1|
| `101`| hub-intake| A senior officer corrects a count or a check-in, with a reason, recorded| database| 1|
| `102`| pickup-collection| A count above the booking is recorded with a reason, and the office is told| database| 2|
| `103`| pickup-collection| The office's list of count differences shows short and over counts together| database, screen, browser| 3|
| `104`| itemization| A package can be made from a door photo before its parcel is checked in| database, journey| 3|
| `105`| pickup-collection| A collection of any size is staged in batches and counted by one small request| database| 2|
| `106`| pickup-collection| The count closes the staged set, and only stored photos of the rider's own stop are staged| database| 2|
| `107`| itemization| A closed intake is reopened by a senior officer, with a reason, and the close is kept| database, screen| 2|
| `108`| pickup-manifest| The request of a stop skipped because the run was cut short returns to the pool when Ops says so| database, screen| 2|
| `109`| itemization| An off-day premium is confirmed by the officer before an order that carries it is saved| database, unit, screen| 4|
| `11`| pickup-manifest| Only confirmed unmanifested requests are eligible| database, journey| 4|
| `110`| pickup-collection| The text of a code that could not be sent is told to the handshake, and Ops sees it at once| database| 1|
| `12`| pickup-manifest| Assignment closes the cancellation window| database, journey| 3|
| `13`| pickup-manifest| Dispatch does not start the run| database, journey| 3|
| `14`| pickup-manifest| Only the assigned rider may start| database, journey| 3|
| `15`| pickup-manifest| A rider without a serviceable motorcycle cannot be dispatched| **owed**| —|
| `16`| pickup-manifest| Stops may be worked out of order| database| 2|
| `17`| pickup-manifest| Completion requires every stop terminal| database| 1|
| `18`| pickup-manifest| The queued hub handover keeps its capture time, lands once, and is never dropped| database| 1|
| `19`| pickup-manifest| A rider cannot alter run membership| database| 3|
| `20`| pickup-collection| Zero collection is a failure, never a completed stop| database| 2|
| `21`| pickup-collection| A short count needs a reason and flags office| database, unit| 4|
| `22`| pickup-collection| The hub count is independent of the stop count| database| 1|
| `23`| pickup-collection| Handshake direction cannot be reversed| database| 3|
| `24`| pickup-collection| Fallback ladder escalates in order and logs every rung| database| 2|
| `25`| pickup-collection| Busy is not a fallback trigger| database| 1|
| `26`| pickup-collection| TTL expiry blocks late self-confirmation| database| 3|
| `27`| pickup-collection| A dispute does not reverse physical completion| database| 2|
| `28`| pickup-collection| Ad-hoc sender promotes on physical completion| database| 2|
| `29`| pickup-collection| Collection is idempotent under replay| database| 1|
| `30`| pickup-failure| Category is fixed and mandatory| database| 3|
| `31`| pickup-failure| Reason metadata drives what else is mandatory| database| 4|
| `32`| pickup-failure| Physical failure is terminal| database| 2|
| `33`| pickup-failure| Refused collection is escalation-only| database, unit| 4|
| `34`| pickup-failure| The backstop escalates an undecided failure| database| 3|
| `35`| pickup-failure| A vendor cannot reverse a failure by complaining| database| 1|
| `36`| pickup-failure| Zero collection arrives here, not at a completed stop| database| 1|
| `37`| hub-intake| The declaration is not served before commit| database, unit| 4|
| `38`| hub-intake| The client cannot submit the declaration| database| 3|
| `39`| hub-intake| Receiving is a distinct act| database| 2|
| `40`| hub-intake| The hub count is the close authority, not the declaration| database| 1|
| `41`| hub-intake| Condition is recordable on a matching count| database| 2|
| `42`| hub-intake| Damaged and tampered require evidence and senior review| database| 2|
| `43`| hub-intake| The soft lock is advisory, not a substitute| database, unit| 6|
| `44`| hub-intake| The rider may correct the pre-filled count| database| 1|
| `45`| hub-intake| Handover requires every stop terminal| database| 1|
| `46`| hub-intake| Vendors see the summary, never the internals| database, screen| 2|
| `47`| itemization| Price is server-derived, never client-supplied| database, unit, screen, journey| 6|
| `48`| itemization| Corridors price on batch day, and cost more off it| database| 1|
| `49`| itemization| The size surcharge applies outside Accra and nowhere else| unit| 1|
| `50`| itemization| Pricing is blocked when a zone will not resolve| database, unit| 2|
| `51`| itemization| PAYMENT_REQUIRED counts toward parity| database, screen| 2|
| `52`| itemization| Closure accounts for the hub count, not the declaration| database, screen, journey| 3|
| `53`| itemization| Serialized goods require a serial or IMEI| database, unit| 2|
| `54`| itemization| High value auto-flags and demands evidence| database, unit| 3|
| `55`| itemization| The freeze is the boundary for payer edits| database, journey| 2|
| `56`| itemization| The booking estimate is indicative; this is the authoritative price| database| 3|
| `57`| itemization| Origin zone comes from the request, once| database| 1|
| `58`| itemization| The size class is a recorded human judgement| database, unit| 2|
| `59`| itemization| Carrier cost is transcribed; the price is computed| database, unit| 3|
| `60`| pickup-request| The post-assignment charge is discretionary, not automatic| database, screen| 2|
| `61`| pickup-request| An unset amount does not block the cancellation| database| 1|
| `62`| pickup-request| Only Senior Ops may waive an applied charge| database, screen| 2|
| `63`| pickup-request| A waiver against no charge is refused| database| 1|
| `64`| pickup-request| A waiver is total, and the charge stays snapshotted| database| 1|
| `65`| itemization| A recipient-pays order clears the gate with no vendor charge| database| 2|
| `66`| itemization| The zero test reads the amount, not the intent| database| 2|
| `67`| pickup-manifest| A stranded run is closed by whoever took the parcels| database, screen, journey| 7|
| `68`| pickup-manifest| A handover creates no custody gap, and no count| database, journey| 3|
| `69`| pickup-request| An `OWN_PACKAGES` request reuses the Vendor and asks only what changed| database, screen| 3|
| `70`| pickup-request| A `COLLECT_FOR_VENDOR` request sends the rider to the collection point| database, screen| 2|
| `71`| pickup-request| A first-time ad-hoc sender is creatable, and a returning one is reused| database, screen| 2|
| `72`| pickup-request| Today's goods are captured for every ad-hoc booking| database, screen| 3|
| `73`| pickup-collection| SMS fallback is capped and cooled down, server-side| database| 3|
| `74`| pickup-manifest| An authorised skip closes a run that could not close| database, journey| 4|
| `75`| hub-intake| The handover carries one row per collected request, and each row opens one intake| database, journey| 3|
| `76`| hub-intake| A zero declaration opens the intake and forces Senior Ops review| database| 3|
| `77`| hub-intake| The awaiting-receive queue lists pre-count intakes and never a declaration| database| 3|
| `78`| pickup-manifest| A run with nothing collected completes itself, with no handover and no intake| database, screen| 6|
| `79`| pickup-request| A vendor reaches only its own requests, and is never told another's exists| database, screen| 4|
| `80`| pickup-manifest| A rider sees only assigned work, and is never told a colleague's exists| database, unit| 5|
| `81`| pickup-request| A declared value above the threshold needs the liability-cap acknowledgement at booking| database, unit, screen| 3|
| `82`| pickup-request| A walk-in booking is made in a hub the session's grant reaches, and names it when the grant reaches more than one| database, unit, screen| 5|
| `83`| pickup-request| The Platform Admin holds every key it holds at every hub| database, unit| 7|
| `84`| pickup-request| A database seeded before that decision gets it as an addition| database| 2|
| `85`| pickup-request| A widening of a bundle is on record, and a reduction is recorded as before| database, unit| 4|
| `86`| pickup-collection| The photos make the count| database| 4|
| `87`| pickup-collection| Only a stored photo of this rider and this stop counts, and once| database| 1|
| `88`| pickup-collection| Ops lets a stop's count through without photos, and it is on record| database| 2|
| `89`| hub-intake| The parcel photos stay out of the blind count| database| 2|
| `90`| itemization| An order's photo is its parcel's photo, one order for a parcel| database| 2|
| `91`| pickup-collection| A registered vendor sees its stop's photos, and an individual sender does not| **owed**| —|
| `92`| hub-intake| The door photos are the receiving officer's reference| database, screen, browser| 4|
| `93`| hub-intake| "All N here" is confirmed, and N must be the expected count| database, journey| 2|
| `94`| hub-intake| A photo check-in finds what is missing, and shows its picture| database, screen, browser| 4|
| `95`| hub-intake| A parcel with no door photo is added as an extra| database, screen, browser| 4|
| `96`| hub-intake| Damage is a finding of one parcel, recorded once| database| 1|
| `97`| hub-intake| Finishing the run says what is left to act on| database, browser| 2|
| `98`| hub-intake| A stop with no parcel photos is counted blind| database, browser, journey| 4|
| `99`| hub-intake| A missing parcel is searched for first, and the list shows it| database, screen, browser| 3|

<!-- criteria:end -->

## 3. The other evidence of the close (Stage 10)

| What| Where| What it shows|
|---|---|---|
| The citation inventory (S1.52)| `scripts/slice-001-citations.ts`, held by `slice-001-citations.test.ts` in `test:root`| every criterion cited by a test that runs, or named as owed; removing the only citation of one fails it|
| Negative access at the five surfaces (S1.50)| `apps/api/test/database/negative-access-sweep.db.test.ts` (every operation, from the contract), `blind-count-sinks.db.test.ts` (the declaration at every sink: the reads, the ledger, the outbox and messages, the metrics and the log, with a planted leak found), `telemetry-sentinel.db.test.ts`; the matrix's status table is [security-test-matrix.md](../../standards/security-test-matrix.md#312b-slice-001-the-rows-that-run-at-the-five-surfaces-s150-28-november-2026)| a vendor reaches only its own and is told nothing of another's; the blind count and the declaration are in no sink|
| Races (S1.51)| `apps/api/test/database/alone/pickup-concurrency.db.test.ts`| five races each with its one winner, the races held in their feature's file named and checked, three seeded interleavings with the server's deadlock count unchanged, and the instruments shown to see|
| Failure modes, metrics, alerts and runbook (S1.53)| `metric-catalogue.ts`, `alert-rules.ts` and their tests, [OBSERVABILITY_AND_RECOVERY.md](../../architecture/OBSERVABILITY_AND_RECOVERY.md) §2.2, §3.2, §4.3c and §4.3d, and the rehearsal in `failure-backstop.db.test.ts`| the handshake closings (the SMS-fallback ratio is plotted from them), the refused handovers, the refused and abandoned evidence uploads, a backstop that is late; each threshold held to the document by a test|
| Capacity (S1.54)| [SLICE-001-CAPACITY-REPORT.md](SLICE-001-CAPACITY-REPORT.md)| the paged lists, the queue counts, the receiving queue and an itemization at development scale, the machine and the method stated; it proposes no setting|
| The journeys (S1.49)| `e2e/harness/journeys/manifest-journeys.ts`, `order-journeys.ts`, `rider-journeys.ts`| the Ops legs through the portal and the Rider and Vendor legs at API level, on the real stack, in Chromium over plain HTTP; the other engines and the HTTPS origin are CI's|

## 4. What is not claimed, and what is owed

- **Two criteria are owed, and are not counted as evidenced:** `15` (a rider without a serviceable motorcycle cannot be dispatched: the owner's decision of 29 October 2026 moved the check to SLICE-011, and `NO_SERVICEABLE_MOTORCYCLE` stays declared) and `91` (a registered vendor sees its stop's photos: no read of a vendor's own stop's photos exists, and the Vendor PWA shows them, OB-S1-83, SLICE-015).
- **One criterion is met in part, and is not counted as met:** `57` (the origin zone comes from the request, once). Its first clause, one origin zone resolved once for the request, is cited by a test that runs. Its second, that a mid-request correction of the pickup location re-resolves the zone before the price freezes under the controlled-correction rule, is not built: `amendPickupRequest` refuses the origin edit with the rule `not_built` (S1.57, OB-S1-145; the owner moved it out of Stage 7 on 23 November 2026, D-S7-9, and [the plan's §6.2](SLICE-001-IMPLEMENTATION-PLAN.md#62-criteria) says "not met until S1.57"). The inventory counts a criterion as cited when a test names it, so it does not show this gap. The owner decided the rule on 5 December 2026 ([the plan's §11, D-CL1](SLICE-001-IMPLEMENTATION-PLAN.md#11-decisions-recorded)): S1.57 is built after SLICE-009 has merged, and until it is built the criterion is not counted as met.
- **The Vendor PWA and the Rider app** (SLICE-015 and SLICE-016): every row marked *(Vendor PWA)* or *(Rider app)* is walked at API level only. Their screens, their offline behaviour and a real handset (S0.61, S1.48) are not claimed.
- **Hosted evidence:** run #251 of CI on `main` (`4375654`, 5 December 2026) ran every job green, 42 of 42: the HTTPS journeys (3 shards), Firefox (9) and WebKit (8), Chromium (7), the database tests (8), and the build, contract and journeys job. It is the hosted run of the tree that merged; whether it satisfies Gate 10 is the owner's reading. The Staging walk (§7.2 of the plan) is the owner's. **The release gates G1 to G5 are not waived.**
- **Measurements are proposals:** the capacity report changes no setting; the launch sizes and the object store are G2's. The thresholds of the alert rules of S1.53 are provisional launch defaults (MSC-DEC-217) that telemetry recalibrates.
- **Open decisions of the owner** are listed in [the plan's §7](SLICE-001-IMPLEMENTATION-PLAN.md#7-deferred-obligations--what-is-owed-and-not-yet-run), the latest being those of the final review of 28 November 2026 (OB-S1-181 to OB-S1-183: the vendor's entry for a corrected order, the contact of a payer corrected after a notice, and the tariff's check at an approval).
- **The signature** of this record, and the passing of Gate 10, are the Product Owner's.
