import { describe, expect, it } from 'vitest';

import { VENDOR_DECISION_ACTS } from '../platform/auth/vendor/vendor-vocabulary.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { parseExposition } from '../platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../platform/metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../platform/metrics/exposition.js';
import {
  countEscalationRefusal,
  countSuspension,
  escalationNoticeRuleOf,
  staleDecision,
} from './vendor-administration-metrics.js';

/**
 * What the acts of vendor administration count of their failure modes (SLICE-008, S8.30), on the real registry and the real catalogue under the throwing policy: a label value the catalogue does not state fails here, as it
 * would in a test of the application, and the exposition is what the private endpoint would serve.
 */
function registry() {
  const metrics = new BoundedMetrics({
    policy: 'throw',
    clock: { monotonicMilliseconds: () => 0 },
  });
  /** Every sample of the exposition that is not zero, by its name and labels as the exposition writes them. */
  const counted = (): Record<string, number> =>
    Object.fromEntries(
      [...parseExposition(renderExposition(metrics.snapshot(), [])).entries()].filter(
        ([, value]) => value !== 0,
      ),
    );
  return { metrics, counted };
}

describe('a decision refused as stale (vendor_decision_conflicts_total)', () => {
  // Break caught: a stale decision that is refused and not counted, counted under another act, or counted twice; and a refusal that is anything but STATE_CONFLICT, the one answer the contract gives.
  it.each(VENDOR_DECISION_ACTS)(
    'is STATE_CONFLICT with the message given, and counts the act %s once and no other',
    (act) => {
      const { metrics, counted } = registry();

      const refusal = staleDecision(metrics, act, 'The record has changed since it was read.');

      expect(refusal).toBeInstanceOf(ApiException);
      expect(refusal.code).toBe(ErrorCode.StateConflict);
      expect(refusal.getStatus()).toBe(409);
      expect(refusal.message).toBe('The record has changed since it was read.');
      expect(counted()).toEqual({ [`vendor_decision_conflicts_total{act="${act}"}`]: 1 });
    },
  );

  // Break caught: an application composed with no registry (a test of the act alone) failing an act it is only counting, or a refusal that is not made.
  it('is refused all the same, and counts nothing, where no registry was composed', () => {
    const refusal = staleDecision(undefined, 'APPLICATION', 'The record has changed.');

    expect(refusal.code).toBe(ErrorCode.StateConflict);
    expect(() => {
      countSuspension(undefined, 3);
      countEscalationRefusal(undefined, 'vendor_no_contact');
    }).not.toThrow();
  });
});

describe('a suspension (vendor_suspensions_total)', () => {
  // Break caught: a suspension that held items counted as one that held nothing (the alert would page for every ordinary suspension), or an empty one counted as one that held.
  it('is counted as having held items when it held one or more, and as having held nothing when it held none', () => {
    const { metrics, counted } = registry();

    countSuspension(metrics, 1);
    countSuspension(metrics, 7);
    countSuspension(metrics, 0);

    expect(counted()).toEqual({
      'vendor_suspensions_total{result="HELD_ITEMS"}': 2,
      'vendor_suspensions_total{result="HELD_NOTHING"}': 1,
    });
  });

  // Break caught: a suspension that did not commit (the count is not known) read as one that held nothing.
  it('is counted as neither when its result is not known', () => {
    const { metrics, counted } = registry();

    countSuspension(metrics, undefined);

    expect(counted()).toEqual({});
  });
});

describe('an escalation refused for want of a notice (vendor_escalations_refused_total)', () => {
  // Break caught: a rule of the three the catalogue states counted under another, or not counted.
  it.each(['vendor_no_contact', 'recipient_no_number', 'notice_not_recorded'])(
    'is counted under the rule %s the database named',
    (rule) => {
      const { metrics, counted } = registry();

      countEscalationRefusal(metrics, rule);

      expect(escalationNoticeRuleOf(rule)).toBe(rule);
      expect(counted()).toEqual({ [`vendor_escalations_refused_total{rule="${rule}"}`]: 1 });
    },
  );

  // Break caught: a rule the catalogue does not state counted under its own name, which the registry refuses in test and drops in production, and a refusal that names none lost.
  it.each([undefined, '', 'OTHER', 'a rule nobody named', 'vendor_no_contact '])(
    'is counted under OTHER when the database named %j',
    (rule) => {
      const { metrics, counted } = registry();

      countEscalationRefusal(metrics, rule);

      expect(escalationNoticeRuleOf(rule)).toBe('OTHER');
      expect(counted()).toEqual({ 'vendor_escalations_refused_total{rule="OTHER"}': 1 });
    },
  );
});
