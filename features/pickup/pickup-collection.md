# Pickup Collection

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.10 (Run D revision: extra parcels at the door, the door photos as the hub's reference)
> **Date:** 4 October 2026; revised 16 November 2026
> **Domain:** `pickup`
> **Owns:** the behaviour and acceptance criteria for what happens at the door — recording the collected count, capturing variance, and the two-party collection handshake
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §21.3, §21.4, §35.3, §36.4, §36.5
> **Slice:** `SLICE-001`

## 1. What this is, and why

This is the moment custody transfers. A rider at a sender's door records **how many packages were actually collected** — never assuming the declared count (§35.3.6) — and a **two-party handshake** proves the sender participated.

**Version 1 boundary.** Collection records the physical result. It does not price, does not confirm a recipient, and does not close the count question: **the hub checks again on arrival**, parcel by parcel against the door photos (a stop Ops let through without photos is counted blind: [hub-intake.md](../hub/hub-intake.md), D-D1 to D-D3). That second check is not redundancy; it is the only thing that catches a package lost between the door and the hub.

## 2. Governing sections

| Section| What it governs here|
|---|---|
| §21.3| Pickup completion: collected count, vendor note, mandatory variance reason, the zero-count bar|
| §21.4| Collection confirmation: code direction, TTL, attempts, dispute; the stop closes when the handshake is verified or overridden (§21.4 as amended on 29 October 2026)|
| §35.3.6–9| Actual counts, two-party handshake, zero and partial consistency, offline obligations|
| §36.4| Stop states and the zero-count rule|
| §36.5| The four handshake lifecycle concepts that must not be collapsed|


## 3. Surfaces and actors

| Surface| Actor| Can do| Gated by|
|---|---|---|---|
| Melarc Rider| Rider| Arrive; **photograph every parcel**; record collected count (the number of photos, **above the booking too**: D-D5) and variance reason; capture evidence; display the handshake code; enter an ad-hoc sender's code; trigger the SMS fallback| `pickup.run.execute`, `pickup.collection.confirm` — assigned stop only|
| Melarc Vendor| Vendor account| **Enter the rider-displayed code** in the portal; **see the photos of its own stop** there and in its pickup history (SLICE-015; an individual sender sees none). Dispute a collection| `pickup.collection.confirm` — own pickup only|
| Melarc Ops| Ops Staff| Authorise a handshake override when both prior rungs fail; **let a stop's count through without parcel photos when the camera fails or the photos cannot be sent**; work the count differences, short and over (S1.30, D-D5); see the stop's photos as they arrive (S1.30)| `pickup.handshake.override`; the photos are read under `pickup.read`|
| Recipient channel| Ad-hoc sender| Receives the code by SMS and reads it to the rider. **Holds no permission** — the rider enters it| —|

**The handshake direction is fixed and may not be reversed** (§21.4, `MSC-DEC-114–115`): registered vendors *enter* a rider-displayed code; ad-hoc senders *receive* an SMS code the rider enters.

## 4. Preconditions

- The manifest is `IN_PROGRESS` and the stop belongs to the acting rider.
- The stop has reached `ARRIVED`. (The vendor's cancellation window closed earlier, at the assignment: state-machines.md §5, `AC-SLICE-001-12`; arrival writes nothing to the request.)

---

## 5. Behaviour

### 5.1 Normal path

1. **The rider arrives.** The stop becomes `ARRIVED`.
2. **The rider photographs every parcel, counts and records.** `collected_count` is the **actual** count, never the declared one (§35.3.6), and it is **the number of parcel photos** ([§5.5](#55-the-photo-of-every-parcel)). A vendor note is optional.
3. **If the counts differ, a variance reason is mandatory** (§21.3). `variance` records `MATCH`, `SHORT` or `OVER` on **every** collection — a clean count is a recorded outcome, not an absence. **A count above the booking is accepted and is an `OVER` count (D-D5, below).**
4. **The handshake runs.** Once the count is recorded the system generates a code and delivers it by the direction fixed for that sender type. Verification within TTL confirms; an expired or exhausted code routes to Ops, who may authorise an override.
5. **The stop closes** as `COLLECTED` (a count that matches or is over the booking) or `PARTIALLY_COLLECTED` (a short count) when the handshake is verified or overridden. Until then it stays `ARRIVED`.
6. **A provisional ad-hoc sender is promoted to reusable** when the count is recorded — **without waiting for the handshake response** (§21.3).
7. Custody passes to the hub at handover, where the **hub's own check runs independently** (parcel by parcel against the door photos; a blind count for a stop with none).

**As built (S1.26, `recordCollection`).** Steps 2 and 3 and 6 are built: the rider's count makes the `CollectionRecord` (the actual count, `variance` `MATCH` or `SHORT` on every collection, the reason of a short one from the `PICKUP_SHORT_COUNT` catalogue with the note it asks for), a shortfall raises the office flag in the same transaction (`office_notified_at`; **the Ops feed is told in the same transaction**, a feed entry `COLLECTION_SHORT_OPS_FEED` through the outbox whose wording the owner approved on 12 November 2026 (D-A5, OB-S1-51), and Ops works the flag from `listCollectionShortfalls`: Run A, 12 November 2026), and a provisional individual sender becomes reusable. **The stop stays `ARRIVED`** and the handshake (steps 4 and 5) is the next task's. **The count has an audit event of its own, `pickup.collection.recorded`** (OB-S1-54, decided on 4 November 2026): it says that a count was recorded and that the stop is still `ARRIVED`, the same for a clean count and a short one, and `pickup.stop.collected` and `pickup.stop.partially_collected` are written only when the handshake closes the stop, so a count whose handshake never finishes is never read as a completed collection. **The facts of the record that are the catalogue's and the clock's are the database's** (OB-S1-60, decided on 4 November 2026): the reason of a short count is an active reason of the catalogue as the catalogue holds it (its code, its label and its attribution, with the rider's note where the reason asks for one), and the recording and the office flag are the database's own instants, taken once the stop is locked, apart from the device's moment (`captured_at`). A short count whose reason asks for a photo is `REASON_REQUIRED` unless `evidence_ids` names a stored photo of the stop (OB-S1-52, closed by Run A2); **a count above the declared one was refused until Run D (`VALIDATION_FAILED`, rule `above_declared`, OB-S1-50) and is accepted from it, as an `OVER` count (D-D5, the paragraph that follows the S1.29 paragraph below)**. **A stop with a record is never skipped, failed or cancelled away** (approved on 4 November 2026, [§5.4](#54-a-stop-that-has-been-counted)): it waits for the handshake.

**As built (Run A2, 12 November 2026, D-A10: the photo of every parcel; migration `0088`).** Step 2 is built as [§5.5](#55-the-photo-of-every-parcel) says. `recordCollection` takes `parcel_photo_ids`: **exactly `collected_count` stored `PARCEL_PHOTO` records of this rider and this stop** (together with the ones staged beforehand since Run E, [§5.5](#55-the-photo-of-every-parcel)), **each attached once, or none for a stop Ops let through without them**, judged after every other refusal of the operation (a count refused for another reason is told so; a different number, none included, is `VALIDATION_FAILED` with the rule `parcel_photo_count`, a photo named twice `duplicate`, and a photo that cannot be counted, in any of the ways of the table in §5.2, is the one answer `EVIDENCE_NOT_STORED`). **The database holds the number for every writer, at the end of the transaction, on the record and on the link** (`collection_parcel_photo`, a deferred rule), and holds that a photo is a stored parcel photo of this very stop, captured by the rider who made the count, attached once. The photo has its own declaration: `createEvidence` with the purpose `PARCEL_PHOTO` is a rider's act under the key of the count, and a failure's proof under the key of the failure. **Ops's exception** is `authoriseParcelPhotoException` (`POST /pickup-stops/{id}/parcel-photo-exception`, `pickup.handshake.override`, an officer of the stop's hub, an `Idempotency-Key`, a required note): once for a stop, before the count, written by one operation of the database with the stop's lock first, never changed or removed, with the enhanced event `pickup.collection.photo_exception_authorised`; **the Product Owner is asked to confirm that the existing door-exception key is the right one** (the plan's section 11). There is no cap on the photos: a pickup of two hundred parcels is two hundred ids in a body of about 8 KB, against the 100 KiB the application admits by default. The stop's photos with their progress, and the screen for the exception, are S1.30's; the camera and the upload queue are SLICE-016's; the vendor's view is SLICE-015's.

**As built (S1.27, the collection handshake; migration `0070`).** Steps 4 and 5 are built, as five operations of the database that no other statement can imitate. The rider that recorded the count asks for the code (`initiateHandshake`); the database keeps a **keyed digest** of the live code and never the code, which is derived from the stop and the generation under a key of the `credential_delivery` purpose, shown once to the rider (a vendor's pickup: `display_code`) or texted by the notification lane (an individual sender's pickup, to the sender's number alone, with no link), and which appears in no log, metric, event or stored answer. The vendor enters the code its rider shows (`verifyHandshake`, channel `PORTAL`); the rider enters the code a sender received. **Each wrong code is counted by the database whatever the application does** and the last one ends the code (`ATTEMPTS_EXHAUSTED`); a code past `handshake_code_ttl_minutes` on the database's clock is `CODE_EXPIRED`, is kept expired and routes to Ops, and the right code after either is refused (late self-confirmation, `AC-SLICE-001-26`). The SMS fallback (`requestSmsHandshakeFallback`) makes a **new** code the rider has not seen and texts it to the vendor's registered number only; the cap and the cooldown are the database's, for every process (`SMS_FALLBACK_LIMIT_REACHED`, `AC-SLICE-001-73`), the code the rider displayed no longer verifies, the wrong attempts already counted stay counted, and the rider then enters what the vendor read out (channel `SMS_FALLBACK`). **The registered number is the phone of the vendor's credential** (F-23, resolved in the review closeout of 5 November 2026, migration `0073`; confirmed by the Product Owner on 6 December 2026, plan `D-CL27`): `VendorCredential.recovery_phone` where the credential's `delivery_channel` is `PHONE`, which is the number the vendor's own setup and recovery messages go to. It is entered at registration, chosen as the delivery channel by the approver, and proven by possession (the vendor set its secret from the grant that was texted to it: a credential whose secret was never set has no registered number); the organisation's business contact number is not an authentication channel (domain-model.md) and the fallback never goes to it. A suspended vendor's credential is not excluded: a pickup whose rider is already at the shop when a suspension lands goes ahead (D-08-01, plan `D-CL27`), and its handshake must still be completable. The lane reads no table for it: the database gives it to the one lane that sends the text, for the request its envelope names and only while a fallback code is live, and the message log keeps no hint of it. No operation changes the number in `SLICE-001`; a change is a later slice's act and must be an authorised, verified one (a grant to the new number, as at approval). **The length of a code is kept with it** (`code_length`, migration `0073`): the setting `handshake_code_length` is read when a code is made, and a setting changed after a code was made, sent or queued applies to the next code and cannot change the length of one that is out, so the text carries the length the vendor or the rider will be asked to type; the handshakes that existed when the column was added took the setting then in force. Ops overrides (`authoriseHandshakeOverride`, `pickup.handshake.override`: from a stop that is counted and arrived at, whatever the handshake stood at, with a note) and Senior Ops resolve (`resolveHandshake`, `pickup.handshake.resolve`: an expired or exhausted handshake, or a live one whose life has passed, with a note); each writes an enhanced event with the note. **The stop closes in the same change as the handshake ends**, as the count says (`COLLECTED` for `MATCH`, `PARTIALLY_COLLECTED` for `SHORT`), and the close writes `pickup.stop.collected` or `pickup.stop.partially_collected`; an abandoned handshake writes neither. Every rung writes its channel; the record's `handshake_channel`, `handshake_confirmed_at` and `handshake_override_by` are set once, by the close. Evidence on a manual resolution is `EVIDENCE_NOT_STORED` until the evidence store (S1.28) exists. **The text of a code that could not be sent is told to the handshake** (D-CL14, the Product Owner's decision of 5 December 2026, OB-S1-72; Stage 5, 7b; migration `0199`, contract 5.162.0): when the notification lane ends the message that carries a code without a text going (the provider's rejection, an exhausted schedule, a limit, the validation window, a code or a template that cannot be used, a number that is not there) it marks the handshake for the code that stands (`melarc.handshake_mark_code_text_not_sent`, once, with the event `pickup.handshake.code_text_not_sent`), and **Ops's list shows the handshake at once** with the reason `CODE_TEXT_NOT_SENT` instead of after the code's 15 minutes; the rider's repeat of `initiateHandshake` under its key says `code_text_not_sent` (its wording is SLICE-016's). Ops calls the sender and overrides; there is no new channel for a sender (one number). A message events overtook marks nothing ([state-machines.md §6](../../contracts/state-machines.md#a-text-that-could-not-be-sent-is-a-mark-on-the-handshake-not-a-state-d-cl14)).

**As built (S1.29, the collection dispute; migration `0071`).** The vendor whose pickup it is disputes a collection that has closed (`disputeCollection`, `pickup.collection.confirm` on the Vendor surface): the database raises the **reconciliation item** (`collection_dispute`: the stop, the organisation, the vendor principal, the vendor's note, `OPEN`), sets the stop's handshake `DISPUTED` and writes `pickup.handshake.disputed` (the actor and the note), in one change, under the stop's lock. **It never reverses physical completion**: the stop stays `COLLECTED` or `PARTIALLY_COLLECTED` (the operation does not touch it) and the manifest does not wait for the item; a run whose other stops are settled completes as it would have. A stop that has not closed through its handshake, a skipped stop and a failed one have no collection to dispute (`STATE_CONFLICT`, `details.rule` `stop_not_closed`; a failed stop has no dispute form by design, `AC-SLICE-001-35`); a second dispute of the same collection is `dispute_open`; another vendor's stop and an id that matches nothing are `NOT_FOUND`, the same. The item is readable by Ops in the stop's hub and by the vendor that raised it (the policies of the table say so; Ops reads the items with `listCollectionDisputes` (Run A, 12 November 2026; its screen is S1.30's), and **no operation lets the vendor read its own item yet**: that view is a later screen's and needs an operation added to the contract first, plan `OB-S1-70`); its resolution is the detailed Ops reconciliation workflow that the specification leaves to downstream design, and **no operation resolves it in `SLICE-001`**.

**Extra parcels at the door (D-D5, the Product Owner's decision of 15 and 16 November 2026; built by S1.35a).** The mirror of a short count: **the rider may record more parcels than were booked.** The count is still the number of photos ([§5.5](#55-the-photo-of-every-parcel)), and a count above `declared_count` is accepted, with `variance` **`OVER`** and a difference of `collected_count − declared_count` (it was refused until now: OB-S1-50). **A reason is required**, from a new catalogue, **`PICKUP_OVER_COUNT`** (confirmed by the Product Owner on 6 December 2026, D-CL45; seeded by migration `0099` and entered in the catalogue's table of [domain-model.md §3.9](../../contracts/domain-model.md)): `VENDOR_ADDED_PARCELS` *Vendor added parcels after booking*, `OVER_BOOKED_NUMBER_WRONG` *Booked number was wrong* and `OVER_OTHER` *Other* (a note required), all three attributed to the customer as a short count's reasons are. It is kept as the catalogue held it at the count, in `variance_reason_snapshot`, and the database holds it for every writer as it holds a short count's ([domain-model.md §6.5](../../contracts/domain-model.md#65-collectionrecord)). **The office is flagged and the Ops feed is told in the same transaction**, as for a short count: `office_notified_at` is the database's instant and the feed entry `COLLECTION_OVER_OPS_FEED` reads, with **the owner's approval of 16 November 2026** (recorded in the message list with the digest of exactly these words, as the other approved messages are):

> **Pickup counted over** — *Pickup request {code} for {date} was counted {n} over the booking ({reason}).*

`{n}` is the number of parcels over the booking and `{reason}` the words of the catalogue's reason, never the rider's note. **Nothing else changes:** the vendor confirms the counted number with the code as today, **no hold is placed and no inspection is ordered**, and the stop closes `COLLECTED` when the handshake is verified or overridden. The count never seeds the hub's check, which receives the parcels against the door photos and expects exactly one for each photo ([hub-intake.md §5.1](../hub/hub-intake.md#51-normal-path)). **The office's list is the list of count differences:** `listCollectionShortfalls` (its operationId is kept; `pickup.handshake.override`) lists the short counts and the over counts together, each with its variance, and the screen is *Count differences* ([surfaces/ops-portal.md](../../surfaces/ops-portal.md)).

### 5.2 Exception paths

| Path| Behaviour| Error code|
|---|---|---|
| **Zero packages**| **Never a completed stop.** Zero collection routes to the failure flow with an approved category. The system must not create an empty completed stop, sender set or hub handover (§21.3, `MSC-DEC-120`)| `ZERO_COLLECTION_IS_FAILURE`|
| **Short count**| Permitted. The stop closes `PARTIALLY_COLLECTED`, once the handshake is verified or overridden, with a mandatory variance reason recorded at the count, and **office is flagged in-system when the shortfall is recorded** — supplementing the rider's phone call, never replacing it| `REASON_REQUIRED`|
| **Over count** (D-D5)| Permitted. The stop closes `COLLECTED`, once the handshake is verified or overridden, with a mandatory reason of the `PICKUP_OVER_COUNT` catalogue recorded at the count, and **the office is flagged in-system, with an Ops feed entry, when the over count is recorded**. No hold and no inspection| `REASON_REQUIRED`|
| **The photos do not make the count**| A count whose number of parcel photos differs from `collected_count` is refused (a count with none at all included), for every writer. A repeated photo is refused too ([§5.5](#55-the-photo-of-every-parcel))| `VALIDATION_FAILED`|
| **A photo that cannot be counted**| A photo that is still `PENDING_UPLOAD`, has `EXPIRED`, is another rider's, is of another stop or another purpose, or is already attached to a count is **one answer**, so that the reply tells a rider nothing about a record that is not its own| `EVIDENCE_NOT_STORED`|
| **The camera fails, or the photos cannot be sent**| The rider tells Ops, and **Ops lets that stop's count through without parcel photos**, as a recorded exception, before the count (`authoriseParcelPhotoException`). Once let through, that stop's count takes no parcel photos; a stop that was not let through cannot be counted without them| `STATE_CONFLICT`, `REASON_REQUIRED`|
| **A photo's upload window ran out** (no signal)| The photo is uploaded under a **fresh upload instruction** (a new record if the old one has expired), keeping its capture time; the rider does not retake it. The Rider app's upload queue does this (SLICE-016)| `EVIDENCE_UPLOAD_EXPIRED`|
| Handshake code wrong| Returns remaining attempts (§21.4)| `CODE_INVALID`|
| Attempts exhausted| Code invalidated, routed to Ops (§21.4)| `ATTEMPTS_EXHAUSTED`|
| TTL expired| Routed to Ops; **late self-confirmation is blocked** (§21.4)| `CODE_EXPIRED`|
| **Portal unusable — no data, portal down**| **Fallback 1:** rider triggers SMS to the vendor's **registered number only**. Logged as `SMS_FALLBACK`. **Server-enforced per stop** (CRIT-08 audit remediation): capped at `sms_fallback_max_per_pickup` (3) sends, no closer together than `sms_fallback_cooldown_seconds` (60) apart| `NO_REGISTERED_NUMBER`|
| **SMS fallback exhausted or attempted too fast**| **Refused, not silently retried.** The rider needs Fallback 2, not another SMS — this is the ladder working as designed, not a dead end (CRIT-08 audit remediation)| `SMS_FALLBACK_LIMIT_REACHED`|
| **SMS also fails**| **Fallback 2:** rider contacts Ops, who verifies the vendor by another means and authorises as a recorded exception. Logged as `OPS_OVERRIDE`| `INSUFFICIENT_AUTHORITY`, `REASON_REQUIRED`|
| **Vendor simply busy**| **Not a fallback trigger.** The ladder addresses technical failure, not inattention. The rider waits `rider_door_wait_minutes` (10) and may then fail the stop. The server holds it: an earlier report of a vendor-unavailable failure is `PICKUP_DOOR_WAIT_NOT_ELAPSED` (migration `0073`)| —|
| Vendor disputes| Raises reconciliation **without reversing physical completion** (§21.4): a dispute raised after the stop closed does not reopen it, and the parcels were collected| —|
| Poor connectivity| The command is replay-safe under retry. **Collection requires a connection in Version 1** — hub-handover queuing is Version 1's whole offline scope.| `IDEMPOTENCY_KEY_CONFLICT`|
| Duplicate submission| Idempotent replay returns the original result| `IDEMPOTENCY_KEY_CONFLICT`|

### 5.3 What this feature must never do

- **Never let `collected_count` seed the hub's declared count.** They are **two independent checks** (`MSC-DEC-194` part 3). A package lost between the door and the hub is visible only in the second. Collapsing them looks like a sensible optimisation and destroys the custody guarantee §35.5 exists to provide.
- **Never take a count the photos do not make, and never count a photo twice.** The number of parcel photos is the collected count; a photo is attached to one count, once, and the database holds both for every writer ([§5.5](#55-the-photo-of-every-parcel)).
- **Never withhold the parcel photos from the officer who receives the run.** They are the reference the hub checks the parcels against (D-D1, 16 November 2026, which reverses D-A10 point 6 for a stop that has photos); a stop Ops let through without photos has none and is counted blind ([hub-intake.md §5.3](../hub/hub-intake.md#53-what-this-feature-must-never-do)).
- **Never refuse a count above the booking, hold the pickup for it or ask for an inspection.** It is recorded as `OVER` with its reason, and the office is told (D-D5).
- **Never complete a stop with zero packages.** No empty completed stop, no empty sender set, no empty handover.
- **Never assume the declared count.** §35.3.6 requires the actual count to be recorded.
- **Never reverse the handshake direction.** Vendors enter; ad-hoc senders are read to.
- **Never send the fallback SMS anywhere but the registered number.**
- **Never treat "busy" as a technical failure.** The ladder exists for no-data and portal-down.
- **Never let a dispute undo physical completion.** It raises reconciliation; the parcels were collected.
- **Never hold manifest completion for a dispute.** §21.4 as amended: a dispute raised after a stop closed does not hold up the run.

### 5.4 A stop that has been counted

*Approved by the Product Owner on 4 November 2026. The first rule is built (S1.26) and the second is built with the handshake (S1.27).*

- **A counted stop is kept.** Once a `CollectionRecord` stands for a stop (a count above zero), the ordinary acts that discard a stop cannot discard its counted work: Ops's skip, the failure of the stop and the cancellation of its request are refused (`STATE_CONFLICT`, `details.rule` `collection_recorded`), and the database refuses them for every writer. The parcels have been counted and need a traceable resolution; the stop leaves `ARRIVED` through the handshake and its exits (verification, the Ops override, the manual resolution), never by being discarded.
- **Who finishes the rider-side handshake of a counted stop (S1.27).** After a custody transfer ([state-machines.md §4.1](../../contracts/state-machines.md#41-runcustodyhandover--custody-moves-and-completion-follows-it)), the rider who recorded the count may finish that stop's rider-side handshake, **only while that rider's assignment and authorization are still valid**. Custody alone grants the receiving rider no handshake authority and no run-execution authority. If the recording rider is no longer eligible, the specified recovery or the Ops override applies, with its existing prerequisites and its audit. The vendor's confirmation and the individual sender's code stay as they are. **Built (S1.27):** asking for the code, the SMS fallback and the rider's entry of a code are refused to every rider but the one that recorded the count, and only while it is the run's assigned rider (`NOT_ASSIGNED_RIDER`); a rider that holds the run by custody alone has none of them, and an officer's override or resolution is the recovery. **This grants no authority to collect at additional stops**: custody only (the Product Owner's decision D-CL3 of 5 December 2026, closing OB-S1-43 and OB-S1-55; built in Stage 5, 1b, contract 5.147.0): the rider who has handed custody away arrives, counts (with the staging of its photos) and reports a failure at none of the stops yet to be worked, each refused with `NOT_CUSTODY_HOLDER`, and neither does any rider of a run the hub holds ([state-machines.md §4.1](../../contracts/state-machines.md#41-runcustodyhandover--custody-moves-and-completion-follows-it)).
- **A run that completes as empty over a custody count** (OB-S1-59) stays an operational-release blocker: the custody count and the pickup counts are independent records, both are kept, and no figure of one seeds the other. The reconciliation that would hold such a completion is not specified here.

### 5.5 The photo of every parcel

*Decided by the Product Owner on 12 November 2026 (D-A10, [the plan's §11](../../delivery/planning/SLICE-001-IMPLEMENTATION-PLAN.md#11-decisions-recorded)), replacing the count the rider typed. The server half is built (Run A2), and Run E (D-E1) added the staging of a collection of any size, below; the camera, the upload queue, the screens and the reads are the later tasks named in the last paragraph. This section owns the rule; the documents of those tasks link here and do not restate it.*

**The rule.** At the door the rider photographs **every parcel**, label side up, one photo each. **The photos make the count**: `collected_count` is the number of photos, and the server refuses a count that differs from it. A parcel photo is a record of evidence about the stop (`owner_type` `PICKUP_STOP`, the purpose `PARCEL_PHOTO` of [domain-model.md §3.6](../../contracts/domain-model.md#36-evidence)), declared and completed like any evidence (`createEvidence`, then `completeEvidenceUpload`, which checks the object, scans it for malicious content and only then stores it), and captured by the rider who counts, at a stop it has arrived at on a run in progress.

**The order at the door.**

1. The rider photographs a parcel. The phone shrinks the photo (about 0.3 MB; SLICE-016) and begins to upload it **while the rider takes the next one**.
2. A photo counts only when it is `STORED`. A photo that is only declared, or still uploading, counts for nothing.
3. Once every photo is `STORED`, the count is sent **once**: `recordCollection` with `collected_count` and the identifiers of the photos (`parcel_photo_ids`). No count is sent on photos that are only declared. A collection too large for one request is staged first ([below](#a-collection-of-any-size-is-staged-run-e-d-e1)).
4. The server records the count and attaches the photos to the record in the same transaction. A short count's reason that asks for a photo takes that photo separately (below).

**What is refused, and where it is held.** Each is held by the database for every writer, not only by the operation (a deferred rule of the record at the end of its transaction, and the guard of the link):

- a count whose number of photos (the staged ones and the named ones together) differs from `collected_count` (none at all included): `VALIDATION_FAILED`, `details.violations` pointer `/parcel_photo_ids`, rule `parcel_photo_count`;
- the same photo twice in one count, or a photo that is staged and also named: `VALIDATION_FAILED`, rule `duplicate`;
- a photo that is pending, expired, another rider's, another stop's, of another purpose, or already attached to a count (or to a failure): the single `EVIDENCE_NOT_STORED`.

**The photo of the parcel left behind is not one of the counted photos.** A short-count reason that asks for a photo (`PARCEL_DAMAGED_OR_UNSAFE`) takes the photo of the parcel that was left behind in `evidence_ids`: a `STORED` record of the stop, captured by the rider, of the purpose `COLLECTION_PROOF` (the purpose of a failure's photo), not yet attached to anything. It is attached to the stop beside the count and is **not** counted; the reason is `REASON_REQUIRED` (`details.rule` `photo`) without it, for every writer: the operation answers it, and the database holds it at the end of the transaction (the constraint `collection_record_reason_photo`, migration `0089`, in the rule that holds the number of the parcel photos). This closes the part of OB-S1-52 that held the reason unusable, which the guard of the record had in fact kept unusable until migration `0089`.

**There is no limit on the number of photos of a stop** beyond the count (D-A8, which closes finding L4 of the review of Run A). Each file is bounded by the size and the types of the settings, and the authenticated rate limit bounds how fast records are made. The request must admit a large collection: the identifiers of 200 parcels are about 8 KB of the 100 KiB that `HTTP_BODY_LIMIT_BYTES` admits by default, and a test proves 200. What one request cannot name (the body limit stays, and holds about 2,600 identifiers) is staged, as the next paragraph says.

#### A collection of any size is staged (Run E, D-E1)

*Decided by the Product Owner on 17 November 2026 (D-E1, [the plan's Stage 6b](../../delivery/planning/SLICE-001-IMPLEMENTATION-PLAN.md#stage-6b--the-corrections-of-the-audit-of-17-november-2026-run-e)); contract 5.109.0.*

- **Staging.** The rider puts the parcel photos of a count that is not yet made aside in batches of **1 to 500** identifiers with `stageParcelPhotos` (`POST /pickup-stops/{id}/parcel-photos`, `pickup.collection.confirm`, the Rider surface, an `Idempotency-Key`, no `If-Match`). A photo is staged once it is `STORED` and is judged as the count judges it (a stored `PARCEL_PHOTO` of this rider and this stop, attached to no count; anything else is the one answer `EVIDENCE_NOT_STORED`, and one such photo refuses the whole batch). The answer is the stop and **how many photos are staged for it now** (`staged_count`), never a list. A photo staged twice is a no-op, so a batch sent again, under the same key or another, is the same set. **500 is a limit on a request, never on a pickup.**
- **The count.** `recordCollection` attaches **the staged photos (the ones the rider did not release, [below](#a-staged-photo-is-taken-back-before-the-count-d-cl22)) and the ones `parcel_photo_ids` names, together**, in its own transaction, and the number is the two together: `staged + named = collected_count` (a collection that staged all its photos names none). A stop Ops let through without photos takes none: what was staged for it is ignored and stays attached to nothing. The answer's `parcel_photo_ids` lists the photos the request **named**, in order, and `parcel_photo_count` states how many were attached in all (absent when none). The order a rider names its photos in is not significant (D-E3).
- **The count closes the staged set.** A photo is staged only for a stop the rider has arrived at, on a run in progress, with **no collection record** and no exception that let it through without photos. Otherwise: `STATE_CONFLICT` with `details.rule` `collection_recorded` (the count is made), `parcel_photo_exception` (Ops let the stop through), `stop_not_arrived` or `stop_resolved`; `MANIFEST_NOT_STARTED` for a run not started; `NOT_ASSIGNED_RIDER` for another rider's stop or none. The stop's row lock orders a batch and the count: one commits first and the other finds the stop as it then is, so a batch that commits before the count is counted and one that meets the count is refused. The database holds it for every writer.
- **A staged photo is never changed or removed**, so the app stages **only the photos of the parcels it will count**; one staged by mistake is **released** before the count ([below](#a-staged-photo-is-taken-back-before-the-count-d-cl22)), and is not removed. A count refused for the wrong number of photos leaves the staged set as it was, and the same count can be sent again after more are staged or one is released. A set staged and never counted stays evidence of the stop, as a photo declared and never named does. Staging writes no event of its own: the count's `pickup.collection.recorded` is the record of what was counted.

#### A staged photo is taken back before the count (D-CL22)

*Decided by the Product Owner on 6 December 2026 (D-CL22, [the plan's §11](../../delivery/planning/SLICE-001-IMPLEMENTATION-PLAN.md#11-decisions-recorded); OB-S1-126), built in Stage 5, 9a (11 December 2026); contract 5.161.0, migration `0198`.* A rider with five parcels who staged six photos, because one parcel was photographed twice, could until now only be put right by Ops letting the stop through without photos, and then none of the five correct photos was attached to the count and the hub counted blind.

- **The release.** The **assigned rider** takes back a photo it staged by mistake with `releaseParcelPhotos` (`POST /pickup-stops/{id}/parcel-photos/release`, `pickup.collection.confirm`: **no new key**; the Rider surface, an `Idempotency-Key`, no `If-Match`), in a batch of **1 to 500** identifiers, **before the count is made**. Each photo must be one the rider **staged for this stop** (anything else, a record that does not exist included, is the one answer `EVIDENCE_NOT_STORED`, and one such photo refuses the whole batch). The answer is the stop and **how many photos are staged for it now and not released** (`staged_count`, `0` when every staged photo was released), never a list.
- **What it records, and what it leaves.** The release is **an append-only record of the photo, the rider and the moment** (the database's, never given): `collection_parcel_photo_release`, one row for each photo, **never changed, removed or undone**, and a photo released again is a no-op (so a request sent again, under the same key or another, is the same set). **Nothing else changes**: the staged row and the evidence record stay, so **a released photo is still a stored photo of the stop that no count attached, and stays evidence of the stop** (`AC-SLICE-001-106` holds); a released photo that is staged again stays released. The release writes **no event of its own**: the row is the record of who released the photo and when.
- **The count leaves a released photo out.** The number the count judges (`staged + named = collected_count`) and the photos it attaches are the staged photos **that are not released**, with the ones `parcel_photo_ids` names; the five parcels of the example are counted by the five photos that remain. A released photo that a count names is `VALIDATION_FAILED` (rule `duplicate`: it is staged), and **no writer can attach one to a count** (the database holds it, `melarc.collection_parcel_photo_guard`, migration `0198`).
- **When it is allowed.** Exactly when staging is: a stop the rider has arrived at, on a run in progress that is assigned to it, **with no collection record** and no exception that let it through without photos (`STATE_CONFLICT`, rules `collection_recorded`, `parcel_photo_exception`, `stop_not_arrived`, `stop_resolved`; `MANIFEST_NOT_STARTED`; `NOT_ASSIGNED_RIDER`; `NOT_CUSTODY_HOLDER`, custody only, D-CL3). **The count closes the release as it closes the staging**: the stop's row lock orders a release and the count, so one of them commits first and the other finds the stop as it then is (a release that commits before the count is left out of it; one that meets the count is refused). Ops's exception (`authoriseParcelPhotoException`) is unchanged: it remains the way through for the day the camera fails, and a stop it let through has no staged photo left to take back.
- **Who offers it.** The Rider app (SLICE-016) offers the release; until it does the operation is reachable by no screen, and Ops reads the stop's photos from the evidence list as before (a released photo is in it, as every photo of the stop is).

**If the camera fails, or the photos cannot be sent,** the rider tells Ops and **Ops lets that stop's count through without photos**, as a recorded exception: `authoriseParcelPhotoException` (`pickup.handshake.override`, the key of Ops's door exceptions: it is a policy waiver of the same kind as the handshake override, [permissions.md](../../contracts/permissions.md)), with a note, for a stop the rider has arrived at on a run in progress **before the count**. The exception is one row for the stop, made once and never changed (the officer, the moment on the database's clock, the note) with an enhanced audit event (`pickup.collection.photo_exception_authorised`). **Once let through, that stop's count takes no parcel photos** (a count that names some is `VALIDATION_FAILED`, rule `parcel_photo_count`), and **a stop that was not let through cannot be counted without them**. A stop that already has a count cannot be let through (`STATE_CONFLICT`, `details.rule` `collection_recorded`).

**A photo whose upload window ran out** (a phone without signal when the instruction lived) is uploaded under a **fresh upload instruction**, a new record if the old one has expired, **keeping its capture time**: `captured_at` is the phone's and travels with the new declaration, within the tolerance the platform grants a phone whose clock runs ahead (`evidence_capture_clock_tolerance_minutes`, [settings.md](../../contracts/settings.md)). The Rider app's upload queue does this, so no rider retakes a photo for it (SLICE-016).

**Who sees the photos, and when.**

- **Ops** sees them on the stop as they arrive, with the progress of the uploads (S1.30), and reads each with `createEvidenceRetrievalAuthorization` under `pickup.read`.
- **A registered vendor** sees the photos of its own stop on the screen where it enters the code, and later in its pickup history (SLICE-015: a read of its own stop's photos, which does not exist yet). **An individual sender does not.**
- **The hub's check uses them** (D-D1, the Product Owner's decision of 15 and 16 November 2026): the officers who receive the run see the photos from the handover on, as the reference each parcel is checked in against, and on the stop's page before it ([hub-intake.md §5.1](../hub/hub-intake.md#51-normal-path)). *This reverses the rule of D-A10 point 6 ("the hub's blind count never sees them") for a stop that has photos; a stop Ops let through without photos has none and is counted blind (D-D3).*
- **At itemization** an order is made for **one parcel, and the parcel's door photo is the order's photo** (D-D6): one order for a parcel and one parcel for an order, by the database ([itemization.md](../hub/itemization.md)); an order may be made from the photo before the parcel is checked in, and checking it in confirms it. The order keeps a reference to the evidence and the evidence's owner is never re-pointed. **The photo follows the order**: the order list, the order page, and the delivery rider's stop (Stage 7 and the later order screens).

**Open, not decided.** (1) The retention category of a parcel photo: it must outlast the order's delivery, return and dispute, and the period stays the owner's (`OQ-028`); until it is decided a parcel photo is kept under the one category that exists, `PICKUP_STOP_EVIDENCE`. **Decided, not built.** (2) How the small copy that lists show is made — *decided by the Product Owner on 6 December 2026 (D-CL43):* by the server, in the call that completes the upload, once the scan has found the photo clean: a derived JPEG about 320 px wide stored beside the original under the same retention and scope, which the receiving side's grid and viewer draw ([hub-intake.md §5.4](../hub/hub-intake.md#54-the-check-in-of-a-vendors-parcels)); the original stays the evidence; until the copy is built the grid draws the original in a fixed box. **Out of scope:** reading a label automatically is a later option.

**Who builds what.** The server half (`recordCollection` with the photos, the exception and the database's rules) is Run A2. The stop's photos with the progress of their uploads, and the screen for Ops's exception, are S1.30. The photos' place in the receiving side is Run D's (S1.35a to S1.35c: the door photos are the reference of the check-in, D-D1); an order's photo follows its parcel in Stage 7 (S1.36). The vendor's view is SLICE-015; the counting camera, the shrinking, the upload queue and a warning on blur or glare are SLICE-016; the order list and the order page are the later order screens. Each has its row in [the plan's §7](../../delivery/planning/SLICE-001-IMPLEMENTATION-PLAN.md#7-deferred-obligations--what-is-owed-and-not-yet-run) (`OB-S1-80` to `OB-S1-86`).

---

## 6. Entities — *pointer*

| Entity| Home|
|---|---|
| `PickupStop`| [domain-model.md](../../contracts/domain-model.md) §6.4|
| `CollectionRecord`| [domain-model.md](../../contracts/domain-model.md) §6.5|
| `Evidence`| [domain-model.md](../../contracts/domain-model.md) §3.6|
| `AdHocSender`| [domain-model.md](../../contracts/domain-model.md) §6.8|

Non-obvious: `variance` is present on **every** collection, not only shortfalls; `handshake_channel` likewise records `PORTAL` even on the happy path, because a fallback ratio needs both terms; `office_notified_at` marks the shortfall flag.

## 7. States — *pointer*

| Machine| Home| Transitions this feature drives|
|---|---|---|
| `PickupStop.state`| [state-machines.md](../../contracts/state-machines.md) §5| `ARRIVED → COLLECTED`, `→ PARTIALLY_COLLECTED`|
| `CollectionHandshake.state`| [state-machines.md](../../contracts/state-machines.md) §6| generation, delivery, verification, the two fallback escalations|

## 8. Permissions — *pointer*

| Key| Holders| Scope| Home|
|---|---|---|---|
| `pickup.run.execute`| Rider| assigned run| [permissions.md](../../contracts/permissions.md) §7|
| `pickup.collection.confirm`| Vendor, Rider| Vendor: own pickup · Rider: ad-hoc code entry||
| `pickup.handshake.override`| **Ops**| own hub. Ops's override authority at the door (`MSC-DEC-204`; the contract calls the handshake override a policy waiver rather than a verification step, and this row said the opposite until Run A2): the handshake override, working the count differences (the shortfall flag and, since D-D5, the over counts) and, since D-A10, **a stop's count without parcel photos** (`authoriseParcelPhotoException`)||
| `pickup.read`| Ops (A S P)| own hub (P: all hubs). The read of the subject: **the stop's parcel photos** are read by staff under it (`createEvidenceRetrievalAuthorization`); a vendor's read of its own stop's photos is SLICE-015's| [permissions.md](../../contracts/permissions.md)|

## 9. Settings — *pointer*

| Key| Why this feature reads it| Home|
|---|---|---|
| `rider_door_wait_minutes`| 10. How long before a busy vendor becomes a failed stop| [settings.md](../../contracts/settings.md) §7.3|
| `handshake_code_length`, `handshake_code_ttl_minutes`, `handshake_max_wrong_attempts`| **`CONFIRMED`** (4, 15, 5) — reviewed and confirmed by `MSC-DEC-256` (settings.md owns the status). **Seeded as platform settings and read by S1.27** (migration `0070`; the seed writes the same rows): the database reads the life and the limit inside its operations, the API reads the length once, when it makes a code, and the database keeps it with the code (`code_length`, migration `0073`: the notification lane reads the stored length and not the setting)| [settings.md](../../contracts/settings.md) §7.4|
| `sms_fallback_max_per_pickup`, `sms_fallback_cooldown_seconds`| **`CONFIRMED`** (3, 60). The SMS fallback's own cap and cooldown, independent of the generic authenticated-API rate-limit bucket (CRIT-08 audit remediation). **Held by the database per stop (S1.27)**, in the handshake's own counters| [settings.md](../../contracts/settings.md) §7.4|
| `evidence_upload_max_bytes`, `evidence_upload_allowed_mime_types`, `evidence_upload_authorization_ttl_minutes`, `evidence_capture_clock_tolerance_minutes`| What a parcel photo may be, how long its upload instruction lives and how far ahead of the server's clock a phone's capture time may be. **Held by the database for every writer** (Run A2): the owner changes a value without code and it holds everywhere at once. There is **no limit on the number of photos** of a stop (D-A8)| [settings.md](../../contracts/settings.md) §7|

## 10. Errors — *pointer*

`ZERO_COLLECTION_IS_FAILURE`, `HANDSHAKE_NOT_VERIFIED`, `CODE_INVALID`, `CODE_EXPIRED`, `ATTEMPTS_EXHAUSTED`, `NO_REGISTERED_NUMBER`, `SMS_FALLBACK_LIMIT_REACHED`, `COLLECTION_NOT_RECORDED`, `DELIVERY_CHANNEL_FAILED`, `REASON_REQUIRED`, `NOT_ASSIGNED_RIDER`, `IDEMPOTENCY_KEY_CONFLICT`, and for the parcel photos `EVIDENCE_NOT_STORED`, `EVIDENCE_UPLOAD_EXPIRED` and `VALIDATION_FAILED` (rules `parcel_photo_count` and `duplicate`) — [errors-and-enums.md](../../contracts/errors-and-enums.md). No new code: the photos add rules, not codes, and **an over count adds a reason catalogue and no code** (`REASON_REQUIRED` and `REASON_NOT_ACTIVE`, as for a short count).

## 11. Audit events — *pointer*

`pickup.collection.recorded` *(the count; the stop stays `ARRIVED`; for an over count, added by Run D and built by S1.35a, it states `OVER` and the flag raised as it does for a short one)*, `pickup.collection.photo_exception_authorised` *(enhanced: Ops lets a stop's count through without parcel photos; Run A2)*, `pickup.stop.collected`, `pickup.stop.partially_collected` *(the close of the stop, by the handshake)*, `pickup.handshake.generated`, `pickup.handshake.delivered`, `pickup.handshake.verified`, `pickup.handshake.disputed`, `pickup.handshake.manually_resolved`, `pickup.handshake.fallback_sms`, `pickup.handshake.fallback_override` *(enhanced)* — [audit.md](../../contracts/audit.md) §5.1.

**Every identifier is spelled in full.** The suffix form — `` `.dispatched` `` after `` `pickup.manifest.created` `` — is not a resolvable identifier: no check can verify it, and it still reads correctly after the code it points at is renamed.

**Handshake codes are never logged** — the event records that a code was generated, never its value (§38.2, audit §9).

## 12. API operations — *pointer*

`arriveAtPickupStop`, `recordCollection` — [openapi.yaml](../../contracts/openapi.yaml). **Run E (17 November 2026, D-E1, contract 5.109.0) added `stageParcelPhotos`** (`POST /pickup-stops/{id}/parcel-photos`, `pickup.collection.confirm`; [§5.5](#a-collection-of-any-size-is-staged-run-e-d-e1)) and the answer field `parcel_photo_count` of `recordCollection`. **`arriveAtPickupStop` added 16 September 2026** (`MSC-DEC-392`, resolving `CONFLICT-038`): §5.1 step 1 has read *the rider arrives; the stop becomes `ARRIVED`* throughout, §4 makes `ARRIVED` a precondition of collection, and **no operation reached it** — `recordCollection` closed an `ARRIVED` stop that nothing could open. The handshake operations (`initiateHandshake`, `verifyHandshake`, `requestSmsHandshakeFallback`, `authoriseHandshakeOverride`) are in the contract, added on 20 August, and `resolveHandshake` was added with the Slice 001 reconciliation; **all five are built (S1.27)**. `disputeCollection` is built too (S1.29). **Run A2 (12 November 2026, D-A10) gave `recordCollection` the field `parcel_photo_ids` and added `authoriseParcelPhotoException`** (`POST /pickup-stops/{id}/parcel-photo-exception`, `pickup.handshake.override`; [§5.5](#55-the-photo-of-every-parcel)). **Three Ops reads of what the collection makes were added by Run A (12 November 2026, D-A3, `OB-S1-70`)** so that the office finds and works it: `listCollectionDisputes` (`pickup.read`; the items a vendor raised, `open` = still `OPEN`: no operation resolves one yet), `listHandshakesForOps` (`pickup.handshake.override`; the handshakes that **need Ops now**: state `EXPIRED` or `EXHAUSTED`, a live code past its life on the database's clock, or the fallback sends at the platform cap, each item saying why in `routed_because`; `open=false` is the ones Ops settled by override or by hand) and `listCollectionShortfalls` (`pickup.handshake.override`, the key this document gives for working the shortfall flag; the short counts flagged to the office, `open` = the run still in progress, because nothing yet marks a shortfall as worked). Each is a `GET` for Ops staff only, by the hubs of the grant (an audited crossing, as the other hub reads), cursor-paged oldest first, with `open` and `hub_id`; **no code, digest, phone, address or Ops note is in an item**. Their names and the meaning of `open` are provisional until the screens (S1.30) use them. **Run D (D-D5, contract 5.108.0) changes two of these operations and adds none:** `recordCollection` accepts a count above the booking (`OVER`, a reason of the `PICKUP_OVER_COUNT` catalogue), and `listCollectionShortfalls` keeps its operationId and becomes the office's list of **count differences**, short and over together, with a `variance` filter and a variance on each item.

---

## 13. Acceptance criteria

### `AC-SLICE-001-20` — Zero collection is a failure, never a completed stop

```text
Given a rider at an ARRIVED stop,
When the rider submits a collected count of zero,
Then the backend rejects with ZERO_COLLECTION_IS_FAILURE,
And no completed stop, sender set or hub handover is created,
And the rider is routed to the failure flow.
```

**Governs:** §21.3, §36.4, `MSC-DEC-120` · **Surface:** Melarc Rider · **Test level:** API · **Code:** `ZERO_COLLECTION_IS_FAILURE`

### `AC-SLICE-001-21` — A short count needs a reason and flags office

```text
Given a stop with a declared count of 5,
When the rider records 3 collected without a variance reason,
Then the backend rejects with REASON_REQUIRED,
And when a reason is supplied the count is recorded and the stop stays ARRIVED until the handshake closes it,
And an office notification is raised at that moment,
And office_notified_at is recorded,
And once the handshake is verified or overridden the stop becomes PARTIALLY_COLLECTED.
```

**Governs:** §21.3, `MSC-DEC-194` · **Surface:** Melarc Rider · **Test level:** API · **Code:** `REASON_REQUIRED`

### `AC-SLICE-001-22` — The hub count is independent of the stop count

```text
Given a stop closed PARTIALLY_COLLECTED with a collected count of 3,
When the consignment reaches the hub and an intake is created,
Then rider_declared_count is captured at handover,
And it is not seeded, defaulted or derived from collected_count,
And the hub's own check (against the door photos; a blind count for a stop with none) runs exactly as it would for a full collection.
```

**Governs:** `MSC-DEC-194` part 3, §35.5 · **Surface:** Melarc Ops · **Test level:** service

### `AC-SLICE-001-23` — Handshake direction cannot be reversed

```text
Given a registered vendor pickup,
When the handshake runs,
Then the rider device displays the code and the vendor enters it in Melarc Vendor,
And for an ad-hoc sender the code is sent by SMS to the recorded sender and entered by the rider,
And neither direction can be swapped by configuration.
```

**Governs:** §21.4, `MSC-DEC-114–115` · **Surface:** Melarc Rider, Melarc Vendor · **Test level:** integration

### `AC-SLICE-001-24` — Fallback ladder escalates in order and logs every rung

```text
Given the portal path is unusable at the door,
When the rider triggers the SMS fallback,
Then the code is sent only to the vendor registered number,
And the handshake channel records SMS_FALLBACK,
And when SMS also fails and Ops authorises an override, the channel records OPS_OVERRIDE with actor and reason,
And a successful portal handshake records PORTAL rather than leaving the channel unset.
```

**Governs:** §21.4, `MSC-DEC-198` · **Surface:** Melarc Rider, Melarc Ops · **Test level:** integration · **Code:** `NO_REGISTERED_NUMBER`

### `AC-SLICE-001-25` — Busy is not a fallback trigger

```text
Given a vendor who is present but too busy to enter the code,
When the rider attempts to escalate to the SMS fallback with the trigger VENDOR_BUSY (the fallback request names its trigger, and only NO_DATA and PORTAL_DOWN are technical failures),
Then the backend refuses with VALIDATION_FAILED and no SMS is sent, and the Rider app offers no such trigger,
And after rider_door_wait_minutes the rider may fail the stop through the ordinary failure flow.
```

**Governs:** §21.4, `MSC-DEC-198`, `MSC-DEC-201` · **Surface:** Melarc Rider · **Test level:** API, e2e · **Code:** `VALIDATION_FAILED`

### `AC-SLICE-001-26` — TTL expiry blocks late self-confirmation

```text
Given a handshake code whose TTL has expired,
When the vendor submits the correct code,
Then the backend rejects with CODE_EXPIRED,
And the handshake routes to Ops,
And the physical collection state is unchanged.
```

**Governs:** §21.4 · **Surface:** Melarc Vendor · **Test level:** API · **Code:** `CODE_EXPIRED`

### `AC-SLICE-001-27` — A dispute does not reverse physical completion

```text
Given a stop closed COLLECTED (its handshake verified or overridden),
When the vendor disputes the collection,
Then a reconciliation item is raised,
And the stop remains COLLECTED,
And the manifest may still complete without waiting for the dispute to be resolved.
```

**Governs:** §21.4 · **Surface:** Melarc Vendor · **Test level:** service

### `AC-SLICE-001-28` — Ad-hoc sender promotes on physical completion

```text
Given a PROVISIONAL ad-hoc sender,
When a collection with a count above zero is recorded for that sender,
Then the sender becomes REUSABLE and searchable,
And promotion does not wait for the handshake response.
```

**Governs:** §21.3, §35.2.7 · **Surface:** Melarc Ops · **Test level:** service

### `AC-SLICE-001-29` — Collection is idempotent under replay

```text
Given a rider device that submits a collection and loses connectivity before the response,
When the device replays the same payload with the same idempotency key,
Then the original result is returned and no second collection record is created,
And a different payload under the same key returns IDEMPOTENCY_KEY_CONFLICT.
```

**Governs:** §35.3.9, §36.1 · **Surface:** Melarc Rider · **Test level:** API · **Code:** `IDEMPOTENCY_KEY_CONFLICT`

**Note.** This criterion tests **replay safety on a flaky connection**, not offline composition. **Collection is online-only in Version 1**, so there is no offline composition to test.

### `AC-SLICE-001-73` — SMS fallback is capped and cooled down, server-side

```text
Given a PickupStop whose handshake has already used its SMS fallback sms_fallback_max_per_pickup times,
When the rider triggers requestSmsHandshakeFallback again,
Then the request is refused with SMS_FALLBACK_LIMIT_REACHED,
And no SMS is sent,
And the rider's next available path is Fallback 2, authoriseHandshakeOverride.

Given a PickupStop whose handshake sent its last fallback SMS less than sms_fallback_cooldown_seconds ago,
When the rider triggers requestSmsHandshakeFallback again,
Then the request is refused with SMS_FALLBACK_LIMIT_REACHED,
And no SMS is sent.
```

**Governs:** §21.4, `MSC-DEC-198` · **Surface:** Melarc Rider · **Test level:** API · **Code:** `SMS_FALLBACK_LIMIT_REACHED`

*CRIT-08 audit remediation. Before this criterion, only the generic 120/minute authenticated-API bucket bounded this operation — a cost- and harassment-bearing SMS send with no cap of its own.*

### `AC-SLICE-001-110` — The text of a code that could not be sent is told to the handshake, and Ops sees it at once

```text
Given a counted stop whose handshake awaits the text that carries its code (an individual sender's, or the vendor's SMS fallback),
When the notification lane ends that text without it going (the provider's rejection, an exhausted schedule, a limit of the day, the validation window, a code or a template that cannot be used, a number that is not there),
Then the handshake stays CODE_GENERATED and is marked for the code that stands, once, with the event pickup.handshake.code_text_not_sent written by the system,
And Ops's list of handshakes shows it at once with the reason CODE_TEXT_NOT_SENT, while the code is still live, and the rider's repeat of initiateHandshake under its key says code_text_not_sent,
And a code that has run out is still CODE_EXPIRED, whether or not its text went,
And a code made since by the fallback is another code and the mark does not apply to it,
And a message that events overtook (the code ran out, or was delivered) marks nothing,
And the officer's override settles the handshake, which then leaves the list of those that need Ops,
And the database holds the mark for every writer: set once, for the live code, while the handshake awaits the text, beside no other change, and never taken back.
```

**Governs:** D-CL14 (5 December 2026), OB-S1-72, [state-machines.md §6](../../contracts/state-machines.md#a-text-that-could-not-be-sent-is-a-mark-on-the-handshake-not-a-state-d-cl14) · **Surface:** Melarc Ops, Melarc Rider · **Test level:** API, database · **Status:** built (Stage 5, 7b, migration `0199`, contract 5.162.0), database-tested (`notification-handshake-lane.db.test.ts`) and screen-tested (`HandshakesPage.test.tsx`); the rider's wording is SLICE-016's.

### `AC-SLICE-001-86` — The photos make the count

```text
Given a stop the rider has arrived at, with a declared count of 3,
And three parcel photos of this stop that are STORED and were captured by this rider,
When the rider records a collected count of 3 and names the three photos,
Then the count is recorded and the three photos are attached to it, once,
And a collected count of 3 with two photos, with four, or with none is refused with VALIDATION_FAILED (rule parcel_photo_count) and nothing is recorded,
And a collected count of 2 with three photos is refused the same way,
And the same photo named twice is refused (rule duplicate),
And a record inserted directly, by any login, with a number of photos other than its count is refused by the database at the end of its transaction.
```

**Governs:** D-A10 (12 November 2026), [§5.5](#55-the-photo-of-every-parcel) · **Surface:** Melarc Rider · **Test level:** API, database · **Code:** `VALIDATION_FAILED` · **Status:** built in the API (Run A2, migration `0088`; `parcel-photos.db.test.ts`); the camera is SLICE-016's.

### `AC-SLICE-001-87` — Only a stored photo of this rider and this stop counts, and once

```text
Given a count that names a photo,
When the photo is still PENDING_UPLOAD, has EXPIRED, was captured by another rider, is of another stop, is of another purpose, or is already attached to a count,
Then the count is refused with EVIDENCE_NOT_STORED, the same answer for each, and nothing is recorded,
And a photo that was attached to a count cannot be attached to another, by any writer,
And a parcel photo cannot be attached to a failure, nor a failure's photo counted as a parcel.
```

**Governs:** D-A10, [domain-model.md §3.6](../../contracts/domain-model.md#36-evidence) · **Surface:** Melarc Rider · **Test level:** API, database · **Code:** `EVIDENCE_NOT_STORED` · **Status:** built in the API (Run A2, migration `0088`; `parcel-photos.db.test.ts`, `pickup-stop-evidence-policies.db.test.ts`).

### `AC-SLICE-001-88` — Ops lets a stop's count through without photos, and it is on record

```text
Given a stop the rider has arrived at, on a run in progress, with no count yet,
When an officer who holds pickup.handshake.override in the stop's hub authorises the exception with a note,
Then one exception is recorded for the stop (the officer, the moment on the database's clock, the note) with an enhanced audit event,
And the rider's count of that stop takes no parcel photos, and a count that names some is refused,
And a stop that was not let through cannot be counted without photos,
And a stop that already has a count cannot be let through (STATE_CONFLICT, collection_recorded),
And the exception cannot be made twice for a stop, changed or removed, by any writer,
And a note is required (REASON_REQUIRED), an officer of another hub is refused (HUB_SCOPE_VIOLATION) and a caller without the key is refused (PERMISSION_DENIED).
```

**Governs:** D-A10, [§5.5](#55-the-photo-of-every-parcel), `MSC-DEC-204` · **Surface:** Melarc Ops · **Test level:** API, database · **Code:** `REASON_REQUIRED`, `STATE_CONFLICT`, `HUB_SCOPE_VIOLATION`, `PERMISSION_DENIED` · **Status:** built in the API (Run A2, migration `0088`; `parcel-photos.db.test.ts`); the screen is S1.30's.

### `AC-SLICE-001-91` — A registered vendor sees its stop's photos, and an individual sender does not

```text
Given a collection with parcel photos for a registered vendor's pickup,
When the vendor opens the screen where it enters the code, and later its pickup history,
Then the photos of that stop are shown, and no other vendor's,
And for an individual sender's pickup no photo is shown to the sender, in any message or page.
```

**Governs:** D-A10, [§5.5](#55-the-photo-of-every-parcel) · **Surface:** Melarc Vendor · **Test level:** API (the read), client · **Status:** owed by SLICE-015 (`OB-S1-83`); no read of a vendor's own stop's photos exists yet.

### `AC-SLICE-001-102` — A count above the booking is recorded with a reason, and the office is told

```text
Given a stop the rider has arrived at, with a declared count of 5, and six stored parcel photos of this stop captured by this rider,
When the rider records a collected count of 6 with a reason of the over-count catalogue,
Then the count is recorded with variance OVER, a difference of 1 and the reason as the catalogue held it,
And the office flag is raised and one Ops feed entry is written in the same transaction, "Pickup counted over": "Pickup request {code} for {date} was counted 1 over the booking ({reason}).",
And the stop stays ARRIVED until the handshake, which the vendor completes with the code as today, and then closes COLLECTED,
And no hold is placed and no inspection is ordered,
And a count above the booking with no reason is rejected with REASON_REQUIRED, and one with a reason that is not an active reason of the over-count catalogue with REASON_NOT_ACTIVE.
```

**Governs:** D-D5, §21.3, `MSC-DEC-194` · **Surface:** Melarc Rider · **Test level:** API, database · **Code:** `REASON_REQUIRED`, `REASON_NOT_ACTIVE` · **Status:** built in the API (Run D, S1.35a; `collection-record-policies.db.test.ts`, `pickup-messages.db.test.ts`); a count above the booking is no longer refused (`above_declared`).

### `AC-SLICE-001-103` — The office's list of count differences shows short and over counts together

```text
Given a short count of 2 and an over count of 1, each flagged to the office at the acting hub,
When an Ops user who holds pickup.handshake.override opens the list of count differences,
Then both are listed, oldest first, each with what was declared and counted, its variance (SHORT or OVER), the reason the rider gave, when the flag was raised and the pickup,
And a variance filter narrows the list to one of the two,
And a user without the key is refused with PERMISSION_DENIED and an item of another hub is not returned.
```

**Governs:** D-D5, `OB-S1-51`, `OB-S1-70` · **Surface:** Melarc Ops · **Test level:** API, browser · **Code:** `PERMISSION_DENIED` · **Status:** built (Run D): the API (S1.35a; `ops-work-lists-routes.db.test.ts`) and the screen Count differences (`ShortfallsPage.tsx`: S1.30, with the over counts added in Run D), which has its own component and browser tests, and they cite it: `ShortfallsPage.test.tsx` and `pickup-work.spec.ts`.

### `AC-SLICE-001-105` — A collection of any size is staged in batches and counted by one small request

```text
Given a stop the rider has arrived at, on a run in progress, with no count yet,
And stored parcel photos of this stop that this rider captured, more than one request can name,
When the rider stages them in batches of 1 to 500 and then records the count with the identifiers of the photos that are not staged (none, if all are),
Then each batch answers how many photos are staged for the stop (staged_count), never a list, and a batch sent again changes nothing,
And the count is recorded and every staged photo and every named photo is attached to it, once,
And its answer lists the photos the request named and states parcel_photo_count, all that were attached,
And a count whose staged and named photos together are not collected_count is refused with VALIDATION_FAILED (rule parcel_photo_count), nothing is recorded and the staged set is as it was,
And a photo the rider released before the count (a mistake, such as a parcel photographed twice) is left out of the count: the count is made by the staged photos that are not released, with the ones it names, and the released photo stays evidence of the stop (D-CL22),
And a photo that is staged and also named is refused (rule duplicate),
And a batch of none, of more than 500, of a value that is not an identifier or of the same photo twice is refused with VALIDATION_FAILED.
```

**Governs:** D-E1 (17 November 2026), D-CL22 (6 December 2026), [§5.5](#a-collection-of-any-size-is-staged-run-e-d-e1) · **Surface:** Melarc Rider · **Test level:** API, database · **Code:** `VALIDATION_FAILED` · **Status:** built in the API (Run E, migration `0108`, contract 5.109.0; the release, Stage 5, 9a, migration `0198`, contract 5.161.0), unit-tested and database-tested (`staged-parcel-photos.db.test.ts`, `released-parcel-photos.db.test.ts`); the Rider app stages as it stores and offers the release (SLICE-016).

### `AC-SLICE-001-106` — The count closes the staged set, and only stored photos of the rider's own stop are staged

```text
Given a rider who stages the parcel photos of a stop,
When the stop already has its collection record, or Ops let it through without parcel photos, or it is not arrived at, or it is worked already,
Then the batch is refused with STATE_CONFLICT (rule collection_recorded, parcel_photo_exception, stop_not_arrived or stop_resolved) and stages nothing,
And a run that is not started is MANIFEST_NOT_STARTED, and another rider's stop, or none, is NOT_ASSIGNED_RIDER,
And a photo that is pending, expired, another rider's, another stop's, of another purpose, attached to a count or not there is refused with the one answer EVIDENCE_NOT_STORED, and the whole batch stages nothing,
And a batch and the count of the same stop never both succeed against each other's view: one commits first and the other finds the stop as it then is,
And a staged photo is never changed or removed, and a direct insert, by any writer, is held to the same rules by the database,
And the release of a staged photo (D-CL22) is held as the staging is: refused for the stop and the run with the same rules, once the count is made, for a stop Ops let through and for a photo the rider did not stage for this stop (the one answer EVIDENCE_NOT_STORED), recorded append-only with the rider and the moment, never undone, and a released photo is attached to no count by any writer.
```

**Governs:** D-E1, D-CL22, [§5.5](#a-collection-of-any-size-is-staged-run-e-d-e1) · **Surface:** Melarc Rider · **Test level:** API, database · **Code:** `STATE_CONFLICT`, `MANIFEST_NOT_STARTED`, `NOT_ASSIGNED_RIDER`, `NOT_CUSTODY_HOLDER`, `EVIDENCE_NOT_STORED` · **Status:** built in the API (Run E, migration `0108`; the release, Stage 5, 9a, migration `0198`), unit-tested and database-tested (`staged-parcel-photos.db.test.ts`, `released-parcel-photos.db.test.ts`).

---

## 14. Open questions blocking this feature

| ID| What it blocks here| Type|
|---|---|---|
| `OQ-048`| The SMS provider and the code message templates. The handshake parameters themselves were confirmed by `MSC-DEC-256`| `EXTERNAL_INPUT` — blocks **launch**|
| ~~`OQ-027`~~| **No longer bears on this feature — `MSC-DEC-415`, 26 September 2026.** Collection is online-only in Version 1, and `AC-SLICE-001-29` tests replay safety, which the command's idempotency already carries. `OQ-027` narrows to the design of the queued hub handover, which is not this feature's.| —|

No `DECISION_NEEDED` question blocks this feature.

## 15. What this feature still owes its slice

| Owed| Blocks which DoR area| Owner|
|---|---|---|
| ~~Offline action set — this feature leans on it heavily~~ — **discharged by `MSC-DEC-415`**: collection is online-only in Version 1, so nothing here waits on an offline design| —| ~~`OQ-027`~~|
| SMS provider and templates for the handshake code| E — launch| `OQ-048`|
| The retention category (and period) of a parcel photo, which must outlast the order's delivery, return and dispute (how the small copy for lists is made was decided on 6 December 2026, D-CL43: a later build)| F — launch (the period)| `OQ-028`; `OB-S1-86`|
| The later tasks the photo of every parcel binds: the stop's photos and the exception screen (S1.30), the receiving side's use of the photos as the check-in's reference (Stage 6's blind-count rule is reversed for a stop with photos by D-D1: Run D, S1.35a to S1.35c), the extra parcels of D-D5 (S1.35a), the order's photo (Stage 7), the vendor's view (SLICE-015), the camera and the upload queue (SLICE-016), the order list and page| per task| `OB-S1-80` to `OB-S1-85`|

**The handshake operations exist**: `initiateHandshake`, `verifyHandshake`, `requestSmsHandshakeFallback` and `authoriseHandshakeOverride` were added on 20 August. §12 said otherwise until the Slice 001 reconciliation.

**Readiness is not assessed here.** [definition-of-ready.md](../../standards/definition-of-ready.md) assesses it **for the complete vertical slice** and records the verdict in the slice document; a feature cannot answer §44.3 or §44.4 alone. This section feeds that assessment instead of duplicating it (`MSC-DEC-239`, closing `CONFLICT-029`).

## 16. Build status — *honest, per surface*

| Surface| Status| Gap|
|---|---|---|
| API (`apps/api`)| 🟢 built (S1.27)| The five handshake operations, the texts of the sender's code and of the SMS fallback (their words approved by the Product Owner on 12 November 2026), the database rules; the dispute (S1.29) is built beside them; the sub-ceiling for operations that cause a text is built (review closeout of 5 November 2026, `OB-S1-65`): `initiateHandshake` and `requestSmsHandshakeFallback` declare it, with `confirmPickupRequest`, `dispatchManifest` and `skipPickupStop`|
| Melarc Rider| ⚪ not built| Everything: the counting camera, the shrinking, the upload queue, and the staging of the photos it keeps, once stored and decided on, in batches of at most 500 (SLICE-016, `OB-S1-84`)|
| Melarc Vendor| ⚪ not built| Everything, and the vendor's view of its stop's photos (SLICE-015, `OB-S1-83`)|
| Melarc Ops| 🟢 built (S1.30): the stop's photos with their upload progress, the screen for Ops's exception (*Let a count through without photos*), the handshakes routed to Ops and the override path, the count differences (*Count differences* since S1.35c, the over counts included: D-D5) and the disputes, on the reads of Run A (`listHandshakesForOps`, `listCollectionShortfalls`, `listCollectionDisputes`)| —|
| Recipient channel| ⚪ not built| Ad-hoc SMS code delivery|

## 17. Related

- **Upstream:** [pickup-manifest.md](pickup-manifest.md) — the run that brings the rider here
- **Downstream:** `features/hub/hub-intake.md` — where the independent check happens (against the door photos; a blind count for a stop with none)
- **Sibling:** [pickup-failure.md](pickup-failure.md) — where a zero count and an expired door wait both lead
- **Slice:** `SLICE-001`
