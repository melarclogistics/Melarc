# SLICE-002 staff payload review (what each role is given by the dispatch reads)

**Status: a review of fields, made from real answers of the real application over synthetic data. It signs nothing, approves nothing and grants nothing**: no permission, bundle or activation changes, `dispatch.run.dispatch` is granted to no bundle, and live dispatch stays disabled. Written on 19 December 2026 (Batch 11) for the Product Owner, to answer finding 08 of the independent review of Batch 10 (*data minimisation and enough context to decide*). It is not an acceptance record: the criteria and their walk are in [the acceptance record](SLICE-002-ACCEPTANCE.md), and the build is in [the implementation plan](SLICE-002-IMPLEMENTATION-PLAN.md).

**What the review said, and what the real answers show.** It traced three places by reading the source: the delivery card carries the recipient's dedicated number into the staff ready pool and the run views, a stop's *original details* can carry a number too, and the location-change list returns free text. **All three hold.** The answers also show that the staff queue, the held list and the record lookup were already masked (Batch 8 and task B10), so the exposure is narrower than a first reading of "staff views" suggests. **No unauthorised read was found and none is alleged**: every row below is what a role that may read the operation is given.

## 1. How it was measured

[`staff-payload-inventory.db.test.ts`](../../apps/api/test/database/staff-payload-inventory.db.test.ts) runs the real application over a disposable database. Its data is synthetic (numbers of zeros, names of nobody): a released draft of three parcels, a parcel in the ready pool, a call that asked for another place, a call that was refused, a line an officer added, and two requests as an older writer left them (their notes were never screened). **Each text of the data carries a number of its own**, so that a path found names the field it came from.

- **Every read of the dispatch family is made by every role**: Ops Staff, Senior Ops, a Platform Admin (all hubs), the rider that holds the run, and the Vendor of the orders. A refused read is recorded as its status.
- **A path is listed when a string held there is changed by `maskPhoneNumbers`** ([`phone-in-text.ts`](../../apps/api/src/platform/audit/phone-in-text.ts): the rule the lists and the portal apply to a person's words, which masks any run of seven digits or more and a number's shapes). Array positions are folded into `[]`. An identifier or a digest is not a person's words and is not read. A number written in words is found by no screening.
- **It asserts**: the table of section 2 is the test's own `EXPECTED`, so a path that appears is exposure that grew and a path that goes is exposure that was taken off; neither passes unseen.
- **It writes only when asked**: with `MELARC_CAPTURE_STAFF_PAYLOADS=<a directory>` it writes every answer (`<operation>.<role>.json`) and the table. The examples of section 5 are from that capture.

`pnpm --filter @melarc/api exec vitest run --project database test/database/staff-payload-inventory.db.test.ts`

## 2. What each role is given (the paths that hold a number-shaped text, after this batch)

