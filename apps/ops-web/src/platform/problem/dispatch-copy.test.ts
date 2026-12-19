import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { DISPATCH_COPY } from './dispatch-copy';
import { problemOf, PROBLEM_COPY } from './problem-copy';

/**
 * The words of the recipient-confirmation screens (SLICE-002, E2), in the one table the Ops Portal keeps, keyed by operation, context and code. Proposed for the Product Owner to review with the
 * composed screens. The tests pin that no wording names a role, a key, the number of a recipient or a delivery time; that a refusal which declares a rule is worded by the rule, a conflict by its code, and
 * that no two rules speak for one place.
 */
const OPERATIONS = [
  'listRecipientConfirmations',
  'getRecipientConfirmation',
  'lookupRecords',
  'listOrderContacts',
  'getOrderContactException',
  'listHeldParcels',
  'listReasonDefinitions',
  'claimRecipientCall',
  'recordConfirmationAttempt',
  'escalateRecipientConfirmation',
  'reinstateRefusedConfirmation',
  'sendPreDeliverySms',
  'addOrderContact',
  'confirmOrderContact',
  'endOrderContact',
  'recordContactInstruction',
  'getOrder',
  'recordHoldFollowUp',
  'decideHoldExtension',
];

const failure = (status: number, code: string, rule?: string): OperationFailure =>
  new OperationFailure(
    new ApiError({ kind: 'http', status, code }),
    [],
    rule === undefined ? {} : { rule },
  );

describe('the words of the confirmation screens', () => {
  it('are in the table the screens read', () => {
    for (const rule of DISPATCH_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  // Break caught: a rule written for a place nothing asks for, which is words nobody will ever read.
  it('has no rule for an operation these screens do not call', () => {
    for (const rule of DISPATCH_COPY) expect(OPERATIONS, rule.text).toContain(rule.operation);
  });

  it('has no two rules for the same place, here or in the rest of the table', () => {
    const place = (rule: { operation?: string; context?: string; code?: string }) =>
      `${rule.operation ?? ''}|${rule.context ?? ''}|${rule.code ?? ''}`;
    const seen = new Set<string>();
    for (const rule of PROBLEM_COPY) {
      const key = place(rule);
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });

  // Break caught: a role, a permission key, an engineer's word or a delivery time in the words an officer reads.
  it('name no role, key, token, price or delivery time', () => {
    for (const rule of DISPATCH_COPY) {
      expect(rule.text, rule.text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role)\b/,
      );
      expect(rule.text, rule.text).not.toMatch(
        /\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/,
      );
      expect(rule.text, rule.text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match)\b/i);
      expect(rule.text, rule.text).not.toMatch(/\bGHS\s?\d|\d{1,2}:\d{2}/);
    }
  });

  it('word a refusal that declares a rule by the rule, and a conflict by its code', () => {
    expect(
      problemOf(failure(409, 'STATE_CONFLICT', 'contact_superseded'), {
        operation: 'recordConfirmationAttempt',
      }).message,
    ).toMatch(/details changed while you were calling/);
    expect(
      problemOf(failure(409, 'STATE_CONFLICT', 'not_on_a_run'), { operation: 'sendPreDeliverySms' })
        .message,
    ).toMatch(/not on a run for today/);
    expect(
      problemOf(failure(409, 'STATE_CONFLICT', 'extension_used'), {
        operation: 'decideHoldExtension',
      }).message,
    ).toMatch(/extension already/);
    expect(
      problemOf(failure(409, 'STATE_CONFLICT'), { operation: 'recordConfirmationAttempt' }).message,
    ).toMatch(/details changed while you were calling/);
    // A rule it has no words for falls back to the operation's own.
    expect(
      problemOf(failure(409, 'STATE_CONFLICT', 'something_new'), {
        operation: 'claimRecipientCall',
      }).message,
    ).toMatch(/Someone else is calling/);
  });
});
