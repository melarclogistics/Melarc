import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseExposition } from '../platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../platform/metrics/bounded.metrics.adapter.js';
import {
  APPROVAL_CHECK_OF_RULE,
  APPROVAL_CHECKS,
  ASSISTED_RECEIPT_CONFIRMATIONS,
  ASSISTED_RECEIPT_REASONS,
  CALL_ACTORS,
  CALL_OUTCOMES,
  DISCREPANCY_OFFICER_RESOLUTIONS,
  DISCREPANCY_REPORT_KINDS,
  DISCREPANCY_REPORT_STAGES,
  HOLD_ACTS,
  RECEIPT_METHODS,
} from '../platform/metrics/delivery-signals-vocabulary.js';
import { renderExposition } from '../platform/metrics/exposition.js';
import { IMPLEMENTED_OPERATIONS } from '../tools/contract/implemented-scope.js';
import {
  approvalCheckOf,
  approvalChecksOf,
  callOutcomeOf,
  countApproval,
  countApprovalRefusal,
  countAssistedReceipt,
  countCall,
  countDiscrepancyReported,
  countDiscrepancyResolved,
  countHoldAct,
  countReceipt,
  countRecall,
  HOLD_ACT_OF_OPERATION,
  recallEventsOf,
  type HoldOperation,
} from './dispatch-signals.js';
import {
  ASSISTED_CONFIRMATION_METHODS,
  ASSISTED_REASONS,
  RECEIPT_METHODS as RECEIPT_METHODS_OF_THE_TABLE,
} from './delivery-run-receipt.schema.js';
import { DISCREPANCY_KINDS, DISCREPANCY_RESOLUTIONS } from './delivery-run-recovery.schema.js';
import { CONTACT_ACTOR_TYPES, PRE_DISPATCH_OUTCOMES } from './recipient-contact-attempt.schema.js';

