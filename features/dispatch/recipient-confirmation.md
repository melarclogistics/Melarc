# Recipient confirmation

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.15 (14 December 2026, C0: the owner's Rounds 1 to 6 written into the behaviour and the criteria `-33` to `-74`, each marked with the task that builds it and what is still open; 0.14, D-02-31: the non-doorstep refusal as built, the pointer to the retired setting, and the starting states of `AC-SLICE-002-02` and `-04`; 0.13, SLICE-002 Stage A: the rider makes the first call, from a draft run's calls; confirmation gates dispatch, not planning; a `NO_ANSWER` may leave with its run, the `NEXT_STOP` call its second chance; a confirmation stands until what it confirmed changes; the call card; task A3: three more reasons, `PHONE_SWITCHED_OFF`, `NOT_REACHABLE` and `WENT_TO_VOICEMAIL`, each held at the hub with the Vendor told, and the Vendor told after every unanswered call)
> **Date:** 4 October 2026; revised 7 December 2026 and 14 December 2026
> **Owns:** the delivery-day confirmation call, its four outcomes, the gate it places on dispatch, and the holds, contacts, notices and pre-delivery messages around it
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §24.2, §20.2, §20.4, and cross-cutting §35.7, §16, §40
> **Slice:** `SLICE-002`

## 1. What this is, and why

Before a doorstep parcel leaves the hub, **the assigned Rider makes the delivery-day call to the recipient** — availability, current location, receiving arrangements and route constraints — **even when Ops has confirmed the order in advance or earlier that day** (Round 1 §1.1, amending the ruling of 6 December 2026 that the Rider did not call again). Ops may call in advance or on the day and record what was agreed, and may take a call over to coordinate it; **neither satisfies the Rider's duty** (Round 6 §6.2), and a price conversation alone confirms nothing. The Rider calls from a draft **once Ops has released it for calls**, and reads that draft as planning work (Round 3 §3.1). Both act under `dispatch.recipient_confirmation.work` and both write **the same canonical record**. The call records one of four outcomes, and only `confirmed` clears an order.

*As built (task B1): the calls open when the run is assigned, an Ops-confirmed order shows the Rider its result and refuses a second call, and the Rider cannot read the draft. Tasks C4 and B6 build the release, the draft read and the delivery-day call.*

**This is the dispatch gate, not a courtesy.** §20.2 makes the call mandatory *"regardless of payer"* — and it is the phrase *regardless of payer* that carries the weight. A fully vendor-paid parcel still requires the call. **It gates dispatch, not planning** (the Product Owner's rulings of 6 December 2026): an order may be planned onto a draft run before it is called, and the load cannot be approved while any of its doorstep orders has neither the Rider's delivery-day confirmation nor a carrying path Ops has chosen (§5.1). **A recipient not reached may still be carried** on recorded facts and Ops's explicit, reasoned choice (Round 1 §1.2), the `NEXT_STOP` call its second chance.

**Version 1 boundary.** This feature owns the call and its outcomes. It does not build runs — that is [delivery-run-build](delivery-run-build.md) — and it does not deliver. The recipient has no account and no portal (§20.1, §10.1).

## 2. Governing sections

| Section| What it governs here|
|---|---|
| §24.2| The confirmation queue, the four outcomes, attempt logging, escalation|
| §20.2| The call as a mandatory dispatch gate, regardless of payer; the refined-location note|
| §20.4| Content rules — identify Melarc, expose nothing unnecessary|
| §35.7| **Cross-cutting.** Rules 1 and 2: not dispatch-eligible until satisfied; attempts persisted|
| §16| **Cross-cutting.** Where this sits in the parcel lifecycle|
| §40| **Cross-cutting.** Non-functional targets|

The owner's rounds of 13 and 14 December 2026 (cited *R1* to *R6*) govern the behaviour below; [the `SLICE-002` plan's Appendix D](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-d--the-owners-rounds-of-13-december-2026-and-where-each-decision-lands) maps each of their decisions.


## 3. Surfaces and actors

| Surface| Actor| Can do| Gated by|
|---|---|---|---|
| Melarc Ops| Ops Staff| Work the confirmation queue (§5.10); call in advance or on the day and take a call over to coordinate it; choose what is carried (§5.1); record and apply instructions (§5.8); send the morning SMS early (§5.9)| `dispatch.recipient_confirmation.work` (releasing and approving a run are run acts: [delivery-run-build](delivery-run-build.md), [atomic-dispatch](atomic-dispatch.md))|
| **Melarc Rider**| **Rider**| **Makes the delivery-day call** on the parcels of a released run assigned to it, **even after an Ops confirmation** (R1 §1.1), **and records each parcel's outcome — the same canonical record Ops writes**. Reads the calls with their call cards and the draft as planning work (R3 §3.1); records additional contacts (§5.6)| `dispatch.recipient_confirmation.work`|
| Melarc Ops| Senior Ops| Decide orders **Ops has escalated as contact-exhausted**, the 14-day hold review and the one extension (§5.7). **There is no attempt cap to be past**| `dispatch.recipient_confirmation.work`|
| Recipient channel| Recipient| **Receives the delivery-morning SMS and the Rider's phone call**, and in an enabled zone an advance heads-up (§5.9). No account, no portal, no screen (§20.1). Supplies **availability, location confirmation, and reschedule or location requests**| —|
| **Melarc Vendor**| **Vendor account**| **Party to the exception, not to the call**. Told what it can act on (§5.8); **submits information and instructions on its own order**. **Ops applies the authoritative correction**; a submission is an input and never a mutation| `vendor.contact_assistance.submit`|

## 4. Preconditions

- The order exists, itemization has closed, and `delivery_confirmation_status = pending` (§24.2).
- `lane = DOORSTEP`. Outbound third-party lanes do not take this gate (§24.8).
- The Rider's delivery-day call needs the run released for calls (R3 §3.1; task C4 builds the release, and until then an assigned draft suffices).
- **No provider is a precondition of the call or of its record.** The call is a human act and the attempt record saves without one (§5.4); `OQ-048`'s telephony and SMS provider is a **launch** dependency for any supporting message, not a precondition of recording an attempt.

## 5. Behaviour

### 5.1 Normal path

1. **The order enters the confirmation queue** at itemization close, `AWAITING_ATTEMPT`. Once commercially cleared it is in the ready pool, and Ops may plan it onto a draft run before any call.
2. **Ops may call in advance or on the delivery day** about availability, an unclear location, a higher rate or premium service outside a batch day, and records what was actually agreed (R1 §1.1).
3. **Ops releases a saved, assigned run for calls** ([delivery-run-build](delivery-run-build.md)). Releasing sends nothing to a customer; the delivery-morning SMS is a separate send (§5.9).
4. **The Rider makes the delivery-day call, even after an Ops confirmation** (R1 §1.1). One conversation may cover several parcels of one visit (the same verified recipient and destination; a shared number alone is not a visit), **each parcel's outcome recorded separately**. Who is calling is shown and a call can be taken over; the attempt records the actual caller. A Rider replaced after calling leaves valid arrangements in place, and the replacement introduces themselves on the `NEXT_STOP` call (R1 §1.1, R3 §3.7·4).
5. **`confirmed` clears the order** (`READY_FOR_DISPATCH`) once its commercial gate is satisfied. **The load's approval also needs the Rider's delivery-day confirmation, or a carrying path of item 7**: an Ops confirmation, of that day or earlier, stands but does not replace the Rider's.
6. **An outcome that needs Ops holds the parcel at the hub** — a reschedule Ops must decide, an address correction, a refusal, a fee dispute, an order denied, a wrong or switched-off number, a postponement or an explicit hold — and **a held parcel is not loaded**: Ops resolves it before the load is approved, or takes its stop off the draft (`removeDeliveryStop`). A parcel taken off returns to the ready pool only when whatever holds it is resolved. Holding is a routine outcome, not a failure. **A fee disputed or an order denied is held from the call that recorded it until a recorded resolution names that call** (the audit of 15 December 2026, H1): a later confirmation, a corrected number, the withdrawal of an approval or the removal and re-adding of the stop resolves nothing, and the parcel is in no pool and takes no run meanwhile. The act that records a resolution belongs to the holding area (task B9) and awaits the Product Owner's signature; a refusal keeps its own two-party reinstatement.
7. **A parcel not reached may be carried only by Ops's explicit, reasoned, parcel-by-parcel choice** (R1 §1.2), rechecked when the load is approved; **nothing is preselected**:

   | What happened, on the current number, place and date| May it travel?|
   |---|---|
   | The Rider established the delivery arrangements| Yes: the normal path|
   | Nobody reached the recipient: at least **two** unsuccessful delivery-day attempts **at least 15 minutes apart**, one of them the Rider's, each no answer, not reachable or voicemail (no fixed maximum)| Conditionally, with Ops's reason|
   | Ops reached the recipient **first** (the same day or earlier, on these facts) and the Rider's call **then** failed on the day| Conditionally, with Ops's explicit authorisation. **The Rider's miss comes after Ops's confirmation**: a miss before it is a call the Rider can simply make again, and an Ops confirmation never stands for the Rider's duty|
   | Someone else answered **the Rider's call on the day** and offered to receive| Conditionally, with Ops's explicit authorisation, the third-party contact recorded apart. **An answer to Ops's call alone never qualifies**: the Rider's own call is the duty it would waive|
   | Switched off, incorrect number, refusal, unresolved location or fee, postponement, explicit hold| No: held; no conditional approval bypasses it|
   | Melarc could not make the call| An internal exception: the cause kept; no attempt counted, no charge to the recipient|

   A parcel so carried whose `NEXT_STOP` call also fails is skipped with the parcel aboard (`AC-SLICE-003-24`). A failed pre-dispatch or `NEXT_STOP` call alone consumes no physical delivery attempt and no redelivery fee (R1 §1.2).
