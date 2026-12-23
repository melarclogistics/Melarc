# Observability and recovery runbooks

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.33 (cleaned edition)
> **Date:** 4 October 2026
> **Owns:** what is measured, what alerts, and the ordered steps taken when something breaks
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../PROJECT_MASTER_SPECIFICATION.md) §40.3, §40.4, §40.6, §42.8, §42.5
> **Authority:** Technical design implements the retained product requirements; it does not redefine product behavior.

## 1. Scope and the constraint that binds hardest

§40.6 assigns *"observability/alerts… restore-test cadence, exact performance percentiles"* to this document and adds the constraint that governs every line of it:

> *"They must **preserve the confirmed targets rather than weaken them silently**."*

**That sentence exists because this is the document where weakening happens.** An availability target measured over a convenient window, a percentile quoted at p50 instead of p95, a restore test scheduled annually — each looks like operational realism and each is a product decision taken by an architecture document, which §42.7 forbids.

**`OQ-068` was exactly that, and it was caught and then decided.** [DEPLOYMENT_AND_ENVIRONMENTS.md](DEPLOYMENT_AND_ENVIRONMENTS.md) §2 argued availability should be measured over operating hours rather than the calendar, which **relaxes §42.8's approved 99.5% monthly**. It was registered rather than applied — and **`MSC-DEC-256` approved the relaxation on 26 August**, with `MSC-DEC-257` setting the window at **Monday–Saturday 07:00–18:00 `Africa/Accra`**. **The Product Owner took it, not an architecture document**, which is the whole point of registering it.

**Planned maintenance inside the operating window counts as downtime**. The window leaves 132 hours a week free for maintenance, so a maintenance exclusion would buy nothing and cost the one property that makes the figure honest.

## 2. What is measured

### 2.1 The four signals that decide whether Melarc is working

Not server metrics. These are the ones where a fault means parcels stop moving.

| Signal| Why it is first-class|
|---|---|
| **Interactive response time**, p95| §40.3's targets apply to *"normal connected interactions"*. A rider at a door is one|
| **Queue oldest-message age**| Depth of zero with a stuck consumer looks exactly like a healthy idle queue. **Age is the signal; depth is the decoration**|
| **Provider success rate** — SMS, transactional email, mobile money| Melarc's OTP, credential-message and payment paths run through them, and §26.4 makes the provider authoritative for payment success|
| **Dead-letter depth**| §42.5: failed jobs must be *"visible and recoverable"*. A dead-letter queue nobody watches is neither|

### 2.2 Business signals, because a green infrastructure dashboard can sit above a broken operation

| Signal| The failure it catches| Source|
|---|---|---|
| Orders in `PAYMENT_REQUIRED` with no payment attempt, ageing| The commercial gate closed on a vendor and nobody noticed| §36.11|
| **Runs financially open past their workday**| **Cash collected and never reconciled** (§26.3)| [state-machines.md](../contracts/state-machines.md) §16|
| Failed pickups approaching the 24-hour backstop| The backstop sweep is not running| `MSC-DEC-237`|
| Confirmation escalation queue depth| §24.2's queue is filling faster than Ops empties it| `MSC-DEC-230`|
| Handshake **SMS-fallback ratio**| `MSC-DEC-198`'s only control is that persistent fallback use stays visible| §5.1, `audit.md`|
| Enhanced-audit event rate by type| A discretionary override becoming routine — the `MSC-DEC-197` pattern's sole mitigation| §38.5|

**The ratio is plotted from `pickup_handshake_outcomes_total{outcome}`** (`PORTAL_ACCEPTED`, `SMS_FALLBACK_REQUESTED`, `OPS_OVERRIDE`, written when the handshake is closed): the share of `SMS_FALLBACK_REQUESTED` over the three together, per day and per hub in the dashboard of the day. It has no alert of its own (the Product Owner sets no threshold for it); a rising share is the signal, read by Senior Ops. **The failure backstop is a critical scheduled job**: a worker that is alive and has completed no run in 30 minutes pages at SEV-2 (*Scheduled jobs*, §3.2), and the failed-run condition is the narrower SEV-3 above it.

**The last two are controls, not curiosities.** These discretionary paths are safe only when their frequency is observable. **If nothing plots the ratio, the safeguard does not exist operationally.** This document therefore requires those controls to be measurable rather than merely described.

### 2.3 What is never measured into a log

- **OTP and handshake code values** (§20.4). The audit records that validation occurred, never the material.
- **Session tokens** ([domain-model.md](../contracts/domain-model.md) §6.8).
- **Credentials, PINs, vendor secrets** — hashed, never retrievable.
- **Recipient personal data beyond the minimum** the transaction requires (§19.9, §38.2).

**A trace or an error report is a log.** The most common leak is not a `logger.info` — it is an exception payload containing the whole request body on the path that handles the OTP.

**Gate B makes that observation an obligation**. **Operational logs and traces are not the `AuditEvent` ledger**, and redaction is central rather than per-call-site — a rule enforced at each call site is enforced at review level, which [engineering-standards.md](../standards/engineering-standards.md) §2 ranks lowest.

**Redacted everywhere, in every sink:** `Authorization` · `Cookie` · `Set-Cookie` · `X-CSRF-Token` · passwords · PINs · TOTP values and seeds · `SetupGrant` tokens · `RecoveryRequest` tokens · Vendor device credentials · Session credentials · **signed Evidence URLs** · provider secrets · and sensitive authentication, payment and evidence request bodies.

**The sinks are the part that gets missed:** application logs, **worker** logs, **reverse-proxy** logs, **traces and APM**, and **exception reporting**. A reverse proxy logging a query string and an APM span carrying request attributes are both outside whatever the application's own logger was taught.

**A signed Evidence URL is a bearer capability, so logging one grants the object to whoever reads the log**. It is the one item on the list that is not merely a disclosure — it is an access grant with a timer on it.

**Test redaction on failure paths, not only successful ones.** This section already names the exception payload as the likeliest leak, and a redaction test that exercises only `200` responses never reaches the handler that leaks.

## 3. Alerting

**An alert is a thing someone does something about.** Everything else is a dashboard.

| Alert| Condition| Response|
|---|---|---|
| **Provider down**| SMS, email or payment success rate collapses. Every provider rejection or timeout recorded by a credential delivery job counts toward the SMS and email rates, **including the `requestCredentialRecovery` jobs whose outcome is never shown to the caller** ([SECURITY_DESIGN.md](SECURITY_DESIGN.md) §13.9a)| §4.1 runbook. **Deliveries in progress do not simply stop** — `MSC-DEC-326`'s Ops-assisted verification fallback completes the handover where the recipient is present|
| **Queue stalled**| Oldest-message age exceeds its threshold below| §4.2 runbook|
| **Text messages** *(30 October 2026)*| The notification lane's work for people (`SLICE-001`, S1.12): the oldest **due** text or outbox envelope is older than **5 minutes** for 15 minutes (a person is waiting to be told); an envelope goes to the **dead letter** (an event no message answers, or a relay that gave up: an act whose messages were never made); a relay ends in `SCOPE_MISMATCH` (an envelope and its aggregate disagree about scope: a security signal, and nothing was sent); or the provider **refuses, gives no answer or gives up** on more than **10%** of at least **20** texts in 15 minutes. Counters and gauges carry no identifier ([BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) §3.7)| §4.1 runbook, **if the failing channel carries the business texts**. A text that gave up is not replayed: it is stale after six hours, and Ops tells the person by phone from the message log. A `SCOPE_MISMATCH` is a finding to read before anything is done, never to retry|
| **Failure backstop** *(12 November 2026)*| The lane of the delivery worker that escalates a pickup failure left undecided beyond its hub's `stale_failure_backstop_hours` ([BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) §3.5; `SLICE-001`, S1.28, the Product Owner's decision D-A1 of 11 November 2026): a hub has a failure waiting and **its threshold is missing or unusable** (the lane cannot judge it, escalates nothing there, and must never do so silently); or **no check has run to its end for 30 minutes** while some failed (the database is away, or the lane's grant is missing). Counters and gauges carry no identifier| §4.3 runbook, step 3. A threshold is set in the hub's configuration (`stale_failure_backstop_hours`, a whole number of hours from 1 to 8760); until it is, Ops works the decision queue by hand, and what aged past the window is reviewed. Severity SEV-3 is this task's reading, for the Product Owner to confirm|
| **Delivery day end** *(16 December 2026)*| The lane of the delivery worker that expires the drafts of a delivery day that has ended and rolls their parcels forward (`SLICE-002`; [BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) §3): **two checks missed** (no check has completed or failed for 30 minutes while the worker is up: it checks every 15), **three failed checks in a row** (a check that raised, or that left a run it could not expire; one clean check ends it), or a hub whose `delivery_operating_day_end` is **missing or unusable** while a draft waits there, or whose hold settings are unusable while it holds parcels. A lane that is both failing and stopped is told once, as missed. **A part of the lane** (the recipient's texts, the drafts, the holding clock) **that completed no run in 30 minutes while it was starved of time or failing** (`delivery_day_end_parts_total`; provisional, 21 December 2026). The end of the day is refused at eligibility, approval and receipt whether or not the lane runs| §4.3 runbook, step 5. The alerts clear by themselves at the first clean check, or once the hub's value is set. A part that stalls is §4.3g, step 4|
| **Delivery loads** *(21 December 2026)*| The approval, the receipt, the reports against and the recall of a delivery run's load (`SLICE-002`; **every figure and severity of this row is provisional: a launch default of this task's reading, for the Product Owner to confirm and telemetry to recalibrate, never in a direction that relaxes a Product target**): **five or more** approvals refused in 15 minutes (the database's own judgement working; a rate of it is a plan or a screen that keeps meeting a blocker); **a receipt refused** because the approval was no longer true (the approval is ended and the rider holds a load nobody approved); **three or more assisted receipts** in an hour (an officer's, on the rider's own word: the rider's app is not reaching the API); **a report against a load** (a parcel missing, unexpected or damaged: it bars the approval or the start until an officer resolves it); **a recall opened**; and, at SEV-2, **a recall that recorded a gap for Senior Ops or held a parcel as not recovered**. Counters carry no identifier| §4.3g runbook. SEV-3 (SEV-2 for the last) and every figure are provisional. **A parcel that is missing stays held and accountable, and no step releases it.** The age of a report that stays open and of a hold is a state read from the run and from `listHeldParcels`, not a series (§4.3g, steps 3 and 8)|
| **Delivery notices** *(21 December 2026)*| The notices of the delivery day (`SLICE-002`; **provisional, as the row above**): **three or more** failed in 15 minutes (a reminder, a held parcel's notice or a recipient's text that the provider refused or whose schedule ended); **a recipient's delivery-morning text failed**; **a morning text withheld** because the amount it would state cannot be resolved; **a text that is never sent twice with an unknown outcome** (`UNCERTAIN`: it may have been sent, and is not sent again); or **a hub that sends no morning text** because it has set no morning time, or a time, a switch or a zone value that is not usable. A zone with no heads-up value is a series for the eye and no alert: unset is the normal state until the owner sets one. Counters and gauges carry no identifier| §4.3g runbook, steps 5 to 7. SEV-3 and every figure are provisional. **An uncertain send is never repeated blindly**: the message log is read first, and the person is told by phone|
| **Evidence scanner** *(12 November 2026)*| The malicious-content check an uploaded object must pass before a record of evidence is stored ([SECURITY_DESIGN.md](SECURITY_DESIGN.md) §14.18b; `SLICE-001`, Run A2, the Product Owner's decision D-A6): a rider tried to complete evidence and **no scanner is configured** (production started without one); or **scans could not be made for 15 minutes** and none was clean in that time (the daemon is down or unreachable, or refuses the stream). The check fails closed: while either holds, nothing is stored and every completion is the fixed `503`. **Two more, added on 13 November 2026 (Run B, the Product Owner's decision D-B3):** **any** scan that flagged a file (the platform refused it, removed its object and wrote the enhanced event `pickup.evidence.flagged`), and **any** flagged object that could not be removed (it may still be in the bucket). Counters carry no identifier| §4.3b runbook. While there is no scanner, Ops lets a stop's count through without photos, one stop at a time (`authoriseParcelPhotoException`). Severity SEV-2 (a blocked flow) is this task's reading, recorded for the Product Owner|
| **Vendor administration** *(3 December 2026)*| The acts of vendor administration (`SLICE-008`, S8.30) failing in ways the officer who made them does not see: **five or more** decisions on vendor records refused in 15 minutes because the record had changed since it was read (a screen may be showing an old record; two officers who act at once make one refusal and are not this); **a suspension that held no item** (a vendor with an order in flight is then not protected, and a person looks); **an escalation of a held parcel refused** because a notice the rule requires could not be recorded (the item stays held and nobody was told); or **an email recorded and not delivered** because email is not set up (a deployment that sends real texts and has no email provider; today, the notice of an escalation to a vendor that registered no phone). **The setup link of an approved vendor that is never delivered** is the *Credential delivery* row's dead letter and the *Provider down* row's, and is not counted twice. Counters carry no identifier| §4.3e runbook. Severity SEV-3 and the figure of five were approved by the Product Owner on 6 December 2026 as launch defaults that telemetry recalibrates (`SLICE-008` D-08-04). A decision refused as stale is **never repaired in place**: the officer reads the record again and decides again|
| **Identity administration** *(5 December 2026)*| The acts that decide who may work (`SLICE-009`, S9.33: a rider's onboarding and standing, a staff member's standing and a staff member's bundle change) failing in ways the officer who made them does not see: **five or more** decisions refused in 15 minutes because the record had changed since it was read (a screen may be showing an old record; two officers who act at once make one refusal and are not this); **an offboarding of a bootstrap administrator refused** for want of two qualifying successors (the administrator stays active and nothing was changed); or **an act that ends a person's access and failed operationally** (a suspension, an offboarding, a rider made unavailable or the approval of a bundle change that did not complete), told by what is known of it: **known to have rolled back: the person keeps the access it was to end** until the act is made again and succeeds, or **its commit's outcome not known: the act may have succeeded**, and the person's standing and sessions are read before it is repeated. **An act that succeeded and left a session usable** is the fifth condition (D-09-23, built 8 December 2026): **a session that nothing ended, of a person who is not active or issued from a bundle the person no longer holds** (a staff member or a rider whose status is not `ACTIVE`, a suspended vendor account, a staff member whose bundle was changed), read by the delivery worker at every scrape. Every act that ends access ends all the person's sessions, so the figures are zero in a working platform and **any one is a page**, whichever act or path left it. **A sign-in refused because the person's standing forbids it is counted and not paged** (the refusal is the rule working, and the volume is a person's). Counters and gauges carry no identifier| §4.3f runbook. Severity SEV-3 for the first two conditions, SEV-2 for the third and the fourth, and the figure of five, were confirmed by the Product Owner on 6 December 2026; SEV-2 at any value above zero for the fifth (D-09-23) is the design the Product Owner approved on 7 December 2026. **A session that outlived its person is ended at once**, by `revokeSession`, and the act that left it is found (§4.3f, step 5); **the figure of five is the service's** (the refusals every API process counted, added: three counted by one process and two by another are five). A decision refused as stale is **never repaired in place**: the officer reads the record again and decides again. **An act known to have rolled back is made again at once, and one whose outcome is not known is read first**, and until it succeeds the person's sessions are read and, where need be, ended by `revokeSession`|
| **Credential delivery** *(8 October 2026)*| The oldest due `CredentialDeliveryJob` is older than the *Queue* thresholds below (it is a blocking queue: a principal is waiting for a link); a job **fails terminally** — a credential message that will not be sent is a security-sensitive dead letter; or leases **expire without an outcome** (a worker crashed or is too slow). Counters and gauges carry no identifier ([SECURITY_DESIGN.md](SECURITY_DESIGN.md) §13.9a)| §4.1 runbook. The redemption records stay valid until they expire and the issuer can re-issue, so the response is to restore the channel or the worker and re-issue, never to deliver by another route|
| **Dead letters accumulating**| Depth rises over a window| Triage by business anchor ([BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) §2)|
| **Cash unreconciled past workday**| Business signal §2.2| Hub contact. **Money is outstanding**|
| **Scheduled job did not run**| Statement issue, backstop sweep, session expiry| §4.3 runbook|
| **Attestation trust data aging** *(Gate PD-3R1)*| The Android attestation revocation list that a verifier instance holds is **older than 12 hours** (SEV-3), or **older than 24 hours**, or the accepted roots cannot be loaded (SEV-2: new rider enrolment and replacement are failing closed). **Measured per verifier instance**, from the held list's fetch time — or from process start when none is held — and **evaluated on the oldest instance** ([SECURITY_DESIGN.md](SECURITY_DESIGN.md) §15.2.2)| **Owner: the Backend Engineer.** §4.3a runbook — **not §4.3**, because the loader is not a scheduled job. **At SEV-2, tell Senior Ops**: a rider's enrolment or replacement is blocked and the handset is told to try again shortly, while sign-in and every live session are unaffected|
| **Backup did not complete**| §40.4 requires verification, not just execution| §4.4 runbook|
| **Audit archive or checkpoint failed**| The immutable mirror is asynchronous and **must be monitored**| Investigate before the gap widens. **An unmonitored asynchronous mirror is an absent control**, because nothing else reports that it stopped|
| **Enhanced-audit write failed closed**| An enhanced-audit action was refused because its audit record could not be durably written| The action did **not** happen. Treat as an operational block, not a logging fault|
| **Rate limit binding on operational work**| `RATE_LIMITED` returned to an authenticated staff Session on operational endpoints — hub intake counting above all| **Investigate before loosening anything.** `MSC-DEC-386` ruled no intake exemption necessary **on `MSC-DEC-369`’s launch volumes**, which are planning assumptions rather than ceilings. **This alert is the mechanism by which that ruling is revisited**: if it fires, the arithmetic behind it has stopped holding and the exemption question reopens on evidence rather than on speculation|

**Counters that carry no alert yet** (Product decision, 8 October 2026). `RATE_LIMITED` refusals are counted per bucket and per cause — a bucket's ceiling, or hash admission being full ([SECURITY_DESIGN.md](SECURITY_DESIGN.md) §13.4c) — as a low-cardinality counter whose labels carry no identifier, email, phone number, token or resource id. The benchmark task proposes an alert on the hash-admission counter with its capacity values; until it does, an admission refusal is a counter and a request-log entry. A limiter that cannot count every live row of a key, because rows are live under a key version it does not hold, refuses to decide (fail closed, as for an unavailable store) and counts the refusal in `rate_limiter_key_incompatible_total`, which has no label: it is how an operator learns that a key rotation was done out of order (the new version written before every instance held it, or the old one retired while rows under it still counted), and the versions concerned are in the instance's log by number, never in a metric. The recovery requests that write no audit event ([audit.md](../contracts/audit.md) §5.4, `auth.recovery.requested`) are counted by `credential_recovery_requests_excluded_total`, whose single label is the outcome (`UNKNOWN_OR_INELIGIBLE`, `RATE_LIMITED`, `REJECTED`) and which never carries what was typed, a token or a destination. **A sign-in refused because the person's standing forbids it** is counted by `identity_sign_in_refused_for_standing_total{principal,standing}` (`SLICE-009`, S9.33; its values are in the identity administration series below) and carries **no alert**: the refusal is the rule working, and the volume is a person's and not a fault. §4.3f, step 4 says how to read it.

**The credential-delivery worker's counters** (S0.18; the alerts that read them are S0.68's, `alert-rules.ts`). `credential_delivery_attempts_total` counts each answer of a provider to a credential message by channel and result (`ACCEPTED`, `UNKNOWN`, `REJECTED`, `DESTINATION_NOT_ALLOWED`; `UNKNOWN` being a timeout, a lost acknowledgement or a temporary refusal), which is what the *Provider down* row reads as the success rate of each channel. `credential_delivery_jobs_failed_total` counts a job that fails terminally by its non-secret outcome class (`REJECTED`, `DESTINATION_NOT_ALLOWED`, `SCHEDULE_EXHAUSTED`, `PAYLOAD_UNREADABLE`), which is the *Credential delivery* row's dead letter. `credential_delivery_jobs_deferred_total` counts a claim that ended before any provider was asked, because the worker did not hold the key, envelope or layout version of the payload (`PAYLOAD_NOT_HELD`) or could not confirm the redemption record (`REDEMPTION_UNCONFIRMED`): the message is live and waits, and a rate of these says that a worker is incompatible with the queue or the reader is failing, which no provider rate shows. **A deferral is recorded only when the worker can confirm that it could not ask a provider**; such a claim does not spend one of the sends the schedule allows, and a claim whose outcome is uncertain (a late or lost answer, a lease that ended with no outcome, a crash) is counted as a send, because it may have sent. The wait after a deferral is bounded (30 seconds doubling to 10 minutes, with jitter) and **the job is not deferred for ever**: it ends when its credential does or when it is cancelled, whichever comes first, and its payload is erased then. A worker with no redemption reader built claims nothing and so spends nothing of any queued message. A deferral that persists is visible without a secret, in this counter by reason and in the job's non-secret `outcome_class` and `deferred_claims`; never in the destination or the token. `credential_delivery_leases_expired_total` counts a lease taken over because its holder left no outcome, or that ended on a job whose credential then ended, which is that row's third condition. None carries an identifier, a destination or a token; which job is in the worker's log by job id and never in a metric. The *oldest due job* is a gauge of the queue, `credential_delivery_oldest_due_age_seconds` (S0.68): the seconds since the oldest message that is due (one a claim would take now) was queued, retries included, read from the queue each time the worker's private metrics endpoint is read, zero when none is due, with no label. The rules of the *Credential delivery*, *Provider down* and *Attestation trust data aging* rows are written as a typed list held to §3.2 by a test (`apps/api/src/platform/metrics/alert-rules.ts`); the severity of an expired lease, which this row does not state, is read as SEV-3 there and is the Product Owner's to confirm.

**The notification lane's series** (`SLICE-001`, S1.12e; the worker's private metrics endpoint serves them beside the credential ones, and none carries an identifier). `notification_relay_total{outcome}` counts each outbox envelope the lane relayed (`MATERIALISED`, `NOTHING_TO_SEND`), gave back (`RETRY`) or dead-lettered (`SCOPE_MISMATCH`, `UNKNOWN_EVENT`, `SCHEDULE_EXHAUSTED`); **a `SCOPE_MISMATCH` is the security signal of SECURITY_DESIGN.md §14.7 step 8 and a single one is a finding**, and the worker's log says so in words. `notification_sends_total{result}` counts the attempts to send a business text or email (`SENT`, `RETRY`, `REJECTED`, `SCHEDULE_EXHAUSTED`, and `UNCERTAIN` for a recipient's text whose outcome is unknown and is never re-sent), `notification_suppressed_total{reason}` the texts held back and never sent (`KILL_SWITCH`, `NUMBER_LIMIT`, `DAY_LIMIT`, `WINDOW_LIMIT`, `DESTINATION_NOT_ALLOWED`, `DESTINATION_REFUSED`, `NO_DESTINATION`, `OVERTAKEN`, `WORDING_NOT_APPROVED`, `CHANNEL_NOT_AVAILABLE`, `AMOUNT_UNRESOLVED`, `LEGAL_BASIS_PENDING`), and `notification_receipts_total{result}` the network's word on the texts the provider took (`DELIVERED`, `FAILED`). **An email is carried by the capture sender, or by the email provider (Resend) where one is set up (since 6 December 2026)**: a worker that sends real texts and has no email provider holds an email back as `CHANNEL_NOT_AVAILABLE` and never hands it to the text provider, which is how an environment with no email service shows that a notice (today, the notice of an escalated held parcel to a vendor that registered only an email; SLICE-008, S8.23) was recorded and not delivered, and **an email counts in none of the day's text limits**. `notification_oldest_due_age_seconds` is the age of the oldest work that is due and not done, an envelope, a text or an email; a lane that has stopped, or a provider that is down, shows as this growing. `notification_dead_envelopes` is the number of outbox envelopes in the dead letter, waiting for a person: an act whose messages were never made, which writes no notification and so is not in the message log, and which the counter above shows only until the worker restarts; the worker's log names each by its envelope id. **The alerts on them are the *Text messages* row of the table above and of §3.2** (thresholds decided by the Product Owner on 30 October 2026), coded in `alert-rules.ts`; which tool evaluates them and where a page goes stays release gate G3's. **`notification_dead_envelopes` is a gauge for the eye and not an alert**: no operation yet retires a dead envelope (the table's guard keeps a dead one as it is), so an alert on "above zero" would fire for ever after the first; the alerts read the counters, which say a dead letter is **new**.

**The failure backstop's series** (`SLICE-001`, S1.28; the worker's private metrics endpoint serves them beside the others, and none carries an identifier). `pickup_backstop_runs_total{outcome}` counts each check of the lane (`CHECKED`: it ran to its end, whether or not it escalated anything; `FAILED`: it raised), `pickup_backstop_escalations_total` the requests it escalated (the request, the hub and the wait are in the audit event `pickup.request.escalated` and not in a metric), and `pickup_backstop_unusable_hubs` is the **worker's health for this lane**: the number of hubs the latest check could not judge because their `stale_failure_backstop_hours` is missing or unusable while a failure waits there. It is a gauge read from the lane's memory when the endpoint is read, and it is **absent until a check has run to its end**, so that a lane that has not looked yet is not read as one that looked and found nothing. The worker's log names the hubs, at error level, on every check that finds one. **The alerts on them are the *Failure backstop* row of the table above and of §3.2**, coded in `alert-rules.ts`.