/**
 * What the acts of the delivery day count of what they did (SLICE-002, Batch 12, Part E), on the real registry and the real catalogue under the throwing policy: a label value the catalogue does not state fails here, as
 * it would in a test of the application, and the exposition is what the private endpoint would serve. **No test here counts anything by itself**: the recording functions are called by the services after a commit, and the
 * database tests of `delivery-run-signals.db.test.ts` and `recipient-signals.db.test.ts` drive the real routes (one act is one count, a replay none, a refusal its own, a rollback none).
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

const MIGRATIONS = resolve(import.meta.dirname, '../../migrations');

/** The body of the last definition of a function of the `melarc` schema, as the migrations leave it. */
function lastDefinitionOf(name: string): { file: string; body: string } {
  const header = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION melarc\\.${name}\\(`);
  let found: { file: string; body: string } | undefined;
  for (const file of readdirSync(MIGRATIONS)
    .filter((each) => each.endsWith('.sql'))
    .toSorted()) {
    const text = readFileSync(resolve(MIGRATIONS, file), 'utf8').replaceAll('\r', '');
    const match = header.exec(text);
    if (match === null) continue;
    const end = text.indexOf('\n$$;', match.index);
    found = { file, body: text.slice(match.index, end === -1 ? undefined : end) };
  }
  if (found === undefined) throw new Error(`no migration defines melarc.${name}`);
  return found;
}

describe('the checks an approval is refused by (delivery_run_approval_refusals_total{check})', () => {
  // Break caught: a rule the database gives that no check names (a new blocker nobody counted), or a stale rule the database no longer gives. The rules are read from the text of the last definition of the two functions that
  // give them, so that the table cannot be forgotten when a migration adds one.
  it('has a check for every rule `melarc.load_violations` and `melarc.rider_readiness_rows` give, and no other', () => {
    const violations = lastDefinitionOf('load_violations').body;
    const readiness = lastDefinitionOf('rider_readiness_rows').body;
    const rules = new Set<string>();
    // A violation of the parcel or the run: `'<CODE>'::text, '<rule>'::text` and the rows of the VALUES list, `('<CODE>', '<rule>'`.
    for (const found of violations.matchAll(/'[A-Z_]+'::text,\s*'([a-z_]+)'::text/g)) {
      if (found[1] !== undefined) rules.add(found[1]);
    }
    for (const found of violations.matchAll(/\('[A-Z_]+',\s*'([a-z_]+)'/g)) {
      if (found[1] !== undefined) rules.add(found[1]);
    }
    // The call's four rules are the branches of one CASE, and the rider's failures are the list the verdict sorts into two codes.
    for (const found of violations.matchAll(/\b(?:THEN|ELSE)\s+'([a-z_]+)'/g)) {
      if (found[1] !== undefined) rules.add(found[1]);
    }
    for (const list of violations.matchAll(/failure IN \(([^)]*)\)/g)) {
      for (const found of (list[1] ?? '').matchAll(/'([a-z_]+)'/g)) {
        if (found[1] !== undefined) rules.add(found[1]);
      }
    }
    for (const found of readiness.matchAll(/THEN\s+'([a-z_]+)'\s+END/g)) {
      if (found[1] !== undefined) rules.add(found[1]);
    }
    expect(rules.size, 'the rules were read from the text of both functions').toBeGreaterThan(20);
    expect([...rules].toSorted()).toEqual(Object.keys(APPROVAL_CHECK_OF_RULE).toSorted());
  });

  // Break caught: a check the label does not hold (the registry would refuse the sample), or a check no rule belongs to.
  it('names only checks of the closed set, each used by a rule, and `other` for the one the table lacks', () => {
    for (const check of Object.values(APPROVAL_CHECK_OF_RULE)) {
      expect(APPROVAL_CHECKS).toContain(check);
    }
    for (const check of APPROVAL_CHECKS.filter((each) => each !== 'other')) {
      expect(Object.values(APPROVAL_CHECK_OF_RULE), check).toContain(check);
    }
    expect(approvalCheckOf('not_called')).toBe('call');
    expect(approvalCheckOf('day_closed')).toBe('day');
    expect(approvalCheckOf('kept_unknown_stop')).toBe('carry');
    // Never an error, never a name that is not a rule: an unknown rule, none, and the names every object has.
    for (const unknown of [
      undefined,
      '',
      'a_rule_nobody_named',
      'constructor',
      '__proto__',
      'toString',
    ]) {
      expect(approvalCheckOf(unknown), String(unknown)).toBe('other');
    }
  });

  // Break caught: a check that ten parcels fail counted ten times (the series would be the number of parcels), or two checks of one refusal counted as one.
  it('counts each check of a refusal once, whatever the number of parcels that fail it', () => {
    expect(
      approvalChecksOf([
        { rule: 'not_called' },
        { rule: 'unreached' },
        { rule: 'not_called' },
        { rule: 'day_closed' },
        { rule: 'not_called' },
      ]),
    ).toEqual(['call', 'day']);
    const { metrics, counted } = registry();
    countApprovalRefusal(metrics, [
      { rule: 'not_called' },
      { rule: 'unreached' },
      { rule: 'day_closed' },
      { rule: 'something_new' },
    ]);
    expect(counted()).toEqual({
      'delivery_run_approvals_total{result="REFUSED"}': 1,
      'delivery_run_approval_refusals_total{check="call"}': 1,
      'delivery_run_approval_refusals_total{check="day"}': 1,
      'delivery_run_approval_refusals_total{check="other"}': 1,
    });
  });
});

describe('the closed sets of the signals are the domain’s own lists', () => {
  // Break caught: a list of the domain (the schema's check constraint, the contract's body) that moves and a label that does not, which the registry would refuse in test and drop in production.
  it('are the lists the tables and the operations state', () => {
    expect([...RECEIPT_METHODS]).toEqual([...RECEIPT_METHODS_OF_THE_TABLE]);
    expect([...ASSISTED_RECEIPT_REASONS]).toEqual([...ASSISTED_REASONS]);
    expect([...ASSISTED_RECEIPT_CONFIRMATIONS]).toEqual([...ASSISTED_CONFIRMATION_METHODS]);
    expect([...DISCREPANCY_REPORT_KINDS]).toEqual([...DISCREPANCY_KINDS]);
    // An officer closes a report with any resolution but the recall's own, which the recall gives.
    expect([...DISCREPANCY_OFFICER_RESOLUTIONS]).toEqual(
      DISCREPANCY_RESOLUTIONS.filter((resolution) => resolution !== 'RECALLED'),
    );
    expect([...CALL_ACTORS]).toEqual([...CONTACT_ACTOR_TYPES]);
    expect([...CALL_OUTCOMES]).toEqual([...PRE_DISPATCH_OUTCOMES, 'superseded']);
    expect([...DISCREPANCY_REPORT_STAGES]).toEqual(['BEFORE_RECEIPT', 'AFTER_RECEIPT']);
  });

  // Break caught: a write of the holding area that nothing counts, or a count under an operation that does not exist.
  it('count each write of the holding area under one act, and each of them an operation that exists', () => {
    expect(new Set(Object.values(HOLD_ACT_OF_OPERATION))).toEqual(new Set(HOLD_ACTS));
    expect(Object.values(HOLD_ACT_OF_OPERATION)).toHaveLength(HOLD_ACTS.length);
    for (const operation of Object.keys(HOLD_ACT_OF_OPERATION)) {
      expect(IMPLEMENTED_OPERATIONS, operation).toContain(operation);
    }
  });
});

describe('what each recording function counts (on the real registry)', () => {
  // Break caught: an approval counted under another result, or a withdrawal as an approval.
  it('counts an approval and a withdrawal under their own result', () => {
    const { metrics, counted } = registry();
    countApproval(metrics, 'APPROVED');
    countApproval(metrics, 'APPROVED');
    countApproval(metrics, 'WITHDRAWN');
    expect(counted()).toEqual({
      'delivery_run_approvals_total{result="APPROVED"}': 2,
      'delivery_run_approvals_total{result="WITHDRAWN"}': 1,
    });
  });

  // Break caught: a receipt counted under the wrong method or result, or an assisted receipt that is not told by its reason and how the officer had the rider's word.
  it('counts a receipt by who made it and what it came to, and an assisted receipt by its reason and confirmation', () => {
    const { metrics, counted } = registry();
    countReceipt(metrics, 'RIDER', 'RECEIVED');
    countReceipt(metrics, 'OPS_ASSISTED', 'RECEIVED');
    countReceipt(metrics, 'OPS_ASSISTED', 'REFUSED');
    countAssistedReceipt(metrics, 'CONNECTIVITY_LOSS', 'PHONE_CALL');
    expect(counted()).toEqual({
      'delivery_run_receipts_total{method="RIDER",result="RECEIVED"}': 1,
      'delivery_run_receipts_total{method="OPS_ASSISTED",result="RECEIVED"}': 1,
      'delivery_run_receipts_total{method="OPS_ASSISTED",result="REFUSED"}': 1,
      'delivery_run_assisted_receipts_total{confirmation="PHONE_CALL",reason="CONNECTIVITY_LOSS"}': 1,
    });
  });

  // Break caught: a recall that opened and completed in one call counted once, a parcel held as not recovered missed, or a call that recorded nothing counted.
  it('counts each event a call to the recall made, and nothing for a call that made none', () => {
    const none = { opened: false, completed: false, escalated: false, held_new: 0 };
    expect(recallEventsOf(none)).toEqual([]);
    expect(recallEventsOf({ opened: true, completed: true, escalated: true, held_new: 2 })).toEqual(
      ['OPENED', 'HELD_AS_NOT_RECOVERED', 'ESCALATED', 'COMPLETED'],
    );
    const { metrics, counted } = registry();
    countRecall(metrics, none);
    expect(counted()).toEqual({});
    countRecall(metrics, { opened: true, completed: false, escalated: false, held_new: 0 });
    countRecall(metrics, { opened: false, completed: true, escalated: false, held_new: 1 });
    expect(counted()).toEqual({
      'delivery_run_recalls_total{event="OPENED"}': 1,
      'delivery_run_recalls_total{event="COMPLETED"}': 1,
      'delivery_run_recalls_total{event="HELD_AS_NOT_RECOVERED"}': 1,
    });
  });

  // Break caught: a report counted as its resolution, or the stage of a report lost.
  it('counts a report by what it found and when, and a resolution by the resolution given', () => {
    const { metrics, counted } = registry();
    countDiscrepancyReported(metrics, 'MISSING', 'BEFORE_RECEIPT');
    countDiscrepancyReported(metrics, 'DAMAGED', 'AFTER_RECEIPT');
    countDiscrepancyResolved(metrics, 'REMOVED_AND_HELD');
    expect(counted()).toEqual({
      'delivery_load_discrepancies_reported_total{kind="MISSING",stage="BEFORE_RECEIPT"}': 1,
      'delivery_load_discrepancies_reported_total{kind="DAMAGED",stage="AFTER_RECEIPT"}': 1,
      'delivery_load_discrepancies_resolved_total{resolution="REMOVED_AND_HELD"}': 1,
    });
  });

  // Break caught: a superseded call counted as the outcome it asked for, an outcome the registry would refuse, or a call counted for the wrong actor.
  it('counts a call by the actor and by what it recorded, and `superseded` for one whose facts had moved', () => {
    expect(callOutcomeOf('confirmed', false)).toBe('confirmed');
    expect(callOutcomeOf('confirmed', true)).toBe('superseded');
    for (const outcome of ['reschedule', 'address_correction', 'unreachable']) {
      expect(callOutcomeOf(outcome, false)).toBe(outcome);
    }
    // Never an error in the middle of an act: an outcome the database would have refused first is not counted.
    for (const outcome of ['', 'superseded', 'no_answer', 'CONFIRMED']) {
      expect(callOutcomeOf(outcome, false), outcome).toBeUndefined();
    }
    const { metrics, counted } = registry();
    countCall(metrics, 'RIDER', 'confirmed');
    countCall(metrics, 'OPS', 'unreachable');
    countCall(metrics, 'OPS', 'superseded');
    expect(counted()).toEqual({
      'recipient_calls_total{actor="RIDER",outcome="confirmed"}': 1,
      'recipient_calls_total{actor="OPS",outcome="unreachable"}': 1,
      'recipient_calls_total{actor="OPS",outcome="superseded"}': 1,
    });
  });

  // Break caught: a write of the holding area counted under another act.
  it.each(Object.entries(HOLD_ACT_OF_OPERATION))(
    'counts the write %s as the act %s',
    (operation, act) => {
      const { metrics, counted } = registry();
      countHoldAct(metrics, operation as HoldOperation);
      expect(counted()).toEqual({ [`delivery_hold_acts_total{act="${act}"}`]: 1 });
    },
  );

  // Break caught: an application composed with no registry (a test of the act alone) failing an act it is only counting.
  it('counts nothing, and throws nothing, where no registry was composed', () => {
    expect(() => {
      countApproval(undefined, 'APPROVED');
      countApprovalRefusal(undefined, [{ rule: 'not_called' }]);
      countReceipt(undefined, 'RIDER', 'RECEIVED');
      countAssistedReceipt(undefined, 'CONNECTIVITY_LOSS', 'IN_PERSON');
      countRecall(undefined, { opened: true, completed: true, escalated: true, held_new: 1 });
      countDiscrepancyReported(undefined, 'OTHER', 'AFTER_RECEIPT');
      countDiscrepancyResolved(undefined, 'NOTED');
      countCall(undefined, 'RIDER', 'confirmed');
      countHoldAct(undefined, 'escalateRecipientConfirmation');
    }).not.toThrow();
  });
});
