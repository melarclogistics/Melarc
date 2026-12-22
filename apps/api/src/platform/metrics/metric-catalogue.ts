import {
  ATTESTATION_INTEGRITY_CAUSES,
  ATTESTATION_UNAVAILABLE_CAUSES,
} from '../auth/ports/attestation-verifier.port.js';
import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_ACCESS_REMOVAL_OUTCOMES,
  IDENTITY_DECISION_ACTS,
  SESSION_PRINCIPALS,
  SIGN_IN_PRINCIPALS,
  SIGN_IN_STANDINGS,
  SUCCESSOR_REFUSAL_RULES,
} from '../auth/identity-administration/identity-administration-vocabulary.js';
import { RATE_LIMIT_COUNTERS } from '../auth/ports/rate-limiter.port.js';
import {
  ESCALATION_NOTICE_RULES,
  VENDOR_DECISION_ACTS,
  VENDOR_SUSPENSION_RESULTS,
} from '../auth/vendor/vendor-vocabulary.js';
import { DELIVERY_CHANNELS, TERMINAL_FAILURE_CLASSES } from '../delivery/delivery-vocabulary.js';
import {
  NOTIFICATION_CHANNELS,
  OUTBOX_OUTCOMES,
  SUPPRESSION_REASONS,
} from '../notifications/notification-vocabulary.js';
import {
  DELIVERY_CASE_STATES,
  APPROVAL_CHECKS,
  ASSISTED_RECEIPT_CONFIRMATIONS,
  ASSISTED_RECEIPT_REASONS,
  CALL_ACTORS,
  CALL_OUTCOMES,
  DAY_END_PART_OUTCOMES,
  DAY_END_PARTS,
  DISCREPANCY_OFFICER_RESOLUTIONS,
  DISCREPANCY_REPORT_KINDS,
  DISCREPANCY_REPORT_STAGES,
  HOLD_ACTS,
  HOLD_CLOCK_RESULTS,
  LOAD_APPROVAL_RESULTS,
  NOTICE_KINDS,
  NOTICE_STAGES,
  RECALL_EVENTS,
  RECEIPT_METHODS,
  RECEIPT_RESULTS,
  RECIPIENT_TEXTS_UNJUDGED_CAUSES,
} from './delivery-signals-vocabulary.js';

/*
 * The closed catalogue of metrics (S0.15; OBSERVABILITY_AND_RECOVERY.md §3). A metric exists only if it is defined here, with a
 * kind and, for each label, **the closed set of values the label can take**. That is what keeps a label bounded: a label value is
 * an outcome class, a bucket, a cause, never an identifier, an address, a destination or a token, and the registry refuses a
 * sample whose value is not in the set (`bounded.metrics.adapter.ts`). A metric that needs a new value, a new label or a new name
 * is added here in the same change as the code that records it, and `metric-catalogue.test.ts` holds the figures the documents
 * state to the documents.
 *
 * What serves them is the private metrics endpoint of each process (`metrics-listener.ts`, S0.68; off unless its port is configured),
 * and the thresholds and alerts that read them are `alert-rules.ts` (the alerting tool is release gate G3).
 */
/**
 * A counter and an observation are recorded by the code as things happen (`Metrics`); a **gauge** is read when the metrics are served
 * (S0.68), from the state it describes (the age of the oldest due delivery job), and the registry refuses to record one.
 */
export type MetricKind = 'counter' | 'observation' | 'gauge';

export interface MetricDefinition {
  readonly kind: MetricKind;
  /** Each label, and the values it can take. A sample names every label and no other. */
  readonly labels: Readonly<Record<string, readonly string[]>>;
  readonly description: string;
}

const define = (definition: MetricDefinition): MetricDefinition =>
  Object.freeze({
    ...definition,
    labels: Object.freeze(
      Object.fromEntries(
        Object.entries(definition.labels).map(([label, values]) => [
          label,
          Object.freeze([...values]),
        ]),
      ),
    ),
  });