8. **Before dispatch, a successful Rider call restores a parcel taken off solely for failed contact** to its original eligible draft, its removal history kept; a full, incompatible or cancelled draft, or another hold, shows Ops the conflict instead.
9. **The checkpoint closes at dispatch, which is the Rider's receipt of the approved load** (R3 §3.2, R4 §4.1): an attempt recorded afterwards is refused, and contact continues at `NEXT_STOP`. A parcel left at the hub then waits for its next eligible service day.
10. **A confirmation stands until something it confirmed changes** — the committed delivery date, the effective destination or the official recipient number — which returns it to `AWAITING_ATTEMPT` and the order to `AWAITING_RECIPIENT_CONFIRMATION`, in the transaction of that change, and withdraws an approval that relied on it; attempts made about the former facts count for nothing. **It never expires with time.**
11. **Where contact fails or the number is wrong, the Vendor or the individual sender may help**: what they are told and may instruct is §5.8.
12. **A refined-location note may be captured** and is **copied onto the delivery stop** (§24.2, §24.4).

*Built (task B1): the queue, the four outcomes, the attempt records, the card and the note. Built since (not yet merged): the version a call is made against and the reset of item 10 (task B4); the release and the rider's planning read (C4); the delivery-day call, who is calling, one conversation over a visit, the carry facts and the callback of items 3, 4 and 8 and the facts of item 7 (task B6, 15 December 2026). The choice of item 7 and items 9 and 10's withdrawal of an approval are tasks D1 and D2.*