**The day-end lane's series** (`SLICE-002`, task C5; the worker's private metrics endpoint serves them beside the others, and none carries an identifier). `delivery_day_end_runs_total{outcome}` counts each check (`CHECKED`: it ran to its end, whether or not it expired anything; `FAILED`: it raised), `delivery_day_end_expired_total` the drafts it cancelled, `delivery_day_end_rolled_total` the parcels it moved to another day and `delivery_day_end_run_failures_total` the runs it could not expire inside a check (each is left whole and tried again at the next one: **a count that keeps rising is the lane's failure**); which run, hub and parcels are in the audit event `dispatch.run.expired` and not in a metric. `delivery_day_end_unjudged_hubs` is the lane's health: the hubs the latest check could not judge because their `delivery_operating_day_end` is missing or not a time while a draft of a day not after today waits there, or because one of their hold settings (`hold_review_days`, `hold_persistent_failure_days`, `hold_reminder_days`) is unusable while they hold parcels; it is absent until a check has run to its end. **The holding area's clock** (the lane's second act) keeps its place in the database (`recipient_hold_clock`): a check takes pages after the last parcel it reached, tries again what another writer held, and starts over at the end, so a backlog larger than one check (two thousand parcels) is reached by the next; a page it could not process counts in `delivery_day_end_run_failures_total`. **The recipient's texts** keep their place too (`recipient_notice_clock`, migration `0236`): a page looks at no more than two hundred parcels, whether or not a text is decided for them, and a run takes at most ten pages. The lane's three acts take turns: one that got no time in a run goes first in the next, so a slow or busy one never starves another. **The alerts on them are the *Delivery day end* row of the table above and of §3.2** (the owner's decision of 16 December 2026: two missed checks or three failed checks in a row, with recovery and no duplicate), coded in `alert-rules.ts`.

**The delivery day's series** (`SLICE-002`, Batch 12, Part E; the API's private metrics endpoint serves the counters of the acts, from the approvals to the holding area's writes, and the delivery worker's serves the notices, the lane's parts, the holding clock's moves, the lane's gauge and the four state gauges; none carries an identifier, a number, a name, a note or free text). **A count is made once, after the transaction that made it has committed, and for an outcome the act made**: a replay of a stored answer, a retry told the first answer, a session that no longer reaches what the answer names, an act that rolled back and a policy restart count nothing, and **an act whose commit outcome is not known counts nothing** (it may have committed: the answer is a `500` with its own text, and the run is read before anything is repeated). `delivery_run_approvals_total{result}` counts an approval as `APPROVED`, `REFUSED` (committed with its attempt and its enhanced event) or `WITHDRAWN`, and `delivery_run_approval_refusals_total{check}` the checks a refusal named, **once each** (`run`, `discrepancy`, `day`, `rider`, `motorcycle`, `payment`, `parcel`, `hold`, `change`, `call`, `carry`, `other`: the families of the rules of the database's judgement, held to the text of the migrations by `dispatch-signals.test.ts`, so that a rule added to it cannot go uncounted). `delivery_run_receipts_total{method,result}` counts the receipt, the commit of a dispatch, by who made it (`RIDER`, `OPS_ASSISTED`) and as `RECEIVED` or `REFUSED`, and `delivery_run_assisted_receipts_total{reason,confirmation}` the officer's, by the reason (`CONNECTIVITY_LOSS`, `TEMPORARY_TECHNICAL_PROBLEM`) and how the rider's word reached the officer (`IN_PERSON`, `PHONE_CALL`); **a receipt that already stands, answered again, counts nothing**. `delivery_run_recalls_total{event}` counts what a call to the recall did (`OPENED`, `COMPLETED`, `ESCALATED`, `HELD_AS_NOT_RECOVERED`), and a call that records nothing new counts nothing. `delivery_load_discrepancies_reported_total{kind,stage}` counts the rider's reports (`MISSING`, `UNEXPECTED`, `DAMAGED`, `OTHER`; `BEFORE_RECEIPT`, `AFTER_RECEIPT`) and `delivery_load_discrepancies_resolved_total{resolution}` an officer's resolutions (`REMOVED_AND_HELD`, `ISOLATED_FOR_SENIOR`, `IDENTIFIED_RETURNED`, `IDENTIFIED_TO_ADD`, `RETURN_VERIFIED`, `ADDED`, `NOTED`, `VERIFIED`). `recipient_calls_total{actor,outcome}` counts the calls written to a recipient before dispatch, **by who made them** (`RIDER`, `OPS`) and what each recorded (`confirmed`, `reschedule`, `address_correction`, `unreachable`, and `superseded` for a call whose facts had moved, which is kept and told `409`): an attempt, never a parcel. `delivery_hold_acts_total{act}` counts the writes of the holding area (`FOLLOW_UP`, `ESCALATION`, `EXTENSION`, `REINSTATEMENT`, `VENDOR_ASSISTANCE`, `VENDOR_INSTRUCTION`, `CONTACT_INSTRUCTION`). **The notices are the worker's, and a draft is told apart from a message that left**: `delivery_notices_total{notice,channel,stage}` counts each notice (`ORDER_CHANGED`, `PARCEL_HELD`, `ASSISTANCE`, `ISSUE_VENDOR`, `ISSUE_SENDER`, `REMINDER_VENDOR`, `REMINDER_SENDER`, `SENDER_HELP`, `MORNING_TEXT`, `HEADS_UP`) by its channel (`SMS`, `EMAIL`, `FEED`) and by where it is: `DECIDED` (the day-end lane decided a recipient's text and wrote its envelope), `QUEUED` or `PUBLISHED` (the relay wrote the text, or the feed entry, which is visible at once), `SENT` (the provider took it), `FAILED` (it was refused, or the schedule ended), `UNCERTAIN` (the answer was lost, and a message that is never sent twice is not sent again) and `DELIVERED` or `NOT_DELIVERED` (the network's word); `delivery_notices_withheld_total{notice,reason}` counts one held back and never sent, by the reason the message log shows (`AMOUNT_UNRESOLVED` among them: the morning text withheld because its amount cannot be resolved). `delivery_day_end_parts_total{part,outcome}` counts each part of a run of the day-end lane (`NOTICES`, `DRAFTS`, `CLOCK`) as `DONE`, `BUSY` (another worker holds its place), `NO_TIME` (the run's budget was spent first) or `FAILED`; `delivery_hold_clock_parcels_total{result}` what the holding area's clock did to the parcels of each page (`REQUEUED`, `NOTICE_DECIDED`, `REVIEW_PLACED`, `UNJUDGED`: the moments a hold crosses its ages); and `delivery_recipient_texts_unjudged{cause}` is the lane's memory of what its latest check of the recipient's texts could not judge (`HUB_NOT_SET`, `HUB_UNUSABLE`, `ZONE_NOT_SET`), absent until a check has looked. **The four states are gauges, read at every scrape** (SLICE-002, the owner's decision 6 of 22 December 2026, migration `0265`; §4.3h): `delivery_cases_outstanding{state}` is the number of cases outstanding, `delivery_cases_oldest_age_seconds{state}` the age in whole seconds of the oldest that can be dated (**absent**, never zero, where none can) and `delivery_cases_without_age{state}` the number that cannot be dated, for `state` in `HELD` (the parcels the holding area lists), `APPROVED_NOT_RECEIVED` (a load approved and never received), `REPORT_OPEN` (a report of a load left open) and `NOT_RECOVERED` (a parcel held as missing). The worker's endpoint asks **one read-only function** at each scrape (`melarc.delivery_cases_outstanding`), through a capability whose grant set holds that `EXECUTE` and no table, in a read-only transaction bounded by a statement timeout; a read that fails makes the endpoint answer `503` and is never a zero, and no label is anything but the state. **What is not a series:** an alert or a threshold on them (none is set: the Product Owner sets them), the reading of one hub, one run or one parcel (the officer's own lookup of §4.3h, which finds the case a gauge counts), and anything collected inside a business write. They are read through the API as §4.3g says (`listHeldParcels` gives `age_days`, `review_on` and `custody` of each hold, and the run gives its blockers and its reports) and, once an alert has cleared or the process that counted has restarted, **by the lookup of §4.3h, which stays as the recovery instructions**: a gauge says how many and for how long, the lookup says which. **The alerts on them are the *Delivery loads* and *Delivery notices* rows of the table above and of §3.2, and the last condition of the *Delivery day end* row, coded in `alert-rules.ts`; every one is provisional.**