export const METRIC_DEFINITIONS = Object.freeze({
  /**
   * The recovery requests that write no audit event (audit.md §5.4, `auth.recovery.requested`): counted here, and only here. The
   * single label is the outcome; it never carries what was typed, a token or a destination.
   */
  credential_recovery_requests_excluded_total: define({
    kind: 'counter',
    labels: { outcome: ['UNKNOWN_OR_INELIGIBLE', 'RATE_LIMITED', 'REJECTED'] },
    description: 'Recovery requests excluded from the audit ledger, by outcome.',
  }),
  /**
   * `RATE_LIMITED` refusals, per bucket and per cause: the bucket's ceiling, the limiter's table being full, a key too long to
   * digest (answered as any other refusal), or hash admission being full (OBSERVABILITY_AND_RECOVERY.md §3, "Counters that carry no alert yet"). The labels carry no identifier, email, phone
   * number, token or resource id. The benchmark task (S0.65) proposes an alert on the hash-admission series.
   */
  rate_limited_total: define({
    kind: 'counter',
    labels: {
      bucket: RATE_LIMIT_COUNTERS,
      cause: ['BUCKET_CEILING', 'STORE_CAPACITY', 'KEY_TOO_LONG', 'HASH_ADMISSION_FULL'],
    },
    description: 'RATE_LIMITED refusals, by bucket and cause.',
  }),
  /**
   * An admission the limiter refused to decide because live rows exist under a key version this instance does not hold (G2-04): a
   * rotation whose new key was not given to every instance before one began to write under it, or a version retired while rows
   * under it still count. The caller is answered as for any unavailable limiter (generic operational failure, fail closed); this
   * counter is how an operator finds that the deployment is in that state. It has no label: which versions are in the log of the
   * instance, by number, and never in a metric.
   */
  rate_limiter_key_incompatible_total: define({
    kind: 'counter',
    labels: {},
    description:
      'Admissions refused because live rows are under a limiter key version this instance does not hold.',
  }),
  /**
   * An enhanced-audit action refused because its audit record could not be durably written (audit.md §6): the action did not
   * happen, which is an operational block and not a logging fault (OBSERVABILITY_AND_RECOVERY.md §3). It has no label: which act,
   * and whose, is in the request log by correlation id and never in a metric.
   */
  audit_enhanced_write_failed_total: define({
    kind: 'counter',
    labels: {},
    description: 'Enhanced-audit writes that failed closed.',
  }),
  /**
   * Each answer of a provider to a credential message, by channel and result (S0.18; OBSERVABILITY_AND_RECOVERY.md §3, "Provider down":
   * every provider rejection or timeout recorded by a credential delivery job counts toward the SMS and email rates). `UNKNOWN` is a
   * timeout, a lost acknowledgement or a temporary refusal. The labels carry no identifier, destination or token.
   */
  credential_delivery_attempts_total: define({
    kind: 'counter',
    labels: {
      channel: DELIVERY_CHANNELS,
      result: ['ACCEPTED', 'UNKNOWN', 'REJECTED', 'DESTINATION_NOT_ALLOWED'],
    },
    description: 'Provider answers to credential messages, by channel and result.',
  }),
  /**
   * A credential message that fails terminally, by its non-secret outcome class: "a credential message that will not be sent is a
   * security-sensitive dead letter" (OBSERVABILITY_AND_RECOVERY.md §3). The alert on it is S0.68's.
   */
  credential_delivery_jobs_failed_total: define({
    kind: 'counter',
    labels: { outcome: TERMINAL_FAILURE_CLASSES },
    description: 'Credential messages that failed terminally, by outcome class.',
  }),
  /**
   * A claim that ended before any provider was asked, because the worker could not do what a send needs (G2-03): it does not hold the
   * key, envelope or layout version the payload was sealed in (`PAYLOAD_NOT_HELD`), or could not confirm the redemption record. The
   * message is live and waits; a rate of these is an operator's signal that a worker is incompatible with the queue, which no
   * provider rate shows. Closed reasons, no identifier.
   */
  credential_delivery_jobs_deferred_total: define({
    kind: 'counter',
    labels: { reason: ['PAYLOAD_NOT_HELD', 'REDEMPTION_UNCONFIRMED'] },
    description: 'Credential messages deferred before any provider was asked, by reason.',
  }),
  /**
   * A lease taken over because its holder left no outcome (a worker crashed, or was too slow): "leases expire without an outcome"
   * (OBSERVABILITY_AND_RECOVERY.md §3). It has no label; which job is in the worker's log by job id and never in a metric.
   */
  credential_delivery_leases_expired_total: define({
    kind: 'counter',
    labels: {},
    description: 'Delivery leases taken over after their holder left no outcome.',
  }),
  /**
   * Each answer of the private attestation verifier to the API (S0.56; SECURITY_DESIGN.md §15.2.3), by the outcome class of the port
   * (`INTERFACE_BROKEN` is an answer that is not in the interface and is thrown as a defect). The verdicts count what was decided, not who:
   * no key, chain, package or digest is a label.
   */
  attestation_verifier_calls_total: define({
    kind: 'counter',
    labels: {
      outcome: [
        'VERIFIED',
        'DEVICE_INTEGRITY_FAILED',
        'DEVICE_SECURITY_UNSUPPORTED',
        'TRUST_DATA_UNAVAILABLE',
        'INTERFACE_BROKEN',
      ],
    },
    description: 'Answers of the attestation verifier service, by outcome class.',
  }),
  /**
   * `TRUST_DATA_UNAVAILABLE` by its closed cause (SECURITY_DESIGN.md §15.2.3; OBSERVABILITY_AND_RECOVERY.md §4.3a): stale or missing data and
   * unloadable roots as the verifier says them, and an unreachable, late or overloaded verifier as the API sees them. The cause is in the
   * log and here, and never in a response.
   */
  attestation_verifier_unavailable_total: define({
    kind: 'counter',
    labels: { cause: ATTESTATION_UNAVAILABLE_CAUSES },
    description: 'Enrolments the attestation verifier could not evaluate, by closed cause.',
  }),
  /**
   * `DEVICE_INTEGRITY_FAILED` by the step of the policy that refused (SECURITY_DESIGN.md §15.2.1): a chain ending at an unknown root is visible
   * as a rate, and so is a rotation the configuration missed. The cause is also on the audit event, and never in a response.
   */
  attestation_integrity_failures_total: define({
    kind: 'counter',
    labels: { cause: ATTESTATION_INTEGRITY_CAUSES },
    description: 'Attestations the verifier refused, by the closed cause of the step that did.',
  }),
  /**
   * The registry's own account of the samples it dropped in production (OB-35), by the reason. The reason is a closed set; the
   * dropped sample's name and values are never kept.
   */
  metrics_samples_dropped_total: define({
    kind: 'counter',
    labels: {
      reason: [
        'UNKNOWN_METRIC',
        'LABEL_SET_MISMATCH',
        'LABEL_VALUE_OUT_OF_SET',
        'KIND_MISMATCH',
        'VALUE_INVALID',
      ],
    },
    description: 'Metric samples dropped for having an unbounded name, label or value.',
  }),
  /**
   * How long ago the oldest credential message that is due was queued, in seconds (retries included: the time the person it is for has
   * waited for the link): of the jobs whose next attempt is due, or whose lease ended with no outcome, and whose credential has not
   * expired, which are what the worker would claim next. Zero when none is due. Read by
   * the worker's metrics endpoint from the queue at each read (S0.68); the delivery-backlog alert of OBSERVABILITY_AND_RECOVERY.md
   * section 3 is on it. No label: the job's id is the worker log's, never a metric's.
   */
  credential_delivery_oldest_due_age_seconds: define({
    kind: 'gauge',
    labels: {},
    description:
      'Seconds since the oldest due credential message was queued; zero when none is due.',
  }),
  /**
   * How the notification lane ended or gave back each outbox envelope (S1.12; BACKGROUND_JOBS_AND_EVENTS.md §3.7), by outcome. A
   * `SCOPE_MISMATCH` is the security signal of SECURITY_DESIGN.md §14.7 step 8; an `UNKNOWN_EVENT` is an event no message answers; both wait
   * in the dead letter for a person. The labels carry no identifier: which envelope is in the worker's log and the outbox, never a metric.
   */
  notification_relay_total: define({
    kind: 'counter',
    labels: { outcome: OUTBOX_OUTCOMES },
    description:
      'Outbox envelopes the notification lane relayed, retried or dead-lettered, by outcome.',
  }),
  /** The result of each attempt to send a business text: the provider took it, will be asked again, refused it, or the schedule ended. */
  notification_sends_total: define({
    kind: 'counter',
    labels: { result: ['SENT', 'RETRY', 'REJECTED', 'SCHEDULE_EXHAUSTED', 'UNCERTAIN'] },
    description: 'Attempts to send a business text message, by result.',
  }),
  /** A text held back and never sent, by the reason the message log shows: a switch, a limit, the window's guards, an overtaken message. */
  notification_suppressed_total: define({
    kind: 'counter',
    labels: { reason: SUPPRESSION_REASONS },
    description: 'Business text messages held back and never sent, by reason.',
  }),
  /** The network's word on a text the provider took: delivered, or failed in delivery. A message that never answers counts nowhere. */
  notification_receipts_total: define({
    kind: 'counter',
    labels: { result: ['DELIVERED', 'FAILED'] },
    description: 'The network’s word on business texts the provider accepted, by result.',
  }),
  /**
   * The age of the oldest notification work that is due and not done: an outbox envelope not yet relayed or a text not yet sent. Read by the
   * worker's metrics endpoint at each read (S1.12). Zero when nothing is due. A lane that has stopped, or a provider that is down, shows as
   * this growing while the queue depth looks the same; no label, because which message is in the log and never a metric.
   */
  notification_oldest_due_age_seconds: define({
    kind: 'gauge',
    labels: {},
    description:
      'Seconds since the oldest due notification work (an envelope or a text) became due; zero when none is due.',
  }),
  /**
   * How many outbox envelopes are in the dead letter, waiting for a person (BACKGROUND_JOBS_AND_EVENTS.md §3.3): an act whose messages were
   * never made, because the aggregate no longer had the scope the envelope names (a security signal), because no message answers its
   * event, or because the relay gave up. A dead envelope writes no notification, so the message log cannot show it; the counter of
   * `notification_relay_total` shows it only until the process restarts, and this shows it for as long as it waits. Read at each read of the
   * worker's metrics endpoint; no label, because which envelope is in the worker's log and the outbox, never a metric.
   */
  notification_dead_envelopes: define({
    kind: 'gauge',
    labels: {},
    description: 'Outbox envelopes in the dead letter, waiting for a person.',
  }),
  /**
   * What each check of the failure backstop came to (S1.28, D-A1; OBSERVABILITY_AND_RECOVERY.md §3): `CHECKED` is a check that ran to its end, whether or not it escalated anything, and
   * `FAILED` one that raised (the database was away, or the lane's grant is missing). A lane that fails and never checks is the *Failure backstop* row's second condition. Closed
   * outcomes, no identifier: which request, and in which hub, is the audit event's and the worker's log, never a metric.
   */
  pickup_backstop_runs_total: define({
    kind: 'counter',
    labels: { outcome: ['CHECKED', 'FAILED'] },
    description: 'Checks of the failure backstop, by outcome.',
  }),
  /** Requests the failure backstop escalated because their failure had sat undecided beyond the hub's threshold. No label: the request is in the audit event. */
  pickup_backstop_escalations_total: define({
    kind: 'counter',
    labels: {},
    description: 'Pickup requests escalated by the failure backstop.',
  }),
  /**
   * How many hubs the latest check of the failure backstop could not judge, because the hub's `stale_failure_backstop_hours` is missing or not a whole number of hours from 1 to 8760
   * while a failure waits there: nothing is escalated for such a hub and nothing is invented in its place. Read from the lane's memory when the worker's private metrics endpoint is
   * read, and absent until a check has run to its end (a lane that has not looked yet is not a lane that found nothing). The *Failure backstop* row's first condition is on it. No label:
   * which hub is in the worker's log.
   */
  pickup_backstop_unusable_hubs: define({
    kind: 'gauge',
    labels: {},
    description:
      'Hubs the failure backstop could not judge at its latest check (threshold missing or unusable); absent until a check has run.',
  }),
  /**
   * What each check of the day-end lane came to (SLICE-002, task C5; OBSERVABILITY_AND_RECOVERY.md section 3): `CHECKED` is a check that ran to its end, whether or not it expired anything, and `FAILED`
   * one that raised (the database was away, or the lane's grant is missing). Closed outcomes, no identifier: which run, and in which hub, is the audit event's and the worker's log.
   */
  delivery_day_end_runs_total: define({
    kind: 'counter',
    labels: { outcome: ['CHECKED', 'FAILED'] },
    description: 'Checks of the day-end lane, by outcome.',
  }),
  /** Drafts the day-end lane cancelled because their operating day had ended. No label: the run is in the audit event. */
  delivery_day_end_expired_total: define({
    kind: 'counter',
    labels: {},
    description: 'Delivery drafts expired by the day-end lane.',
  }),
  /** Parcels the day-end lane moved to the next day their destination is served. No label: the parcels are in the audit event. */
  delivery_day_end_rolled_total: define({
    kind: 'counter',
    labels: {},
    description: 'Parcels moved to another day by the day-end lane.',
  }),
  /** Runs the day-end lane could not expire inside a check (each left whole, tried again at the next check). A rising count is the lane's alert. */
  delivery_day_end_run_failures_total: define({
    kind: 'counter',
    labels: {},
    description:
      'Runs the day-end lane could not expire, and held parcels its clock could not move (each left whole).',
  }),
  /**
   * How many hubs the latest check of the day-end lane could not judge: the hub's `delivery_operating_day_end` is missing or not a time while a draft of a day not after today waits there (nothing is expired
   * for such a hub and no midnight is invented), or one of its hold settings is unusable while it holds parcels (the holding area's clock does not move them). Read from the lane's memory when the worker's private metrics endpoint is read, and absent until a check has run to its end.
   */
  delivery_day_end_unjudged_hubs: define({
    kind: 'gauge',
    labels: {},
    description:
      'Hubs the day-end lane could not judge at its latest check (end of day, or a hold setting, missing or unusable); absent until a check has run.',
  }),
  /**
   * What each part of the day-end lane came to in a run (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g): the lane takes the recipient's texts (`NOTICES`), the drafts of an ended day (`DRAFTS`)
   * and the holding area's clock (`CLOCK`) in turn, and a run counts each part once: `DONE` (it ran to its end), `BUSY` (another worker held its place), `NO_TIME` (the run's budget was spent before it began: **a part that is
   * starved shows here**, and goes first in the next run) or `FAILED` (it raised). The whole check is `delivery_day_end_runs_total`, which cannot say which part is not working. Counted when the part has returned.
   * Closed parts and outcomes, no identifier.
   */
  delivery_day_end_parts_total: define({
    kind: 'counter',
    labels: { part: DAY_END_PARTS, outcome: DAY_END_PART_OUTCOMES },
    description: 'Parts of the day-end lane in a run, by part and what each came to.',
  }),
  /**
   * What the holding area's clock did with the parcels of a page (SLICE-002, Batch 12, Part E): `REQUEUED` (moved to the next day's call), `NOTICE_DECIDED` (a sender's notice decided, a reminder among them), `REVIEW_PLACED` (a parcel
   * placed in the senior review because its hold reached its review day) and `UNJUDGED` (a parcel the clock could not judge for want of a hold setting of its hub). The moments a hold crosses its ages, counted when the page's
   * transaction has committed; the age of the oldest hold is the held-parcels read (`listHeldParcels`, `age_days`), which the runbook names. No identifier: which parcel is in the audit event.
   */
  delivery_hold_clock_parcels_total: define({
    kind: 'counter',
    labels: { result: HOLD_CLOCK_RESULTS },
    description: 'Parcels the holding area clock moved, told or could not judge, by result.',
  }),
  /**
   * **The cases still outstanding, by state** (SLICE-002, the owner's decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h): a parcel the holding area lists (`HELD`), a load approved and never received
   * (`APPROVED_NOT_RECEIVED`), a report of a load left open (`REPORT_OPEN`) and a parcel held as missing (`NOT_RECOVERED`). **They are states, not events**: each stays in the database until an act ends it, whatever an alert
   * or a restart did, so a cleared alert and a counter that reads zero say nothing new happened and never that nothing is outstanding. Read through `melarc.delivery_cases_outstanding` (migration 0265) at every read of the
   * worker's private metrics endpoint, in a read-only transaction bounded by a timeout, and always served for all four states: **zero is a read that found nothing**, a read that fails makes the endpoint answer `503` and never
   * a zero, and nothing is carried forward from an earlier read. No label but the state: which case is the officer's own lookup (section 4.3h).
   */
  delivery_cases_outstanding: define({
    kind: 'gauge',
    labels: { state: DELIVERY_CASE_STATES },
    description:
      'Cases of the delivery day still outstanding, by state: parcels held, loads approved and never received, reports left open, parcels held as not recovered.',
  }),
  /**
   * The age in whole seconds of the oldest case of each state that can be dated (the database's clock at the read). **Absent where no case of the state can be dated** (none outstanding, or none that a table dates): it is
   * never zero for a state with no case, and a case the table cannot date is counted in `delivery_cases_without_age` and never folded into a number.
   */
  delivery_cases_oldest_age_seconds: define({
    kind: 'gauge',
    labels: { state: DELIVERY_CASE_STATES },
    description:
      'Age in seconds of the oldest outstanding case of each state that can be dated; absent where none can be.',
  }),
  /**
   * The outstanding cases whose table cannot give an age (a parcel under a physical hold or an open report is listed with no day of its own): **an age the table cannot give is unknown, and is counted here** (always served, zero
   * included) and never folded into the age above.
   */
  delivery_cases_without_age: define({
    kind: 'gauge',
    labels: { state: DELIVERY_CASE_STATES },
    description: 'Outstanding cases of each state whose age the database cannot give.',
  }),
  /**
   * What the latest check of the recipient's texts before delivery could not judge, by the cause (SLICE-002, Batch 12, Part E): `HUB_NOT_SET` (hubs with no morning time or no heads-up switch: they send no morning text),
   * `HUB_UNUSABLE` (hubs with a time, a switch or a zone value that is not usable) and `ZONE_NOT_SET` (zones with a parcel waiting for a heads-up that nobody has set a value for: the normal state until the owner sets one, and
   * **not an alert**). Read from the lane's memory when the worker's private metrics endpoint is read, and absent until a check has looked. No label but the cause: which hub or zone is in the worker's log.
   */
  delivery_recipient_texts_unjudged: define({
    kind: 'gauge',
    labels: { cause: RECIPIENT_TEXTS_UNJUDGED_CAUSES },
    description:
      'Hubs and zones the recipient-text check could not judge at its latest check, by cause; absent until a check has looked.',
  }),
  /**
   * What each approval of a load came to (SLICE-002, Batch 12, Part E): `APPROVED`, `REFUSED` (the database refused it: the refusal is committed with its attempt and its enhanced event, and the officer is told every blocker) or
   * `WITHDRAWN`. Counted once, **after the transaction has committed**: a replay of a stored answer, an act that rolled back, a stale `ETag` and a policy restart count nothing. The checks a refusal named are
   * `delivery_run_approval_refusals_total`. Served by the API's metrics endpoint. No identifier: which run is in the audit event of the act.
   */
  delivery_run_approvals_total: define({
    kind: 'counter',
    labels: { result: LOAD_APPROVAL_RESULTS },
    description: 'Approvals of a delivery run’s load, by what each came to.',
  }),
  /**
   * The checks a refused approval was refused by (SLICE-002, Batch 12, Part E): **one count for each check the refusal names, once** (a refusal that names two checks counts each, and a check named by ten parcels counts once), so that
   * the series is not the number of refusals (`delivery_run_approvals_total{result="REFUSED"}` is). The check is the family of the database's rule (`delivery-signals-vocabulary.ts`; `dispatch-signals.test.ts` holds the table to
   * the text of `melarc.load_violations`). Counted after the commit, once for a fresh refusal and never for a replay of a stored one. Served by the API's metrics endpoint. No identifier.
   */
  delivery_run_approval_refusals_total: define({
    kind: 'counter',
    labels: { check: APPROVAL_CHECKS },
    description: 'Checks a refused approval of a load was refused by, once for each refusal.',
  }),
  /**
   * What each receipt of an approved load came to, by who made it (SLICE-002, Batch 12, Part E): the commit of a dispatch (`RECEIVED`) or the refusal that found the approval no longer true and ended it (`REFUSED`), by the assigned
   * rider (`RIDER`) or by an officer on the rider's direct word (`OPS_ASSISTED`). **A receipt that already stands, answered again, counts nothing** (the approval is the key of the act). Counted after the commit. Served by the API's
   * metrics endpoint. No identifier.
   */
  delivery_run_receipts_total: define({
    kind: 'counter',
    labels: { method: RECEIPT_METHODS, result: RECEIPT_RESULTS },
    description: 'Receipts of an approved load, by who made them and what each came to.',
  }),
  /**
   * The assisted receipts that were made (SLICE-002, Batch 12, Part E): an officer's receipt on the rider's own word, by why the rider could not act (a connectivity loss or a temporary technical problem) and how the officer had
   * the word (in person, or by phone). A rate of them says the rider's app is not reaching the API; the receipt stands as the rider's own and is not a second acceptance. Counted after the commit of a receipt that was made,
   * never for a refused or a repeated one. Served by the API's metrics endpoint. No identifier.
   */
  delivery_run_assisted_receipts_total: define({
    kind: 'counter',
    labels: { reason: ASSISTED_RECEIPT_REASONS, confirmation: ASSISTED_RECEIPT_CONFIRMATIONS },
    description:
      'Assisted receipts made, by the reason and by how the officer had the rider’s word.',
  }),
  /**
   * What a call to the recall of a received load did (SLICE-002, Batch 12, Part E): `OPENED` it, `COMPLETED` it (every parcel verified back or held), recorded `ESCALATED` (the gap, for Senior Ops) or held a parcel
   * `HELD_AS_NOT_RECOVERED` (a Senior Ops's act, and the parcel stays accountable). **A call that records nothing new counts nothing.** Counted after the commit. Served by the API's metrics endpoint. No identifier.
   */
  delivery_run_recalls_total: define({
    kind: 'counter',
    labels: { event: RECALL_EVENTS },
    description: 'What calls to the recall of a received load did, by event.',
  }),
  /**
   * The rider's reports against a load (SLICE-002, Batch 12, Part E), by what it found and by whether it reported before it received the load or after (a dispute that blocks the start). Each report bars the approval or the
   * start until an officer resolves it. Counted after the commit, once for a report that was made and never for a repeat of it. Served by the API's metrics endpoint. No identifier.
   */
  delivery_load_discrepancies_reported_total: define({
    kind: 'counter',
    labels: { kind: DISCREPANCY_REPORT_KINDS, stage: DISCREPANCY_REPORT_STAGES },
    description: 'Reports against a load, by what they found and when.',
  }),
  /** How an officer closed a report against a load (SLICE-002, Batch 12, Part E), by the resolution given; counted after the commit, once, never for a repeat. Served by the API's metrics endpoint. No identifier. */
  delivery_load_discrepancies_resolved_total: define({
    kind: 'counter',
    labels: { resolution: DISCREPANCY_OFFICER_RESOLUTIONS },
    description: 'Reports against a load closed by an officer, by resolution.',
  }),
  /**
   * The calls made to a recipient before dispatch, **by who made them** (SLICE-002, Batch 12, Part E): the rider that holds the call (`RIDER`) or Ops (`OPS`), and what the call recorded (`confirmed`, `reschedule`,
   * `address_correction`, `unreachable`, or `superseded`: the facts it was made about had moved, so it was kept and told `409`). **An attempt, not a parcel**: a parcel called three times counts three. Counted after the commit of a call
   * that was written, never for a retry that was told the stored answer, and never for a call refused. Served by the API's metrics endpoint. No identifier, no number: whose parcel is in the audit event.
   */
  recipient_calls_total: define({
    kind: 'counter',
    labels: { actor: CALL_ACTORS, outcome: CALL_OUTCOMES },
    description:
      'Calls recorded to a recipient before dispatch, by who made them and what they recorded.',
  }),
  /**
   * The writes of the holding area (SLICE-002, Batch 12, Part E): a follow-up (`FOLLOW_UP`), an escalation to Senior Ops (`ESCALATION`), a hold's extension (`EXTENSION`), a reinstated refusal (`REINSTATEMENT`), the Vendor's
   * assistance and hold instruction (`VENDOR_ASSISTANCE`, `VENDOR_INSTRUCTION`) and an officer's contact instruction (`CONTACT_INSTRUCTION`). Counted after the commit, once, never for a retry told the stored answer and never for an
   * act refused. Served by the API's metrics endpoint. No identifier.
   */
  delivery_hold_acts_total: define({
    kind: 'counter',
    labels: { act: HOLD_ACTS },
    description: 'Writes of the holding area, by act.',
  }),
  /**
   * Where each notice of the delivery day is (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 4.3g): the six notices of a held or changed parcel (told to the Vendor or to an individual sender: the
   * notice's name says which) and the recipient's morning text and heads-up, by the channel and the stage. **A draft is told apart from a message that left**: `DECIDED` and `QUEUED` (or `PUBLISHED`, for a feed entry) are what the platform wrote, `SENT` is what the provider took and `DELIVERED`
   * is the network's word; `FAILED` is a refusal or a schedule that ended, and `UNCERTAIN` a message that is never sent twice whose outcome is unknown (**it is not sent again**). A notice held back is
   * `delivery_notices_withheld_total`. Counted by the delivery worker after the store call that recorded the stage has returned. Closed sets, no identifier, no number, no text.
   */
  delivery_notices_total: define({
    kind: 'counter',
    labels: { notice: NOTICE_KINDS, channel: NOTIFICATION_CHANNELS, stage: NOTICE_STAGES },
    description: 'Notices of the delivery day, by notice, channel and stage.',
  }),
  /**
   * The notices of the delivery day held back and never sent (SLICE-002, Batch 12, Part E), by notice and by the reason the message log shows: **a morning text withheld because the amount cannot be resolved is
   * `notice="MORNING_TEXT",reason="AMOUNT_UNRESOLVED"`**; a reminder that events overtook is `notice="REMINDER_VENDOR"` (or `"REMINDER_SENDER"`) and `reason="OVERTAKEN"`. The reasons are the closed set the notification lane already counts without the notice. Counted by
   * the delivery worker after the store call that recorded it. No identifier.
   */
  delivery_notices_withheld_total: define({
    kind: 'counter',
    labels: { notice: NOTICE_KINDS, reason: SUPPRESSION_REASONS },
    description: 'Notices of the delivery day held back and never sent, by notice and reason.',
  }),
  /**
   * What the malicious-content check came to for each object it was asked about (Run A2, D-A6; SECURITY_DESIGN.md §14.18b): `CLEAN` (the scanner found nothing: the record may be stored),
   * `FLAGGED` (a signature matched: the file is refused and its object removed), `UNAVAILABLE` (the scanner did not answer, or answered what it should not: **the record stays unstored and
   * the call is retried; nothing is stored unscanned**) and `NOT_CONFIGURED` (no scanner is configured, so no evidence can be stored). Served by the API's metrics endpoint. Closed outcomes,
   * no identifier: which record, and which signature, is the process's log and never a metric.
   */
  evidence_scans_total: define({
    kind: 'counter',
    labels: { outcome: ['CLEAN', 'FLAGGED', 'UNAVAILABLE', 'NOT_CONFIGURED'] },
    description: 'Content scans of uploaded evidence, by outcome.',
  }),
  /**
   * What became of the removal of a file the scanner flagged (`REMOVED` or `FAILED`): a flagged object that could not be removed stays in the bucket until the owner's lifecycle rule takes it,
   * and the record is refused all the same. Served by the API's metrics endpoint. No identifier.
   */
  evidence_object_removals_total: define({
    kind: 'counter',
    labels: { outcome: ['REMOVED', 'FAILED'] },
    description: 'Removals of flagged evidence objects from the store, by outcome.',
  }),
  /**
   * How each collection handshake of a stop was closed (S1.53; F-31): `PORTAL_ACCEPTED` (the vendor entered the rider's code in the portal), `SMS_FALLBACK_REQUESTED` (the rider asked for the code to go to the
   * registered number: a technical failure at the door) and `OPS_OVERRIDE` (an officer closed it). The **SMS-fallback ratio** is plotted from these (OBSERVABILITY_AND_RECOVERY.md §2.2): the requests of the fallback over
   * every closing, so a portal that is failing at the door shows as a rising share before anyone calls. Closed outcomes, no identifier.
   */
  pickup_handshake_outcomes_total: define({
    kind: 'counter',
    labels: { outcome: ['PORTAL_ACCEPTED', 'SMS_FALLBACK_REQUESTED', 'OPS_OVERRIDE'] },
    description: 'Closings of the collection handshake, by how it was closed.',
  }),
  /**
   * The hub handover a rider submitted that the platform refused (S1.53; F-31), by the class of the refusal: the rider's custody of the run is the point of the act, so a refusal is told to the office at once.
   * `OTHER` is every refusal that is not one of the five named (a conflict of keys, an unavailable service). Closed classes, no identifier.
   */
  hub_handover_refusals_total: define({
    kind: 'counter',
    labels: {
      reason: [
        'VALIDATION_FAILED',
        'STATE_CONFLICT',
        'NOT_ASSIGNED_RIDER',
        'MANIFEST_NOT_STARTED',
        'PERMISSION_DENIED',
        'OTHER',
      ],
    },
    description: 'Hub handovers refused, by the class of the refusal.',
  }),
  /**
   * An evidence upload whose stored object was refused by the platform's own judgement (S1.53; F-31): the object is not there, its size or checksum or type is not the declared one, or its bytes are not the
   * kind of file declared (a flagged file is `evidence_scans_total`'s `FLAGGED`). The rule is the closed one of the judgement. Served by the API's metrics endpoint. No identifier.
   */
  evidence_uploads_refused_total: define({
    kind: 'counter',
    labels: { rule: ['missing', 'byte_size', 'checksum', 'content_type', 'signature'] },
    description: 'Stored evidence objects refused by the platform, by the rule that refused them.',
  }),
  /**
   * An evidence capture nobody completed, marked `EXPIRED` by the sweep when its upload window passed (S1.53; F-31). One for each record. Served by the worker's metrics endpoint. No identifier.
   */
  evidence_uploads_expired_total: define({
    kind: 'counter',
    labels: {},
    description: 'Abandoned evidence captures marked expired by the sweep.',
  }),
  /**
   * A decision on a vendor's record refused because the record was no longer as the officer read it (SLICE-008, S8.30): the version it was read at has moved, or it is no longer in the state the decision needs
   * (`STATE_CONFLICT`, which is how the contract answers both). One counter for the seven acts that decide on a record read first, by act. Two officers acting at once make one of these and nothing more: the
   * refusal is the rule working, and **a rate of them is what says a screen is showing an old record**. A refusal by a rule of the act (a return that is not available, a termination with an item still held) is not
   * counted here. Served by the API's metrics endpoint. Closed acts, no identifier: which record is in the audit event of the act that moved it.
   */
  vendor_decision_conflicts_total: define({
    kind: 'counter',
    labels: { act: VENDOR_DECISION_ACTS },
    description:
      'Decisions on a vendor record refused because the record had changed since it was read, by act.',
  }),
  /**
   * What each suspension did with the vendor's orders (SLICE-008, S8.30): `HELD_ITEMS` (one item for each order not yet over) or `HELD_NOTHING` (the vendor had no such order at that moment, so nothing was held and
   * nothing protects what is not an order). Counted when the suspension has committed. Served by the API's metrics endpoint. No identifier: the vendor and the count are in the audit event `vendor.suspension.created`.
   */
  vendor_suspensions_total: define({
    kind: 'counter',
    labels: { result: VENDOR_SUSPENSION_RESULTS },
    description: 'Vendor suspensions committed, by whether they held an item.',
  }),
  /**
   * An escalation of a held parcel refused for want of a notice the rule requires (SLICE-008, S8.23 and S8.30; PROJECT_MASTER_SPECIFICATION.md 29.6): the vendor has no business contact a notice can go to
   * (`vendor_no_contact`), the recipient who must be told has no number a text can go to (`recipient_no_number`), or the outbox refused the notice (`notice_not_recorded`); `OTHER` is any refusal the database
   * gave without one of those rules. Nothing was changed: the item stays held. Served by the API's metrics endpoint. No identifier, no number and no address.
   */
  vendor_escalations_refused_total: define({
    kind: 'counter',
    labels: { rule: ESCALATION_NOTICE_RULES },
    description: 'Escalations of a held parcel refused for want of a required notice, by rule.',
  }),
  /**
   * A decision on a rider's or a staff member's record, or on a bundle change, refused because the record was no longer as the officer read it (SLICE-009, S9.33): the version it was read at has moved, or it is no
   * longer in the state the act needs (`STATE_CONFLICT` with no rule, which is how the contract answers both). One counter for the ten acts that decide on a record read first, by act. Two officers acting at once make
   * one of these and nothing more: the refusal is the rule working, and **a rate of them is what says a screen is showing an old record**. A refusal by a rule of the act (an act on oneself, the last active Platform Admin,
   * a bootstrap administrator's missing successors, the maker-checker rule, the authority the target needs) is not counted here. Served by the API's metrics endpoint. Closed acts, no identifier: which record is in the
   * audit event of the act that moved it.
   */
  identity_decision_conflicts_total: define({
    kind: 'counter',
    labels: { act: IDENTITY_DECISION_ACTS },
    description:
      'Decisions on a rider, a staff member or a bundle change refused because the record had changed since it was read, by act.',
  }),
  /**
   * The retirement of a bootstrap administrator refused for want of two qualifying successors (SLICE-009, S9.33; MIGRATION_AND_SEEDING.md section 3.4), by the first of the five conditions that fewer than two candidates
   * meet (`OTHER` is any refusal given without one of them). Nothing was changed: the administrator stays active. Served by the API's metrics endpoint. No identifier: the administrator and the candidates are not named.
   */
  staff_offboarding_refused_total: define({
    kind: 'counter',
    labels: { rule: SUCCESSOR_REFUSAL_RULES },
    description:
      'Offboardings of a bootstrap administrator refused for want of two qualifying successors, by rule.',
  }),
  /**
   * An act that exists to end someone's access, and **failed operationally** (SLICE-009, S9.33; the outcome is the review of 6 December 2026, finding 7): an unexpected error, a lock or transaction timeout, an audit write that could
   * not commit, a commit whose outcome is not known. **By outcome**: `ROLLED_BACK` (the transaction is known to have rolled back, so **the person keeps the access the act was to end** until it is made again and succeeds) and
   * `UNKNOWN` (the commit was in flight and its outcome is not known: **the act may have succeeded**, and the person's standing and sessions are read before it is repeated). One counter for the six acts that end access
   * (availability only for a status other than `ACTIVE`, the decision on a bundle change only when it approves), by act and outcome; counted once for each failed call. A refusal by a rule of the act (a `4xx`) is not counted
   * here, and **neither is an act that succeeded and left a session usable** (it raises nothing; the tests that present each session's credential after each act hold that, OBSERVABILITY_AND_RECOVERY.md section 4.3f). Served by
   * the API's metrics endpoint. Closed acts and outcomes, no identifier.
   */
  identity_access_removals_failed_total: define({
    kind: 'counter',
    labels: { act: IDENTITY_ACCESS_REMOVAL_ACTS, outcome: IDENTITY_ACCESS_REMOVAL_OUTCOMES },
    description:
      'Acts that end a person’s access and failed operationally, by act and by what is known of the outcome (rolled back, or not known).',
  }),
  /**
   * A sign-in refused because the person's standing forbids it (SLICE-009, S9.33): the person exists and is not `ACTIVE` (a staff member who is pending, rejected, suspended or offboarded; a rider who is also inactive or
   * temporarily unavailable, **after a valid device signature**). The answer is the one for a wrong credential (`INVALID_CREDENTIALS`) and **nothing is told to the caller**; this is how the office learns why a person who says
   * their credential is right is refused. It carries no alert (the refusal is the rule working, and the volume is a person's). Served by the API's metrics endpoint. Closed principals and standings, no identifier.
   */
  identity_sign_in_refused_for_standing_total: define({
    kind: 'counter',
    labels: { principal: SIGN_IN_PRINCIPALS, standing: SIGN_IN_STANDINGS },
    description:
      'Sign-ins refused because the person’s standing forbids them, by principal and standing.',
  }),
  /**
   * The sessions no act has ended of a person who is not `ACTIVE` (D-09-23, the production detector; OBSERVABILITY_AND_RECOVERY.md section 3): a staff member or a rider whose status is not `ACTIVE`, or a vendor account that is
   * `SUSPENDED`. **It must be zero**: every act that ends someone's access ends all their unended sessions in its own transaction, so any other figure is a session that outlived its person's standing, whichever act or path left
   * it. Read through the session standing check (`melarc.sessions_outliving_access`) at every read of the worker's private metrics endpoint, and always served, one series for each kind of person; a read that fails makes the
   * endpoint answer `503`, never a zero. Closed principals, no identifier: which person is found by the runbook's step (section 4.3f), never here.
   */
  identity_sessions_outliving_standing: define({
    kind: 'gauge',
    labels: { principal: SESSION_PRINCIPALS },
    description:
      'Sessions no act has ended of a person who is not active, by kind of person; zero in a working platform.',
  }),
  /**
   * The sessions no act has ended of a staff member that were issued from a bundle other than the one the person holds now (D-09-23): **it must be zero**, because the approval of a bundle change ends every session of the person
   * (`AUTHORITY_CHANGED`) and a session is issued only under the bundle the person holds. Read as the gauge above, and served at every read. No label: which person is found by the runbook's step (section 4.3f).
   */
  identity_sessions_outliving_bundle: define({
    kind: 'gauge',
    labels: {},
    description:
      'Staff sessions no act has ended that were issued from a bundle the person no longer holds; zero in a working platform.',
  }),
}) satisfies Readonly<Record<string, MetricDefinition>>;

export type MetricName = keyof typeof METRIC_DEFINITIONS;

export const metricNames = (): MetricName[] => Object.keys(METRIC_DEFINITIONS) as MetricName[];

/**
 * What the registry does with a sample whose name, label or value is outside the catalogue. In development and test it **throws**
 * (`LABEL_UNBOUNDED`), so that a programming defect fails a test. In production it **drops the sample**, counts it, and says so once
 * per metric and reason per interval in a bounded, redacted diagnostic, so that a defect in code that merely counts something never
 * disrupts the business operation it runs inside (obligation OB-35; the choice is recorded in the plan, section 7.13).
 */
export type LabelPolicy = 'throw' | 'drop';

export function labelPolicyFor(nodeEnv: 'development' | 'test' | 'production'): LabelPolicy {
  return nodeEnv === 'production' ? 'drop' : 'throw';
}