**The call card.** Each call the rider makes shows the delivery stop's own view (`DeliveryCard`), read live from the order: the order code, the sender, the recipient's name and number, the destination, the refined-location note, the zone, the committed date, the payer, the amount due at the door and its payment state, the size, the handling flags and the parcel photo. **The delivery fee and its composition stay hidden** (the Product Owner's ruling of 6 December 2026): the rider needs everything that makes the delivery succeed, and the price build-up is not part of it.

### 5.2 Four outcomes, and only one advances the order

| Outcome| Effect| Canonical `outcome` (§6.12)| `reason_code`|
|---|---|---|---|
| `confirmed`| **Cleared for dispatch** (`READY_FOR_DISPATCH`)| `SUCCESSFUL`| Not carried|
| `reschedule`| A routine change is applied by rule (`AC-SLICE-002-45`, task B5); any other is held for Ops| `SUCCESSFUL` — **the person was reached**| Not carried; a `delivery_commitment_id` records it|
| `address_correction`| Held for Ops; a change inside one zone at the same price is accepted by the system before dispatch (`AC-SLICE-002-47`, task B5)| `SUCCESSFUL` — **the person was reached**| Not carried; a `location_change_request_id` records it|
| `unreachable`| Held, **unless a carrying path of §5.1 applies and Ops chooses it**| **`UNSUCCESSFUL`**| **Mandatory**, and valid for `PRE_DISPATCH`|

**The mapping is `MSC-DEC-409`'s and it is the reason three of these four carry no reason code.** A reschedule is a held or re-planned order, not a failed call. **`unreachable` is the only outcome that failed to reach a person**, and §11's signed row guards it on *"an `active` `PRE_DISPATCH` reason"*.

**The seeded `PRE_DISPATCH` reasons** (`MSC-DEC-409`, closing `OQ-142`, and the Product Owner's decisions of 7 December 2026) — **seeded defaults in a controlled catalogue, not a closed enum** ([domain-model.md](../../contracts/domain-model.md) §3.9 owns them) — with the three the rounds add, whose codes are proposals until task B6 writes them:

| `code`| What follows| `attribution`| What the Vendor or sender is told (§5.8)|
|---|---|---|---|
| `NO_ANSWER`| Retry; a carrying path may apply| `CUSTOMER`| Nothing for a routine missed call; a status when it keeps the parcel back; assistance after the second unsuccessful eligible day|
| `NUMBER_INCORRECT`| **Held**, and the sender is asked for a correction| `EXTERNAL`| **The sender is asked**; whether the first-day notice is also an SMS is open (D-02-50(c))|
| `RECIPIENT_DECLINED`| **Held**: §11's `REFUSED` path| `CUSTOMER`| **At once**, portal and SMS|
| `CONTACT_NOT_POSSIBLE_MELARC`| Rider-support follow-up. **No customer consequence**| `MELARC`| Nothing for the call itself; a commitment Melarc then misses is told (R1 §1.7)|
| `PHONE_SWITCHED_OFF`| **Held** until the number can be reached| `CUSTOMER`| As `NO_ANSWER`|
| `NOT_REACHABLE` · `WENT_TO_VOICEMAIL`| Retry; a carrying path may apply| `CUSTOMER`| As `NO_ANSWER`|
| `THIRD_PARTY_ANSWERED` *(proposed)*| Held unless Ops authorises carrying| set by B6| As `NO_ANSWER`|
| `FEE_DISPUTED` *(proposed)*| **Held**| set by B6| **At once**, portal and SMS|
| `ORDER_DENIED` *(proposed)*| **Held**, treated as a dispute| set by B6| **At once**, portal and SMS|

**The three of 7 December say what the call gave** — the phone switched off, the number not reachable, the call gone to voicemail. The Product Owner admitted them as three reasons so that the Rider records exactly what was heard (domain-model.md §3.9); their words are the owner's: "Phone switched off", "Not reachable" and "Went to voicemail". **Round 1 §1.2 (13 December 2026) amends the decision that all three are held: not reachable and voicemail may be carried on a path of §5.1; a switched-off phone still holds.**

**`RECIPIENT_NOT_AT_LOCATION` is not selectable here.** It is `DOORSTEP`-only, because it asserts physical presence at the authorised location, and `REASON_NOT_VALID_FOR_CHECKPOINT` refuses it at this checkpoint.

**No contact reason consumes a physical delivery attempt** — `consumes_delivery_attempt` is `false` across the domain, and nobody has travelled at this checkpoint anyway.

**An outcome that holds is not a failure.** A held order is waiting, not broken — and a surface that renders `unreachable` as an error state will train Ops to treat a routine outcome as an incident.

**There is no fixed call ceiling**. Retry whenever it is operationally useful — a Vendor-supplied number, an alternative contact, another try before the run departs — and **no force-extension is required**. Where **Ops judges the contact avenues exhausted**, Ops escalates through `escalateRecipientConfirmation` with a mandatory reason and **no count in the request**; `escalated_at` is set and the order enters a **senior decision queue**: **held, not lost**. **A rider may not escalate** — they call, record and ask for help; the judgement is Ops's. **A call count is audit history, never a gate.** A hold still unresolved 14 calendar days after it began enters the same queue for a mandatory review (§5.7).

**The escalation queue has exactly two exits**, and hub Senior Ops chooses:

| Exit| Effect|
|---|---|
| **Return the order to the working queue**, mandatory reason| Order returns to `AWAITING_ATTEMPT` and contact may continue.|
| **Start the return**, reason required| §28.4 return-to-vendor. **`flat_return_fee_amount` applies** — waivable by Ops with a reason, Senior Ops approving|

**A parcel carried on a path of §5.1 is not this exit.** The escalation queue holds orders whose avenues Ops judged exhausted; a carried parcel is one whose recipient has not yet returned a call, and Ops chose to carry it.

**Dispatching without confirmation is not an exit, and the reason survives the OTP fallback** *(Gate C C1.2)*. It would be easy to conclude that pre-dispatch confirmation no longer matters because Ops can authorise a fallback at the door. **It does not follow.** The fallback is a **doorstep exception for a recipient who is physically present**; pre-dispatch confirmation exists to **avoid carrying a parcel to someone who will not be there at all**. One recovers a delivery in progress, the other prevents a wasted trip, and **neither substitutes for the other**. A carrying path of §5.1 is a recorded choice about failed contact, not a way round this.

**The purpose is to reduce wasted dispatch and find delivery problems before the parcel leaves the hub** — an unreachable recipient, a wrong number, an unavailability, a date or location change. That is the whole justification and it stands alone.

### 5.3 Why *regardless of payer* is the rule most at risk

§20.2 and §24.3 both say it: confirmation is required **regardless of payer**.

The plausible-but-wrong reasoning goes: *a fully vendor-paid parcel needs no money at the door, so why call?* The answer is that the call is not about money. It establishes that **someone will be there** — and an unconfirmed doorstep delivery is a wasted rider trip whoever paid.

An implementation that skips the call for prepaid parcels has optimised away the dispatch gate for exactly the orders Melarc has already been paid for.

### 5.4 Exception paths

| Path| Behaviour| Error code|
|---|---|---|
| Attempt recorded with no outcome| Refused. The four outcomes are fixed (§24.2)| `VALIDATION_FAILED`|
| Order not `DOORSTEP`| Refused: outbound lanes do not take this gate (§24.8), so no confirmation record exists for the order and there is no call to make (as built, SLICE-002 B1; corrected 14 December 2026, D-02-31: it named `VALIDATION_FAILED`)| `NOT_FOUND`|
| Attempt on an already-confirmed order| Refused as built (task B1); **task B6 lifts this for the Rider's delivery-day call** until a delivery-day confirmation exists (R1 §1.1). **After the Rider's confirmation only a call that puts the delivery in doubt is recorded: a fee disputed, an order denied or a refusal**; it ends any approval of the load and holds the parcel. A second confirmation and an ordinary miss stay refused (`already_confirmed`)| `STATE_CONFLICT`|
| Attempt made about a number, place or date that has since changed| Kept, moves nothing and counts for nothing; the caller reads again (built, task B4: the rule `contact_superseded`)| `STATE_CONFLICT`|
| Attempt on an order whose run has been dispatched (a recipient calling back after the run left)| Refused: the checkpoint closed at dispatch, and contact continues at `NEXT_STOP`| `STATE_CONFLICT`|
| **Ops judges the contact avenues exhausted**| `escalated_at` set; **senior decision queue** with two exits (`MSC-DEC-230`, refined by `MSC-DEC-351`). Not terminal, and **not triggered by a count**| —|
| Return started on an unreachable recipient| **`flat_return_fee_amount` charged by default**, waivable by Ops with a reason| `REASON_REQUIRED`|
| Address correction that changes the price| Held, and **controlled repricing** — Ops requests, hub Senior Ops approves, **both price versions preserved** (§23.6, `MSC-DEC-207`)| `NO_PRICING_CHANGE`|
| Address correction to another zone at the same price| Held: Ops reviews the route and reassigns or reschedules (R2 §2.4)| —|
| Address correction inside one zone at the same price| Corrected, **no repricing**; before dispatch the system accepts it where the route stays practical (R2 §2.4, task B5)| —|
| Provider unavailable| The call is a human act; the *record* still saves. **A telephony outage must not block recording an attempt already made**| `DELIVERY_CHANNEL_FAILED` — on any supporting message only, never on the attempt record|
| Concurrent attempts by two officers| One wins; the other sees the conflict, never a silent overwrite| `STATE_CONFLICT`|

### 5.5 What this feature must never do

- **Never skip the call because the parcel is prepaid.** §20.2, §24.3: regardless of payer. See §5.3.
- **Never store attempts as a counter.** §24.2 requires them persisted, *"not kept only in transient UI state."* A count cannot answer *when* or *what was said*, which is what a dispute needs.
- **Never treat `unreachable` as terminal.** It holds the order, and **where Ops judges the contact avenues exhausted** it escalates to a human. There is no automatic write-off and **no count that triggers one**.
- **Never reintroduce a call ceiling under another name.** A retry limit, a throttle or a *maximum attempts* setting would restore the retired rule by implication — retries happen whenever they are operationally useful.
- **Never reprice on an address correction that stays within a service area.** Under flat pricing most corrections move no money, and firing a maker-checker workflow plus a customer notification for a price that did not change is worse than doing nothing.
- **Never expose vendor or internal context to the recipient** (§20.4). A recipient learns about their own delivery, nothing about the vendor's other parcels.
- **Never let the refined-location note stop here.** Its entire value is reaching the rider's stop detail (§24.4, §19.3).
- **Never let an Ops confirmation or takeover stand in for the Rider's delivery-day call** (R1 §1.1, R6 §6.2).
- **Never preselect, default or bulk-apply a conditional carry**, and never let one bypass a hold (R1 §1.2).
- **Never let an added contact, a directions helper or a reply redirect an OTP, a destination or a price** (R1 §1.5, R5 §5.2).
- **Never tell a Vendor or sender of a routine missed call**, and never put a telephone number or an OTP in a notice (R5 §5.1).
- **Never guess an amount** in a recipient's message, and never let a failed message block an approval, a receipt or a start (R5 §5.3).
- **Never create a Return or a fee by a timer** (R1 closing 5).

### 5.6 Additional contacts

Riders and Ops may record an additional number with its source and purpose. The contact is kept with the individual parcel, and receiving arrangements are reconfirmed each delivery day (R1 §1.5). *Not built: task B7.*

| Contact| Permitted use|
|---|---|
| Alternative line| Delivery coordination|
| Directions helper| Directions only; never a change of destination|
| Recipient-designated receiver| Direct `NEXT_STOP` coordination; may authorise a change of destination (R2 §2.4); the recipient may forward the delivery OTP|
| Official replacement number, where the original is inaccessible| Not a contact: the sender confirms it, Ops applies it to the order and the confirmation resets (§5.8)|

**Only the recorded recipient number receives the delivery OTP, and adding a contact never redirects it.** A number change does not by itself trigger a handover override, which stays `SLICE-003`'s.

### 5.7 Holds, the holding area and their clock

*Built 16 December 2026 (tasks B9 and B2), API only (no screen); the holding area's storage and moves are built before signature ([state-machines.md](../../contracts/state-machines.md) §11).*

| Reason| Next step|
|---|---|
| First unsuccessful eligible service day| A fresh confirmation is queued automatically on the next eligible service day|
| Agreed future date| Scheduled for the agreed eligible date and reconfirmed that day|
| Recipient away without a definite date| An internal follow-up date, Ops reminded and the Vendor kept informed; **a follow-up never authorises a dispatch**|
| Refusal or fee dispute| Recording the reason is enough at close; instructions are awaited (§5.8)|

- Held parcels are kept together physically, and the worklist keeps each one's reference, reason, custody, age and instructions (R1 §1.3). Every held parcel is checked, however many there are: the clock keeps its place between checks.
- After **two consecutive unsuccessful eligible service days**, the Vendor's assistance is requested and further contact moves to Ops until a useful avenue opens. Service days are counted apart from attempts, and a miss Melarc caused never counts (R1 §1.4). A day counts only once it cannot change (passed or ended, or a departed run left the parcel behind), only on a day its destination is served (a corridor's off-day never) and only for a call to the number now official. The automatic next day records `CONTACT_UNSUCCESSFUL`, set by the system, and never writes a requested date. The rider gets the call back only through a new official number, an alternative line or a named receiver: a sender's instruction waits to be applied (`APPLY_SENDER_INSTRUCTION`), and is applied only by the act that does what it says (the number made official by the correction; an alternative contact added as an alternative line, a directions helper as a directions helper, from the sender or the recipient).
- A refusal holds at once and is lifted only by the recipient's fresh agreement **and** the Vendor's confirmation, in either order. An order denied is a dispute for the Vendor to clarify. A Vendor's cancellation before dispatch blocks dispatch at once. A fee the Vendor agrees to cover ends the hold only after the authorised payer change and a fresh commercial clearance (R1 §1.6).
- **After 14 calendar days unresolved**, the case enters a mandatory Senior Ops review with return recommended; custody, instructions and restrictions are confirmed before a formal return; **a timer creates no return and no fee**; a Vendor may request **one** further seven-day extension that Senior Ops approves (R1 closing 5, 6). Whether that extension and the postponement window's are one is open (D-02-40); **built as one**: each limit is anchored to its own original deadline (the review day; the original service date plus the window), an expired date part is never granted, the date limit is fixed at approval and, as built before, nothing is granted once the hold’s own extended day has passed (whether the date part alone may then be granted is a proposal). None is granted for an individual sender's parcel until someone is ruled to agree for it (D-02-47). A disputed parcel the recipient later confirms keeps that confirmation and still enters the review on day 14, shown with its issue; an extension defers the review of its own hold to its expiry, and a later hold has its own review. A denied order stays held until the act that may close it is authorised (none is). **An extension is permission to wait and nothing more**: it lifts no refusal, answers no change the recipient asked for and stands for no agreement; the parcel leaves Senior Ops' queue for what it was waiting for.
- A call Melarc missed is rescheduled to the next eligible day automatically, the missed promise and cause kept, the Vendor told and the parcel prioritised, with no customer penalty (R1 §1.7).

### 5.8 What the Vendor and the sender are told, and their instructions

*Built 16 December 2026 (task B3 with B9), API only (no screen). Every word is a draft until the owner approves it.*

| When| Registered Vendor| Individual sender|
|---|---|---|
| A routine missed call| Nothing| Nothing|
| A parcel kept from going out for failed contact, once that outcome is known (the moment is open, D-02-50(b))| Portal| Nothing|
| Second consecutive unsuccessful eligible service day| Portal and SMS: assistance requested| SMS; Ops follows up by telephone where needed|
| A refusal, a fee dispute or an order denied| At once, portal and SMS| SMS|
| Unanswered 2, 7 and 12 calendar days into the hold| A grouped reminder, actions parcel by parcel| An SMS for its parcel (proposed, D-02-50(e))|

A notice carries the order reference, the recipient's name, the issue, the actions available and the review date, **never a telephone number or an OTP** (R1 closing 1, R5 §5.1). The call record and the decision to notify are separate records, and a failed send alters neither. The Vendor may **request a return, confirm a resolution, agree to cover the fee or ask for more time**; a reply such as *"I will call her"* resolves nothing. Reminders stop on an actionable instruction, a resolution or return handling; duplicates are suppressed and the latest state is rechecked before each send (R1 closing 2 to 4). **A reminder of failed contact follows the request for help** (R5 §5.1: the first unanswered day is told as a status): none before the second unsuccessful eligible day, and none on the day the help is asked; a refusal, a dispute or an arrangement is reminded from its second day. **The review date told is the one in force**, an extension’s expiry where one runs, and it is left out once it has come.

**As built:** each notice is published or sent only while its own matter stands (an issue while its call is open, a contact matter while its hold is), so another problem never revives an old request; Ops reads each channel's outcome, whether the Vendor's portal can be read and the next step, never that anyone read it; the words are bounded phrases naming the order's reference and a safe form of the recipient's name (the words of it that hold no digit, no separator of digits and no symbol, else “the recipient”), and they are drafts, held back from a real provider. The fixed phrases a wording may be filled with are part of what its approval is bound to. A text is measured in the units of the GSM alphabet, and an instruction is never cut to fit. A status naming the next call is not told once the promise has moved. Where a message points to a portal the Vendor cannot open (suspended, no account, or unknown to the officer), Ops is asked to tell the sender itself, once for the parcel.

**Instructions received outside the app** (R5 §5.1, §5.2): Ops records a WhatsApp reply, a telephone instruction or an SMS reply from a registered Vendor or an individual sender against the right parcel, **and may act on it at once, a confirmed replacement number included, with no callback and no written confirmation**. A replacement is kept apart from an alternative contact, resets the confirmation and follows the delivery-day call rules; **a reply alone changes nothing**, only the official number receives an OTP, and no WhatsApp automation is approved. The residual risk of a replacement given by voice alone is the owner's to accept (D-02-51).

### 5.9 The recipient's messages

*Not built: task B8. The words are drafts ([recipient-channel.md](../../surfaces/recipient-channel.md)).*

- **The delivery-morning SMS is mandatory and the only routine message before delivery** (R1 §1.1, R5 §5.3). The system sends it automatically before the Riders' calls; Ops may send it earlier, which replaces the scheduled send for that parcel and day. It states the exact outstanding delivery fee the recipient owes — the recipient's own portion less confirmed payments, never the sender's share — with no payment method; where nothing is owed it says no fee is due; **an unresolved amount is not guessed**: nothing is sent and Ops sees the issue. It creates no collection record.
- **An optional heads-up** may be enabled for a delivery zone by management; in an enabled zone it goes automatically, once for a parcel, for an eligible parcel with a confirmed future batch delivery date, with the commitment's date (never one inferred from the destination); a date change does not repeat it.
- **There is no routine out-for-delivery SMS** to the recipient (R5 §5.3).
- **A failure is recorded for Ops and never blocks an approval, a receipt or a start, and a delivered message never proves availability** — only the delivery-day call confirms.

Which parcels the morning SMS covers, and when calls open, are open (D-02-53), as is what makes a day a batch day (D-02-52).

### 5.10 The queue

*The read and the search are built (task B10, 17 December 2026); the screen is E2's.* Ops opens on **Needs Ops** across every authorised run of the hub, unassigned orders included, and may switch to **All** or filter by run; **On hold**, **Rider calls** and **Confirmed** (contact only) are views of the same list (R6 §6.2). An order may need Ops and be held at once; counts are of distinct orders within a view and are never summed. Search finds a record across views within the permitted hub; a shared number requires choosing the right parcel (a search answers at most 50 and says when more share the number; the queue lists every one, `same_number_as`); contact details are masked in the list. The officer's view, filters and place survive opening a record; a changed record shows its latest outcome before an officer acts; an active caller and any takeover are visible. The pre-dispatch queue and the cross-checkpoint exceptions stay separately permissioned.

**As built (`listRecipientConfirmations`, `lookupRecords`).** **Needs Ops** holds: a held state Ops owns; a parcel a carry path meets that nobody has flagged that day for the dispatch decision (`recordHoldFollowUp`, `DISPATCH_REVIEW`); a sender's instruction not yet applied; a sender Ops must tell (a contact notice that reached nobody who can act on it); and a morning text to act on (failed, its outcome unknown, missed, or unsendable for want of a number or an amount; a text is *missed* from the sending time until the day's next sweep sends it). The staff list's card shows the number as a hint and masks any number typed into its words; the officer dials from the record (`getRecipientConfirmation`), and **the rider's list keeps the full card it dials from**. The search is the lookup's kind of the calls (name, order reference or exact number; within a chosen run): [global lookup](../operations/global-lookup.md).