**The evidence scanner's series** (Run A2, D-A6; the API's private metrics endpoint serves them, and none carries an identifier). `evidence_scans_total{outcome}` counts each object the malicious-content check was asked about: `CLEAN` (the record may be stored), `FLAGGED` (a signature matched: the file is refused and its object removed), `UNAVAILABLE` (the scanner did not answer, or answered what it should not: the record stays `PENDING_UPLOAD` and the call is retried) and `NOT_CONFIGURED` (no scanner is configured, so no evidence can be stored). `evidence_object_removals_total{outcome}` counts the removal of a flagged object from the store (`REMOVED`, `FAILED`: a flagged object that could not be removed stays until the bucket's lifecycle rule takes it, and the record is refused all the same). Which record, and which signature, is the process's log and never a metric. A flagged file is counted and not paged: it is the rider's handset, not the platform, that sent it, and a pattern of them is read from the counter.

**The vendor administration series** (`SLICE-008`, S8.30; the API's private metrics endpoint serves them, and none carries an identifier). `vendor_decision_conflicts_total{act}` counts a decision on a vendor's record that was refused because the record had changed since the officer read it, or was no longer in the state the decision needs (`STATE_CONFLICT`, which is how the contract answers both), by the act (`APPLICATION`, `ALLOWANCE`, `SUSPENSION`, `REACTIVATION`, `TERMINATION`, `HELD_ITEM`, `ESCALATION`); **a refusal by a rule of the act, a return that is not available or a termination with an item still held, is not counted here**. `vendor_suspensions_total{result}` counts each suspension once it has committed, as `HELD_ITEMS` (one item for each order of the vendor not yet over) or `HELD_NOTHING`. `vendor_escalations_refused_total{rule}` counts an escalation refused for want of a notice that is part of the rule, by the rule the database gave (`vendor_no_contact`, `recipient_no_number`, `notice_not_recorded`, and `OTHER`): the item is as it was and nobody was told. **The alerts on them are the *Vendor administration* row of the table above and of §3.2**, coded in `alert-rules.ts`; its fourth rule reads `notification_suppressed_total{reason="CHANNEL_NOT_AVAILABLE"}`, which the notification lane's series above already count. **A setup link that was not delivered after an approval has no series of its own**: it is a credential message, counted by `credential_delivery_jobs_failed_total` and alerted by the *Credential delivery* row, and the rehearsal of this slice shows it for a vendor's approval (§4.3e, step 5).

**The identity administration series** (`SLICE-009`, S9.33; the API's private metrics endpoint serves them, and none carries an identifier, a name, a note or a reason). `identity_decision_conflicts_total{act}` counts a decision that was refused because the record had changed since the officer read it, or was no longer in the state the act needs (`STATE_CONFLICT` with **no rule**, which is how the contract answers both: a stale version, a person who is no longer active, a proposal that was decided or replaced, an offboarding made stale by the completion of a recovery), by the act (`RIDER_DECISION`, `RIDER_AVAILABILITY`, `RIDER_SUSPENSION`, `RIDER_REACTIVATION`, `RIDER_OFFBOARDING`, `STAFF_SUSPENSION`, `STAFF_REACTIVATION`, `STAFF_OFFBOARDING`, `BUNDLE_PROPOSAL`, `BUNDLE_DECISION`); **a refusal by a rule of the act is not counted here** (an act on oneself, the last active Platform Admin, a bootstrap administrator's missing successors, the maker-checker rule, the authority the target needs). `staff_offboarding_refused_total{rule}` counts the offboarding of a bootstrap administrator refused for want of two qualifying successors, by the first of the five conditions that fewer than two candidates meet (`bootstrap_successor_not_approved`, `bootstrap_successor_no_credential`, `bootstrap_successor_no_active_factor`, `bootstrap_successor_not_ready`, `bootstrap_successor_no_sign_in`, and `OTHER`): the administrator stays active and nothing was changed. `identity_access_removals_failed_total{act,outcome}` counts an act that exists to **end someone's access** and **failed operationally** (an unexpected error, a lock or transaction timeout, an audit write that could not commit, a request whose time ran out), by the act that ends it (`RIDER_AVAILABILITY` for a status other than `ACTIVE`, `RIDER_SUSPENSION`, `RIDER_OFFBOARDING`, `STAFF_SUSPENSION`, `STAFF_OFFBOARDING`, and `BUNDLE_DECISION` when it approves) **and by what is known of the outcome**: `ROLLED_BACK` (the transaction is known to have rolled back, so the person keeps the access they were to lose) and `UNKNOWN` (the commit was in flight when the connection ended or the request's budget ran out, so **the act may have succeeded**); one count for each failed call. A refusal by a rule (an `ApiException` of a `4xx`) is not such a failure and is not counted here. **What this counts is the act that did not complete. It does not see an act that completed and left a session usable, because that act raises nothing** (the review of 6 December 2026, finding 7: an earlier reading of this paragraph said that the failure that can really happen is the act that did not complete, which claimed more than the counter measures). **That second failure is defined and held as follows.** *Definition*: after an access-ending act succeeds, **every session the person held when it began, and any issued before it committed, is unusable** (a request that presents its credential is answered `SESSION_INVALID`), and **a person who held none stays valid** (the act succeeds, nothing is ended and nothing is reported). *Where it is held*: by the tests of `access-removal-postcondition.db.test.ts`, which read the person's live sessions from the database before the act (as the administrator, independently of the code that ends them), present every credential they hold afterwards and require `SESSION_INVALID`, for each of the six acts, for a person who holds several sessions and for one who holds none. *Where it is held in production* (D-09-23: decided by the Product Owner on 6 December 2026, the plan approved on 7 December 2026 with the vendor accounts included, built on 8 December 2026): **the session standing check** of the delivery worker, read at every read of the worker's private metrics endpoint. One read-only function, `melarc.sessions_outliving_access` (migration `0181`), under a capability of its own (`session_standing_check`: the grant set `melarc_worker_cap_session_standing_check`, whose one privilege is the function's `EXECUTE`), counts **the sessions nothing has ended of a person who is not `ACTIVE`** (a staff member or a rider by their status, a vendor account by its status, which is what a vendor's sign-in judges and a suspension sets) and **the staff sessions nothing has ended that were issued from a bundle other than the one the person holds now**, and answers four counts and nothing of a person. They are served as the gauges `identity_sessions_outliving_standing{principal}` (`STAFF`, `RIDER`, `VENDOR`) and `identity_sessions_outliving_bundle` at every read, and a read that fails makes the endpoint answer `503`, never a zero. **Each must be zero**: every access-ending act ends all the person's unended sessions in its own transaction, and a session is issued only to a person who is `ACTIVE`, under the bundle they hold, with their row locked. A session is counted while nothing has ended it, **whether or not its time has passed**: an act ends every one, so one it skipped is the defect either way, and the count needs no setting of a session's life. The rules `identity_session_outlives_standing` and `identity_session_outlives_bundle` (SEV-2) fire at any value above zero at the latest reading. The check reads through policies of its own, as the owner, and not through the row-level policy that could have hidden the session from the act, which is why it is not a check inside the act's transaction. Its coverage is the six acts and every other way a session could outlive its person's standing or bundle; it does not see a session that is usable by a person who is `ACTIVE` on the bundle they hold, which is the authority the person is meant to have. `identity_sign_in_refused_for_standing_total{principal,standing}` counts a sign-in refused because the person's standing forbids it (`principal` `STAFF` or `RIDER`; `standing` `PENDING_APPROVAL`, `REJECTED`, `INACTIVE`, `TEMPORARILY_UNAVAILABLE`, `SUSPENDED` or `OFFBOARDED`): a staff member's sign-in counts it where the person's status is judged, before any password is looked at, and a rider's only after the registered handset's valid signature, and **both are answered exactly as before** (`INVALID_CREDENTIALS`, the same work, no further query). **The alerts on the first three counters and on the two gauges are the *Identity administration* row of the table above and of §3.2**, coded in `alert-rules.ts`; **the fourth counter carries no alert**, for the reason given with the counters that carry none.

**The provider row is the one that was wrong, and it was wrong in the direction that stops parcels.** It read *"OTP failure blocks deliveries in progress"* — true until 29 August, when `MSC-DEC-326` authorised the Ops-assisted verification fallback. **An SMS outage is recoverable where the recipient is present**, and an alert that tells an operator otherwise drives exactly the improvisation §4.1 exists to prevent.

### 3.1 Severity and acknowledgement

`MSC-DEC-370`. **An alert with no severity is a preference about who gets woken up.**

| Severity| What it means| Acknowledgement|
|---|---|---|
| **SEV-1 — Critical**| Core service unavailable · data-integrity risk · cross-scope security failure · unsafe payment or custody state · **RPO breached · RTO breached · recovery position compromised**| **≤10 minutes**, with continuous incident ownership until stabilised|
| **SEV-2 — High**| Major sustained degradation · a queue blocking business operations · critical provider outage · failed daily backup · sustained p95 breach · a financial or security dead letter| **≤30 minutes**|
| **SEV-3 — Warning**| A developing degradation or capacity condition that has **not yet** broken the Product SLO| **≤4 operating hours**|

### 3.2 The provisional launch thresholds

**These exist now, and telemetry recalibrates them.** They are technical launch defaults under `MSC-DEC-217` and **may not be recalibrated in a direction that relaxes a Product target.**

| Domain| SEV-3| SEV-2| SEV-1|
|---|---|---|---|
| **Performance**| p95 above **80% of its target** for 30 minutes| normal p95 **>3s for 10 continuous minutes**, or critical-write p95 **>5s for 10 continuous minutes** — each **only once the window holds enough observations** (§3.2a)| —|
| **Queue**| oldest message **>2 minutes** for 15 minutes| blocking or operational oldest **>10 minutes**, or soft/bulk oldest **>30 minutes**| queue failure creates an unsafe money or custody state, or prevents all active core work|
| **Provider**| failure rate **>5%** for 15 minutes across **at least 20 attempts**| success rate **<80%** for 10 minutes across **at least 20 attempts**, or **five consecutive failures** regardless of volume| provider failure **together with** the absence or failure of the approved Melarc fallback leaves a business-critical flow unsafe|
| **Backup and recovery**| —| the daily backup fails, or the **latest verified recoverable point** is older than **20 hours**| the verified recoverable point reaches or exceeds **24 hours**|
| **Scheduled jobs**| —| a critical scheduled job **>15 minutes late** with no documented reason| —|
| **Attestation trust data**| the verifier instance's list is **older than 12 hours**| the verifier instance's list is **older than 24 hours**, or the accepted roots cannot be loaded — enrolment and replacement fail closed (`503` `TRUST_DATA_UNAVAILABLE`)| —|
| **Business texts**| the oldest due text or envelope **>5 minutes** for 15 minutes; a new dead-lettered envelope; refusals, unanswered attempts and exhausted schedules **>10%** of the sends in 15 minutes across **at least 20 attempts**| a relay ending in `SCOPE_MISMATCH`, until triaged (a security dead letter)| —|
| **Failure backstop**| a hub has a failure waiting and its `stale_failure_backstop_hours` is missing or unusable; **no check has completed for 30 minutes** while some failed| —| —|
| **Delivery day end**| a hub whose end of day is missing or unusable while a draft waits, or whose hold settings are unusable while it holds parcels; **a part of the lane that completed no run in 30 minutes while starved of time or failing** *(provisional)*| two checks missed (30 minutes with no check), or three failed checks in a row| —|
| **Delivery loads** *(provisional)*| **five or more** approvals refused in 15 minutes; **any** receipt refused; **three or more** assisted receipts in an hour; **any** report against a load; **any** recall opened. **Each figure is the service's**| **any** recall that recorded a gap for Senior Ops or held a parcel as not recovered, in 15 minutes| —|
| **Delivery notices** *(provisional)*| **three or more** notices failed in 15 minutes; **any** recipient's morning text failed; **any** morning text withheld for its amount; **any** text that is never sent twice with an unknown outcome; **a hub that sends no morning text** at the latest reading| —| —|
| **Evidence scanner**| —| a scan refused because **no scanner is configured**; scans unavailable for **15 minutes** with **none clean** in that time; **any** scan that flagged a file; **any** flagged object that could not be removed| —|
| **Dead letters**| —| **any** financial or security-sensitive dead letter, until triaged| —|
| **Pickup and hub**| a rider’s hub handover **refused** in the last 15 minutes (any); **three or more** stored evidence objects refused in 15 minutes (not the declared size, checksum, type or kind of file); **ten or more** abandoned evidence captures expired in an hour| —| —|
| **Vendor administration**| **five or more** decisions on vendor records refused as stale in 15 minutes; **any** suspension that held no item; **any** escalation refused for want of a notice; **any** email recorded and not delivered. **Each figure is the service's**: what every process counted, added, and a process that has said nothing for the window counted nothing in it (`SLICE-008` D-08-15 (3), built 7 December 2026)| —| —|
| **Identity administration**| **five or more** decisions on riders, staff members or bundle changes refused as stale in 15 minutes; **any** offboarding of a bootstrap administrator refused for want of two qualifying successors| **any** act that ends a person's access and failed operationally in 15 minutes, **known to have rolled back** (the person keeps the access it was to end) or **with a commit outcome not known** (the act may have succeeded); **any** session that nothing ended of a person who is not active, or of a staff member under a bundle the person no longer holds, at the latest reading (D-09-23)| —|

### 3.2a What counts as enough traffic to evaluate a percentage — D-R1

**A percentile computed from four requests is not a percentile**, and an alert that fires on one is an alert people turn off. Gate D's thresholds said *"with sufficient traffic"* and *"on a meaningful sample"* — correct in intent and not executable, because two engineers can implement them differently and both be right.

| Evaluation| Minimum in the window|
|---|---|
| **Normal-action p95**| **100 completed observations**|
| **Critical-write p95**| **30 completed observations**|
| **Provider percentage thresholds**| **20 provider attempts**|

**Below the minimum, do not claim percentage-based compliance or failure.** An unstable percentile is not evidence in either direction — it may not be reported as a breach, and it may not be reported as compliance either. **What continues to run below the minimum:** absolute-error signals, the **five-consecutive-failure** provider tripwire, and the external synthetic probes §5 of the availability contract already requires. **The consecutive-failure rule is deliberately volume-free**, which is what makes it the right control for a quiet window: five failures in a row is evidence at any traffic level.

**For release and load testing**, generate enough traffic to compute a stable p95 for **every operation and class being asserted** — a target asserted over too few observations has not been tested, whatever the report says.

**These are evaluation minimums, not Product commitments.** They govern when Melarc is willing to draw a conclusion from its own telemetry; they change no approved target, and §42.8's figures are unaffected.

**The provider SEV-1 is deliberately conditional, and it is the row that would have been written wrongly.** An SMS outage alone is a SEV-2 provider outage, not a SEV-1: `MSC-DEC-326`'s fallback is authoritative and the ordinary contact and failure workflow continues where the recipient is absent. **SEV-1 requires Melarc's own approved fallback to be missing or broken too** — which is also the rule that decides whether an outage counts against Melarc's availability at all.

**Two rows above stay threshold-free by construction** and always did: a checkpoint either wrote or it did not, and an enhanced-audit action either committed its record or was refused. **A binary condition needs no figure.**

**The circularity is closed, and it was the reason these were missing.** `OQ-095` said thresholds would be *"set from the first month after launch"* — under which the first month of live operation, the period a new system is likeliest to fail, runs **with no alerting at all**. It also made the question uncloseable by construction: the data that would set the thresholds could only be gathered by running without them.

## 4. Recovery runbooks

§42.7 asks for *"observability **and recovery** runbooks"*. Each is ordered, and each ends with a state that is verifiable rather than assumed.

### 4.1 A provider is down

1. **Confirm the scope** — one channel or both. Payment and SMS may share a provider.
2. **If SMS is down:** deliveries in progress **do not simply stop** *(Gate C C1.2, `MSC-DEC-326`)*. **Recipient present:** the Rider requests the **Ops-assisted verification fallback**, Ops performs an approved alternative verification and authorises the handover — the delivery completes. **Recipient absent or unreachable:** no fallback, and the ordinary contact and failure workflow continues. **There is no global OTP bypass mode**, and no configuration switch turns verification off for a hub or a day: every fallback is one Ops decision on one order, audited with actor, method and outcome.
3. **If payment is down:** cash remains an approved channel (§26.2). Recipients who intended mobile money may pay cash; the custody path absorbs it.
4. **Notification jobs dead-letter rather than spin** ([BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) §3.2 — provider rejection is not retried).
5. **On recovery, replay from the dead-letter queue.** Idempotency keys make double-sending impossible.
6. **Verify** that oldest-message age returns to baseline. A drained queue with a stuck consumer drains no further.

**If the failing channel carries the business texts** (the confirmation to an ad-hoc sender and, later, the handshake code and the others of `SLICE-001`, S1.12) the *Text messages* alerts fire, and: (1) read **Messages** in the Ops Portal for the last hours: a text shows `SENT`, `DELIVERED`, `RETRYABLE`, `FAILED` or `SUPPRESSED` with the reason, and the number only masked; (2) a message the provider refused (`FAILED`, with its closed word) is final, one whose answers could not be read waits on the schedule of six tries and then gives up, and **neither is replayed**: a confirmation stale after six hours is noise, so Ops tells the person by phone; (3) restore the channel (credit, credentials, the controlled window, the kill switch `sms_enabled`), after which the next texts go; (4) a `SCOPE_MISMATCH` or a dead envelope is read before it is acted on: the worker's log names the envelope id, and the act it came from is found from it. The daily limits count what may have left, so a provider that took texts and lost its answers has used up places of the day.

**If the failing channel carries credential messages** — setup grants, recovery links, re-enrolment links (`SECURITY_DESIGN.md` §13.9a) — **step 5 does not apply as written**. Those messages are `CredentialDeliveryJob` rows that retry on the bounded schedule, cut off at the link's expiry, and then fail terminally; a terminal failure is **not replayed from a dead-letter queue**, because the link it carried would have expired and replaying would deliver a dead link. The redemption record is untouched by the failure and expires on its own, so the response is to **restore the channel and issue again**: the officer re-issues the grant or link, and a person whose recovery message failed simply asks again (the request was `202` either way, so nothing was disclosed). A job whose provider accepted the message but whose acknowledgement was lost is retried with the same link and deduplication identifier, so the recipient may receive one message twice and never a different link. The *Provider down* and *Credential delivery* alerts count these outcomes, **including the ones nobody was told about**, which is why they can fire on recovery requests alone. Sign-in, live sessions and every operation are unaffected. A vendor’s setup link after an approval is this case (§4.3e, step 5).

**Step 2 is the one that will be argued with during an incident.** The pressure to hand over parcels without an OTP will be real and immediate. **It is not this document's call** — §25.1 is approved product behaviour, and an architecture runbook authorising a bypass is precisely what §42.7 forbids.

### 4.2 A queue is stalled

1. Distinguish **stalled** (age rising, depth flat) from **backed up** (both rising). Different faults.
2. Stalled → consumers. Backed up → capacity or a slow downstream.
3. **Check whether the blocked job class is soft-fail or blocking** (§31.1). A stalled vendor-milestone queue is a service degradation; **a stalled OTP queue blocks the ordinary OTP path and materially degrades delivery operations** — Ops workload rises, **eligible recipient-present deliveries may still complete through the approved Ops-assisted fallback** (`MSC-DEC-326`, §4.1), and those that cannot satisfy its conditions stay blocked until the queue recovers. **It is a serious operational incident and it is not every delivery stopped**, which is the same distinction §3 draws for the provider alert.
4. Drain or scale, then verify by **age**, never by depth.

### 4.3 A scheduled job did not run

1. Identify the business effect from [BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) §4 — it names what fails for each.
2. **Statement issue missed** → vendors unbilled that week. Re-run; idempotency keys prevent double-issue.
3. **Backstop sweep missed** → failed pickups sat unescalated past 24 hours. Re-run and **review what aged past the window**; the sweep catches them but their SLA is gone. The *Failure backstop* alert says which: a hub whose `stale_failure_backstop_hours` is missing or not a whole number of hours from 1 to 8760 is **not judged** (the worker's log names the hub, and `pickup_backstop_unusable_hubs` is above zero), so set the value, and the next check (every 15 minutes) escalates what has waited beyond it; a lane that completes no check is a database or grant fault, read from the worker's log (`pickup_backstop_runs_total{outcome="FAILED"}`).
4. **Session expiry missed** → expired sessions stay marked `ACTIVE` in the table, **but every request already refuses them**, because validity is decided at request time (`SECURITY_DESIGN.md` §13.3a). Re-run the housekeeping; it is a retention gap and not an access-control breach unless a request was found to accept an expired session, which is a defect.
5. **Day-end lane missed or failing** → drafts of an ended day still stand and their parcels are not moved to the next day. Nothing is dispatched past the end of a day (approval, receipt and eligibility refuse by themselves), so what is owed is the roll-forward: read the worker's log (`delivery_day_end_runs_total{outcome="FAILED"}` is a database or grant fault; `delivery_day_end_run_failures_total` names runs left whole), restore it and let the next check clear the backlog; a draft is not edited by hand to force it. For an unjudged hub set its `delivery_operating_day_end` (`HH:MM`, Africa/Accra) or the hold setting the log names. The holding clock's place is read with `select after_order_id, retry_order_ids, cycle_started_at, cycle_completed_at from recipient_hold_clock`; it needs no hand edit (the next check continues from it). A part of the lane that is starved of time or fails while the lane checks (`delivery_day_end_parts_total`) is §4.3g, step 4.

### 4.3a Attestation trust data is ageing *(Gate PD-3R2)*

`SECURITY_DESIGN.md` §15.2.2. **The loader is each verifier instance's own (the private verifier service of §15.2.3), not a scheduled job**, so §4.3's *identify the business effect and re-run* has nothing to re-run, and the alert's own condition is the whole trigger.

1. **Read the age gauge and the failure counter per verifier instance** (`attestation_trust_data_age_seconds`, `attestation_trust_data_load_failures_total`) **and the unavailability counter by cause** (`attestation_verifier_unavailable_total{cause}`, the six closed causes of `SECURITY_DESIGN.md` §15.2.3: stale data, no data, unloadable roots, an unreachable, timed-out or overloaded verifier). **One instance old and the rest fresh** is that instance's egress or process; **every instance old** is the source or the network.
2. **Check egress** from the verifier service to Google's published endpoint, **and that what it returns parses and is not empty** — a fetched list that fails its schema is discarded and counted as a failure, so a reachable source can still leave the age growing.
3. **If the accepted roots cannot be loaded**, the cause is configuration, and it is SEV-2 whatever the age: production refuses to start with the set empty, so look first at what changed in the deployment.
4. **Do not restart an instance while the source is unreachable.** A restart loses the held copy, and the instance then refuses enrolment until its first load succeeds — the price of keeping nothing on disk, stated at `SECURITY_DESIGN.md` §15.2.2.
5. **At SEV-2, tell Senior Ops.** The handset is told to try again shortly, **the grant is still good** and nothing needs reissuing; **sign-in, live sessions and every operation are unaffected**, so no rider who is already working is stopped.
6. **Verify by the gauge**: it falls to near zero on every instance after a load and stays under the 6-hour cadence. A completed enrolment in Staging confirms the path end to end.

**No step relaxes the maximum age or bypasses the check.** It decides which handsets may be enrolled; an architecture runbook that authorises a bypass is what §42.7 forbids, and the figure moves only by the configuration change `SECURITY_DESIGN.md` §15.2.2 describes.

### 4.3b The evidence scanner cannot be reached or is not configured *(Run A2, D-A6)*

`SECURITY_DESIGN.md` §14.18b. **The check is part of the call that stores a record, not a scheduled job**, so §4.3's *re-run* has nothing to re-run: the riders' phones retry the completion themselves, and a record that is not completed before its upload window ends is uploaded again under a fresh instruction (the photo is not retaken).

1. **Read the counter by outcome** (`evidence_scans_total{outcome}`): `NOT_CONFIGURED` means production started without `EVIDENCE_SCANNER`; `UNAVAILABLE` with no `CLEAN` means the daemon is down, unreachable or refusing the stream.
2. **`NOT_CONFIGURED`** is configuration: set `EVIDENCE_SCANNER=clamav` with the daemon's host, port and timeout (DEPLOYMENT_AND_ENVIRONMENTS.md §12.5) and restart the API. Nothing was stored unscanned and nothing needs repair.
3. **`UNAVAILABLE`**: check that the ClamAV service is running, has the memory it needs (at least 3 GiB, 4 preferred), has loaded its signatures (`freshclam` has run) and is reachable from the API on a private route; check that its `StreamMaxLength` is above `evidence_upload_max_bytes` (a reply of `INSTREAM size limit exceeded` makes every large file unavailable, and the counter does not say why: the daemon's log does). Check too that `AlertExceedsMax yes` and `AlertEncrypted yes` are set and that `MaxScanSize` and `MaxFileSize` are each at least `evidence_upload_max_bytes` (DEPLOYMENT_AND_ENVIRONMENTS.md §12.4): with `no` the daemon answers clean for a file it scanned only in part, and with `yes` and limits that are too small it flags an ordinary photograph, which is a `FLAGGED` count and not an `UNAVAILABLE` one.
4. **While the scanner is away, nothing is stored and no check is skipped.** A rider's count waits for its photos to be stored, so tell Senior Ops: Ops lets a stop's count through without photos, one stop at a time, as a recorded exception (`authoriseParcelPhotoException`, D-A10).
5. **Verify by the counter**: `CLEAN` grows again, and a completed photo in Staging confirms the path end to end (the smoke command of the plan's section 7.5 does the same against a scanner).
6. **`FLAGGED`, the alert for any scan that flagged a file (D-B3):** not an outage, the scanner doing its work. The platform refused the file (`VALIDATION_FAILED`, rule `malicious_content`), removed its object and wrote the enhanced event `pickup.evidence.flagged` (the record, the rider, the stop and the signature's name, never the object's key: audit.md §5.1). Find the event, look at whose handset sent it and tell Senior Ops and the security owner: a handset that sends malware may be compromised. A signature that names a heuristic (`Heuristics.Encrypted.PDF`, `Heuristics.Limits.Exceeded`) points at the daemon's configuration (step 3) and not at an attack.
7. **`evidence_object_removals_total{outcome="FAILED"}`, the alert for any flagged object that could not be removed (D-B3):** the refusal stood, but the object may still be in the bucket. Remove it with the bucket's own tools, or let the lifecycle rule take it (the event's `object_removed` is `false` for each such upload), and check that the store is reachable and its credential valid (§4.3).

**No step stores a record without a verdict, adds a bypass or lowers the check.** A runbook that authorises either is what §42.7 forbids; the stand-in scanner is refused in production for the same reason.

### 4.3c A hub handover was refused or an intake is stuck *(S1.53, F-31)*

`hub_handover_refusals_total{reason}` rose, or an intake has waited at the hub with nobody working it. **A handover is the rider's act of giving custody of a run to the hub**, so a refusal is told to the office at once and the run is not forgotten.

1. **Read the reason.** `STATE_CONFLICT` (the run was already handed over, completed or is not the rider's: look at the run's page and its custody record before anything is repeated), `MANIFEST_NOT_STARTED` and `NOT_ASSIGNED_RIDER` (the rider is not the holder of that run now: a custody handover may be open), `VALIDATION_FAILED` (the rider's form is not one the API takes: the count, the time or the note), `PERMISSION_DENIED` (the session is not a rider's). `OTHER` is every other refusal: read the API's log by the correlation identifier.
2. **Phone the rider.** The handover is retried by the rider's handset under the same key, and a handover that was accepted is answered the same again: nothing needs repairing when it was accepted. A handover that was never accepted leaves the run `IN_PROGRESS` with its stops closed and no intake at the hub.
3. **A stuck intake** is read from `/receiving-runs` and `/missing-parcels` (`AWAITING_COUNT`, `ITEMIZING`, or a check-in held by a lock whose holder has left: the lock is the officer's own and lapses by itself, `hub_intake_lock_ttl`). Ask the officer who holds it, take the lock over with the reason the screen asks for, and finish the count. **Nothing here edits the count or deletes an intake.**
4. **An offline-sync failure** (a handset that worked a run with no network and could not hand it over) belongs to the Rider app (SLICE-016): there is no such failure to read until it is built, and this runbook says so rather than inventing a step.
5. **Verify** that the run is `COMPLETED`, that each collected request has its intake, and that `hub_handover_refusals_total` stops rising.

### 4.3d Evidence uploads are refused or abandoned *(S1.53, F-31)*

`evidence_uploads_refused_total{rule}` or `evidence_uploads_expired_total` rose. **The scan is §4.3b's; this is what the platform judges before and after it, and what a rider never completed.**

1. **`rule`**: `missing` (the object is not in the store when the rider says it is: the upload failed or went to the wrong address), `byte_size` and `checksum` (the file is not the one declared: a truncated or changed upload), `content_type` (the store holds another type than the declared one), `signature` (the bytes are not the kind of file declared). **One handset sending several** is that handset, its connection or its app; **many handsets at once** is the store or its CORS rule (DEPLOYMENT_AND_ENVIRONMENTS.md).
2. **Abandoned captures** are marked `EXPIRED` by the evidence sweep once their window has passed, and kept (the sweep deletes nothing). A rise is riders who took a photo and never completed it: look for a store that is slow or unreachable, an upload authorization shorter than the connection allows (`evidence_upload_window_minutes`), or a handset that lost its session.
3. **The rider repeats the photo; nothing is repaired in place.** A record that expired is uploaded again under a fresh instruction, and a count waits for its photos or Ops lets the stop through without them, one stop at a time, as a recorded exception.
4. **Verify** that `evidence_scans_total{outcome="CLEAN"}` grows again and the refusals stop.

### 4.3e A vendor administration act was refused, or a suspension held nothing *(SLICE-008, S8.30)*

One of `vendor_decision_conflicts_total{act}`, `vendor_suspensions_total{result="HELD_NOTHING"}`, `vendor_escalations_refused_total{rule}` or `notification_suppressed_total{reason="CHANNEL_NOT_AVAILABLE"}` rose, or a vendor was approved and never received its setup link. **None of these acts is a scheduled job, so §4.3's *re-run* has nothing to re-run**: each is an officer's act, refused or recorded as the rules say, and nothing here is repaired in place.

1. **Decisions refused as stale (`act`).** Two officers acting on one record make one refusal, and that is the rule working: the record is decided once, and the other officer is told `STATE_CONFLICT` and reads it again. **Five or more in 15 minutes** is a screen that shows an old record (a page that does not refresh, or a tab that kept an old version): ask the officers which act it was, read the record again, and look in the audit for the event that moved it (`vendor.organization.approved` or `.rejected`, `vendor.suspension.created` or `.lifted`, `vendor.organization.terminated`, `vendor.allowance.enabled` or `.disabled`, `vendor.held_parcel.decided` or `.escalated`). The refusal changed nothing.
2. **A suspension that held nothing.** The vendor had no order that was not yet over at that moment, so there was nothing to hold; the suspension itself stands (the vendor cannot sign in, and every session of theirs ended). **If the vendor has an order in flight, that is a defect and not a hold nobody made:** do not lift the suspension and suspend again to see whether it holds more; tell Senior Ops and the Backend Engineer, with the event `vendor.suspension.created` (its `items_held` is the count) and the orders' states. **Only orders are held** (D-08-01): a pickup request that has no order yet is not.
3. **An escalation refused for want of a notice (`rule`).** The item stays `HELD` and nothing was changed. `vendor_no_contact`: the vendor has no business phone a text can go to and no business email, and no operation corrects a vendor's business contact yet, so the escalation waits and Senior Ops and the Backend Engineer are told. `recipient_no_number`: the recipient must be told, because a delivery attempt had begun, and has no number a text can go to; correct the order's recipient with `correctOrderRecipient` where that operation's rules allow, then escalate again. `notice_not_recorded` and `OTHER`: read the API's log by the correlation identifier of the refusal.
4. **An email recorded and not delivered.** The worker sends real texts and has no email provider set up (Resend: [DEVELOPMENT.md](../DEVELOPMENT.md#5-run-the-applications) §5 locally, [DEPLOYMENT_AND_ENVIRONMENTS.md](DEPLOYMENT_AND_ENVIRONMENTS.md) for a deployment), so the lane holds an email back as `CHANNEL_NOT_AVAILABLE` and never hands it to the text provider. **The escalation stood and its notice to the vendor was recorded, so the vendor has not been told:** tell the vendor by phone, and set up the email provider. The message log shows the notice as `SUPPRESSED`, with its reason.
5. **A vendor was approved and never received the setup link.** The approval wrote the grant and queued its message in one transaction, and **a provider's later failure is the delivery job's outcome and never the approval's** (`CREDENTIAL_DELIVERY_FAILED` is a refusal at the approval, for a channel the vendor never registered, and writes nothing). The *Credential delivery* and *Provider down* alerts are this failure's alerts, and §4.1's credential paragraph is its response: **restore the channel, then re-issue the setup link** (`reissueVendorCredentialSetup`), and never deliver it by another route.
6. **Verify** that the counter stops rising and that the item is decided or escalated as the officers meant; for a setup link, that the vendor account's `credential_established` (`getVendorAccount`) is true once the vendor has set its secret.

**No step edits an item, a hold or an organisation outside its own operation, and none lifts a suspension to make a hold again.**

### 4.3f An identity administration act was refused as stale or failed, or a retirement was refused for want of successors *(SLICE-009, S9.33)*

One of `identity_decision_conflicts_total{act}`, `staff_offboarding_refused_total{rule}` or `identity_access_removals_failed_total{act,outcome}` rose, a person who says their credential is right is refused at sign-in (`identity_sign_in_refused_for_standing_total{principal,standing}`, step 4), or a session outlived its person (`identity_sessions_outliving_standing{principal}` or `identity_sessions_outliving_bundle` above zero, step 5). **None of these is a scheduled job, so §4.3's *re-run* has nothing to re-run**: each is an officer's act, refused or failed as the rules and the platform say, or what an act left behind, and nothing here is repaired in place.

1. **Decisions refused as stale (`act`).** Two officers acting on one record make one refusal, and that is the rule working: the record is decided once, and the other officer is told `STATE_CONFLICT` and reads it again. **Five or more in 15 minutes** is a screen that shows an old record (a page that does not refresh, or a tab that kept an old version): ask the officers which act it was, read the record again (`getRider`, `getStaffIdentity`, `listStaffBundleChanges`), and look in the audit for the event that moved it (`staff.rider.approved`, `.rejected`, `.availability_set`, `.suspended`, `.reactivated` or `.offboarded`; `staff.identity.suspended`, `.reactivated` or `.offboarded`; `permission.bundle.assign_requested`, `.assigned` or `.change_refused`). The refusal changed nothing. A refusal that names a rule (`details.rule`: `act_on_oneself`, `last_platform_admin`, a missing successor) is the platform working and is not counted here.
2. **A bootstrap administrator's retirement refused (`rule`).** The administrator stays active and nothing was changed: the pair of bootstrap identities is kept until **two other Platform Admins** are proven (MIGRATION_AND_SEEDING.md section 3.4), and the rule names the first condition that fewer than two meet. `bootstrap_successor_not_approved`: fewer than two other Platform Admins were created through the maker-checker process and approved (a bootstrap identity never counts, and neither does a person who does not hold both authorities of recovery, each at tier `P` for all hubs). `bootstrap_successor_no_credential`: fewer than two of them have set a permanent credential. `bootstrap_successor_no_active_factor`: fewer than two hold an active second factor. `bootstrap_successor_not_ready`: fewer than two are active and able to sign in now (a suspended person, or one locked out at this moment). `bootstrap_successor_no_sign_in`: fewer than two have completed a sign-in with a password and a code on the credential and the authenticator they hold now. Ask the Platform Admin which condition is missing: the successor completes it (sets the credential, enrols the factor, signs in once with a code) and the retirement is made again. **No step skips a condition.** `OTHER` is a refusal given without one of the five: read the API's log by the correlation identifier.
3. **An act that ends access failed (`act`, `outcome`).** The outcome says what is known. **`ROLLED_BACK`: the act rolled back whole, so the person keeps the access it was to end**: their status is unchanged and their sessions are live. A rider made unavailable, a rider or a staff member suspended or offboarded, or a bundle change approved is therefore **not in force**. **Make the act again at once**: the officer reads the record again and sends it again (a reactivation, a proposal and a rejection end no access and are not counted). **`UNKNOWN`: the commit was in flight when the connection ended or the request's time ran out, so the act may have succeeded.** **Read the person first** (`getStaffIdentity` or `getRider` for the status, `listSessions` for the sessions, `listStaffBundleChanges` for a bundle change): if the access is gone, the act succeeded and **nothing is repeated** (a second call answers `STATE_CONFLICT`, which is the rule working); if it is still there, the act did not commit, and it is made again as for `ROLLED_BACK`. **An act that succeeded and left a session usable raises neither of these: it raises the session standing check's rules (step 5).** **Until the act succeeds, read the person's sessions and end them**: `listSessions` (the Sessions screen) shows the live sessions of a staff member or a rider, and `revokeSession` ends one with a reason (a Platform Admin's act for a staff member, Senior Ops' at the rider's hub for a rider). If the repeat fails too, the cause is the platform's: read the API's log by the correlation identifier of the failed call (an audit write that could not commit, a lock or transaction timeout, a database that is away) and tell the Backend Engineer, keeping the sessions ended by hand. **No route round the act is taken**: no status is changed by a script and no session is ended in the database.
4. **A person who says their right credential is refused.** A person who is not `ACTIVE` is refused exactly as a wrong credential is, **by design**: the answer says nothing of the person's standing, and nothing is counted against the credential. The counter says which standing refused (`principal` `STAFF` or `RIDER`; `standing` `PENDING_APPROVAL`, `REJECTED`, `INACTIVE`, `TEMPORARILY_UNAVAILABLE`, `SUSPENDED`, `OFFBOARDED`). **Read the person's standing in the portal (`getStaffIdentity`, `getRider`) before any credential is reset**: a new password does not help a person who is suspended, unavailable or offboarded, and the audit event `auth.session.failed` with the cause `INELIGIBLE_PRINCIPAL` names the account that was refused. A staff member's refusal is counted **for any password**, because the status is judged before the password is looked at, so a rise is people who have the right password and also anyone guessing against such an account (read it beside `rate_limited_total`). A rider's is counted only after the registered handset's valid signature, so it is a rider whose handset still stands (inactive, unavailable or suspended): a rider who is offboarded has no handset and is answered as a rider with none is (`DEVICE_PROOF_INVALID` or `DEVICE_NOT_ENROLLED`), outside this counter. The counter carries no alert: a rise is people, and a rise of one standing after an officer's act is that act reaching the person.
5. **A session outlived its person (`identity_sessions_outliving_standing{principal}` or `identity_sessions_outliving_bundle` above zero; D-09-23).** Every act that ends someone's access ends all their unended sessions in its own transaction, so this is **a defect, and a security incident**: until the session is ended, a person who is suspended, offboarded, unavailable or moved to another role may still act under it (a session past its time is refused at its next request, and is the same defect). The figures name nobody, so **an administrator of the database finds the sessions, read-only**, with the statement below, which reads what the check counts and changes nothing:

   ```sql
   SELECT s.principal_type, s.principal_id, s.id AS session_id, s.issued_at, s.expires_at, s.bundle_id
     FROM session AS s
     LEFT JOIN staff_identity AS st ON s.principal_type = 'STAFF' AND st.id = s.principal_id
     LEFT JOIN rider_identity AS r ON s.principal_type = 'RIDER' AND r.id = s.principal_id
     LEFT JOIN vendor_account AS v ON s.principal_type = 'VENDOR' AND v.id = s.principal_id
    WHERE s.terminated_at IS NULL
      AND (st.status <> 'ACTIVE' OR st.role_bundle_id <> s.bundle_id OR r.status <> 'ACTIVE' OR v.status <> 'ACTIVE');
   ```

   **End each with `revokeSession`, by its id, with a reason**: a Platform Admin's act for a staff member or a vendor, Senior Ops' at the rider's hub for a rider. It ends a session that nothing has ended whether or not its time has passed (`listSessions` shows only the sessions a request could still use, so the id comes from the statement), and the gauge reads zero at the next scrape. **Then find what the session did and what left it**: the audit events of the person after the act that ended their access (the act's own event names the moment: `staff.identity.suspended` or `.offboarded`, `staff.rider.suspended`, `.offboarded` or `.availability_set`, `vendor.suspension.created`, `permission.bundle.assigned`) and the session's `auth.session.issued`. Tell the security owner and the Backend Engineer: an act, or a path round it, is defective.
6. **Verify** that the counter stops rising, that the person's status and sessions are what the officers meant and, for an act that failed, that the repeat committed (the person is no longer `ACTIVE`, or holds the bundle approved, and `identity_access_removals_failed_total` does not rise again); for a session that outlived its person, that both gauges read zero.

**No step changes a status, ends a session or edits a bundle outside its own operation, and none lifts a suspension to make it again.**

### 4.3g The delivery day's loads, texts and lanes were refused, are uncertain, stalled or stuck *(SLICE-002, Batch 12, Part E; provisional)*

One of `delivery_run_approvals_total{result="REFUSED"}`, `delivery_run_receipts_total{method,result}`, `delivery_run_assisted_receipts_total{reason,confirmation}`, `delivery_load_discrepancies_reported_total{kind,stage}`, `delivery_run_recalls_total{event}`, `delivery_notices_total{notice,channel,stage}`, `delivery_notices_withheld_total{notice,reason}`, `notification_sends_total{result="UNCERTAIN"}`, `delivery_recipient_texts_unjudged{cause}` or `delivery_day_end_parts_total{part,outcome}` rose, or a held parcel has waited too long. **None is a job to re-run: each is an officer's act, a message or a part of the day-end lane, and nothing here is repaired in place, edited in the database or repeated blind.** The figures and severities of the alerts are provisional (§3.2) and the words are drafts for the Product Owner. The acts of a load take `dispatch.run.dispatch`, which **no seeded bundle holds** until the owner authorises a grant ([permissions.md](../contracts/permissions.md) §7 proposes Ops Staff, Senior Ops and Platform Admin; holding a parcel as not recovered also asks Senior Ops): "the officer" below is whoever holds it then. Every read is an API read or a read-only statement.

1. **Approvals refused repeatedly** (`delivery_run_approvals_total{result="REFUSED"}`, `delivery_run_approval_refusals_total{check}`). *Symptom:* five or more in 15 minutes. *Diagnose:* the check is the family of the database's rule (`run`, `discrepancy`, `day`, `rider`, `motorcycle`, `payment`, `parcel`, `hold`, `change`, `call`, `carry`; `other` is a defect); read the run (`getDeliveryRun`: each blocker with its parcel and next action) and the event `dispatch.run.rollback`. *Owner:* Ops Staff of the hub; Senior Ops for `discrepancy`, `hold` and `payment`; the Backend Engineer for `other`. *Contain:* approve nothing blind: a refusal wrote only its attempt and its event. *Recover:* the blocker's own act (the call, the rider's check-in, the hub's end of day, taking the stop off), then `approveDeliveryRunLoad` under the run's fresh `review_token`. *No repeat:* a retry under its `Idempotency-Key` is told the first answer and counts nothing. *Confirm:* the run shows no blocker and the counter stops rising.
2. **A receipt refused, interrupted or conflicting** (`delivery_run_receipts_total`, `delivery_run_assisted_receipts_total`). *Symptom:* a rider cannot receive the load, a response was lost, or three or more receipts were recorded by an officer in an hour. *Diagnose:* `getDeliveryRun`: `DISPATCHED` with an active receipt means it happened, a draft with no live approval means a refusal ended it, and the receipt names its method, officer and moment. *Owner:* Ops Staff of the hub; the Backend Engineer when assisted receipts rise (the rider's app is not reaching the API). *Contain:* nothing repeats a receipt that stands. *Recover:* approve again (step 1), then the rider acknowledges; `recordDeliveryRunLoadReceipt` only on the rider's own word, in person or by phone, for a connectivity loss or a temporary technical problem, never on a supervisor's assurance. *No repeat:* **one receipt for one approval**: the rider and an officer race for it, one wins and the other is told the receipt that stands (no second receipt, cash expectation or event); a lost response is read first. *Confirm:* one active receipt, the run `DISPATCHED`, the counter moved once.
3. **A report against a load, a recall, a parcel that is missing** (`delivery_load_discrepancies_reported_total{kind,stage}`, `delivery_run_recalls_total{event}`). *Symptom:* a report, a recall opened, or a recall that recorded a gap or held a parcel (SEV-2). *Diagnose:* the run shows a report as the blocker `discrepancy_open` before the receipt and as a dispute that bars the start after it, and a recall's parcels as verified back, held or unverified; `listHeldParcels` with the category `PHYSICAL` shows a held parcel and its custody. *Owner:* Senior Ops of the hub (holding a parcel as not recovered is theirs alone); the security owner when a parcel is not found. *Contain:* **a missing parcel stays held and accountable**, and nothing here releases it. *Recover:* `resolveLoadDiscrepancy` with the resolution the case calls for (`REMOVED_AND_HELD` for a missing parcel, `ISOLATED_FOR_SENIOR` for a damaged one, `IDENTIFIED_RETURNED` or `IDENTIFIED_TO_ADD` for an unexpected one, `NOTED`, and after a receipt `VERIFIED`); after a receipt, `recallDeliveryRunLoad` records each parcel verified back, each held as not recovered with its incident, and the gap, and completes only when every parcel is one or the other. *No repeat:* a report is resolved once, and a recall call that records nothing writes no event. *Confirm:* the blocker is gone and each parcel is verified back or held with its incident.
4. **A part of the day-end lane stalled, or an expiry delayed** (`delivery_day_end_parts_total{part,outcome}`, with the counters of §4.3 step 5). *Symptom:* a part (`NOTICES`, `DRAFTS`, `CLOCK`) completed no run in 30 minutes while `NO_TIME` or `FAILED`, or the lane missed checks (§3.2). *Diagnose:* `NO_TIME` is a run whose budget was spent before the part began (the worker's log names the slow part, and a part that got no time goes first in the next run); `FAILED` is a database or grant fault (the log, by class); `BUSY` alone is another worker holding the place and is no fault. **A delayed expiry changes nothing that matters**: approval, receipt and eligibility refuse past the end of the hub's day by themselves, so the draft stands unexpired and its parcels are not yet moved to the next day. *Owner:* the Backend Engineer; Senior Ops is told that an ended day is not yet rolled forward. *Contain:* approve and receive nothing for a day that has ended, and move no draft by hand. *Recover:* restore the database or the grant, set the `delivery_operating_day_end` or hold setting the log names, and let the next check (every 15 minutes) clear it. *No repeat:* the expiry is one function under the run's lock and the holding clock keeps its place in `recipient_hold_clock`, so a second check does nothing twice. *Confirm:* the part's `DONE` rises, `delivery_day_end_expired_total` and `delivery_day_end_rolled_total` count the backlog once, and the alert clears by itself.
5. **Notices failing repeatedly** (`delivery_notices_total{stage="FAILED"}`: a reminder is `REMINDER_VENDOR` or `REMINDER_SENDER`, a held parcel's notices `PARCEL_HELD`, `ISSUE_VENDOR`, `ISSUE_SENDER`, `ASSISTANCE`, `SENDER_HELP` and `ORDER_CHANGED`). *Symptom:* three or more in 15 minutes, or a recipient's morning text failed. *Diagnose:* the message log (`listNotifications`): the state (`FAILED` with its closed outcome class, or `SUPPRESSED` with its reason) and the channel; `QUEUED` growing while `SENT` is flat is the worker or the provider (§4.1), `FAILED` alone is a refusal. *Owner:* Ops Staff of the hub tell the people; the Backend Engineer restores the channel. *Contain:* a held parcel's notices are also in the Vendor's feed (`FEED`), so a failed text does not hide the matter. *Recover:* restore the channel (credit, credentials, the controlled window, the kill switch `sms_enabled`: §4.1) and **tell the person by phone from the message log**: a failed text is final, and one that expired unsent is not replayed. *No repeat:* a final message (`FAILED`, `SUPPRESSED`) is never sent again by the lane. *Confirm:* `SENT` and `DELIVERED` rise again and `FAILED` stops.
6. **A text whose outcome is uncertain** (`delivery_notices_total{stage="UNCERTAIN"}`, `notification_sends_total{result="UNCERTAIN"}`). *Symptom:* the provider's answer to a recipient's text (the morning text or the heads-up, which are never sent twice) was lost or cut short, so it may have been sent. *Diagnose:* the message log shows it `FAILED` with the outcome class `UNKNOWN` and no provider reference; read it, and the provider's own report of the day where one is offered (read only). *Owner:* Ops Staff of the hub. *Contain:* **it is not sent again**: no operation sends a recipient's morning text a second time (it is decided once for a parcel and a day under the lane's own key; `sendPreDeliverySms` finds it decided and writes nothing). *Recover:* **tell the recipient by phone**; an uncertain text is not resent, re-queued or replayed. *No repeat:* at most once by design, one alert and one count for one message. *Confirm:* the message stays `FAILED`, `SENT` does not rise for the parcel, and the recipient is told once.
7. **A morning text withheld for its amount, or a hub that sends none** (`delivery_notices_withheld_total{notice="MORNING_TEXT",reason}`, `delivery_recipient_texts_unjudged{cause}`). *Symptom:* a morning text withheld as `AMOUNT_UNRESOLVED` (a payer correction or a change of terms waits for a decision, so no amount is guessed and nothing is sent), `NO_DESTINATION` or `KILL_SWITCH`; or a hub in `HUB_NOT_SET` or `HUB_UNUSABLE` (no morning time, or a time, a switch or a zone value that is not usable: **no time of day is invented**). `ZONE_NOT_SET` is a zone with a parcel waiting for a heads-up that nobody has set a value for, the normal state until the owner sets one, and no alert. *Diagnose:* the run's blocker `payer_change_pending` or `terms_change_pending`, the message log's reason, and the worker's log, which names the hub or zone. *Owner:* Ops Staff decide the change (`approvePayerCorrection`, `decideOrderTermsChange`); the owner sets a hub's value (`delivery_morning_sms_time`, the heads-up switch). *Contain:* the officer's call before dispatch tells the recipient. *Recover:* decide the change or set the value; the text then goes at its time, or an officer sends it early for one parcel with `sendPreDeliverySms`. *No repeat:* one morning notice for a parcel and a day (a unique key): an early send and the scheduler's make one. *Confirm:* the series stops rising, the hub leaves the gauge, and the message log shows the text `SENT`.
8. **A hold that stays too long** (`delivery_hold_clock_parcels_total{result}`; the age itself is read, not counted). *Symptom:* a held parcel's age passes its reminder, persistent-failure or review day (`hold_reminder_days`, `hold_persistent_failure_days`, `hold_review_days`), or `UNJUDGED` rises. *Diagnose:* `listHeldParcels` (`age_days`, `review_on`, `category`, `custody`, `senior_review`, `next_step`) and `getOrderContactException` for one parcel's notices and instructions; **a parcel held for being missing (category `PHYSICAL`) is listed with no age** (`age_days` and `held_since` are null: the list's age is that of a recipient's contact hold, which such a parcel has not got), so its time is read from the hold's own `recorded_at`, read-only, until the owner decides whether the list should tell it. *Owner:* Ops Staff of the hub follow up; **Senior Ops decide a hold past its review day**. *Contain:* **no timer returns, charges or moves custody of a parcel** (`hold_review_days`), and no step here releases a hold. *Recover:* `recordHoldFollowUp`, `escalateRecipientConfirmation` to Senior Ops, `decideHoldExtension` with the Vendor's agreement, `reinstateRefusedConfirmation` for a refusal the parties took back; a hold ends by its own rule (a call that agrees a day, a resolved dispute, the sender's instruction that an officer applies), and **nothing releases it by hand or edits a table**. *No repeat:* each is under its `Idempotency-Key`, and two seniors on one extension make one. *Confirm:* the hold has its next step or has ended by its rule, and `UNJUDGED` stops rising once the hub's hold settings are set.
9. **Verify** that the counter named stops rising and that the state read says what the officers meant: the run is `DISPATCHED` once, a report is closed or its parcel held, a message is `SENT` or `DELIVERED` or the person was told by phone, a part's `DONE` rises, and no alert of the *Delivery loads*, *Delivery notices* or *Delivery day end* rows still fires.

**Rehearsed** (Batch 12, Part E, item 3; `delivery-day-rehearsals.db.test.ts`, the real routes, notification lane and day-end task over a real PostgreSQL with a capture-only sender, readings stamped as the minutes they stand for, no provider and no alert outside the test). **Step 6:** a text whose answer was lost ended `FAILED` with the outcome `UNKNOWN` and no provider reference once its lease ended; `delivery_notice_outcome_uncertain` (SEV-3) fired from the lane's registry; the officer's early send answered `200` and wrote nothing, and no second text left; the alert cleared a quarter of an hour on. **Step 4:** with the cutoff passed and the lane not run, the receipt and the approval were refused by the day and the draft stood; `delivery_receipt_refused` fired at once and `delivery_day_end_checks_missed` (SEV-2) after half an hour; the next check cancelled each draft once, moved its parcels to the next operating day (`MELARC_DELAY`) and cleared the alert, and a second changed nothing. **Step 2:** a receipt refused for an approval no longer true ended it; after a fresh approval the officer's record made the receipt, and the rider's late acknowledgement and a second record were each told the one receipt that stands (one approval `RECEIVED`, the cash of each parcel expected once, one `dispatch.run.dispatched` event). **Step 3:** a parcel reported missing fired `delivery_load_discrepancy_reported`; `resolveLoadDiscrepancy` left the hub's hold with its incident, the parcel in no pool and on no run, and the hold stood when the alert had cleared and the holding clock had looked; after a receipt a recall held a parcel as not recovered (`delivery_recall_parcel_unrecovered`, SEV-2) in the rider's account with its cash still expected. A rehearsed incident is not a rule's unit test: `alert-rules.test.ts` holds the thresholds.

**No step edits a run, an approval, a receipt, a report, a hold or a message outside its own operation, and none repeats a receipt that stands, sends a text again whose outcome is unknown, or releases a held parcel.**

### 4.3h A case is still outstanding after its alert has gone, or the process that counted it has restarted *(SLICE-002, Batch 13, F7; the state gauges built on 22 December 2026; the words, owners and escalation provisional)*

The alerts of §3.2 read **events**. A counter is the memory of one process, an alert looks at a window of 15 minutes, and a restart gives every counter back at zero. A parcel held, a load approved and never received, a report left open and a parcel held as not recovered are **states**: each stays in the database until an act ends it, whatever the alert did. **A cleared alert, a restarted process and a counter that reads zero say that nothing new happened lately. None says that nothing is outstanding**, and for a parcel that is missing the difference is its custody. Since the owner's decision of 22 December 2026 the four states are also **gauges** (the last paragraph of this section): they say how many cases stand and for how long the oldest has, at every scrape, and nothing of which case. **The lookup below is the recovery instruction**: it finds the cases a gauge counts, and it is what an officer does when a gauge is above zero, unavailable or unknown. Every read is an API read under the officer's own `dispatch.read` at the hub; no table, log or metric is read, no figure is collected inside a business write, and **no step releases, returns, charges or moves a parcel or edits a row**. The words, the owners and the escalation are drafts for the Product Owner, and **no figure of this section is an alert threshold**: the days are the hub's own settings (`hold_reminder_days`, `hold_persistent_failure_days`, `hold_review_days`).

*When.* At the opening of each hub's operating day, again before its `delivery_operating_day_end`, and each time an alert of the *Delivery loads* row has cleared (it is when a case stops showing by itself). *What is written down:* the time of the reading and, for each case, the run or order **code and its age** and nothing else; no recipient's name, number or address and no note's text goes into a shift note, a ticket or a message.

*Four answers, kept apart* (a read is never turned into another): **zero**, a read that succeeded and found nothing (`200`, no item, `discrepancies_open_count` 0); **unavailable**, a read that was refused or failed (`403`, `429`, `5xx`, a time-out), which is *not read* and never written as zero: read once more, and tell the Backend Engineer at the second failure; **stale**, an answer older than the reading now due (the last shift's list, a page read before the officer's own act): read again, because a stale zero is not a zero; **unknown**, a fact the read does not tell (a parcel under a report or held as not recovered has no age in `listHeldParcels`, and a hub whose hold settings are unusable is `UNJUDGED`, §4.3g step 8): write *unknown* with its reason, and escalate it as if it were past its review day.

1. **A parcel held for long.** *Read:* `listHeldParcels`, every page, for the hub: `category`, `age_days`, `held_since`, `review_on`, `senior_review`, `next_step`, `custody`. A parcel under an open report is listed here too (`PHYSICAL`, `custody` `UNDER_REPORT`, no age). *Owner:* Ops Staff of the hub follow up each; Senior Ops decide one past its `review_on` or with a `senior_review`. *Escalate:* to Senior Ops in the same shift. *Recovered when:* the hold has its next step recorded (§4.3g step 8) or has ended by its own rule (a call that agrees a day, a resolved dispute, the sender's instruction an officer applies), and the parcel is no longer listed.
2. **A load approved and never received.** *Read:* `listDeliveryRuns` with `state=DRAFT` and the day, every page, then `getDeliveryRun` of each: `approval.state` `APPROVED` with its `approved_at`, `approval.expired`, and no `receipt`. *Owner:* Ops Staff of the hub ask the rider; Senior Ops when the rider is not reached. *Escalate:* `expired: true` is a load of a day that has ended and that the lane has not yet cancelled (§4.3g step 4): Senior Ops are told that the day's parcels are not yet rolled forward; an approval that still stands when the hub's day nears its end, to Senior Ops. *Contain:* approve nothing again blind, and record no receipt on a supervisor's word (§4.3g step 2). *Recovered when:* the run is `DISPATCHED` with one active receipt (the approval is `RECEIVED`), or the approval is `WITHDRAWN` or `SUPERSEDED` with its cause and the parcels are back in the pool.
3. **A report left open.** *Read:* `getDeliveryRun` of each draft and each dispatched run of the day (`listDeliveryRuns` with `state=DRAFT`, then `state=DISPATCHED`): `discrepancies_open_count` and, in `discrepancies`, the open ones first, the oldest first (`kind`, `reported_at`). *Owner:* Senior Ops of the hub (`resolveLoadDiscrepancy`); the security owner when a parcel is not found. *Escalate:* a `MISSING` report to Senior Ops at once, whatever its age; any other kind before the hub's day ends. *Recovered when:* `discrepancies_open_count` reads 0 and the blocker `discrepancy_open` is gone, **and the parcel it named is found in step 1 or 4**: a report resolved as `REMOVED_AND_HELD` moves the parcel from the report to the hub's custody (`UNDER_REPORT` to `HUB`); it does not end the case.
4. **A parcel held as not recovered.** *Read:* `listHeldParcels` (`category` `PHYSICAL`, with its `custody`: `RIDER` after a recall, `HUB` after a resolved report, `UNDER_REPORT` while the report is open) and, for **how long**, the run that held it (`getDeliveryRun`: the report's `reported_at` and `resolved_at`, or `recall.parcels` with `outcome` `HELD` and its `recorded_at`), because the list tells no age for a physical hold (a finding for the Product Owner: whether it should). *Owner:* Senior Ops of the hub (holding a parcel as not recovered is theirs alone) and the security owner. *Escalate:* **every such parcel is read at every opening of the day and told to Senior Ops and the security owner each day it stands**: it is custody, and after a recall its cash is still expected from the rider's account. *Contain:* nothing here releases it. *Recovered when:* **no operation ends this hold today** (the contract has none): the parcel stays in the lookup, accountable and not released, until the Product Owner decides how a found parcel is recorded. This is a gap, kept visible here and in the plan, and no step closes it.

*Safe escalation, for all four.* The officer tells their Senior Ops by the shift's own channel with the **code, the state and the age** only. Senior Ops act only with the operations named above, each under its `Idempotency-Key`. The Backend Engineer is told only of an unavailable read or of a read that disagrees with an act that succeeded (a defect). The Product Owner's operations contact is told of a case no act ends (step 4) and of a fact the reads do not tell (the age of a physical hold). **Nothing is repeated blind, edited in the database or released by hand.**

*Recovery check.* The four reads are repeated until each is zero or holds only cases with a named owner and a next step, and the shift's note records the time of the reading and its answer (zero, or the codes and ages). A case that has left a read **without the act that ends it**, or that is still listed after that act succeeded, is a defect and goes to the Backend Engineer with the reads that show it.

**Rehearsed** (Batch 13, F7; `delivery-day-rehearsals.db.test.ts`, rehearsal 5: the real routes over a real PostgreSQL with a capture-only sender and the registry's readings stamped as the minutes they stand for; **the restart is a new registry and a new worker over the same database, not a second API process**). A parcel unreachable for two days, a load approved and not received, a report left open and a recall that held a parcel as not recovered raised the alerts of a report, a recall and a parcel not recovered; half an hour on **nothing fired**, and a **restarted registry read zero for the parcel still not recovered**. The four reads above found the cases before and after the alert and the restart (the parcel under the report listed with the custody `UNDER_REPORT`, the parcel not recovered with `RIDER`, the contact hold with its age of two days, the approval unreceived with `expired: false`), a restarted worker's check changed none, and a reader without the authority was refused (`4xx`) and never answered with an empty list. Each case then left by its own act and by no clock: the receipt took the load out of the unreceived; a call that agrees the day ended the hold; the resolution closed the report **and moved its parcel into the hub's custody, still listed**; and the parcel not recovered stayed, its hold unreleased, because no operation ends it. **The gauges were read in the same rehearsal** (the worker's own reader over its own login; each figure is what this rehearsal added to the whole database's reading): after the arrangement they counted three parcels held (two of them with no day to date them by), one load unreceived, one report open and one parcel not recovered, **the same four cases as the lookup**; the same after the alert had cleared and over a **restarted worker's new pool**, with the oldest age only grown; and each resolution took its case out of its own count and no other (the receipt: one load fewer; the agreed day: one hold fewer; the resolved report: one report fewer and one parcel more not recovered). `delivery-state-gauges.db.test.ts` holds the function's counts and ages on dated rows (the oldest, not the newest; a case that ended is not counted again; a state with no case that can be dated has no age), the barrier of the capability, and the worker's endpoint (the four states served at every scrape with the state as the only label and no identifier, the same after a restarted worker, `503` while the read cannot be made and the series again once it can). **Not rehearsed:** a second API process, a wait of real time, and an alert on a state, which does not exist.

**The state gauges** (built: the Product Owner's decision 6 of 22 December 2026; migration `0265`). *The gap they close:* no series read a state, because the worker's capabilities hold the `EXECUTE` of named functions and no table (the delivery day's series, in the notes to §3's table), and the API's counters are events, so no alert could say that a parcel had been missing for a day or that an approval had stood unreceived once its counters had aged out. *The reader's authority*, on the pattern of the session standing check (`melarc.sessions_outliving_access`, migration `0181`, D-09-23): **one** read-only `SECURITY DEFINER` function, `melarc.delivery_cases_outstanding`, that answers, for each of the four states, **a count, the age in whole seconds of its oldest case** (`null`, never zero, where no case can be dated) **and the number of cases that cannot be dated**, and nothing of any case (no order, run, hub, person, note or place); **one** capability of its own, `delivery_state_gauges`, whose grant set `melarc_worker_cap_delivery_state_gauges` holds that function's `EXECUTE` and no table, and whose only member is the delivery worker's login (inherit, no `SET ROLE`); the function answers that capability alone (`42501` for any other), takes no lock, and reads as the planning capability reads (its policies already name the owner), so that **no policy, table grant or business write was added or changed**. The API's login holds none of it. *What each state counts:* `HELD`, the parcels the holding area lists to an officer, all hubs (the one derivation its list and follow-up use), dated by the day the hold began, a parcel under a physical hold or an open report having no such day and being counted apart; `APPROVED_NOT_RECEIVED`, the approvals that stand (an approval ended by a receipt, a withdrawal, a newer approval or the day's end is not one), dated by the approval; `REPORT_OPEN`, the reports of a load that are open, dated by the report; `NOT_RECOVERED`, the parcels held as missing and not released, dated by the record of the hold. *Its series:* `delivery_cases_outstanding{state}`, `delivery_cases_oldest_age_seconds{state}` and `delivery_cases_without_age{state}` for `state` in those four (a closed set; no hub, order, run or person label). *The four answers in series:* **zero** is a successful read of zero, served as `0` with no age; **unavailable** is a read that failed (or answered something that is not what the function gives), which makes the whole endpoint answer `503` and is never a zero and never the last value; **unknown** is an age the tables cannot give, counted in `delivery_cases_without_age` and never folded into a number; **stale** is a scrape older than the scraper's own staleness bound, which the worker never carries forward because it keeps nothing (each scrape asks the database, in a transaction made read-only and bounded to 3 seconds). *The operator's step before `db:migrate`* is the role and its membership ([MIGRATION_AND_SEEDING.md](MIGRATION_AND_SEEDING.md) §5.1; `db:bootstrap` makes them on a developer's machine). *What it does not do:* **no threshold, severity or alert rule is set** (the Product Owner sets them, from the hub's own hold settings for a hold and from the day's end for a load), nothing releases, returns, charges or moves a parcel on a reading, no dashboard or write-side collection exists, and **the lookup above stays the recovery instruction**: a gauge above zero is a case to find with it, and an unavailable or unknown figure is told as the four answers above say, never written as zero.

### 4.4 Restoring from backup

§40.4 sets four hard numbers: **daily backups**, **≤24 hours data loss**, **≤4 hours to restore**, and **tested restoration on a defined cadence**.

1. Establish the loss window and **what business acts fall inside it** — this is the question everything else waits on.
2. Restore the database.
3. **Restore or reconcile file and evidence storage separately.** §40.4 requires it covered *"or have an explicit recreation procedure"*, and evidence is a controlled object (§34.7), not an incidental attachment.
4. **Secrets and integration configuration** are covered by the same clause and are usually the thing nobody restored.
5. **Reconcile provider state.** §26.4 makes the provider authoritative for payment success, so payments confirmed inside the loss window exist **at the provider** and not in the restored database. **Restoring the database is not restoring the truth about money.**
6. Verify against the audit trail: §42.6 requires state-transition history to be preserved, so the restored history is what proves the restore.

**Step 5 is the one that turns a clean restore into a financial incident.** A recipient paid, the provider recorded it, the restore rolled the order back to unpaid, and the rider is told to collect again.

**The restore-test cadence was `OQ-095` until 27 August.** §40.4 requires *"a defined cadence"* and defines none; §40.6 assigned it here, and a cadence is an operational commitment rather than an architecture choice — **so it took a decision, and `MSC-DEC-284` is that decision.**

#### The drill, per `MSC-DEC-284`

**One full restore test before production launch, then quarterly**, into an **isolated** environment. **A routine drill never overwrites production.**

| #| Step| Why it is on the list|
|---|---|---|
| 1| Choose a controlled recovery point| The drill proves a *procedure*, not a lucky snapshot|
| 2| Restore PostgreSQL into the isolated environment||
| 3| Restore and verify **Evidence objects**| Step 3 above — a restored reference with no object leaves an order whose proof has vanished|
| 4| Restore the required **KMS / key access**| Ciphertext without its key is not a backup|
| 5| Verify representative **encrypted TOTP data can still be used**| The narrowest test of step 4, and the one that fails loudest in production: no privileged administrator can sign in|
| 6| Verify key business **row counts and checksums**||
| 7| Verify the **`AuditEvent` integrity checkpoint**| A restore that silently loses audit history is a restore that destroyed the record of what was lost|
| 8| Verify the application **starts**| [DEPLOYMENT_AND_ENVIRONMENTS.md](DEPLOYMENT_AND_ENVIRONMENTS.md) §12.3 now makes a missing security value *prevent* startup — so this step also proves the restored configuration is complete|
| 9| Verify the restored environment **cannot send live SMS or move real money**| §4 of that document already forbids production credentials outside production. **A restored database is full of real recipients' phone numbers**, and a drill that reaches a live SMS key sends real messages about parcels delivered months ago|
| 10| Record **elapsed recovery time**| For later RTO analysis. §40.4's 4-hour figure is a claim until a drill has timed it|

**Quarterly repeats use the same controlled runbook**, so that the drill measures the procedure rather than the person running it.

#### What the drill must record, and what makes it a PASS

`MSC-DEC-373`. **A drill that completes without producing two numbers has proved a restore is possible and nothing about whether it is fast enough.**

Each drill records: **drill start · chosen recovery point · latest verified recoverable point · calculated RPO · restore completion time · calculated RTO · PostgreSQL integrity · Evidence verification · KMS and TOTP verification · application startup · audit-integrity verification · provider-reconciliation handling · confirmation that no live SMS or payment credential is reachable from the restored environment · PASS/FAIL · operator and evidence.**

**PASS requires RPO ≤24h and RTO ≤4h.**

#### 4.4a RPO is proved against a verified recoverable point

**Not against a backup job that ran.** A completed job proves a file was written; it does not prove the file restores, that its WAL is continuous, or that the Evidence objects the database references still exist.

> qualifying incident recovery or cutover time **−** latest verified recoverable point **≤ 24 hours**

A successful recovery set includes, as applicable: **PostgreSQL base backup or snapshot · WAL/PITR material · Evidence or object recovery data, or a verified reconstruction mechanism · object-versioning state · required KMS and key access · a configuration recovery manifest · integrity and checksum evidence.** **Continuous WAL/PITR remains preferred over relying on a daily snapshot alone** — [DEPLOYMENT_AND_ENVIRONMENTS.md](DEPLOYMENT_AND_ENVIRONMENTS.md) §6 already showed that a daily snapshot meets 24 hours on paper while losing a full day of intake in practice.

#### 4.4b The RTO clock, both ends

**It starts at the earlier of:**

1. **monitoring confirming** a qualifying condition that requires recovery; or
2. **an authorised responder determining** that normal production cannot safely continue, and invoking recovery.

**Starting only at a human declaration would let a delayed incident call buy back RTO**, measuring the paperwork rather than the outage.

**It stops only when every one of these holds:**

- the core production application is **available**;
- **PostgreSQL integrity** is verified;
- required **configuration and KMS access** work;
- **Evidence and object access** is restored, or safely isolated with a known scope;
- **audit integrity** is verified;
- critical workflows **can safely resume**;
- **provider and payment events inside the loss window** are identified and placed into safe reconciliation or hold paths.

**Stopping at process startup is not recovery**, and this is step 5 above stated as a clock rule: an application that boots against a database whose payment truth has not been reconciled is a running system in an unsafe state. **Downstream reconciliation may continue after RTO only where the affected records cannot create double payment, double custody or unsafe continuation.**

**`OQ-095` closes here.** The cadence element was answered on 27 August; **the percentile and the eight volumes close on `MSC-DEC-369`, and the alert thresholds on `MSC-DEC-370`.**

## 5. Performance, capacity and the proof that they hold

### 5.1 The measurement contract

`MSC-DEC-369`. §42.8 fixes two figures and never said which percentile carries them. **A target with no percentile is not a target**: the same 3-second promise is met by a comfortable system at p50 and missed by a failing one at p99, and both readings could be reported as compliance.

|| Target|
|---|---|
| Normal connected action| **p95 ≤ 3 seconds**|
| Critical write| **p95 ≤ 5 seconds**|

**No p90 substitution, no p50 presented as compliance, and no p99 requirement added.** The last matters as much as the first — raising an approved commitment unasked is also changing it.

**What each clock measures:**

| Measure| From| To|
|---|---|---|
| **Normal connected action**| user action dispatched| authoritative resulting state presented to the user|
| **Critical write**| request reaches Melarc's public application edge| authoritative transaction commits and its result is returned|
| **Trusted provider callback**| callback reaches the public edge| authoritative state is committed and acknowledged|
| **Diagnostic server latency**| edge ingress| final response byte|

**The normal-action clock runs under a fixed, reproducible connected profile** — the *approved connected network profile* `MSC-DEC-369` names, defined here as a test fixture because a measurement taken over an unspecified network is not repeatable:

| Parameter| Fixture value|
|---|---|
| Round-trip latency| **150 ms**|
| Downstream bandwidth| **5 Mbps**|
| Upstream bandwidth| **2 Mbps**|
| Packet loss| **1%**|
| Jitter| **up to 20 ms**|

**This is a load-test fixture and nothing else.** It is **not a supported-network guarantee**, **not a minimum customer bandwidth requirement** and **not a Product SLA** — Melarc makes no promise about the network a vendor or rider happens to be on, and no retained specification sets a bandwidth or network-quality requirement: §7.8 and §41.4 ask only that the Rider application tolerate unreliable connectivity. **It exists so that two runs of the same test are comparable.**

**Server-side latency is recorded separately on every run**, per the diagnostic row above, so a degradation caused by the fixture's own 150 ms and 1% loss stays distinguishable from a degradation in Melarc's backend. **Without that separation the fixture would hide the thing it was introduced to measure.**

**Excluded from the user-action measure, and each exclusion is measured somewhere else rather than unwatched:**

| Excluded| Why it is not Melarc latency| Where it is watched|
|---|---|---|
| Human thinking and input time| It is the person, not the product| —|
| **MoMo payer interaction time**| The recipient approving a prompt on their own handset is outside Melarc entirely (§26.4)| Payment attempt ageing|
| The **doorstep wait**| A deliberate business timer, server-derived, 10 minutes by design| `doorstep_wait_minutes` compliance|
| Asynchronous export completion| §40.3 requires progress and completion state rather than blocking| Queue oldest-message age|
| Rider offline time| The device has no connection, so there is no request to time| Offline reconciliation on reconnect|

**A slow Ghana mobile connection is not a slow Melarc backend.** Diagnostic server latency exists to tell them apart and is **recorded beside the target, never in place of it** — reporting the inner number against a target defined on the outer one is the weakening §1 says this document is where it happens.

**Reported by operation · by surface · by `NORMAL` versus `CRITICAL_WRITE` · by environment · by current release.** Production alert windows and release-test windows are **separate from the monthly availability report** and may not be substituted for it.

### 5.2 The launch capacity assumptions — all eight

§40.3 requires representative volumes for *"vendors, riders, hubs, parcels, dashboard queries, exports, files and concurrent staff"*. **All eight exist**.

| Volume| Launch assumption| Source|
|---|---|---|
| Registered vendors| **~150**| Product|
| Riders| **~10**| Product|
| Active hubs| **1**| Product|
| Parcels per day| **fewer than 50**| Product|
| Dashboard and report queries per day| **5,000**| Gate D engineering assumption|
| Exports per day| **100**| Gate D engineering assumption|
| File and Evidence operations per day| **500**| Gate D engineering assumption|
| Concurrent staff| **25**| Gate D engineering assumption|

**These are launch load-planning assumptions and nothing else** — **not contractual limits, not customer promises, not permanent capacity ceilings, not licensing limits.** The architecture must grow past them **without changing the data-isolation model**: a second hub may not require a different RLS design.


**One structural rule holds regardless of the figures** (§40.3): long-running exports and asynchronous work **show progress and completion state rather than block an interactive request.** That is a design constraint, not a tuning target, and it bound before these numbers existed.

### 5.3 The critical-write catalogue — exhaustive, by `operationId`

`MSC-DEC-369`. **Examples are not a catalogue.** This document previously named *"blind-count commit, price freeze, OTP validation, payment confirmation"*, which is a list nobody can test an operation against.

An operation is **`CRITICAL_WRITE`** when it changes or confirms **custody · money or payment · cash custody or reconciliation · authentication or security authority · privileged approval · itemization or authoritative price freeze · dispatch allocation · recipient verification and final handover · failed-delivery attribution where attempt or custody state changes · Return or redelivery obligation · an immutable audit-sensitive override.**

**`ASYNC`** is an operation whose **authoritative work completes after the response** and whose progress or completion is **tracked by a contracted mechanism**; its promise is progress and completion state, and it is watched by **queue age** rather than by the interactive target. **`NORMAL`** is everything else.

**A `202` is not evidence of that, and treating it as evidence is the defect D-R1 corrected.** `202` describes what the response body does not carry; it says nothing about whether the request already committed the fact that matters. **Classification follows the clock, not the status code.** Five operations were classed `ASYNC` on their status code alone, and contract inspection shows each commits its authoritative effect **inside** the request: `requestCredentialRecovery` creates the `RecoveryRequest`, `requestDeliveryOtp` commits the OTP verification-path state behind the payment gate, `requestSmsHandshakeFallback` commits fallback verification state that gates custody confirmation, and `requestVerificationFallback` creates the audited fallback request. `submitVendorContactAssistance` records Vendor input synchronously and authorises nothing, so it is `NORMAL`.

**`ASYNC` has no members, and the reason changed on 23 September 2026. It is now UNREACHABLE rather than merely unpopulated, and the obstacle is in contract-consistency validation's rule.** The first export operation has been added — `requestAccountingExport` (`MSC-DEC-401`, [openapi.yaml](../contracts/openapi.yaml) 5.43) — and it did **not** get the class, which is the outcome the superseded sentence below was written to prevent. It is classified `CRITICAL_WRITE`.

**contract-consistency validation's D-R2 rule admits `ASYNC` by two routes, and this contract can satisfy neither.** The first is a declared `callbacks` block; **no operation in the contract declares one**, and contracting a provider webhook for an export is not this design. The second needs **both** a 2xx response property named `<job|task|export|report|operation|batch>_id` **and a path parameter whose name contains that property's stem**. Every resource path parameter in this contract is `{id}` — [openapi.yaml](../contracts/openapi.yaml)'s shared `Id` parameter, carried by **101 of the 140 operations**, while **35 take no path parameter at all** and the remaining **four** use `{riderId}` (3) or `{code}` (1). **The contract's entire path-parameter vocabulary is those three names** — `id`, `code`, `riderId` — which is the fact the conclusion rests on, rather than how many operations carry each. **None of the six stems is a substring of `id`, `code` or `riderid`**, so the second half of the rule cannot be satisfied by any operation in this contract, whatever its response carries. **The class is therefore closed to the whole contract, not just to this operation.**

**`requestAccountingExport` IS asynchronous, and the classification records what the check can recognise rather than what the operation is.** It commits an `AccountingExport` in `REQUESTED` and nothing else; the package, its manifest and its digest are produced **after the response, with no caller present**, and `status` advances `REQUESTED → GENERATED`/`FAILED` without anybody waiting. `getAccountingExport` **is** the completion-polling path — it reports `status`, `generated_at`, `row_counts`, `manifest_digest` and `failure_reason_code` on the handle the request returned — and it is precisely the mechanism the superseded sentence says the contract had none of. **Both halves of this section's own `ASYNC` definition are met.** §40.3 requires long-running work to show progress and completion state rather than block, and a package covering a month of a busy hub is not interactive work.

**The gap is in the rule, not in the design, and it was not closed by bending the contract.** Satisfying `HANDLE` would mean renaming this path parameter to `{accounting_export_id}` and adding a duplicate handle property to the response — making this **the only named resource path parameter among 140 operations** — to fit a regex. That is changing the contract to fit the tool, and this document's own §5.3 warns in the next paragraph that classification follows the clock rather than the status code, for the same reason. **`CRITICAL_WRITE` is defensible on this catalogue's own precedent** — `createEvidence` carries it for issuing a short-lived single-object capability, and this operation writes the record that authorises payment facts to leave the platform under an Enhanced audit event (§38.5 category 8). **It is reversible in one line if the rule is widened**, which is the remedy this note recommends and which belongs to the check's own review, not to this pass.


**Every operation in [openapi.yaml](../contracts/openapi.yaml) carries exactly one class, and the implementation must verify it** — every catalogued id exists in the contract, every contract id is catalogued, and none is classified twice. **A new critical operation cannot be added without a performance classification.**

**296 operations: 155 `CRITICAL_WRITE` · 0 `ASYNC` · 141 `NORMAL`.**

| `operationId`| Class| Why|
|---|---|---|
| `amendPickupRequest`| `NORMAL`| —|
| `approvePayerCorrection`| `CRITICAL_WRITE`| privileged approval that changes who pays and re-runs the commercial gate|
| `cancelPickupManifest`| `NORMAL`| —|
| `disputeCollection`| `NORMAL`| — Raises a reconciliation item; it never reverses physical completion|
| `failRunCustodyHandover`| `CRITICAL_WRITE`| custody does not pass; the run stays with its rider|
| `findAdHocSender`| `NORMAL`| — A read|
| `getIntakeSummary`| `NORMAL`| — A read|
| `getOrder`| `NORMAL`| — A read, and the `ETag` source `requestPayerCorrection` takes|
| `getPickupStop`| `NORMAL`| — A read, and the `ETag` source the stop mutations take. An authorised staff read of a stop in another hub writes one `auth.hub_boundary.crossed`, as the manifest read does|
| `listCollectionDisputes`| `NORMAL`| — A read: the disputes a vendor raised, for Ops (D-A3, Run A; `pickup.read`)|
| `listCollectionShortfalls`| `NORMAL`| — A read: the short counts flagged to the office (D-A3, Run A; `pickup.handshake.override`)|
| `listHandshakesForOps`| `NORMAL`| — A read: the handshakes that need Ops now (D-A3, Run A; `pickup.handshake.override`)|
| `listNotifications`| `NORMAL`| — A read: the Ops message log (S1.12e)|
| `listPickupFailures`| `NORMAL`| — A read: the failure decision queue (D-A3, Run A; `pickup.failure.resolve`); since S1.30 each escalated item also reads the audit event of its escalation (a statement of the same transaction, the latest `pickup.request.escalated` of the request)|
| `listPickupStopEvidence`| `NORMAL`| — A read: the evidence of one stop with the progress of its parcel photos, cursor-paged, for Ops (S1.30; `pickup.read`). Three statements of one snapshot (the page, the counts of the parcel photos, the exception); a stop of 200 photos is two reads of the largest page and no image: the image of a record is read with `createEvidenceRetrievalAuthorization`, only when it is shown. A read of a stop in another hub writes one `auth.hub_boundary.crossed`|
| `listVendorPickupLocations`| `NORMAL`| — A read|
| `recordIntakeCondition`| `CRITICAL_WRITE`| the condition is authoritative once recorded and routes liability to Senior Ops|
| `requestPayerCorrection`| `CRITICAL_WRITE`| money — asks to change who pays a frozen price|
| `amendOrder`| `CRITICAL_WRITE`| money — corrects an order before its price freezes, and the server recalculates the price from the corrected facts (Stage 7, the review of 19 November 2026)|
| `reverseOrderArrival`| `CRITICAL_WRITE`| privileged correction of custody and money — takes back the arrival of a parcel whose order is confirmed, keeping its price and trail (Stage 7)|
| `previewOrder`| `NORMAL`| — A POST that writes nothing: the price, the promise and who pays, from the same statements as `itemizeOrder`, with the token the save is given back (Stage 7)|
| `previewOrderAmendment`| `NORMAL`| — A POST that writes nothing: what an amendment of an order that is not confirmed would give, beside the quote the order holds (the review of 20 November 2026)|
| `getIntakeClosure`| `NORMAL`| — A read: what a close would find, in one snapshot (Stage 7)|
| `listClosedIntakeExceptions`| `NORMAL`| — A read: the intakes closed with the approved exception that still have received parcels without an order, cursor-paged, in one snapshot (the review of 20 November 2026)|
| `listIntakeOrders`| `NORMAL`| — A read: the parcel worklist with the counts of the whole intake, cursor-paged, in one snapshot (Stage 7)|
| `listPayerCorrections`| `NORMAL`| — A read: the corrections of the hubs of the grant, cursor-paged, with each one's order and names (Stage 7)|
| `getPayerCorrection`| `NORMAL`| — A read, and the `ETag` source `approvePayerCorrection` takes (Stage 7)|
| `listOrderAmendments`| `NORMAL`| — A read: the history of an order a page at a time by a stable position, so that an order stays readable however long its history is (Run H, item 6)|
| `listOrderTermsAdjustments`| `NORMAL`| — A read: the approved changes of where an order goes, newest first, a page at a time by a stable position (the sequence), so that an order moved again and again stays readable and every change reachable (Run K)|
| `listOrderTermsChanges`| `NORMAL`| — A read: the changes of where a confirmed order goes, of both kinds, cursor-paged, with the names of the officers (S1.39g)|
| `getOrderTermsChange`| `NORMAL`| — A read, and the `ETag` and the digest of the terms `decideOrderTermsChange` takes (S1.39g)|
| `requestOrderTermsChange`| `CRITICAL_WRITE`| a maker asks to send a confirmed order to another address, which moves its route or its price: the frozen price is never rewritten and the request is judged under the key of its kind (S1.39g)|
| `decideOrderTermsChange`| `CRITICAL_WRITE`| privileged approval that moves the terms in force of a confirmed order by a linked debit or credit, re-runs the commercial gate for a repricing and writes the notice of a price that changes (S1.39g)|
| `recordOrderTermsAgreement`| `CRITICAL_WRITE`| an officer records the recipient's agreement to a dearer change, the consent its approval rests on: the change's lock and the order's are taken first, one agreement stands, the record is never changed and the event is enhanced (the owner's decisions 1 and 7 of 22 December 2026)|
| `recordPayerCorrectionAgreement`| `CRITICAL_WRITE`| an officer records the recipient's agreement to a payer correction that makes the recipient pay more, the consent its approval rests on: the correction's lock and the order's are taken first, one agreement stands, the record is never changed and the event is enhanced (the independent review of PR #158, finding 1)|
| `correctOrderRecipient`| `CRITICAL_WRITE`| a person's details on an order whose price is fixed — corrects the name, the phone or the address with a reason and keeps the old details in the order's history; the price, the zone and the promise never move (Run F, D-S7-1)|
| `setParcelWaitingForVendor`| `NORMAL`| a mark on one parcel, idempotent by nature and taken off by the same act; the order of the parcel ends it (Run G1, D-S7-12)|
| `listDestinationZones`| `NORMAL`| — A read: the active zones of the hub an intake belongs to, by name, for an officer to choose one for an address that matches none (Run F, D-S7-5)|
| `resolveCutoffException`| `NORMAL`| —|
| `resolveHandshake`| `CRITICAL_WRITE`| authorised resolution of a verification gate by hand|
| `acceptRunCustodyHandover`| `CRITICAL_WRITE`| custody transfer completes|
| `adjudicateDiscrepancy`| `CRITICAL_WRITE`| OS&D adjudication over custody and liability|
| `approveAgent`| `CRITICAL_WRITE`| privileged approval of an informal agent, who may then take custody of a parcel|
| `approveBundleChange`| `CRITICAL_WRITE`| privileged approval of granted authority: the decision, the person's bundle and the end of every live session of theirs in one transaction, under the lock on the set of administrators|
| `approveOnePackageException`| `CRITICAL_WRITE`| privileged approval carrying a fee|
| `approveRiderIdentity`| `CRITICAL_WRITE`| privileged approval activating a rider's identity|
| `setRiderAvailability`| `CRITICAL_WRITE`| a status administration that ends the rider's session in the same transaction when it moves the rider out of `ACTIVE`|
| `suspendRider`| `CRITICAL_WRITE`| a suspension of a rider's access: the status, the grounds and the end of every live session in one transaction|
| `reactivateRider`| `CRITICAL_WRITE`| lifts a suspension of a rider's access, with a reason, issuing no session|
| `offboardRider`| `CRITICAL_WRITE`| ends a rider's access for good: the status, the sessions, the device binding and the pending enrolment grant in one transaction|
| `approveStaffIdentity`| `CRITICAL_WRITE`| privileged approval activating an identity|
| `suspendStaffIdentity`| `CRITICAL_WRITE`| a suspension of a staff member's access: the status and the end of every live session and trusted browser in one transaction|
| `reactivateStaffIdentity`| `CRITICAL_WRITE`| lifts a suspension of a staff member's access, with a reason, issuing no session and restoring no browser|
| `offboardStaffIdentity`| `CRITICAL_WRITE`| ends a staff member's access for good: the status, the sessions, the trusted browsers, and every outstanding recovery request and setup grant with its message, in one transaction|
| `arriveAtDeliveryStop`| `NORMAL`| —|
| `arriveAtPickupStop`| `NORMAL`| Classified with its delivery counterpart. **The counter-argument was real and is recorded rather than dismissed**: an earlier reading held that this transition closes the cancellation window, so that what a vendor is charged for a later cancellation turned on it. The Product Owner’s decisions place that close at the rider’s assignment (`AC-SLICE-001-12`, built in S1.21), so the argument no longer applies to this transition, and the classification does not depend on it. It stays `NORMAL` because **this catalogue classifies the clock and the proof obligation, not the importance** — a rider flipping a stop to `ARRIVED` moves no custody, no money and no allocation, and its latency profile is the delivery arrival’s. The record of the arrival is `pickup.stop.arrived` in the audit catalogue, which is where auditability belongs|
| `assessParcelHandling`| `NORMAL`| —|
| `assignDeliveryRider`| `CRITICAL_WRITE`| dispatch allocation|
| `assignRider`| `CRITICAL_WRITE`| dispatch allocation|
| `authoriseDeliveryWithoutOtp`| `CRITICAL_WRITE`| authorised override of the delivery verification gate|
| `authoriseHandshakeOverride`| `CRITICAL_WRITE`| authorised override of a verification gate|
| `authoriseParcelPhotoException`| `CRITICAL_WRITE`| authorised exception to the evidence gate of a count (D-A10): the stop is let through without parcel photos, once, as a recorded exception|
| `authorizePaymentFallbackWhileUnresolved`| `CRITICAL_WRITE`| authorised money path while a demand is unresolved|
| `beginMfaReenrolment`| `CRITICAL_WRITE`| security authority — begins re-enrolment|
| `cancelPickupRequest`| `CRITICAL_WRITE`| may raise a cancellation charge|
| `cancelRedelivery`| `CRITICAL_WRITE`| voids a redelivery obligation|
| `checkCredentialRecoveryLink`| `NORMAL`| — A read that changes nothing: it judges a recovery link as the completion does, and writes no row, no event and no message|
| `checkMfaReenrolmentLink`| `NORMAL`| — A read that changes nothing and provisions nothing: it judges a re-enrolment link as `beginMfaReenrolment` does|
| `checkStaffCredentialSetupLink`| `NORMAL`| — A read that changes nothing: it judges a first-password link as `completeStaffCredentialSetup` does|
| `clearOutboundForDispatch`| `CRITICAL_WRITE`| opens the handoff record that fixes the commercial mode; a re-dispatch is the outbound counterpart of `scheduleRedelivery`|
| `closeDeliveryStopDelivered`| `CRITICAL_WRITE`| final handover; custody ends|
| `closeHubIntake`| `CRITICAL_WRITE`| itemization closes and becomes authoritative|
| `reopenHubIntake`| `CRITICAL_WRITE`| a closed intake goes back to itemizing, and the close it undoes is kept: an officer's reopen with a reason|
| `closeReturnHandover`| `CRITICAL_WRITE`| final handover to the outbound transport; custody ends, mirroring `closeDeliveryStopDelivered`|
| `completeAdditionalDeviceEnrolment`| `CRITICAL_WRITE`| registers an additional browser credential — the `RegisteredDevice` is authoritative and created in the request|
| `completeCredentialRecovery`| `CRITICAL_WRITE`| security authority — establishes a credential|
| `completeEvidenceUpload`| `NORMAL`| —|
| `completeMfaEnrolment`| `CRITICAL_WRITE`| activates a second factor|
| `completeRiderDeviceEnrolment`| `CRITICAL_WRITE`| completes a device binding|
| `completeStaffCredentialSetup`| `CRITICAL_WRITE`| establishes a permanent credential|
| `completeStaffMfaSignIn`| `CRITICAL_WRITE`| authentication authority|
| `completeVendorCredentialSetup`| `CRITICAL_WRITE`| establishes a Vendor credential|
| `confirmCashHandover`| `CRITICAL_WRITE`| physical cash custody|
| `confirmManualPayment`| `CRITICAL_WRITE`| money — independent confirmation of a receipt|
| `confirmPickupRequest`| `NORMAL`| —|
| `createAccountingExportRetrievalAuthorization`| `CRITICAL_WRITE`| issues a short-lived single-object retrieval capability over a payment-ledger package — classified with `createEvidenceRetrievalAuthorization`, which it mirrors operation for operation|
| `createDeliveryRun`| `NORMAL`| —|
| `createEvidence`| `CRITICAL_WRITE`| issues a short-lived single-object upload capability|
| `createEvidenceRetrievalAuthorization`| `CRITICAL_WRITE`| issues a short-lived single-object retrieval capability|
| `createPickupManifest`| `NORMAL`| —|
| `createPickupRequest`| `NORMAL`| —|
| `createRiderIdentity`| `CRITICAL_WRITE`| creates a rider's identity under maker-checker|
| `createRoadExpense`| `CRITICAL_WRITE`| money — records an expense obligation|
| `createStaffIdentity`| `CRITICAL_WRITE`| creates an identity under maker-checker|
| `blockAdHocSender`| `CRITICAL_WRITE`| stops a customer transacting: a block on an ad-hoc sender, in one hub or in every hub (`SLICE-008`, D-08-09)|
| `correctVendorContact`| `NORMAL`| — Corrects the phone and the email of an `ACTIVE` or `SUSPENDED` vendor (`SLICE-008`, D-08-15 (4)); never the recovery channel of its sign-in, and no money moves and no custody changes|
| `createVendorPickupLocation`| `NORMAL`| —|
| `createVendorOrganization`| `CRITICAL_WRITE`| creates a vendor record and its shared portal account under maker-checker|
| `deactivateCourierProvider`| `CRITICAL_WRITE`| withdraws an approval every registered handoff depends on|
| `decideHeldParcelDisposition`| `CRITICAL_WRITE`| custody decision over another party's goods, hub-scoped and reasoned|
| `deactivateVendorPickupLocation`| `NORMAL`| —|
| `decideVendorOrganization`| `CRITICAL_WRITE`| privileged approval that confers operational standing, and issues the one credential setup grant|
| `decideAdjustmentResolution`| `CRITICAL_WRITE`| privileged approval that moves money out, and it resolves the adjustment — the class `decideRoadExpense` already holds, for the same reason|
| `decideDeliveryLocationChange`| `CRITICAL_WRITE`| authorised change to the delivery obligation|
| `decideRoadExpense`| `CRITICAL_WRITE`| privileged approval of money|
| `dispatchDeliveryRun`| `CRITICAL_WRITE`| atomic dispatch — one failed gate rolls the run back. **In the contract and served by nothing** (stated 21 December 2026): the commit is the assigned rider's receipt of an approved load (`acknowledgeDeliveryRunLoad`, `CRITICAL_WRITE` all or none), and a refusal of the approval or the receipt writes `dispatch.run.rollback`|
| `disableVendorAllowance`| `CRITICAL_WRITE`| withdraws a financial standing — the commercial gate reads it on the next priced order|
| `dispatchManifest`| `CRITICAL_WRITE`| dispatch allocation, atomic|
| `escalatePickupRequest`| `NORMAL`| —|
| `enableVendorAllowance`| `CRITICAL_WRITE`| extends a financial standing against the global limit — Platform Admin only|
| `escalateHeldParcel`| `CRITICAL_WRITE`| privileged exceptional disposition of goods in custody — Platform Admin only|
| `escalateRecipientConfirmation`| `NORMAL`| —|
| `extendPickupAttempts`| `CRITICAL_WRITE`| authorised override of an approved ceiling|
| `failDeliveryStop`| `CRITICAL_WRITE`| failed-delivery attribution; custody stays with the Rider|
| `getAccountingExport`| `NORMAL`| — A metadata read. It moves no custody, money or allocation, and it reaches no package: the bytes are behind `createAccountingExportRetrievalAuthorization`|
| `getCurrentSession`| `NORMAL`| —|
| `getQueueSummary`| `NORMAL`| — A read: the count of the work waiting in each queue the session may read (task C1). One request, one `count(*)` per queue (five of them an index lookup; the pool of confirmed pickups reads every confirmed request, which the marker of the plan's performance task will end); **each count is bounded at 3 seconds, and a longer count ends the read as a failed read (`AC-QSUM-13`)**; it returns no record, writes nothing and is `background` activity|
| `getRider`| `NORMAL`| — The rider roster's detail read, and the `ETag` source `reregisterRiderDevice` takes. Identity and readiness only; it moves no custody, money or allocation|
| `getStaffIdentity`| `NORMAL`| — The `ETag` source for the staff-targeted mutations. A read; it moves nothing|
| `getVendorAccount`| `NORMAL`| — The `ETag` source for the vendor-targeted mutations. Readiness only, never a credential|
| `getVendorOrganization`| `NORMAL`| — A read, and the `ETag` source `decideVendorOrganization` takes (`SLICE-008`). The application of one vendor: no address, no secret, no link|
| `getDailyOperationsCashReport`| `NORMAL`| A `DERIVED-PROJECTION` read (`domain-model.md` §6.13) — moves no custody, money or allocation|
| `getCarrierHandoff`| `NORMAL`| —|
| `listApprovedAgents`| `NORMAL`| —|
| `listCarrierHandoffs`| `NORMAL`| —|
| `listCourierProviders`| `NORMAL`| —|
| `listRunCustodyHandovers`| `NORMAL`| —|
| `getRunCustodyHandover`| `NORMAL`| A read, and the `ETag` source the acceptance and the failure of a handover take (S1.24). An authorised staff read of a handover in another hub writes one `auth.hub_boundary.crossed`|
| `openParcelCustodyReturn`| `CRITICAL_WRITE`| —|
| `confirmParcelCustodyReturn`| `CRITICAL_WRITE`| —|
| `reactivateCourierProvider`| `CRITICAL_WRITE`| restores an approval to receive custody|
| `recordHandoffOutcome`| `CRITICAL_WRITE`| covered-mode outcome — `DELIVERED` earns the charge and `RETURNED` brings custody back|
| `registerCourierProvider`| `CRITICAL_WRITE`| privileged approval — an entry may receive custody from registration|
| `resolveParcelCustodyVariance`| `CRITICAL_WRITE`| —|
| `getParcelCustodyReturn`| `NORMAL`| —|
| `listParcelCustodyReturns`| `NORMAL`| —|
| `getDeliveryRun`| `NORMAL`| —|
| `getHubIntake`| `NORMAL`| —|
| `listHubIntakes`| `NORMAL`| —|
| `acquireIntakeLock`| `NORMAL`| advisory — the count's own transition and idempotency guards decide the outcome (§22.8)|
| `listReceivingRuns`| `NORMAL`| — A read: the receiving queue by run, with names and no phone number (Run D, S1.35b; `hub.read`). It returns no declared count of a blind-count vendor|
| `getReceivingRun`| `NORMAL`| — A read: a run's receiving page, each vendor with its parcels and its own `ETag` (Run D, S1.35b; `hub.read`). A read of a run in another hub writes one `auth.hub_boundary.crossed`|
| `listMissingParcels`| `NORMAL`| — A read: the parcels being searched for, or written off and awaiting the record "Vendor told" (Run D, S1.35b; `hub.read`)|
| `getEvidenceLimits`| `NORMAL`| — A read of configuration: the allowed types and the largest size of a file of evidence (Run D, S1.35b; OB-S1-110). It moves no custody, money or allocation and returns no secret|
| `recordParcelArrival`| `NORMAL`| a tap on a parcel's photo, idempotent by nature and reversible while its vendor is open (Run D, S1.35b); the vendor's finish is the authoritative act|
| `finishCheckIn`| `CRITICAL_WRITE`| the hub's count of a vendor is the close authority and routes the case to Senior Ops (Run D, S1.35b)|
| `addExtraParcel`| `CRITICAL_WRITE`| records a parcel in the hub's custody that the rider never photographed, and sends the case to Senior Ops (Run D, S1.35b)|
| `correctIntakeCount`| `CRITICAL_WRITE`| a senior officer changes an authoritative count or check-in, with a reason, audited as an enhanced event (Run D, S1.35b; D-D8)|
| `getPaymentCollection`| `NORMAL`| —|
| `getPickupManifest`| `NORMAL`| —|
| `getPickupRequest`| `NORMAL`| —|
| `getRecipientConfirmation`| `NORMAL`| —|
| `getRunCashSummary`| `NORMAL`| —|
| `getStopPaymentDemand`| `NORMAL`| —|
| `getVendorOperationalEligibility`| `NORMAL`| —|
| `listVendorSuspensionHolds`| `NORMAL`| — The worklist of the held items a hub answers for (`SLICE-008`, 5.130.0, D-08-11): the vendor's name, where the item is, its state, the hub, the grounds category and for how long; never the reason or who suspended|
| `getVendorSuspensionHold`| `NORMAL`| — One held item, and the `ETag` a decision takes|
| `getVendorAllowance`| `NORMAL`| — A read, and the `ETag` source `enableVendorAllowance` and `disableVendorAllowance` take (`SLICE-008`, 5.128.0). The allowance of one vendor, an all-hub reader's: a decision, no amount and nothing about credit|
| `initiateHandshake`| `CRITICAL_WRITE`| sender verification gates collection|
| `initiatePaymentCollection`| `CRITICAL_WRITE`| money — commits a PaymentAttempt|
| `initiateReturn`| `CRITICAL_WRITE`| Return obligation — commits a `ReturnRecord`, snapshots the fee and derives the settlement path|
| `initiateRunCustodyHandover`| `CRITICAL_WRITE`| custody transfer opens|
| `itemizeOrder`| `CRITICAL_WRITE`| authoritative price freeze|
| `listAccountingExports`| `NORMAL`| —|
| `listAssignableStaffRoleBundles`| `NORMAL`| — The bundles `createStaffIdentity` may name. A read of configuration; it moves no custody, money or allocation, and returns no permission and no holder|
| `listDeliveryCommitments`| `NORMAL`| —|
| `listDeliveryRuns`| `NORMAL`| —|
| `listHubCashReconciliations`| `NORMAL`| —|
| `listOperationalPaymentDemands`| `NORMAL`| —|
| `listPickupManifests`| `NORMAL`| —|
| `listPickupRequests`| `NORMAL`| —|
| `listVendorDevices`| `NORMAL`| —|
| `lookupRecords`| `NORMAL`| — A read, though a POST so that a number typed in full is in no URL (task C2, C2.1): finds a record by its code, a name or a phone number typed in full. One short statement for each kind the session may search (at most five, each in a transaction of its own key and in the scope of that key's grant), each limited to eight rows and ordered. A code is an index probe on the unique code of the table; a phone number is an equality on the request's two contact phones (an index on each, migration `0076`) or on the rider's unique phone; **a name is a scan of the requests that are current work with a case-insensitive prefix condition, which no index can serve under row-level security and which a window of current work does not bound while a collected request stays `CONFIRMED`: the measure, the cause and the options are in [the feature, section 14](../features/operations/global-lookup.md#14-unresolved-requirements)**. It runs through the locked path of the runner, because it is a POST: the cost and the lock that path takes are in the same section. It returns pointers (and a request's sender name) and never a record, writes only the hub-crossing audit event of the lists, and is `qualifying` activity|
| `listRiders`| `NORMAL`| — A hub-scoped roster read|
| `listSessions`| `NORMAL`| — The read `revokeSession` needs; no credential, hash or bundle contents|
| `listStaffTrustedBrowsers`| `NORMAL`| — The read `revokeStaffTrustedBrowsers` needs; labels and dates, no credential|
| `listTrustedBrowsers`| `NORMAL`| — A person's own trusted browsers; labels and dates, no credential|
| `listStaffIdentities`| `NORMAL`| — The approver's queue|
| `listStaffBundleChanges`| `NORMAL`| — A read: the permission-review history of one staff member (`SLICE-009`, Milestone D), under `staff.read`, one definer function that reads the person's changes with their names; it moves nothing and is not paged (a row is one human decision on one person)|
| `listVendorAccounts`| `NORMAL`| — A hub-scoped account read|
| `listVendorOrganizations`| `NORMAL`| — A hub-scoped read of the vendors' applications, the approver's queue and the history (`SLICE-008`), cursor-paged, oldest first|
| `listReasonDefinitions`| `NORMAL`| —|
| `listRedeliveries`| `NORMAL`| —|
| `listRoadExpenses`| `NORMAL`| —|
| `openCashHandover`| `CRITICAL_WRITE`| physical cash custody|
| `overrideServiceWindow`| `CRITICAL_WRITE`| authorised override of the customer service window|
| `proposeAdjustmentResolution`| `CRITICAL_WRITE`| commits how money owed back will be resolved — an authorised financial act, even though nothing moves until it is approved|
| `proposeBundleChange`| `CRITICAL_WRITE`| proposes a change to granted authority|
| `reassignPickupRequestHub`| `CRITICAL_WRITE`| moves the authoritative responsible Hub|
| `receiveHubtelPaymentCallback`| `CRITICAL_WRITE`| provider-authoritative payment truth is committed and acknowledged|
| `recordCashDisposition`| `CRITICAL_WRITE`| physical cash leaves custody|
| `recordCarrierHandoff`| `CRITICAL_WRITE`| custody leaves Melarc entirely, and a Station Drop fee is earned at that instant|
| `recordCollection`| `CRITICAL_WRITE`| custody — parcels pass from sender to Rider|
| `recordConfirmationAttempt`| `NORMAL`| —|
| `recordDoorstepContact`| `NORMAL`| —|
| `recordHubCashCount`| `CRITICAL_WRITE`| cash reconciliation|
| `recordNextStopContact`| `NORMAL`| —|
| `recordRecipientCashPayment`| `CRITICAL_WRITE`| money and physical cash custody|
| `reactivateVendor`| `CRITICAL_WRITE`| restores commercial standing and resumes every held item in one act|
| `recoverStaffCredential`| `CRITICAL_WRITE`| privileged credential recovery|
| `recoverVendorCredential`| `CRITICAL_WRITE`| privileged credential recovery|
| `registerRiderDevice`| `CRITICAL_WRITE`| binds a device identity|
| `reissueStaffCredentialSetup`| `CRITICAL_WRITE`| privileged act issuing a fresh setup grant|
| `reissueVendorCredentialSetup`| `CRITICAL_WRITE`| privileged act issuing a fresh setup grant|
| `reportPickupFailure`| `CRITICAL_WRITE`| failed-attempt attribution; custody does not pass|
| `openSecurityRiskHold`| `CRITICAL_WRITE`| Restricts a vendor's new business; Enhanced-audited|
| `clearSecurityRiskHold`| `CRITICAL_WRITE`| Lifts that restriction once no other hold is open|
| `listSecurityRiskHolds`| `NORMAL`| —|
| `stageParcelPhotos`| `NORMAL`| puts the photos of a count aside in a batch (D-E1); no custody passes and no money moves: the count is the `CRITICAL_WRITE`|
| `releaseParcelPhotos`| `NORMAL`| takes back photos staged by mistake, before the count (D-CL22): a row that records who and when, nothing changed or removed; no custody passes and no money moves: the count is the `CRITICAL_WRITE`|
| `skipPickupStop`| `CRITICAL_WRITE`| **Terminal for the stop, and it unblocks run completion** — §4's guard needs every stop terminal. Notifies the Vendor|
| `returnPickupStopToPool`| `CRITICAL_WRITE`| releases the claim a skipped stop holds on its request and ends the rider commitment: the request is back on the pool, once and never undone|
| `requestAccountingExport`| `CRITICAL_WRITE`| writes the `AccountingExport` record that authorises payment facts to leave the platform, under an Enhanced audit event (§38.5 category 8) — classified with `createEvidence`, which carries the class for issuing a short-lived single-object capability. **This operation is substantively `ASYNC` and the class could not be applied**: its authoritative work completes after the response, `status` advances `REQUESTED → GENERATED`/`FAILED` with no caller present, and `getAccountingExport` is the completion-polling path — but contract-consistency validation's `HANDLE` rule is unsatisfiable by any operation in this contract (see the `ASYNC` note above). **Reversible in one line if that rule is widened**|
| `requestAdditionalDeviceGrant`| `CRITICAL_WRITE`| security authority — the authoritative `SetupGrant` is created in the request, the same reasoning `requestCredentialRecovery` uses and the same reason a `202` does not make it `ASYNC`|
| `requestCredentialRecovery`| `CRITICAL_WRITE`| security authority — where the principal exists the authoritative `RecoveryRequest` is created in the request|
| `requestDeliveryLocationChange`| `NORMAL`| —|
| `requestDeliveryOtp`| `CRITICAL_WRITE`| the payment gate and the OTP verification-path state are authoritative handover work|
| `requestOnePackageException`| `NORMAL`| —|
| `requestReturnOtp`| `CRITICAL_WRITE`| the return-fee gate and the OTP verification-path state are authoritative handover work, mirroring `requestDeliveryOtp`|
| `requestRiderSignInChallenge`| `CRITICAL_WRITE`| issues a challenge whose nonce a failure consumes|
| `requestSmsHandshakeFallback`| `CRITICAL_WRITE`| fallback verification state gates pickup custody confirmation|
| `requestVerificationFallback`| `CRITICAL_WRITE`| creates the authoritative audited fallback request feeding the controlled verification exception|
| `reregisterRiderDevice`| `CRITICAL_WRITE`| rebinds a device identity|
| `resetStaffMfa`| `CRITICAL_WRITE`| privileged security act|
| `enrolStaffMfa`| `CRITICAL_WRITE`| security authority — sends the link to a first authenticator (D-09-22)|
| `beginMfaFirstEnrolment`| `CRITICAL_WRITE`| security authority — begins a first authenticator with its link and the person's password (D-09-22)|
| `checkMfaFirstEnrolmentLink`| `NORMAL`| — A read that changes nothing and provisions nothing: it judges a first authenticator's link as `beginMfaFirstEnrolment` does|
| `resolveCashVariance`| `CRITICAL_WRITE`| cash reconciliation|
| `resolveHubCashVariance`| `CRITICAL_WRITE`| cash reconciliation|
| `reviseDeliveryCommitment`| `CRITICAL_WRITE`| revises an authoritative customer commitment, with attribution|
| `revokeVendorDevice`| `CRITICAL_WRITE`| security authority — removes a registered browser credential and terminates the session bound to it|
| `revokeRiderDevice`| `CRITICAL_WRITE`| security authority — revokes a device binding|
| `revokeSession`| `CRITICAL_WRITE`| security authority — revokes a Session|
| `revokeStaffTrustedBrowsers`| `CRITICAL_WRITE`| security authority — removes the trusted browsers of a staff identity|
| `revokeTrustedBrowser`| `CRITICAL_WRITE`| security authority — removes a trusted browser|
| `riderSignIn`| `CRITICAL_WRITE`| authentication authority|
| `scheduleRedelivery`| `CRITICAL_WRITE`| creates a redelivery obligation with snapshotted charges|
| `setDeliveryStopOrder`| `NORMAL`| —|
| `setDefaultVendorPickupLocation`| `NORMAL`| —|
| `setManifestStopOrder`| `NORMAL`| —|
| `signOut`| `CRITICAL_WRITE`| ends a Session|
| `staffSignIn`| `CRITICAL_WRITE`| authentication authority|
| `startDeliveryRun`| `CRITICAL_WRITE`| custody — the Rider takes the delivery run|
| `startRun`| `CRITICAL_WRITE`| custody — the Rider takes the run|
| `suspendVendor`| `CRITICAL_WRITE`| blocks a login, terminates sessions and places every non-terminal item in custody hold|
| `submitBlindCount`| `CRITICAL_WRITE`| the blind count is authoritative and unrepeatable|
| `updateVendorPickupLocation`| `NORMAL`| —|
| `submitHubHandover`| `CRITICAL_WRITE`| custody returns to the Hub|
| `recordHubHandover`| `CRITICAL_WRITE`| custody returns to the Hub in the hub's name: an officer closes a run no rider can (SLICE-001 Stage 5, 1c; D-CL2)|
| `getHubHandoverForm`| `NORMAL`| — A read: what the officer's close is pre-filled with, the run's collected counts (D-CL2; `hub.handover.record`)|
| `submitVendorContactAssistance`| `NORMAL`| records Vendor input synchronously; Ops decides authority later, and this call is not itself an asynchronous job|
| `upsertReasonDefinition`| `CRITICAL_WRITE`| governs the Reason Catalogue every failure path cites|
| `vendorSignIn`| `CRITICAL_WRITE`| authentication authority|
| `verifyHandshake`| `CRITICAL_WRITE`| verification decides whether custody may pass|
| `addDeliveryStops`| `NORMAL`| — Adds orders to a DRAFT run (SLICE-002, Stage A); no money moves and no custody changes|
| `addPickupStops`| `NORMAL`| — Adds requests to a DRAFT manifest (SLICE-002, Stage A); no money moves and no custody changes|
| `cancelDeliveryRun`| `NORMAL`| — A DRAFT run only (SLICE-002, Stage A); its orders are released in the state they had, and no money moves|
| `liftAdHocSenderBlock`| `CRITICAL_WRITE`| lets a blocked customer transact again, at the tier that blocked it or above (`SLICE-008`, D-08-09)|
| `listAdHocSenderBlocks`| `NORMAL`| — A read: the blocks of one sender the caller may read, by reach (`SLICE-008`, D-08-09; `vendor.read`)|
| `listReadyPool`| `NORMAL`| — A read: the orders a delivery run may be built from (SLICE-002, Stage A; `dispatch.read`)|
| `listRecipientConfirmations`| `NORMAL`| — A read: the confirmations to work, the escalations and a rider's calls (SLICE-002, Stage A; `dispatch.read`)|
| `removeDeliveryStop`| `NORMAL`| — A DRAFT run only (SLICE-002, Stage A); the stop is skipped as `STOP_REMOVED`, never deleted|
| `releaseDeliveryRunForConfirmation`| `CRITICAL_WRITE`| dispatch allocation: the rider's delivery-day calls begin, after the readiness verdict (SLICE-002, task C4)|
| `recordRiderReadiness`| `CRITICAL_WRITE`| allocates a shared motorcycle, a substitution under its own key, and decides whether the rider may be released (task C4)|
| `reportMotorcycleIssue`| `CRITICAL_WRITE`| blocks a motorcycle from every release, approval and start at once (task C4)|
| `clearMotorcycleForService`| `CRITICAL_WRITE`| the privileged return of a reported motorcycle to service (task C4)|
| `listRiderReadiness`| `NORMAL`| — A read: the riders' check-ins, bikes and verdicts of a day, and the open reports (task C4)|
| `reorderMyDeliveryStops`| `NORMAL`| — The rider's own order of its pending stops; no approval, price or custody moves (task C4)|
| `transferDeliveryStops`| `NORMAL`| — Parcels move between two DRAFT runs of one hub; no money and no custody move (SLICE-002, task C2)|
| `reopenDeliveryRun`| `NORMAL`| — A cancelled run returns to DRAFT with its parcels still eligible; no money and no custody move (SLICE-002, task C2)|
| `claimRecipientCall`| `NORMAL`| — An advisory marker of who is calling; nothing moves (SLICE-002, task B6)|
| `sendPreDeliverySms`| `NORMAL`| — An officer's early send of a recipient's morning SMS; nothing moves and the notification lane sends it (SLICE-002, task B8)|
| `addOrderContact`| `NORMAL`| — Another contact kept with a parcel, or one reconfirmed for the day; it redirects nothing (SLICE-002, task B7)|
| `listOrderContacts`| `NORMAL`| — A read: the contacts of a parcel, an officer's all and the rider's reconfirmed for the day (SLICE-002, task B7)|
| `confirmOrderContact`| `NORMAL`| — A contact kept with a parcel reconfirmed for the day without typing its number again (SLICE-002, the Batch 5 corrections)|
| `listDeliveryLocationChanges`| `NORMAL`| — A read: the requests of a different place for a parcel and their history (SLICE-002, X67)|
| `reviseDeliveryCommitments`| `CRITICAL_WRITE`| revises several authoritative customer commitments, each with attribution (SLICE-002, task B5)|
| `listHeldParcels`| `NORMAL`| — A read: the held parcels of the hubs of the grant, a page at a time (SLICE-002, task B9)|
| `recordHoldFollowUp`| `NORMAL`| — A follow-up or a review flag; it moves no state (SLICE-002, task B9)|
| `decideHoldExtension`| `CRITICAL_WRITE`| Senior Ops authorises the one extension of a held parcel (SLICE-002, task B2)|
| `reinstateRefusedConfirmation`| `CRITICAL_WRITE`| records the words that lift a refusal and return the parcel to the call (SLICE-002, tasks B9 and B3)|
| `recordVendorHoldInstruction`| `NORMAL`| — A Vendor’s instruction, recorded; it acts on nothing (SLICE-002, task B3)|
| `recordContactInstruction`| `NORMAL`| — What a sender said outside the app, recorded; it acts on nothing (SLICE-002, task B3)|
| `getOrderContactException`| `NORMAL`| — A read: one parcel’s exception, for an officer or its Vendor (SLICE-002, task B3)|
| `endOrderContact`| `NORMAL`| — An officer ends a contact; nothing else moves (SLICE-002, task B7)|
| `approveDeliveryRunLoad`| `CRITICAL_WRITE`| dispatch allocation and privileged approval: Ops approves the load the rider will receive, every check judged under locks (SLICE-002, task D1)|
| `withdrawDeliveryRunApproval`| `CRITICAL_WRITE`| dispatch allocation: the approval that would let the load be received is withdrawn (SLICE-002, task D1)|
| `acknowledgeDeliveryRunLoad`| `CRITICAL_WRITE`| dispatch commit: the rider receives the approved load, and in one transaction the run is dispatched, its orders assigned and the amounts expected recorded (SLICE-002, task D2)|
| `reportLoadDiscrepancy`| `NORMAL`| — A rider's report against the load it was shown; before the receipt it ends the approval, after it it is a dispute that blocks the start (SLICE-002, task D2 part 2)|
| `resolveLoadDiscrepancy`| `NORMAL`| — Ops removes and holds a missing parcel, isolates a damaged one, identifies an unexpected one or closes a dispute by a verified outcome (SLICE-002, task D2 part 2)|
| `recallDeliveryRunLoad`| `CRITICAL_WRITE`| dispatch reversal: a received load is recalled before its start, parcel by parcel, and on completion the run is a draft again and each verified parcel returns to its earlier state (SLICE-002, task D2 part 2)|
| `recordDeliveryRunLoadReceipt`| `CRITICAL_WRITE`| dispatch commit on the rider's behalf: an officer records the receipt on the rider's own direct word; the same transaction as the rider's (SLICE-002, task D2)|
| `removePickupStop`| `NORMAL`| — A DRAFT manifest only (SLICE-002, Stage A); the stop is skipped as `STOP_REMOVED`, never deleted|
| `terminateVendor`| `CRITICAL_WRITE`| ends the relationship; obligations survive and no balance is closed|
| `waiveCancellationCharge`| `CRITICAL_WRITE`| money, by privileged waiver|
| `withdrawAgentApproval`| `CRITICAL_WRITE`| withdraws an agent's approval to take custody|

**Seven operations return `202` and every one of them is `CRITICAL_WRITE` or `NORMAL`, because the clock decides the class and the status code does not.** `receiveHubtelPaymentCallback` commits provider-authoritative payment truth and acknowledges it — §5.1 gives a callback its own critical-write clock. `staffSignIn` returns `202` when a second factor is required, which is an authoritative step in an authentication it has not finished. The remaining five are the rows D-R1 reclassified above. **A `202` describes what the response body promises, not whether the request committed something that matters** — and contract-consistency validation now refuses an `ASYNC` classification that rests on a status code.

### 5.4 The capacity proof model

| Run| Shape| Passes when|
|---|---|---|
| **Baseline 1×**| The complete approved launch workload of §5.2| p95 targets hold · no unexpected 5xx · no duplicate business effect · no lost asynchronous work · **no cross-Hub, Vendor or Rider leakage** · no monotonic queue-age growth · database and worker capacity bounded|
| **Peak 3×**| 3× request and burst rate for **30 minutes**, up to **75 concurrent staff-equivalent**, with proportionate compression of files, dashboards and queued work| p95 still met · **no incorrect business failure** · queue and backpressure remain recoverable|
| **Soak 2×**| **4 hours**| p95 holds · memory and connection use do not grow without bound · queue age returns to baseline · **retries do not multiply business effects** · no progressive degradation|
| **Stress to degradation**| Increase until one or more limits are observed| Establishes the actual ceiling, names the **first constrained resource**, and validates graceful degradation. **The discovered ceiling is diagnostic and is not a Product promise**|

**A scenario is not a PASS because HTTP requests returned.** Every run verifies **business invariants** afterwards, and §37.6's negative-access tests run **under concurrency** — **a performance optimisation that bypasses RLS is rejected automatically**, not traded off against latency.

### 5.5 The load and resilience scenario matrix

**Fifteen scenarios, and the last eleven are the ones that decide whether Melarc degrades safely.**

| #| Scenario| What it must prove|
|---|---|---|
| 1| Ordinary launch workload| §5.4 baseline criteria|
| 2| **3× peak for 30 minutes**| §5.4 peak criteria|
| 3| **2× soak for 4 hours**| §5.4 soak criteria|
| 4| Dashboard, filter and report load| Read load does not starve write paths|
| 5| Asynchronous export burst| Bulk work does not starve recovery or operational queues|
| 6| Evidence and file burst, at the §5.2 volume and the §5.5a byte profile| Object-service throughput and the short-lived capability path hold|
| 7| **All launch Riders reconnecting after offline work**| No duplicate business effect on replay; idempotency keys hold|
| 8| Scheduled-job collision at business schedule boundaries| Jitter works; simultaneous clock jobs do not retry in lockstep|
| 9| Queue backlog| Oldest-message age drives scale-out and returns to baseline|
| 10| **Broker unavailable**| Outbox intent persists; nothing is marked published before acknowledgement (§3.2b)|
| 11| **SMS provider degraded or down**| The Ops-assisted fallback completes handovers; **no global OTP bypass appears**|
| 12| **Payment provider slow, down, or returning an unknown result**| **No blind retry**; `STATUS_UNKNOWN` reconciliation engages (§3.2a)|
| 13| Database latency or degradation| Bounded worker concurrency protects the connection budget|
| 14| Worker crash and restart| Partial work resumes idempotently; no duplicated effect|
| 15| Stress to limit| §5.4 stress criteria|

### 5.5a The Evidence and file workload fixture — D-R1

**500 file operations a day is a count, not a workload.** Five hundred 1 MiB captures and five hundred 15 MiB captures are different tests of the object service, the signed-capability path and the network, and the §5.2 volume alone does not say which one was run.

| Share of operations| File size|
|---|---|
| **70%**| **1 MiB**|
| **25%**| **5 MiB**|
| **5%**| **15 MiB**|

Every file is a **valid** test artifact with approved MIME type, signature and checksum behaviour, so the run exercises the accept path rather than the rejection path. **Scenario 6 uses this distribution at baseline, peak and soak scale.**

**This is a performance test fixture and must not be read as the platform's upload-size limit.** No Product rule here sets a maximum Evidence file size, and this distribution does not create one — it describes what the load test sends, not what the product accepts.

**Scenarios 11 and 12 are Gate C regressions as much as load tests.** An outage is exactly when someone proposes a shortcut, and these two exist to prove the approved paths hold under pressure rather than to measure throughput.

### 5.5b What has been measured of SLICE-002's reads and its largest run — this machine's figures *(Batch 12, Part E, items 4 and 5)*

**Not a proof of §5.1's targets**: they are 95th percentiles, which a handful of observations cannot establish, so every sample is told as it was taken (`alone/hub-read-plans.db.test.ts`, `alone/delivery-run-maximum.db.test.ts`; no wall-clock assertion, no raised timeout, nothing retried). **Environment:** PostgreSQL 18.6 on the developer's Windows 11 workstation (12 logical cores, 16 GiB; `shared_buffers` 128 MB, `work_mem` 4 MB, `effective_cache_size` 4 GB, JIT on), Node 24, the API on a pool of four, nothing else running. **Data set** (the documented launch hub, §5.2): 49 parcels a day over 3 service days (147 in flight: 7 zones, 123 single parcels and 12 visits of two, 15 with the off-day fee, 42 paid by the sender), 2,000 delivered orders, 3,000 completed runs, 150 vendors and 10 riders (and the 11 of each the fixtures add), 20 parcels held; the orders by the real intake and itemization. **Not built:** a year of orders (about 15,000), the priority levels of a second commitment, calls, a history of stops.

| Read (class NORMAL, limit 3 s)| Rows the database gave → the answer| Statements of the request| Samples, one by one (ms)|
|---|---|---|---|
| `listReadyPool`, page 25| 31 → 25: the whole day's pool and its 31 cards, whatever the page, the zone or the token| 27 (7 are the session's authentication)| 388.4, 283.9, 368.4, 318.3, 283.5, 279.6, 258.3|
| `listRecipientConfirmations`, view ALL, page 25| 147 → 25: the facts of every parcel before departure, and the counts of every view| 35| 458.7, 273.9, 259.2, 262.4, 268.2, 283.0, 243.1|
| the same, the parcels of one number| 2 → 2: narrowed in the database, by a scan of the orders for the number| 35| 31.3, 34.0, 33.5, 32.4, 32.4, 32.8, 31.8|
| `lookupRecords`, a name word, then an exact number| 8, then 2 calls| 59, then 46| 66.1, 69.5, 67.5, 69.7, 70.5, 66.1, 65.0; 30.6, 29.9, 29.6, 32.0, 29.9, 29.6, 31.5|
| `listHeldParcels`, page 100| 20 → 20| 23| 65.2, 48.3, 47.1, 70.5, 67.2, 65.8, 46.6|
| `listDeliveryRuns`, page 25| 3,000 runs read and sorted → 25| 24| 40.8, 33.9, 31.6, 31.8, 32.2, 31.0, 31.8|

**What the plans say** (the statements each request ran, nested ones included, from `auto_explain` on a read-only replay as the application's login; the full text is kept where `MELARC_PLANS_OUT` names a file). *The API's grouping still loads the whole of its list on every request:* the pool's page and zone (its token, by the code, is applied in the same function) and the queue's page and view do not reach the database (the statements are the same text for each, asserted), so the database does for a page of 5 what it does for a page of 100; the application sends a fixed number of statements and the database runs many inside its functions (the pool 1,062 statements for 31 parcels, among them 25 revisions of the page and 292 evaluations of the terms in force; the queue 1,947 for 147). *Access paths:* the pool's selection uses `delivery_commitment_hub_idx` (hub, committed date) and reads the 50 commitments of the day, not the history; the queue's facts, the holding area's candidates and the two searches read the hub's **whole `order` table** by a sequential scan (2,000 rows removed by the filter): the only index is (hub, creation), which cannot skip a delivered order, so those reads grow with the history (the holding read took 28–39 ms with 240 orders and 47–70 ms with 2,147: a line through the two sizes reaches 3 s at about 160,000 orders, **an extrapolation and not a measurement**); the run list reads every run of the hub and sorts (12–20 ms at 303 runs, 31–41 at 3,000). **No plan or count breaks a target at the documented scale, so nothing was changed and no index is proposed.**

**One run of 1 parcel against one of 64, the largest the contract allows** (`MAX_RUN_ORDERS`; `pnpm --filter @melarc/api exec vitest run --project database-alone test/database/alone/delivery-run-maximum.db.test.ts`, one process, 149 seconds, on 21 December 2026): every request cost the same number of statements at both sizes, the approval 56, the receipt 52, a refusal 42, a request on a list read before a change 40 (7 of each are the session's authentication), and **5 more when the session's activity write is due**, which is incidental and counted apart. Times in ms, one by one, against the limit of the class (`CRITICAL_WRITE` 5 s; `getDeliveryRun` `NORMAL` 3 s). Approval, 1 parcel: 682.6, 254.2, 237.5, 302.3, 226.4; 64 parcels: 730.9, 605.8, 559.6, 709.1, 517.8. Withdrawal, 1 parcel: 272.7, 268.1, 207.3, 221.0, 184.8; 64 parcels: 530.4, 473.5, 438.9, 439.5, 434.5. Receipt (each a run of its own), 1 parcel: 344.2, 335.0, 328.0; 64 parcels: 1,286.8, 1,309.4, 1,461.3. `getDeliveryRun`, 1 parcel: 313.4, 197.7, 110.9, 139.0, 137.9; 64 parcels: 350.6, 329.7, 367.5, 348.6, 290.7. None is near its limit; **the receipt is the dearest and its time grows with the parcels (about 0.33 s for one, 1.3 to 1.5 s for 64) while its statements do not**, so the work is inside the receipt's own function. Held at both sizes: every parcel in the approval, the receipt, the cash expected and the assigned orders; a receipt whose last write fails leaves nothing and the same request is then received whole; an approval asked with the token of a list read before a change is refused (`facts_changed`) and writes nothing; a refusal writes one attempt and one `dispatch.run.rollback` however many parcels fail.

**Missing measurements** (written, not run: the owner's order of 21 December 2026 leaves the long runs to CI or the owner's machine): a year of orders, `set "MELARC_PLANS_PARCELS_PER_DAY=49" && set "MELARC_PLANS_SERVICE_DAYS=5" && set "MELARC_PLANS_INTAKES=10" && set "MELARC_PLANS_HISTORY_ORDERS=15000" && set "MELARC_PLANS_HISTORY_RUNS=3000" && set "MELARC_PLANS_DRAFT_SHARE=0" && pnpm --filter @melarc/api exec vitest run --project database-alone test/database/alone/hub-read-plans.db.test.ts` (the orders take about 4 minutes to build at the rate measured here, 31 s for 2,000); and any percentile, which is the baseline run of §5.4.

## 6. What this document does not settle

| Item| Why| Owner|
|---|---|
| Retention of logs, traces and metrics| Personal data is in scope| `OQ-028` — legal|
| Monitoring product| Implementation choice| Backend Engineer|
| **Whether the launch load tests and the pre-launch restore drill have passed**| **They have not been run.** Gate D specifies their inputs, procedure and pass/fail criteria so implementation cannot invent them — **running them is a release blocker**, not a documentation one| [IMPLEMENTATION_PLAN.md](../delivery/IMPLEMENTATION_PLAN.md)|

**Four rows left this table at Gate D, and each left by being decided rather than by being dropped:**

| Item| Closed by|
|---|---|
| ~~Availability denominator~~| **`MSC-DEC-256`**, 26 August — operating hours, with the window at `MSC-DEC-257`. This table carried it as open for eleven days afterwards|
| ~~Alert thresholds~~| **`MSC-DEC-370`** — §3.2|
| ~~Restore-test cadence~~| **`MSC-DEC-284`**, 27 August — §4.4|
| ~~Representative volumes~~| **`MSC-DEC-369`** — §5.2|

## 7. Related

[BACKGROUND_JOBS_AND_EVENTS.md](BACKGROUND_JOBS_AND_EVENTS.md) · [DEPLOYMENT_AND_ENVIRONMENTS.md](DEPLOYMENT_AND_ENVIRONMENTS.md) · [SECURITY_DESIGN.md](SECURITY_DESIGN.md) · [audit.md](../contracts/audit.md)

---

## 5. Security Incident Response Plan

*Added 13 September 2026 — CRIT-12 audit remediation.*

**This plan is the authoritative incident response procedure.** It is not guidance and it is not a template — it is what happens. Deviation requires Incident Commander sign-off and is logged as an incident action.

### 5.1 Incident classification

| Severity| Definition| Example|
|---|---|---|
| **P0 — Active breach**| Confirmed unauthorised access to production data or live systems| Compromised admin credential with active use; confirmed data exfiltration; attacker-controlled admin session|
| **P1 — Suspected breach**| Strong indicators of compromise, not yet confirmed| Anomalous high-volume API access pattern; unexpected privilege escalation; admin action from unusual location|
| **P2 — Security defect**| Vulnerability identified, not yet exploited| OWASP finding from test; misconfiguration detected in audit; exposed secret in log|

**P0 and P1 activate this plan immediately.** P2 is handled through normal sprint prioritisation unless the window for exploitation is imminent, in which case it is elevated to P1.

### 5.2 Command roles

| Role| Responsibility| On-call|
|---|---|---|
| **Incident Commander**| Platform Admin or CTO. Single decision authority for the duration. Declared at P0/P1 onset — every action from that moment requires their knowledge.| Yes|
| **Security Lead**| Leads technical investigation and containment. Produces timeline of events for Legal.| Yes|
| **Legal/Compliance**| Regulatory notification decisions and external communication sign-off. Invoked immediately on P0.| On-call via email|
| **Communications Lead**| Vendor and customer-facing communication. Drafts; Legal signs off.| On-call via email|

**No action that changes production state happens without the Incident Commander's knowledge.** This includes account revocations, secret rotations, service isolations and database operations.

### 5.3 Detection and triage (0–1 hour)

1. **Source identification:** audit log anomaly alert (SECURITY_DESIGN.md §15.1), external security report, staff observation, or monitoring alert.
2. **Create an incident ticket** — private, time-stamped, accessible only to the response team.
3. **Classify severity** using §5.1. If uncertain between P0 and P1, classify P0 and step down if evidence supports it.
4. **Page the Incident Commander.** If unreachable within 15 minutes, escalate to CTO.
5. **Do not remediate before the Incident Commander is briefed** — premature containment can destroy forensic evidence.

### 5.4 Containment (1–4 hours)

**P0 — Active breach:**
- Immediately revoke all active sessions for affected principals (Platform Admin capability `session.revoke_all`).
- Rotate compromised secrets using the rotation procedure in SECURITY_DESIGN.md §15.5.
- If a service or database is confirmed as the entry point: isolate it at the network layer. Incident Commander authorises this.
- Preserve all audit log checkpoints before any write operation that could affect the chain.

**P1 — Suspected breach:**
- Increase audit log monitoring frequency; set up real-time streaming to the response team's channel.
- Freeze suspect accounts: set `RiderIdentity.status`, `StaffIdentity.status`, or `VendorAccount.status` to `SUSPENDED` with reason `SECURITY_INVESTIGATION`. This ends the principal's live sessions in the same transaction, because a revocation is a `Session` state change ([SECURITY_DESIGN.md](SECURITY_DESIGN.md) §15.3).
- Do not alert the suspect account holder until the Incident Commander decides.

### 5.5 Evidence preservation

- **Snapshot the audit log** and its integrity checkpoint immediately on P0/P1 declaration, before any remediation that could affect it.
- **Preserve application logs, reverse-proxy logs, and database connection and audit logs** in an immutable, time-locked S3 bucket for the duration of the incident plus 90 days.
- **Do not delete, modify, or overwrite any data** until Legal/Compliance gives written sign-off.
- **Document every action taken** in the incident ticket with actor, timestamp, and reason. This is the forensic record.

### 5.6 Regulatory notification

**72-hour window.** From the moment of awareness of a personal data breach, Melarc has 72 hours to notify the relevant supervisory authority.

| Jurisdiction| Authority| Notification deadline|
|---|---|---|
| Ghana| Data Protection Commission (DPC)| 72 hours from awareness|
| European users *(if applicable)*| Lead Supervisory Authority under GDPR| 72 hours from awareness|

**Notification must include:**
- Nature of the breach (what happened)
- Categories and approximate number of data subjects affected
- Categories and approximate number of personal data records affected
- Contact point for the authority (Legal/Compliance)
- Likely consequences of the breach
- Measures taken or proposed to address the breach

**Legal/Compliance is solely responsible** for drafting and submitting the notification. The Incident Commander provides the technical facts; Legal/Compliance translates them into the required format.

**Subject notification.** Where the breach is likely to result in high risk to individuals, data subjects must also be notified — content, timing and channel require Legal/Compliance decision.

### 5.7 Vendor and customer communication

- **Communications Lead drafts** the notification after the Incident Commander confirms the facts.
- **Legal/Compliance signs off** before any external communication is sent.
- **No communication template is stored here** — a template in a public document is an advance notice to an attacker.
- **Vendors are notified if their data was involved** — through their registered email, not through the Vendor PWA session that may be compromised.

### 5.8 Post-incident review

**Mandatory within 5 business days of incident containment.** The review is not optional and is not deferred to a "lessons-learned" backlog.

**Required outputs:**
1. **Root cause** — the specific technical or process failure that allowed the incident.
2. **Timeline** — detection, escalation, containment, notification, and resolution — with actor and timestamp for each.
3. **Remediation actions** — specific, assigned, time-bounded.
4. **Process improvements** — what changes to monitoring, access controls, or procedures would have prevented or reduced the incident.

**The review document is retained as an audit record** for at least 3 years, or the relevant legal retention period if longer.
