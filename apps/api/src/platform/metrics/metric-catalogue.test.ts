import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_ACCESS_REMOVAL_OUTCOMES,
  IDENTITY_DECISION_ACTS,
  SESSION_PRINCIPALS,
  SIGN_IN_PRINCIPALS,
  SIGN_IN_STANDINGS,
  SUCCESSOR_REFUSAL_RULES,
} from '../auth/identity-administration/identity-administration-vocabulary.js';
import {
  ATTESTATION_INTEGRITY_CAUSES,
  ATTESTATION_UNAVAILABLE_CAUSES,
} from '../auth/ports/attestation-verifier.port.js';
import { RATE_LIMIT_COUNTERS } from '../auth/ports/rate-limiter.port.js';
import {
  ESCALATION_NOTICE_RULES,
  VENDOR_DECISION_ACTS,
  VENDOR_SUSPENSION_RESULTS,
} from '../auth/vendor/vendor-vocabulary.js';
import { DELIVERY_CHANNELS, TERMINAL_FAILURE_CLASSES } from '../delivery/delivery-vocabulary.js';
import {
  NOTIFICATION_CHANNELS,
  SUPPRESSION_REASONS,
} from '../notifications/notification-vocabulary.js';
import {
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
import { METRIC_DEFINITIONS, labelPolicyFor, metricNames } from './metric-catalogue.js';

const OBSERVABILITY = readFileSync(
  resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
  'utf8',
).replaceAll('\r', '');
const SECURITY_DESIGN = readFileSync(
  resolve(import.meta.dirname, '../../../../../architecture/SECURITY_DESIGN.md'),
  'utf8',
).replaceAll('\r', '');

describe('the metric catalogue', () => {
  // Break caught: the counter the specification names missing, or its outcomes drifting from the document that owns them.
  it('holds credential_recovery_requests_excluded_total with exactly the outcomes the document states', () => {
    const sentence =
      /`credential_recovery_requests_excluded_total`, whose single label is the outcome \(([^)]*)\)/.exec(
        OBSERVABILITY,
      );
    const outcomes = [...(sentence?.[1] ?? '').matchAll(/`([A-Z_]+)`/g)].map((match) => match[1]);

    expect(outcomes).toEqual(['UNKNOWN_OR_INELIGIBLE', 'RATE_LIMITED', 'REJECTED']);
    expect(METRIC_DEFINITIONS.credential_recovery_requests_excluded_total).toMatchObject({
      kind: 'counter',
      labels: { outcome: outcomes },
    });
    expect(
      Object.keys(METRIC_DEFINITIONS.credential_recovery_requests_excluded_total.labels),
    ).toEqual(['outcome']);
  });

  // Break caught: the rate-limited counter carrying a counter the limiter does not hold (a seventh bucket), or an unlisted cause (the document counts per bucket and per cause).
  // The six buckets and the one sub-ceiling inside the authenticated-API bucket are the counters (settings.md 7.7).
  it('counts RATE_LIMITED per bucket and per cause, over the six buckets, the sub-ceiling and no other', () => {
    const definition = METRIC_DEFINITIONS.rate_limited_total;

    expect(definition.kind).toBe('counter');
    expect(Object.keys(definition.labels)).toEqual(['bucket', 'cause']);
    expect(definition.labels.bucket).toEqual([...RATE_LIMIT_COUNTERS]);
    expect(definition.labels.cause).toEqual([
      'BUCKET_CEILING',
      'STORE_CAPACITY',
      'KEY_TOO_LONG',
      'HASH_ADMISSION_FULL',
    ]);
    expect(OBSERVABILITY).toContain('RATE_LIMITED` refusals are counted per bucket and per cause');
  });

  // Break caught (S0.18): the delivery worker's counters missing, carrying a label that is not a closed set, or drifting from the
  // vocabulary of the jobs they count or from the document that names them.
  it('counts the delivery worker’s attempts, terminal failures and expired leases, by closed sets', () => {
    const attempts = METRIC_DEFINITIONS.credential_delivery_attempts_total;
    const failed = METRIC_DEFINITIONS.credential_delivery_jobs_failed_total;
    const expired = METRIC_DEFINITIONS.credential_delivery_leases_expired_total;

    expect(attempts.kind).toBe('counter');
    expect(Object.keys(attempts.labels)).toEqual(['channel', 'result']);
    expect(attempts.labels.channel).toEqual([...DELIVERY_CHANNELS]);
    expect(attempts.labels.result).toEqual([
      'ACCEPTED',
      'UNKNOWN',
      'REJECTED',
      'DESTINATION_NOT_ALLOWED',
    ]);
    expect(failed.kind).toBe('counter');
    expect(Object.keys(failed.labels)).toEqual(['outcome']);
    expect(failed.labels.outcome).toEqual([...TERMINAL_FAILURE_CLASSES]);
    expect(expired.kind).toBe('counter');
    expect(expired.labels).toEqual({});
    expect(METRIC_DEFINITIONS.rate_limiter_key_incompatible_total.labels).toEqual({});
    const deferred = METRIC_DEFINITIONS.credential_delivery_jobs_deferred_total;
    expect(deferred.kind).toBe('counter');
    expect(Object.keys(deferred.labels)).toEqual(['reason']);
    expect(deferred.labels.reason).toEqual(['PAYLOAD_NOT_HELD', 'REDEMPTION_UNCONFIRMED']);
    for (const name of [
      'credential_delivery_attempts_total',
      'credential_delivery_jobs_failed_total',
      'credential_delivery_jobs_deferred_total',
      'credential_delivery_leases_expired_total',
      'rate_limiter_key_incompatible_total',
    ]) {
      expect(OBSERVABILITY, name).toContain(`\`${name}\``);
    }
  });

  // Break caught (S0.56): the attestation counters missing, a cause the port does not know on one of them, or the unavailable causes drifting
  // from the six the security design and the runbook name.
  it('counts the attestation verifier by the closed sets of its port, and the unavailable causes are the six of the design', () => {
    const calls = METRIC_DEFINITIONS.attestation_verifier_calls_total;
    const unavailable = METRIC_DEFINITIONS.attestation_verifier_unavailable_total;
    const refused = METRIC_DEFINITIONS.attestation_integrity_failures_total;

    expect(calls.kind).toBe('counter');
    expect(calls.labels).toEqual({
      outcome: [
        'VERIFIED',
        'DEVICE_INTEGRITY_FAILED',
        'DEVICE_SECURITY_UNSUPPORTED',
        'TRUST_DATA_UNAVAILABLE',
        'INTERFACE_BROKEN',
      ],
    });
    expect(unavailable.kind).toBe('counter');
    expect(unavailable.labels).toEqual({ cause: [...ATTESTATION_UNAVAILABLE_CAUSES] });
    expect(refused.kind).toBe('counter');
    expect(refused.labels).toEqual({ cause: [...ATTESTATION_INTEGRITY_CAUSES] });

    const sentence =
      /one of six closed diagnostic causes with it — ([^.]*?) — which go to the structured log/.exec(
        SECURITY_DESIGN,
      );
    const named = [...(sentence?.[1] ?? '').matchAll(/`([A-Z_]+)`/g)].map((match) => match[1]);
    expect(named).toEqual([...ATTESTATION_UNAVAILABLE_CAUSES]);
    expect(SECURITY_DESIGN).toContain('`attestation_verifier_unavailable_total`');
    expect(OBSERVABILITY).toContain('`attestation_verifier_unavailable_total{cause}`');
    // Neither a verdict nor a refusal carries a key, a chain, a package or a digest as a label.
    for (const definition of [calls, unavailable, refused]) {
      expect(Object.keys(definition.labels)).toHaveLength(1);
    }
  });

  // Break caught (S1.28, D-A1): the failure backstop's series missing, carrying a label that identifies a request or a hub, or not stated by the document its alerts come from.
  it('holds the failure backstop’s checks, escalations and unusable hubs, with no identifier, and the document names them', () => {
    expect(METRIC_DEFINITIONS.pickup_backstop_runs_total).toMatchObject({
      kind: 'counter',
      labels: { outcome: ['CHECKED', 'FAILED'] },
    });
    expect(METRIC_DEFINITIONS.pickup_backstop_escalations_total).toMatchObject({
      kind: 'counter',
      labels: {},
    });
    expect(METRIC_DEFINITIONS.pickup_backstop_unusable_hubs).toMatchObject({
      kind: 'gauge',
      labels: {},
    });
    for (const name of [
      'pickup_backstop_runs_total{outcome}',
      'pickup_backstop_escalations_total',
      'pickup_backstop_unusable_hubs',
    ]) {
      expect(OBSERVABILITY, name).toContain(`\`${name}\``);
    }
  });

  // Break caught (Run A2, D-A6): the scanner's series missing, an outcome added that the document does not state, a label that identifies a record, or a series the document does not name.
  it('holds the evidence scanner’s scans and removals, with closed outcomes and no identifier, and the document names them', () => {
    expect(METRIC_DEFINITIONS.evidence_scans_total).toMatchObject({
      kind: 'counter',
      labels: { outcome: ['CLEAN', 'FLAGGED', 'UNAVAILABLE', 'NOT_CONFIGURED'] },
    });
    expect(METRIC_DEFINITIONS.evidence_object_removals_total).toMatchObject({
      kind: 'counter',
      labels: { outcome: ['REMOVED', 'FAILED'] },
    });
    for (const name of [
      'evidence_scans_total{outcome}',
      'evidence_object_removals_total{outcome}',
    ]) {
      expect(OBSERVABILITY, name).toContain(`\`${name}\``);
    }
    for (const outcome of ['CLEAN', 'FLAGGED', 'UNAVAILABLE', 'NOT_CONFIGURED']) {
      expect(OBSERVABILITY, outcome).toContain(`\`${outcome}\``);
    }
  });

  // Break caught (S8.30): the vendor administration series missing, a label that is not the closed set the services count with (or one that identifies a vendor, an order or a person), a value that drifts from the lists the
  // document names, or a series the document does not name.
  it('holds the vendor administration series, by the closed acts, results and rules the services count with, and the document names them', () => {
    expect([...VENDOR_DECISION_ACTS]).toEqual([
      'APPLICATION',
      'ALLOWANCE',
      'SUSPENSION',
      'REACTIVATION',
      'TERMINATION',
      'HELD_ITEM',
      'ESCALATION',
    ]);
    expect([...VENDOR_SUSPENSION_RESULTS]).toEqual(['HELD_ITEMS', 'HELD_NOTHING']);
    expect([...ESCALATION_NOTICE_RULES]).toEqual([
      'vendor_no_contact',
      'recipient_no_number',
      'notice_not_recorded',
      'OTHER',
    ]);
    expect(METRIC_DEFINITIONS.vendor_decision_conflicts_total).toMatchObject({
      kind: 'counter',
      labels: { act: [...VENDOR_DECISION_ACTS] },
    });
    expect(METRIC_DEFINITIONS.vendor_suspensions_total).toMatchObject({
      kind: 'counter',
      labels: { result: [...VENDOR_SUSPENSION_RESULTS] },
    });
    expect(METRIC_DEFINITIONS.vendor_escalations_refused_total).toMatchObject({
      kind: 'counter',
      labels: { rule: [...ESCALATION_NOTICE_RULES] },
    });
    for (const name of [
      'vendor_decision_conflicts_total',
      'vendor_suspensions_total',
      'vendor_escalations_refused_total',
    ] as const) {
      expect(Object.keys(METRIC_DEFINITIONS[name].labels), name).toHaveLength(1);
    }
    for (const name of [
      'vendor_decision_conflicts_total{act}',
      'vendor_suspensions_total{result}',
      'vendor_escalations_refused_total{rule}',
    ]) {
      expect(OBSERVABILITY, name).toContain(`\`${name}\``);
    }
    for (const value of [
      ...VENDOR_DECISION_ACTS,
      ...VENDOR_SUSPENSION_RESULTS,
      ...ESCALATION_NOTICE_RULES,
    ]) {
      expect(OBSERVABILITY, value).toContain(`\`${value}\``);
    }
  });

  // Break caught (S9.33): the identity administration series missing, a label that is not the closed set the services count with (or one that identifies a rider, a staff member, a proposal or an officer), a value that drifts from the lists
  // the document names, or a series the document does not name.
  it('holds the identity administration series, by the closed acts, rules, principals and standings the services count with, and the document names them', () => {
    expect([...IDENTITY_DECISION_ACTS]).toEqual([
      'RIDER_DECISION',
      'RIDER_AVAILABILITY',
      'RIDER_SUSPENSION',
      'RIDER_REACTIVATION',
      'RIDER_OFFBOARDING',
      'STAFF_SUSPENSION',
      'STAFF_REACTIVATION',
      'STAFF_OFFBOARDING',
      'BUNDLE_PROPOSAL',
      'BUNDLE_DECISION',
    ]);
    expect([...IDENTITY_ACCESS_REMOVAL_ACTS]).toEqual([
      'RIDER_AVAILABILITY',
      'RIDER_SUSPENSION',
      'RIDER_OFFBOARDING',
      'STAFF_SUSPENSION',
      'STAFF_OFFBOARDING',
      'BUNDLE_DECISION',
    ]);
    expect([...SUCCESSOR_REFUSAL_RULES]).toEqual([
      'bootstrap_successor_not_approved',
      'bootstrap_successor_no_credential',
      'bootstrap_successor_no_active_factor',
      'bootstrap_successor_not_ready',
      'bootstrap_successor_no_sign_in',
      'OTHER',
    ]);
    expect([...SIGN_IN_PRINCIPALS]).toEqual(['STAFF', 'RIDER']);
    expect([...SIGN_IN_STANDINGS]).toEqual([
      'PENDING_APPROVAL',
      'REJECTED',
      'INACTIVE',
      'TEMPORARILY_UNAVAILABLE',
      'SUSPENDED',
      'OFFBOARDED',
    ]);
    expect(METRIC_DEFINITIONS.identity_decision_conflicts_total).toMatchObject({
      kind: 'counter',
      labels: { act: [...IDENTITY_DECISION_ACTS] },
    });
    expect(METRIC_DEFINITIONS.staff_offboarding_refused_total).toMatchObject({
      kind: 'counter',
      labels: { rule: [...SUCCESSOR_REFUSAL_RULES] },
    });
    expect(METRIC_DEFINITIONS.identity_access_removals_failed_total).toMatchObject({
      kind: 'counter',
      labels: {
        act: [...IDENTITY_ACCESS_REMOVAL_ACTS],
        outcome: [...IDENTITY_ACCESS_REMOVAL_OUTCOMES],
      },
    });
    expect(METRIC_DEFINITIONS.identity_sign_in_refused_for_standing_total).toMatchObject({
      kind: 'counter',
      labels: { principal: [...SIGN_IN_PRINCIPALS], standing: [...SIGN_IN_STANDINGS] },
    });
    for (const name of [
      'identity_decision_conflicts_total',
      'staff_offboarding_refused_total',
    ] as const) {
      expect(Object.keys(METRIC_DEFINITIONS[name].labels), name).toHaveLength(1);
    }
    // The failed removals are told by the act and by what is known of the outcome (the review of 6 December 2026, finding 7).
    expect(Object.keys(METRIC_DEFINITIONS.identity_access_removals_failed_total.labels)).toEqual([
      'act',
      'outcome',
    ]);
    expect(
      Object.keys(METRIC_DEFINITIONS.identity_sign_in_refused_for_standing_total.labels),
    ).toEqual(['principal', 'standing']);
    for (const name of [
      'identity_decision_conflicts_total{act}',
      'staff_offboarding_refused_total{rule}',
      'identity_access_removals_failed_total{act,outcome}',
      'identity_sign_in_refused_for_standing_total{principal,standing}',
    ]) {
      expect(OBSERVABILITY, name).toContain(`\`${name}\``);
    }
    for (const value of [
      ...IDENTITY_DECISION_ACTS,
      ...IDENTITY_ACCESS_REMOVAL_OUTCOMES,
      ...SUCCESSOR_REFUSAL_RULES,
      ...SIGN_IN_PRINCIPALS,
      ...SIGN_IN_STANDINGS,
    ]) {
      expect(OBSERVABILITY, value).toContain(`\`${value}\``);
    }
  });

  // Break caught (D-09-23): the detector's gauges missing, served as a counter, carrying a label that is not the closed set of the kinds of person that hold a session (or one that identifies a person or a session),
  // or a series the document does not name.
  it('holds the session standing check’s two gauges, by the closed kinds of person, with no identifier, and the document names them', () => {
    expect([...SESSION_PRINCIPALS]).toEqual(['STAFF', 'RIDER', 'VENDOR']);
    expect(METRIC_DEFINITIONS.identity_sessions_outliving_standing).toMatchObject({
      kind: 'gauge',
      labels: { principal: [...SESSION_PRINCIPALS] },
    });
    expect(Object.keys(METRIC_DEFINITIONS.identity_sessions_outliving_standing.labels)).toEqual([
      'principal',
    ]);
    expect(METRIC_DEFINITIONS.identity_sessions_outliving_bundle).toMatchObject({
      kind: 'gauge',
      labels: {},
    });
    for (const name of [
      'identity_sessions_outliving_standing{principal}',
      'identity_sessions_outliving_bundle',
    ]) {
      expect(OBSERVABILITY, name).toContain(`\`${name}\``);
    }
    for (const value of SESSION_PRINCIPALS) {
      expect(OBSERVABILITY, value).toContain(`\`${value}\``);
    }
  });

  // Break caught (SLICE-002, Batch 12, Part E): the delivery day's series missing, a label that is not the closed set the services and the lane count with (or one that identifies a run, a parcel, a person or a message), a value
  // that drifts from the lists the document names, a series the document does not name, or a metric whose series are not bounded (the exposition writes every combination of the sets).
  it('holds the delivery day’s series, by the closed sets the services and the lane count with, and the document names them', () => {
    const series: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
      delivery_run_approvals_total: { result: LOAD_APPROVAL_RESULTS },
      delivery_run_approval_refusals_total: { check: APPROVAL_CHECKS },
      delivery_run_receipts_total: { method: RECEIPT_METHODS, result: RECEIPT_RESULTS },
      delivery_run_assisted_receipts_total: {
        reason: ASSISTED_RECEIPT_REASONS,
        confirmation: ASSISTED_RECEIPT_CONFIRMATIONS,
      },
      delivery_run_recalls_total: { event: RECALL_EVENTS },
      delivery_load_discrepancies_reported_total: {
        kind: DISCREPANCY_REPORT_KINDS,
        stage: DISCREPANCY_REPORT_STAGES,
      },
      delivery_load_discrepancies_resolved_total: { resolution: DISCREPANCY_OFFICER_RESOLUTIONS },
      recipient_calls_total: { actor: CALL_ACTORS, outcome: CALL_OUTCOMES },
      delivery_hold_acts_total: { act: HOLD_ACTS },
      delivery_notices_total: {
        notice: NOTICE_KINDS,
        channel: NOTIFICATION_CHANNELS,
        stage: NOTICE_STAGES,
      },
      delivery_notices_withheld_total: { notice: NOTICE_KINDS, reason: SUPPRESSION_REASONS },
      delivery_day_end_parts_total: { part: DAY_END_PARTS, outcome: DAY_END_PART_OUTCOMES },
      delivery_hold_clock_parcels_total: { result: HOLD_CLOCK_RESULTS },
    };
    for (const [name, labels] of Object.entries(series)) {
      const definition = METRIC_DEFINITIONS[name as keyof typeof METRIC_DEFINITIONS];
      expect(definition.kind, name).toBe('counter');
      expect(
        Object.fromEntries(
          Object.entries(definition.labels).map(([label, values]) => [label, [...values]]),
        ),
        name,
      ).toEqual(
        Object.fromEntries(Object.entries(labels).map(([label, values]) => [label, [...values]])),
      );
      // The exposition writes every combination of the sets, so the sets are the bound of the series.
      const combinations = Object.values(definition.labels).reduce(
        (product, values) => product * values.length,
        1,
      );
      expect(combinations, `${name} has a bounded number of series`).toBeLessThanOrEqual(240);
      const written = `${name}{${Object.keys(definition.labels).join(',')}}`;
      expect(OBSERVABILITY, written).toContain(`\`${written}\``);
      for (const value of Object.values(labels).flat()) {
        expect(OBSERVABILITY, `${name}: ${value}`).toContain(`\`${value}\``);
      }
    }
    expect(METRIC_DEFINITIONS.delivery_recipient_texts_unjudged).toMatchObject({
      kind: 'gauge',
      labels: { cause: [...RECIPIENT_TEXTS_UNJUDGED_CAUSES] },
    });
    expect(OBSERVABILITY).toContain('`delivery_recipient_texts_unjudged{cause}`');
    for (const cause of RECIPIENT_TEXTS_UNJUDGED_CAUSES) {
      expect(OBSERVABILITY, cause).toContain(`\`${cause}\``);
    }
    // A notice is told by its notice and its channel, never by its party, a message or a person: the party is in the notice's name.
    expect(Object.keys(METRIC_DEFINITIONS.delivery_notices_total.labels)).toEqual([
      'notice',
      'channel',
      'stage',
    ]);
  });

  // Break caught: a label whose values are not a fixed small set (an identifier, an address, a token) entering the catalogue.
  it('has only labels with a closed, small set of upper-case values, and no label named for an identifier', () => {
    for (const [name, definition] of Object.entries(METRIC_DEFINITIONS)) {
      expect(name, name).toMatch(/^[a-z][a-z0-9_]*$/);
      for (const [label, values] of Object.entries(definition.labels)) {
        expect(label, `${name}.${label}`).toMatch(/^[a-z][a-z0-9_]*$/);
        expect(label, `${name}.${label}`).not.toMatch(
          /id|email|phone|address|token|session|key|destination/,
        );
        expect(values.length, `${name}.${label}`).toBeGreaterThan(0);
        // The eleven closed integrity causes of the attestation policy are the largest set (SECURITY_DESIGN.md §15.2.1).
        expect(values.length, `${name}.${label}`).toBeLessThanOrEqual(12);
        for (const value of values)
          expect(value, `${name}.${label}`).toMatch(/^[a-z][a-z0-9_]*$|^[A-Z][A-Z0-9_]*$/);
      }
    }
  });

  // Break caught: a counter not named as a counter, which a scraper would read as a gauge.
  it('names every counter with the _total suffix', () => {
    for (const name of metricNames()) {
      const definition = METRIC_DEFINITIONS[name];
      if (definition.kind === 'counter') expect(name).toMatch(/_total$/);
    }
  });

  // Break caught: the catalogue changeable at run time, which would let code add an unbounded metric.
  it('is frozen, down to the value sets', () => {
    expect(Object.isFrozen(METRIC_DEFINITIONS)).toBe(true);
    for (const definition of Object.values(METRIC_DEFINITIONS)) {
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.labels)).toBe(true);
      for (const values of Object.values(definition.labels))
        expect(Object.isFrozen(values)).toBe(true);
    }
  });

  // Break caught: production behaving like development (a request failing on a metric), or development like production (a defect hidden).
  it('throws on an unbounded label in development and test, and drops with a diagnostic in production (OB-35)', () => {
    expect(labelPolicyFor('development')).toBe('throw');
    expect(labelPolicyFor('test')).toBe('throw');
    expect(labelPolicyFor('production')).toBe('drop');
  });
});