## 6. Entities — *pointer*

| Entity| Home|
|---|---|
| `RecipientConfirmation`| [domain-model.md](../../contracts/domain-model.md) §6.10|
| `Order`| §6.7 — `fulfilment_state`, `lane`|

The rounds add records the domain model does not yet hold — a hold's facts, additional contacts, instructions and notices; the plan proposes their shapes (tasks B3, B7, B9).

## 7. States — *pointer*

| Machine| Home| States this feature drives|
|---|---|---|
| `RecipientConfirmation.state`| [state-machines.md](../../contracts/state-machines.md) §11| `AWAITING_ATTEMPT → ATTEMPTED_NO_ANSWER`, `→ CONFIRMED`, `→ ESCALATED`; `CONFIRMED → AWAITING_ATTEMPT` when something it confirmed changes; **the rounds' further rows are proposed there for signature**|
| `Order.fulfilment_state`| §9| `AWAITING_RECIPIENT_CONFIRMATION → READY_FOR_DISPATCH`, and back when the confirmation resets|

## 8. Permissions — *pointer*

| Key| Holders| Scope| Home|
|---|---|---|---|
| `dispatch.recipient_confirmation.work`| A S P, **Rider**| own hub (Platform Admin: all hubs) · **Rider: the parcels on the stops of a run assigned to it, a `DRAFT` run included** (from the release once task C4 is built). Escalation and the location-change decision are Ops-only acts under it| [permissions.md](../../contracts/permissions.md) §7|
| `vendor.contact_assistance.submit`| Vendor| own order — an input, never a mutation| §7|
| `delivery.commitment.revise`| A S P| own hub (Platform Admin: all hubs) — the reschedule Ops applies for a recipient's deferment| §7|
| `dispatch.read`| A S P, Rider| own hub (P: all hubs) · assigned| §7|

## 9. Settings — *pointer*

| Key| Why this feature reads it| Home|
|---|---|---|
| ~~`delivery_confirmation_max_attempts`~~| **Retired by `MSC-DEC-351`** — `PRE_DISPATCH` has no fixed call ceiling, and the key must not be repurposed as a throttle.| [settings.md](../../contracts/settings.md) §7.6|
| `flat_return_fee_amount`| Charged when an unreachable-recipient order returns| §7.2|

The rounds' numbers (two attempts 15 minutes apart, 14 days, reminders on days 2, 7 and 12, one seven-day extension), the morning SMS's time and each zone's heads-up flag are to be settings (the plan's D-02-38, D-02-52 and D-02-53); [settings.md](../../contracts/settings.md) does not hold them yet.

## 10. Errors — *pointer*

`VALIDATION_FAILED`, `STATE_CONFLICT`, `NO_PRICING_CHANGE`, `REASON_REQUIRED`, `DELIVERY_CHANNEL_FAILED` — [errors-and-enums.md](../../contracts/errors-and-enums.md).

## 11. Audit events — *pointer*

| Event| Enhanced?| Home|
|---|---|---|
| `dispatch.confirmation.attempted`|| [audit.md](../../contracts/audit.md) §5.3|
| `dispatch.confirmation.confirmed`|| §5.3|
| `dispatch.confirmation.escalated`|| §5.3|
| `delivery.dispatch.cleared` / `delivery.dispatch.held`|| §5.3|
| `vendor.contact_exception.notified`|| §5.3|

## 12. API operations — *pointer*