Ops Staff, Senior Ops and a Platform Admin were answered alike by every read. A refused read is `401` where the route takes a browser session alone (the rider's credential is not one), and `403` where the role holds no key for it.

| Operation (route) | Ops Staff, Senior Ops, Platform Admin | The rider that holds the run | The Vendor of the orders |
|---|---|---|---|
| `listRecipientConfirmations` (`GET /recipient-confirmations`) | none: the card is masked and the number is a hint (`recipient_phone_hint`) | `items[].card.` `recipient_name`, `recipient_phone`, `destination.address`, `destination.landmark` | `403` |
| `getRecipientConfirmation` (`GET /orders/{id}/confirmation`), the authorised record of a call | `card.` the same four | `card.` the same four | `403` |
| `listReadyPool` (`GET /ready-pool`) | `items[].card.recipient_phone` **only** (before this batch the three texts as well) | `401` | `403` |
| `listDeliveryRuns` (`GET /delivery-runs`) | none (no stop in a list) | none | `403` |
| `getDeliveryRun` (`GET /delivery-runs/{id}`) | `stops[].card.` the four and `stops[].original.` the four (`recipient_name`, `recipient_phone`, `destination.address`, `destination.landmark`) | the same eight | `403` |
| `listHeldParcels` (`GET /held-parcels`) | none: the name and the notes are masked | `401` | `403` |
| `getOrderContactException` (`GET /orders/{id}/contact-exceptions`) | none | `401` | none |
| `listOrderContacts` (`GET /orders/{id}/contacts`) | `items[].phone` | `items[].phone` | `403` |
| `listDeliveryCommitments` (`GET /orders/{id}/delivery-commitments`) | none | none (the rider that holds the call reads it, without the officer who approved a change) | none |
| `listDeliveryLocationChanges` (`GET /orders/{id}/delivery-location-change`) | **none** (before this batch six paths: `items[].` `note`, `decision_note`, `original.address`, `original.landmark`, `requested.address`, `requested.landmark`) | `items[].` `note`, `original.address`, `original.landmark`, `requested.address`, `requested.landmark` (never the officer's decision note) | `403` |
| `getOrder` (`GET /orders/{id}`) | `recipient.` `name`, `phone`, `location.address`, `location.landmark` and `terms_in_force.location.` `address`, `landmark` | `401` | none: a Vendor reads an order without the recipient |
| `lookupRecords` (`POST /ops/lookup`) | none: the title and the number's hint are masked | `401` | `403` |

## 3. What each path is, and what is done with it

A **contracted dialable number** is a field whose contract text says it is the number to call (`DeliveryCard.recipient_phone`: *the recipient's number in full (E.164). The rider calls it.*; a contact's `phone`; the order's `recipient.phone`). **Free text that can embed a number** is what a person typed: a recipient's name, an address, a landmark, a note. A note of a call and an officer's note are screened when they are written (`noteRefusal`: the call's `note` and `refined_location_note` in `recipient-confirmations.service.ts`, an officer's note through `screenedText` of `delivery-run-commands.ts`), so through the API a number cannot enter a note (read from the code, not walked by this review); a recipient's name, address and landmark as itemized, and a place a call asks for (`corrected_address`), are not screened for numbers, and the older rows of the test show what an unscreened note would give.

| Paths | Kind | Needed for the role's work? | Class and state |
|---|---|---|---|
| The authorised record: `card.recipient_phone` and the card's name, address, landmark | the official number (contracted) and free text | **Yes**: it is the one place an officer or the rider dials from and reads the place | Legitimate (the authorised contact record, the rider's own). **Kept as it is.** |
| The rider's list of calls and the rider's run (`card`, `original`) | the number (contracted) and free text | **Yes**: the rider calls, and *"sees both"* (the card and what is written on the parcel) | Legitimate (the rider's own view). **Kept.** |
| A contact's `phone` | contracted | Yes: officers add, confirm and end a line; the rider may call the lines reconfirmed for the day | Legitimate. **Kept.** |
| `getOrder` for staff: `recipient.*`, `terms_in_force.location.*` | the order's own record | Yes (the order's page and its changes) | Legitimate (an authorised record). **Kept.** The Vendor reads none of it. |
| The location-change list for staff: `original`, `requested`, `note`, `decision_note` | free text | The words of the place yes; **a number inside them no** | **Done: masked for staff** (section 4). The rider's own words stay whole. |
| The ready pool for staff: the card's name, sender name, refined note, address, landmark | free text | The words yes; a number inside them no | **Done: masked** (section 4). |
| The ready pool for staff: `card.recipient_phone` | **contracted** (`DeliveryCard`) | **No**: a planner builds a run from zone, visit and priority and dials from the record | Unnecessary for a staff projection. **Proposal P1.** |
| The run for staff: `stops[].card`, `stops[].original` | contracted number and free text | Words yes; the number no (the server already says what differs: `differences`) | One read shared with the rider. **Proposal P2.** |

## 4. What this batch changed (staff-only and compatible)

- **The location-change list and the answer of a decision**: an officer reads `address` and `landmark` of `original` and of `requested`, `note` and `decision_note` with any number in them masked to its last three digits (`024 400 0103` reads `*******103`). **It is a projection of the answer and nothing else**: the stored words, the zone a requested place resolves to, the place a decision applies to the order, the checks of a decision and the version are made of the whole text (the test names an alias of the hub that holds a number, which only the whole words can place, and a decision on it still applies the stored place). The rider that holds the call reads its own words whole. Every member and every type is as it was.
- **The `ETag` of that list is not made from the words, on purpose**: it is the digest of the requests' identifiers and decisions, and the words of a stored request never change (the table's guard refuses it), so two different stored words cannot share one version because they are masked alike, and the version a staff reader and the rider get is the same one (asserted).
- **The ready pool's cards**: the words (recipient and sender name, refined note, address, landmark) are masked, because only staff read the pool and a staff queue's card is masked already. The visit, the zone and the route suggestion are worked out from the whole words first. **`recipient_phone` is not touched**: no contracted dialable field is masked, so that no masked string stands in a field that promises a number to dial.
- **The contract** is 5.190.0 and says so in the descriptions of the three operations (no schema, member or parameter changes); the generated client changes in its comments only.
- Stated limits of the change: a place's other members (`map_link`, a coordinate) are not words and are not touched; a number written in words is found by no rule; and a masked word shows its last three digits only, as the portal's own mask already does.

## 5. Synthetic examples from the run

The location-change list of one parcel, an officer and then the rider that holds the call (one request: the rider's call asked for another place):

```json
{ "who": "Ops Staff",
  "original":  { "address": "Plot 7 Load Street, call *******103 at the gate", "landmark": "Opposite the shop, ask for *********104" },
  "requested": { "address": "Office Tower, call *******106 at reception", "landmark": "Fourth floor, *******107" },
  "note": "The recipient gave another place" }
{ "who": "the rider",
  "original":  { "address": "Plot 7 Load Street, call 024 400 0103 at the gate", "landmark": "Opposite the shop, ask for +233 24 400 0104" },
  "requested": { "address": "Office Tower, call 024 400 0106 at reception", "landmark": "Fourth floor, 0244 000 107" },
  "note": "The recipient gave another place" }
```

A request an older writer left with a note that was never screened, as an officer reads it (the stored note is `Call 024 400 0108 at the gate`): `"note": "Call *******108 at the gate"`; and a declined one: `"decision_note": "Phone *******109 was wrong"`.

A card of the staff ready pool: the words masked, the recipient's own number as the contract has it.

```json
{ "recipient_name": "Esi Owusu (call *******111)",
  "destination": { "address": "12 Pool Road, call *******112", "landmark": "Behind the church, *******113" },
  "recipient_phone": "+233244000130" }
```

A stop of the run, as the rider that holds it reads it (an officer reads the same, which is proposal P2): the card, and what was written on the parcel beside it.

```json
{ "card":     { "recipient_name": "Ama Mensah (call 024 400 0102)", "recipient_phone": "+233244000101",
                "destination": { "address": "Plot 7 Load Street, call 024 400 0103 at the gate", "landmark": "Opposite the shop, ask for +233 24 400 0104" } },
  "original": { "recipient_name": "Ama Mensah (call 024 400 0102)", "recipient_phone": "+233244000101",
                "destination": { "address": "Plot 7 Load Street, call 024 400 0103 at the gate", "landmark": "Opposite the shop, ask for +233 24 400 0104" } } }
```

A card of the staff queue, which is the pattern the pool follows (`MaskedDeliveryCard`): `"recipient_name": "Ama Mensah (call *******102)"`, `"recipient_phone_hint": "+233******101"`, and no `recipient_phone`.

## 6. Proposals (nothing here is done; activation stays blocked)

**P1. Take the dedicated number off the staff ready pool.** *Now:* `ReadyPoolOrder.card` is a `DeliveryCard`, whose `recipient_phone` the contract requires and describes as the number the rider calls. *Why it needs a contract step:* removing a required member breaks the generated type that the Ops Portal's judge reads. *Smallest compatible transition* (expand, then contract; the pool has one reader, the Ops Portal, the rider being refused it): (1) the contract allows `card` to be a `DeliveryCard` or the `MaskedDeliveryCard` the staff queue already has, and the portal's judge accepts both and draws only the hint; the API still sends the full card. (2) The API sends the masked card to staff. (3) The contract keeps only `MaskedDeliveryCard` for the pool. *Who changes what:* the API (one projection, the helper beside `maskedCardOf`), the contract (two versions), the portal's pool judge and its fixtures; **nothing for the rider's app or a Vendor**. *Guard:* the inventory's `listReadyPool` row moves to none.

**P2. A staff projection of the run read.** The run's stops carry the card and `original` for the rider, who is meant to see both, and the same schema serves staff. The same expand-then-contract applies with the principal type choosing the view: the rider's answer is unchanged, a staff answer carries the masked card and no `original.recipient_phone` (the server's `differences` already names what differs). *It needs the owner's decision first*, because the run is the rider's own view in the same read.

**P3. Nothing proposed for** the authorised record, a contact's line, the order's own record for staff, or the rider's own reads: they are the places a number is dialled from or the record an officer is authorised to read. Narrowing them is a permissions question, which this review does not open.

**For the owner to decide:** whether P1 is wanted (its cost is the two contract versions and the portal's judge), whether P2 is wanted before the rider's app is built, and whether the notes' write-time screening should also cover an address and a landmark (it would refuse a vendor's text, which is a product choice).

**Two things seen on the way, each with a cause of its own, repaired in Batch 12** (finding B of the review of Batch 11; neither is exposure, and neither widens what a rider reads of a stop, a run or another rider's parcel; migration `0246`, held stage by stage by [`rider-confirmation-reads.db.test.ts`](../../apps/api/test/database/rider-confirmation-reads.db.test.ts): before the release, released, reassigned, the stop removed and dispatched, for the rider that holds the call, another rider and an officer):
- `listRecipientConfirmations` for a rider answered an empty page when `delivery_run_id` was given, while the rider's own list held the calls of its released draft. **Cause:** the narrowing read the stops through the rider's own policy, which shows a rider the stops of a run only once it is dispatched (a draft is its planning work, read through its own readers), so the stops of a released draft were not there to be found. **The rule, as the contract states it:** the narrowing finds the calls the rider holds on the stops of that run, a draft released for its calls included, and *what an item names is another rule*: the run and the stop stay unnamed (null) until the run is dispatched, in the list and in the narrowing alike. A run the rider is not assigned to, or one the parcel is not on, finds nothing.
- `listDeliveryCommitments` answered the rider that holds the call `404`, at every stage (a dispatched run too). **Cause:** the history is read under `delivery.read`, and the one question "does this rider hold this call" reads the run and the stop through policies that admit a rider under a `dispatch` key alone, so under `delivery.read` it said no. The rider's hold is now judged where the order is read, and nothing else of the read changes: another rider, one taken off the run, a stop removed and a draft not yet released are still told `NOT_FOUND`, and no one but an officer is told who approved a change.

## 7. What is not established

- One hub, one arrangement and the dispatch family of reads: **the answers of the acts** (for instance `recordConfirmationAttempt`, which answers the record), the pickup, hub, vendor and notification families, the audit log and the logs were **not** inventoried.
- It finds what the masking rule finds: a number in words, a number split by letters, or a name that is a number is not found.
- It says nothing of how the portal draws a field (it masks the same words with the same rule, held equal to the API's by its own test); only what was delivered to it.
- The data is synthetic and the numbers are zeros: the figures say where a number can arrive, never how often.
- Whatever is proposed is a proposal: the table, the masking and the contract text are what was built and tested.