`listRecipientConfirmations` (the Ops queue, the senior decision queue and a rider's calls, each item with its call card), `getRecipientConfirmation`, `recordConfirmationAttempt` (the Rider first, Ops optionally), **`escalateRecipientConfirmation`** (Ops judgement, reason mandatory), `submitVendorContactAssistance` (Vendor), `requestDeliveryLocationChange` and `decideDeliveryLocationChange`, `reviseDeliveryCommitment` (Ops applies a reschedule with `CUSTOMER` attribution) — [openapi.yaml](../../contracts/openapi.yaml).

The further operations the rounds need (claiming a call, instructions, contacts, holds, the morning send) are proposals of [the plan's Appendix A](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#appendix-a--the-operations-of-the-slice); the contract changes with their tasks.

## 13. Acceptance criteria

### `AC-SLICE-002-01` — Confirmation is required regardless of payer

```text
Given a doorstep order that is fully vendor-paid with no amount due at the door,
And it is on a stop of a draft delivery run with no delivery-day confirmation and no carrying path Ops has chosen,
When Ops approves the run's load,
Then the approval is refused with DISPATCH_NOT_CLEARED and nothing changes,
And the order is not cleared for dispatch,
And a recipient-paid order in the same state behaves identically.
```

**Governs:** §20.2, §24.3, the Product Owner's ruling of 6 December 2026 (confirmation gates dispatch, not planning), R3 §3.2, R4 §4.2 · **Surface:** Melarc Ops · **Test level:** integration · **Expected code on rejection:** `DISPATCH_NOT_CLEARED`

*Amended 14 December 2026: the act that refuses is Ops's approval of the load, before the Rider's receipt (it was `dispatchDeliveryRun`). Built with tasks D1 and B6; not built.*

### `AC-SLICE-002-02` — Every attempt is a record, not a counter

```text
Given a doorstep order whose RecipientConfirmation started at AWAITING_ATTEMPT
  and has two recorded confirmation attempts,
When the confirmation record is read,
Then both attempts are returned with their timestamps, actors and outcomes,
And no response exposes only a count,
And an attempt persists even if the call itself achieved nothing.
```

**Governs:** §24.2, §35.7 · **Surface:** Melarc Ops · **Test level:** API

*Amended 14 December 2026 (D-02-31): the Given names its starting state.*

### `AC-SLICE-002-03` — Only `confirmed` advances the order

```text
Given a pending doorstep order,
When the call records a reschedule, an address correction, an unreachable recipient, a third party's answer,
  a fee dispute or an order denied,
Then the order is not cleared for dispatch and stays AWAITING_RECIPIENT_CONFIRMATION,
And it is held at the hub until resolved, except a routine change applied by rule (AC-SLICE-002-45, -47)
  and a parcel not reached that Ops carries on a path of section 5.1,
And none of them is presented as an error,
And an attempt made about a former number, place or date confirms nothing,
And when confirmed is recorded the order becomes READY_FOR_DISPATCH once its commercial gate is satisfied.
```

**Governs:** §24.2, R1 §1.2, §1.6, the Product Owner's ruling of 6 December 2026 · **Surface:** Melarc Ops · **Test level:** API

*Amended 14 December 2026: the further holds and the former-facts rule. Built (task B1) for the four outcomes and eight reasons; task B4 (former facts) is built (14 December 2026, not yet merged); tasks B6 (the further reasons) and B5 (changes applied by rule) build the rest.*

### `AC-SLICE-002-04` — Ops-judged exhaustion escalates rather than fails

```text
Given a doorstep order whose RecipientConfirmation is ATTEMPTED_NO_ANSWER,
  its recipient not reached after operationally reasonable contact,
When Ops escalates it as contact-exhausted with a reason — a judgement, and no count in the request,
Then escalated_at is set,
And the order enters the senior decision queue,
And the order reaches no terminal failure state,
And Senior Ops can still act on it,
And a hold that reaches its 14-day review (AC-SLICE-002-44) enters the same queue.
```

**Governs:** §24.2, §20.2, R1 closing 5 · **Surface:** Melarc Ops · **Test level:** integration

*Amended 14 December 2026 (D-02-31): the Given names its starting state; (R1 closing 5) the 14-day review. Built 16 December 2026 (tasks B2 and B9; `holding-area.db.test.ts`, `holding-area-cases.db.test.ts`), API only (no screen).*

### `AC-SLICE-002-05` — An address correction reprices only where the price changes

```text
Given a confirmed-price order whose recipient corrects the address before dispatch,
When the corrected address is in the same zone at the same price and the route stays practical,
Then the system accepts it, no repricing runs, the price is unchanged and the original destination is kept,
And Ops sees the change,
And when it is in another zone at the same price, Ops reviews the route and reassigns or reschedules,
And when the price would change, the controlled repricing path runs on the payer's agreement
  and both price versions are preserved,
And one conversation settles it: where the exact place, day and receiver agreed on the call are eligible and
  accepted (by the rule in the call, or by Ops the same day), that call confirms the parcel and no second call
  is asked, recorded or queued,
And a place, day, receiver or amount that differs from what was agreed, an agreement of an earlier day or a
  change in between is called again,
And a call that named no amount agrees to the recipient's amount then in force and nothing higher, and neither
  a declined request, a later answered call nor a new official number leaves an earlier agreement in force.
```

**Governs:** §24.2, §23.6, `MSC-DEC-207`, R2 §2.4 · **Surface:** Melarc Ops · **Test level:** integration

*Amended 14 December 2026 (R2 §2.4) and 16 December 2026 (the owner: one conversation can settle a change of place; the recipient or a named receiver may redirect, a helper, a sender or an unverified answerer never, and the delivery code is never redirected). Built (task B5 and the Batch 5 corrections); the route's practicality is the recorder's assessment on the call, never a time of day (D-02-41(e)).*

### `AC-SLICE-002-06` — The refined-location note reaches the rider

```text
Given a confirmation call that captured a refined-location note,
When the order is on a delivery stop, planned before the call or after it,
Then the note appears on the delivery stop,
And the rider sees it in the stop detail,
And it is not lost between the call and the doorstep.
```

**Governs:** §24.2, §24.4, §19.3 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** e2e

### `AC-SLICE-002-21` — A reason is mandatory where the call failed, and only where it failed

```text
Given an order awaiting its PRE_DISPATCH checkpoint,
When the outcome unreachable is recorded with no reason_code,
Then the request is refused with REASON_REQUIRED,
And when it is recorded with RECIPIENT_NOT_AT_LOCATION,
Then it is refused with REASON_NOT_VALID_FOR_CHECKPOINT, because that reason is DOORSTEP-only,
And when it is recorded with NO_ANSWER, the attempt is written and the parcel is held at the hub,
And a confirmed outcome carries no reason_code and is accepted.
```

**Governs:** §24.2, `MSC-DEC-409`, `MSC-DEC-407`, state-machines.md §11 · **Surface:** Melarc Rider, Melarc Ops, backend · **Test level:** integration · **Expected code on rejection:** `REASON_REQUIRED`, `REASON_NOT_VALID_FOR_CHECKPOINT`

### `AC-SLICE-002-22` — The Vendor is told what the Vendor can act on

```text
Given a PRE_DISPATCH call that did not reach the recipient,
When it is a routine missed call and nothing else follows,
Then no Vendor notice is raised,
And when unsuccessful contact keeps the parcel from going out, the Vendor is told once that outcome is known,
And after two consecutive unsuccessful eligible service days the Vendor is asked for assistance,
And a refusal, a fee dispute or an order denied is told at once,
And every notice carries the order reference, the recipient's name, the issue and the actions available,
  and never a telephone number or an OTP,
And the call record is kept apart from the decision to notify,
And a failed send is recorded and never alters or hides the call or the notice.
```

**Governs:** `MSC-DEC-348`, R1 §1.4 and closing 1, R5 §5.1 — which supersedes the part of `MSC-DEC-409` and of the decisions of 7 December 2026 that told the Vendor after every failed call · **Surface:** Melarc Vendor, backend · **Test level:** integration

*Amended 14 December 2026 (R5 §5.1). Built 16 December 2026 (tasks B3 and B9), API only (no screen): the words are drafts, held back from the portal and from a real provider. The first-day notice goes when the day ends with the parcel held (the plan's proposal; D-02-50(b) open).*

### `AC-SLICE-002-23` — A reschedule is a reached recipient, not a failed call

```text
Given a PRE_DISPATCH call where the recipient asks for a different day,
When the outcome reschedule is recorded with the date asked for,
Then the canonical attempt outcome is SUCCESSFUL and no reason_code is carried,
And a routine change is applied by rule (AC-SLICE-002-45) and the Vendor told,
And any other request holds the order at the hub for Ops to decide,
And a request with no definite date opens a follow-up and confirms nothing,
And a confirmation made about the former date no longer counts.
```

**Governs:** `MSC-DEC-409`, `MSC-DEC-348`, `MSC-DEC-347`, R2 §2.2 (which replaces *no rider screen offers a date picker* with a recorded date) · **Surface:** Melarc Ops, Melarc Rider, backend · **Test level:** integration

*Amended 14 December 2026 (R2 §2.2). The reached-recipient half is built (task B1); the recorded date is task B6's and the rule task B5's.*

### `AC-SLICE-002-24` — A confirmation stands until something it confirmed changes

```text
Given a doorstep order whose recipient confirmation is CONFIRMED and which is READY_FOR_DISPATCH,
When its committed delivery date, its effective destination or its official recipient number changes,
Then in the same transaction the confirmation returns to AWAITING_ATTEMPT
  and the order to AWAITING_RECIPIENT_CONFIRMATION,
And an approval of a load that holds it is withdrawn,
And that load cannot be approved again until its recipient is confirmed again, or a carrying path is met
  on the current facts,
And attempts made about the former number, place or date count for nothing,
And another hold, a refusal or a dispute, stays,
And an alternative contact or a directions helper added to the order changes none of this,
And a confirmation none of whose facts has changed stays CONFIRMED however much time passes.
```

**Governs:** §24.2, the Product Owner's ruling of 6 December 2026 (the reset rule), R1 §1.5, R4 §4.2, state-machines.md §9, §11 · **Surface:** Melarc Ops, backend · **Test level:** integration · **Expected code on rejection:** `DISPATCH_NOT_CLEARED`

*Amended 14 December 2026. The reset is built (task B4, not yet merged: a recipient correction or an approved change of terms resets, and a payer correction that opens the gate clears); the withdrawal of an approval is D1's and a change of the date B5's.*

### `AC-SLICE-002-25` — The rider reads its draft and makes the delivery-day call from the release

```text
Given a saved draft delivery run assigned to a rider, holding doorstep orders,
When Ops releases it for calls,
Then the rider reads the draft as planning work and each of its orders with its confirmation state and call card,
And the card shows the payer, the amount due at the door and its payment state, and never the delivery fee
  or its composition,
And the rider can record an attempt on each of them,
And an order Ops confirmed shows the rider that its delivery-day call is still required,
And Ops can record an attempt on the same order, or take a call over, which never satisfies the rider's duty,
And a rider taken off the run before dispatch reads none of its draft or calls from that moment.
```

**Governs:** §24.2, §20.2, the Product Owner's ruling of 6 December 2026 (the call card), R1 §1.1, R3 §3.1, R6 §6.2 · **Surface:** Melarc Rider, Melarc Ops, backend · **Test level:** integration

*Amended 14 December 2026. Proved today (task B1, `recipient-calls.db.test.ts`): the calls of an assigned draft with their cards, an attempt, and the loss on removal. As built the calls open at assignment, the rider cannot read the draft and an Ops-confirmed order shows only its result: tasks C4 (the release and the draft read) and B6 (the delivery-day call) change these. Both are built since; task B10 left the rider's list as it was, with the full card (the staff list alone is masked).*

### `AC-SLICE-002-33` — The delivery-day call is the rider's even after an Ops confirmation

```text
Given an order Ops confirmed in advance or earlier that day, on a run released for calls,
When no delivery-day confirmation by the rider assigned to the run has been recorded,
Then the rider is still shown the call to make and can record its outcome,
And the load's approval is refused while neither that confirmation nor a chosen carrying path exists,
And an Ops confirmation or takeover does not count as it,
And a price conversation alone confirms nothing.
```

**Governs:** R1 §1.1, R6 §6.2 · **Surface:** Melarc Rider, Melarc Ops · **Test level:** integration · **Expected code on rejection:** `DISPATCH_NOT_CLEARED`

*Added 14 December 2026. The call is built (task B6, 15 December 2026): a confirmed record takes a call on its delivery day until the rider has confirmed it. The approval's refusal is task D1's.*

### `AC-SLICE-002-34` — Who is calling is shown, and a replaced rider's arrangements stay

```text
Given two people who may call the same recipient,
When one of them starts a call,
Then the other sees who is calling, on every order of the visit, and may take the call over,
And the attempt records the actual caller,
And when the rider is replaced, valid arrangements and each call's original caller are kept,
And the former rider no longer reads the work,
And the replacement introduces themselves on the NEXT-STOP call of a confirmed visit.
```

**Governs:** R1 §1.1, R3 §3.2, §3.7, R6 §6.2 · **Surface:** Melarc Rider, Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with tasks B6 and C1: the claim on every order of the visit, the audited takeover and the recorded caller; the former rider's access ends with the assignment. The introduction is `SLICE-003`'s.*

### `AC-SLICE-002-35` — One conversation can cover a visit, each parcel recorded apart

```text
Given several parcels for the same verified recipient and destination on one run,
When one conversation covers them,
Then each parcel's outcome is recorded separately,
And a parcel outside that visit is not recorded under the conversation,
And a shared telephone number alone does not make one visit.
```

**Governs:** R1 §1.1, R3 §3.1 · **Surface:** Melarc Rider, Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built with task B6 (`conversation_id`), the visit derived by task C1.*

### `AC-SLICE-002-36` — A parcel not reached is carried only by an explicit, reasoned choice on recorded facts

```text
Given a draft run's doorstep order whose delivery-day calls did not confirm it,
When, on the current number, place and date, nobody has reached the recipient after at least two
  unsuccessful delivery-day attempts at least 15 minutes apart, one of them the rider's, each no answer,
  not reachable or voicemail; or Ops reached the recipient and the rider's call failed; or someone else
  answered the recorded number and offered to receive,
Then Ops may choose to carry it, parcel by parcel, with a reason and nothing preselected,
And the choice is rechecked against the latest facts when the load is approved,
And a switched-off or incorrect number, a refusal, a fee dispute, an order denied, an unresolved location,
  a postponement or an explicit hold cannot be carried,
And a call Melarc could not make is recorded as Melarc's, with no attempt and no charge to the recipient.
```

**Governs:** R1 §1.2 (amending the decision that only a `NO_ANSWER` may travel) · **Surface:** Melarc Ops · **Test level:** integration · **Expected code on rejection:** `DISPATCH_NOT_CLEARED`

*Added 14 December 2026. The facts are built (task B6): the three paths, the qualifying calls and the holds, with the two numbers as company settings; the choice is task D1's. The form of Ops's reason is open (D-02-54).*

### `AC-SLICE-002-37` — A parcel removed for failed contact returns when the rider reaches the recipient

```text
Given a stop taken off a draft solely because the recipient was not reached,
When the rider who was assigned when it was removed records a successful call before dispatch,
Then the parcel returns once to its original eligible draft, its removal history kept,
And where that draft is full, cancelled or incompatible, or another hold applies, it stays off and Ops
  is shown why,
And nothing is restored over a refusal or another active hold.
```

**Governs:** R1 §1.2 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration

*Added 14 December 2026. Built with tasks B6 and C2: the callback belongs to the rider assigned when a failed-contact reason took the parcel off; no removal reason has words yet (D-02-42), so no removal can be made outside a test. **Repaired 15 December 2026 (the audit's H6, M2):** the callback is the **latest** release of the parcel's stops, when no stop holds it, if that release was a removal for failed contact made while this rider was assigned, from a released draft the rider still holds, on its day, while that day is open, **and made in the run's current release and under its current assignment** (the close-out of 15 December 2026, migration `0212`: a run cancelled, with parcels on it or none, reopened and released again is a new release, and a rider the run left and took again is a new assignment, so neither gives the callback back; the removal must come after both). A restoration, a transfer, a cancellation, a removal for any other reason or another rider's makes none, and it is judged again once the run and the order are locked. A removal rests on a failed contact only where the record awaits another call, no dispute is open and **the last call about the current facts that was not superseded** was an unsuccessful one of the run's day for the customer's side (no answer, not reachable, voicemail or a switched-off phone): an earlier day's miss, a dispute, a refusal, a call Melarc could not make, **or a miss that an incorrect number, a third party's answer or any other outcome followed** is none (a later miss is a fresh one; no policy is made for the unresolved case). A reason for it needs its own category (proposed: "Could not reach recipient"), and no other reason gives a callback.*

### `AC-SLICE-002-38` — Additional contacts are kept by purpose and never redirect an OTP

```text
Given an order with its recorded recipient number,
When a rider or Ops adds an alternative line, a directions helper or a recipient-designated receiver,
  with its source and purpose,
Then the contact is kept with that parcel and receiving arrangements are reconfirmed each delivery day,
And a directions helper gives directions only and never changes the destination,
And only the recorded recipient number receives the delivery OTP,
And an official replacement number is not a contact: Ops applies it to the order, which resets the
  confirmation.
```

**Governs:** R1 §1.5, R2 §2.4, R5 §5.2 · **Surface:** Melarc Ops, Melarc Rider · **Test level:** integration

*Added 14 December 2026. Built with task B7; not built: no second number is stored today.*

### `AC-SLICE-002-39` — A refusal holds at once and needs both the recipient and the Vendor to lift

```text
Given a recipient who refuses the delivery,
When the refusal is recorded,
Then the parcel is held at once and the Vendor is told,
And the hold is lifted only by the recipient's fresh personal agreement and the Vendor's confirmation,
  in either order,
And a Vendor's request alone opens only a new opportunity to confirm,
And no conditional carry overrides it.
```

**Governs:** R1 §1.6 · **Surface:** Melarc Ops, Melarc Vendor · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (tasks B9 and B3), API only (no screen).*

### `AC-SLICE-002-40` — A fee dispute and an order denied are held

```text
Given a recipient who disputes the delivery fee, or says the order is not theirs,
When it is recorded,
Then the parcel is held and the sender is told at once,
And an order denied is a dispute for the Vendor to clarify, not a wrong number or a reschedule,
And the Vendor may agree to cover a disputed fee, which ends the hold only once the payer change is
  authorised and the order is commercially cleared again.
```

**Governs:** R1 §1.6 · **Surface:** Melarc Ops, Melarc Vendor · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (tasks B9, B3 and B6), API only (no screen). An approved payer correction that leaves the recipient nothing to pay ends a fee dispute. No act ends an order denied, because none is approved.*

### `AC-SLICE-002-41` — One holding area, with a reason, an age and a next step

```text
Given parcels held at the hub for contact, refusal, dispute, date or location reasons,
When Ops opens the holding area,
Then each shows its reason, its age in calendar days, its follow-up date where it has one, the Vendor's
  instruction, its next step and its custody,
And the first unsuccessful eligible service day queues a fresh confirmation on the next eligible service day,
And an agreed future date schedules it, to be confirmed again that day,
And a follow-up for a recipient away never authorises a dispatch.
```

**Governs:** R1 §1.3, §1.7 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (task B9: `listHeldParcels`, `recordHoldFollowUp`), API only (no screen). No slice yet owns the hub's physical counts or a missing-parcel incident (D-02-48).*

### `AC-SLICE-002-42` — Two unsuccessful eligible service days move the contact to Ops

```text
Given a parcel whose recipient was not reached on two consecutive eligible service days,
When the second ends,
Then the Vendor's assistance is requested and further contact moves to Ops,
And eligible service days are counted apart from call attempts,
And a day on which Melarc failed to make the required call never counts,
And routine rider calls resume when a useful avenue opens.
```

**Governs:** R1 §1.4, R5 §5.1 · **Surface:** Melarc Ops, Melarc Vendor, backend · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (task B9), API only (no screen). A call the recipient answered (a refusal or a dispute included) is not a day on which it was not reached.*

### `AC-SLICE-002-43` — Immediate notice, grouped reminders and four instructions

```text
Given a refusal or a fee dispute,
When it is recorded,
Then the Vendor is told at once with the order reference, the recipient's name, the issue, the actions and
  the review date, and never a telephone number or an OTP,
And an unanswered case is reminded 2, 7 and 12 calendar days into the uninterrupted hold, grouped for the
  Vendor and actionable parcel by parcel,
And the Vendor may ask for a return, confirm a resolution, agree to cover the fee or ask for more time,
And a note that does none of these leaves the matter open,
And reminders stop on an actionable instruction, a resolution or return handling, are never duplicated,
  and a failed one is shown to Ops.
```

**Governs:** R1 closing 1 to 4 · **Surface:** Melarc Vendor, backend · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (task B3), API only (no screen). A Vendor's reminders of one day go as one text, with each parcel listed in its portal. The words are the owner's drafts.*

### `AC-SLICE-002-44` — The 14-day review and one extension

```text
Given a hold unresolved 14 calendar days after it began,
When that day comes,
Then it enters a mandatory Senior Ops review with return recommended,
And no timer creates a Return or a fee, and custody and restrictions are confirmed before a formal Return,
And Senior Ops may approve one further seven-day extension the Vendor asks for, with its reason and expiry,
And at that expiry an unresolved parcel returns for Senior Ops' disposition,
And there is no second extension.
```

**Governs:** R1 closing 5, 6 · **Surface:** Melarc Ops, Melarc Senior Ops, Melarc Vendor · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (tasks B2 and B9), API only (no screen), on the plan's conservative reading: one extension across both clocks, measured from the original review date; a late approval is flagged, and one too late to give any day is refused. From 17 December 2026 a refused parcel given the extension stays refused until both words are recorded, and a change still waiting for Ops stays waiting. Open: whether this and the postponement window's extension are one, and how a late approval's expiry counts (D-02-40).*

*Decided by the owner on 22 December 2026 and built the same day (migration `0262`, contract 5.206.0): the one seven-day extension, a Vendor's request that Senior Ops approves within the hold's own deadlines with its evidence and reason, is for a contact that failed, a wrong number awaiting correction, a pending arrangement or a postponement, **and a refusal or a disputed fee may have the additional waiting time, while its restriction and the duty to escalate stay intact** (the extension reinstates no refusal, settles no fee, releases no custody and starts no run). **It is not given to a parcel that is missing, damaged or under a physical investigation, or to an order the recipient denied** (`extension_physical_hold`, `extension_order_denied`), and that restriction controls whatever other eligible reason the parcel has, whether the parcel is shown as held or as escalated. The server's offer, the locked grant and the screen use this one determination (`melarc.hold_restriction`), the hold's original anchors, the grant limits and the single grant under the order's lock are as they were, and no policy for an individual sender's agreement is added (`extension_needs_vendor`).*

### `AC-SLICE-002-45` — A routine reschedule is applied by rule, inside its window

```text
Given a reschedule to a definite date asked for on the call,
When the date is an operating day of the order's zone within 14 days of the original scheduled date, the price
  is unchanged and no hold stands,
Then the system applies it, keeps the original and every promise, and tells the Vendor,
And the order waits for a new delivery-day confirmation on the new date,
And a later request never restarts the 14 days,
And beyond the window the Vendor must agree and Senior Ops approve one seven-day extension,
And no time of day is asked, promised or recorded: delivery is route-based, a request for a time of day is
  refused (`time_slot_not_offered`), and a recipient who accepts only a set time is held pending an
  agreed place or day, with no miss, refusal, attempt or fee.
```

**Governs:** R2 §2.2, as superseded in its time windows by the owner on 16 December 2026 · **Surface:** Melarc Ops, backend · **Test level:** integration

*Added 14 December 2026; amended 16 December 2026 (no time slots; the window is 14 calendar days from the original date, `delivery_reschedule_window_days`). Built (task B5 and the Batch 5 corrections); the seven-day extension is task B2's.*

*Decided by the owner on 22 December 2026 and built the same day (migration `0263`, contract 5.207.0): **a designated receiver the recipient named may give a routine day as the recipient may.** The same ordinary rule applies to the day a receiver names (an operating day of the zone, inside the window, at the same price, no hold), with no second call to the recipient and no special approval of Ops; the receiver must be a designated, active receiver of this parcel (an unknown answerer, a helper who gave directions or an alternative number alone grants nothing), **the actual speaker is recorded on the call and its agreement** and the promise is revised once with its original and its history kept; a day the rule does not accept is kept as the receiver's and goes to Ops as before, an old pending request is not approved by this change, a financial consequence still needs the appropriate payer's agreement (a receiver cannot impose a charge on the recipient: it agrees to no amount), and the official recipient, the number of the OTP and the authority to pay are unchanged. A receiver may not cancel and may not name another receiver.*

### `AC-SLICE-002-46` — A price change is never applied by rule

```text
Given a change of date or destination that changes the price,
When it is asked for,
Then nothing changes until Ops records the amount, the agreement and the payer through the order-terms change,
And the Vendor consents before its own obligation grows,
And both price versions are kept.
```

**Governs:** R2 §2.3, §2.4 · **Surface:** Melarc Ops, Melarc Senior Ops, Melarc Vendor · **Test level:** integration

*Added 14 December 2026. Built with task B5; not built. A refund needs a payment and is `SLICE-004`'s.*

*The owner's decisions 1 and 7 of 22 December 2026 (contract 5.208.0, migration `0264`): **each payer whose own share rises agrees to it, whatever the change is behind**, an officer's own correction with no call, no day and no request included; a share that is unchanged or reduced asks for nothing. The Vendor's consent is named at the decision, with its channel and who gave it. The recipient's agreement is the one a call carries (the recipient's own word, to exactly this amount, day and place, about the facts in force) or the one an authorised officer **recorded for this change** (`recordOrderTermsAgreement`, `pricing.reprice.request`): the recipient, the amount, the channel as it was (a phone call or WhatsApp, never the one told as the other), the authenticated officer, the database's time and the version of the facts, and nothing attached; it is financial consent only (no call, no attempt, no confirmation of the delivery, and the delivery's own call and code are as they were). A refusal leaves the order, the portions, the notices and the stored answers as they were; a declined request cannot erase the requirement; a later material change (another amount, another request, other facts), and a refusal or a dispute of the price said after the agreement, need the agreement again; and the officer who decides is not the one who made the agreement (the call that carries it, or the record), unless a Platform Admin. A Vendor-funded increase with its consent is as it was.*

*The independent review of PR #158 (23 December 2026, finding 1; contract 5.209.0, migration `0266`): **the payer-correction route is held to the same rule.** A correction leaves the price as it is and moves the fee between the Vendor and the recipient; the payer whose own share rises agrees to it, even where the total does not move. At the decision the approval compares each payer's share now with the share it would give them (the price in force, never the locked one): the Vendor's consent is named with the decision (`vendor_consent`: the channel and who gave it), and the recipient's agreement is the one an authorised officer **recorded for this correction** (`recordPayerCorrectionAgreement`, `pricing.correction.create`, the officer who actually received it: the recipient, the exact amount the approval gives them, the channel as it was, the authenticated officer, the database's time, the version of the recipient's facts and the proposal it was made for). A call's own agreement, which is about a delivery day and a place, does not stand for a correction, and an agreement said by a receiver the recipient named stands for nothing. A refusal (`vendor_consent_required`, `recipient_agreement_required`) leaves the order's portions, its commercial and delivery state and its notices as they were; declining a correction needs nothing; a retry is answered as the first, with one notice for each payer whose own share moved; the officer who decides is not the one who recorded the agreement, unless a Platform Admin; and **what the approval rested on is kept as it stood** (`decision_evidence`, staff only, never worked out again from today's facts, and none invented for a decision made before it was kept). A repricing's own record is kept the same way, and **both routes' facts bind the version of the recipient's facts in force**, so that an officer who read before it moved is asked to read again. Financial consent confirms nothing about the delivery.*

### `AC-SLICE-002-47` — A change of place in one zone at the same price is accepted before dispatch

```text
Given the recipient or a recipient-designated receiver asks for another destination before dispatch,
When it is in the same zone at the same price and the route stays practical,
Then the system accepts it, keeps the original destination and who asked, and shows Ops,
And the confirmation made about the former place no longer counts,
And a directions helper or an unidentified person can never redirect,
And the OTP number and the financial approval rules are unchanged.
```

**Governs:** R2 §2.4 · **Surface:** Melarc Ops, backend · **Test level:** integration

*Added 14 December 2026. Built with task B5 (with B7); not built. Who judges that the route stays practical is open (D-02-41(e)).*

### `AC-SLICE-002-48` — The delivery-morning SMS is mandatory and never proves availability

```text
Given a doorstep parcel due for delivery that day,
When the morning comes,
Then the delivery-morning SMS is attempted automatically before the rider's calls,
And Ops may send it earlier, which replaces the scheduled send,
And a failure is recorded for Ops and never blocks an approval, a receipt or a start,
And a sent or delivered SMS never proves the recipient is available.
```

**Governs:** R1 §1.1, R5 §5.3 · **Surface:** Recipient, backend · **Test level:** integration

*Added 14 December 2026. Built with task B8 (17 December 2026, `pre-delivery-sms.db.test.ts`): the hub's time is the owner's to set (no default), an officer may send it earlier (`sendPreDeliverySms`), the words are drafts, and the calls are not gated on the send (what became of it is the record's `morning_notice`). It covers a pending stop of today's draft run (released or not), as recommended and open for the owner (D-02-53).*

### `AC-SLICE-002-69` — A routine missed call tells the Vendor nothing

```text
Given eight parcels of one Vendor whose first delivery-day call went unanswered,
When six of their recipients confirm later that day and two are kept from going out,
Then the Vendor is told of those two only, once each, when that outcome is known, in the portal,
And nothing is sent for a parcel whose later call succeeded,
And each notice names the order reference and the recipient and never a telephone number or an OTP.
```

**Governs:** R5 §5.1 and its example · **Surface:** Melarc Vendor, backend · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (tasks B3 and B9; the eight-parcel case in `holding-area-cases.db.test.ts`), API only (no screen). The notice goes when the day ends (the plan's proposal; D-02-50(b) open).*

### `AC-SLICE-002-70` — Assistance and immediate notices go by the sender's channel

```text
Given a parcel not reached on a second consecutive unsuccessful eligible service day,
  or a refusal, a fee dispute or an order denied,
When the Vendor or sender must be told,
Then a registered Vendor is told in the portal and by SMS, and an individual sender by an SMS that explains
  the issue, Ops following up by telephone where needed,
And eligible service days are counted apart from attempts, and a day Melarc failed to call never counts,
And a failed send alters neither the call nor the notice.
```

**Governs:** R5 §5.1, R1 §1.4 and closing 1 · **Surface:** Melarc Vendor, backend · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (task B3 with B9), API only (no screen). Each channel is retried on its own (a proposed control, D-02-50(i)). Open: a wrong number's first-day SMS and a sender's reminders (D-02-50(c), (e)).*

### `AC-SLICE-002-71` — Ops acts at once on an instruction received outside the app

```text
Given an instruction from a registered Vendor or an individual sender by WhatsApp, telephone or SMS,
When authorised Ops records it against the right parcel,
Then Ops may apply it at once, with no callback and no written confirmation,
And the record keeps the channel, who gave it, the officer and the order,
And a replacement of the official number resets the confirmation and withdraws a live approval,
And an alternative contact or a directions helper leaves the official number unchanged,
And a reply alone changes nothing, and only the official number receives an OTP,
And an instruction is applied once, and only while it is current.
```

**Governs:** R5 §5.1, §5.2 · **Surface:** Melarc Ops, Melarc Vendor · **Test level:** integration

*Added 14 December 2026. Built 16 December 2026 (task B3 with B4 and B7), API only (no screen). The record's controls are proposed (D-02-51); the residual risk of a replacement given by voice is the owner's to accept.*

### `AC-SLICE-002-72` — The morning SMS states the exact fee the recipient owes

```text
Given a doorstep parcel due for delivery that day,
When its delivery-morning SMS is judged at the moment of sending,
Then it goes once for that parcel and delivery day,
And it states the exact outstanding delivery fee the recipient owes: the recipient's own portion less
  confirmed payments, never the sender's share,
And where nothing is owed it says no delivery fee is due,
And where the amount cannot be resolved it is not sent and Ops is shown the issue,
And it carries no payment method, telephone number, OTP or link, and creates no collection record.
```

**Governs:** R5 §5.3 · **Surface:** Recipient, backend · **Test level:** integration

*Added 14 December 2026. Built with task B8 (17 December 2026): the recipient's own portion in force (no collection exists to take from it until `SLICE-004`); a waiting payer correction or change of terms leaves the amount unresolved. The words are the owner's drafts; which parcels it covers is open (D-02-53(a)).*

### `AC-SLICE-002-73` — The optional heads-up goes once, in an enabled zone

```text
Given an eligible parcel received at the hub with a confirmed future batch delivery date,
  in a zone where management has enabled heads-up messages,
When the date is confirmed,
Then the system sends one advance notice with the commitment's date, an agreed premium date included,
  and never a date inferred from the destination,
And a later change of date does not repeat it,
And a wait of more than 24 hours alone does not trigger it,
And in a disabled zone nothing is sent,
And neither zone setting affects the delivery-morning SMS.
```

**Governs:** R5 §5.3 · **Surface:** Recipient, backend · **Test level:** integration

*Added 14 December 2026. Built with task B8 (17 December 2026): eligible is a received, cleared parcel held by nothing, promised for a later batch day (or an agreed premium day) of a corridor area, in a zone set `true` (`heads_up_sms_zone`); a daily area has no batch day, so its zones send none (the ambiguous case stays off, D-02-52). A real send also waits for the legal basis (`OQ-028`, held as `LEGAL_BASIS_PENDING`).*

### `AC-SLICE-002-74` — The queue opens on Needs Ops

```text
Given pre-dispatch calls and holds across the runs of the officer's hub, unassigned orders included,
When Ops opens the recipient calls,
Then it opens on Needs Ops, with All and a filter by run,
And each view is a filter of one list, whose count is of distinct orders and is never summed across views,
And a search by name, order reference or exact number finds a record within the permitted hub and shows
  every order that shares a number, masked,
And the list shows no full telephone number,
And returning from an order keeps the officer's view, filters and place.
```

**Governs:** R6 §6.2 · **Surface:** Melarc Ops · **Test level:** integration

*Added 14 December 2026. The read and the search are built (task B10, 17 December 2026: `recipient-confirmation-queue.db.test.ts`); keeping the officer's view, filters and place on return is the screen's (E2).*

## 14. Open questions blocking this feature

| ID| What it blocks here| Type|
|---|---|---|
| —| **No call ceiling exists**. `MSC-DEC-230`'s two escalation exits are reached by **Ops judgement** that the avenues are exhausted — `escalateRecipientConfirmation` — never by a count.| —|
| `OQ-048`| The telephony or SMS provider. The call is a human act, but attempt logging and any supporting message need one| `EXTERNAL_INPUT`|
| ~~`OQ-003`~~| **Closed for this feature** by `MSC-DEC-230` — the queue has two exits. What remains in `OQ-003` is refusal and unavailability **at the door**, which belongs to `SLICE-003`| —|
| D-02-29| Whether `MSC-DEC-384`'s three live calls still hold for a parcel carried unanswered| `SLICE-003`|
| D-02-40| Whether the review's extension and the postponement window's are one; how a late approval's expiry counts (tasks B2, B9)| `DECISION_NEEDED`|
| D-02-41(e)| Who judges that a same-zone change keeps the route practical (task B5)| `DECISION_NEEDED`|
| D-02-50(b), (c), (e)| When the first-day notice goes; a wrong number's SMS; a sender's reminders (task B3)| `DECISION_NEEDED`|
| D-02-51(e)| The risk of a replacement number given by voice (before the door's handover of a replaced number)| the owner's acceptance|
| D-02-52(c), D-02-53(a), (i)| What makes a batch day; which parcels the morning SMS covers and when calls open (task B8)| `DECISION_NEEDED`|
| D-02-54| The form of Ops's reason for a conditional carry (task D1)| `DECISION_NEEDED`|

**`OQ-003` bit here and no longer does.** Escalation used to put an order in front of a human with no defined choices; `MSC-DEC-230` gave the queue two exits on 21 August. **A queue whose exits are unspecified is where orders accumulate**, and nobody notices, because each individual order looks like it is being handled.

## 15. What this feature still owes its slice

| Owed| Blocks which DoR area| Owner|
|---|---|---|
| Telephony and notification provider| **E — launch, not specification**| `OQ-048`|
| The words of every new message, the rounds' numbers as settings, and the open decisions of §14| The tasks of the plan that build them| the owner|

**`OQ-048` is `EXTERNAL_INPUT`: it gates launch**, as it has since before Gate C C1.9. The words and the open decisions gate the tasks that need them ([the plan §9](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md#9-owner-decisions)).


## 16. Build status — *honest, per surface*

| Surface| Status| Gap|
|---|---|---|
| Melarc Ops| 🟡 API and screens built; the screens are not accepted| **Built (tasks B1, B4, B6):** the list and its filters, the record, an attempt, the delivery-day facts, who is calling and the takeover; and, 16 December 2026 (tasks B2, B3, B9), the holding area, follow-ups, escalation, the one extension, reinstatement, recorded instructions and a parcel’s exception view. Since 17 December 2026 (task B8), the officer's early send of the morning SMS and its status on the record; since 20 December 2026 (Batch 12, finding A), an officer's follow-up call on a hold that names nothing. **The screens (tasks B10 and E2: the queue and the call, the held parcels and the escalations) are built and not accepted**|
| Melarc Vendor| 🟡 API only| **Built (task B3):** notices, submissions, hold instructions and the parcel’s exception view; the Vendor's app is `SLICE-015`'s|
| Melarc Rider| 🟡 API only| **Built (tasks B1, B6, C4):** the calls of a released run, each card, the delivery-day call, who is calling and the callback after a removal; the app is `SLICE-016`'s. Screen family L at [rider-android.md](../../surfaces/rider-android.md)|
| Recipient channel| 🟡 drafts| **Built (task B8):** the delivery-morning SMS and the optional heads-up, decided by the delivery worker and sent by the notification lane; their words are drafts, so no real provider is asked (`OQ-048`, `OQ-028`)|

## 17. Related

- **Siblings:** [delivery-run-build](delivery-run-build.md) · [atomic-dispatch](atomic-dispatch.md)
- **Surfaces:** [ops-portal.md](../../surfaces/ops-portal.md) · [recipient-channel.md](../../surfaces/recipient-channel.md)
- **Slice:** `SLICE-002` in [IMPLEMENTATION_PLAN.md](../../delivery/IMPLEMENTATION_PLAN.md)
- **Build order and evidence:** [the plan](../../delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md) and [the acceptance record](../../delivery/planning/SLICE-002-ACCEPTANCE.md)
