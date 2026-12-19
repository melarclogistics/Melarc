import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { CALL_WORDS, DISPATCH_COPY } from './dispatch-copy';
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

  // Break caught: a call refused because the parcel waits for the office (the call that agreed nothing leaves it so), because the rider already confirmed it, because its run has left or because it no longer
  // awaits a call, told as "the details changed while you were calling", which is not what happened and would send the officer to read details that did not change.
  it('word the four refusals of a call that is not asked for, each by what is true of the parcel', () => {
    const told = (rule: string): string =>
      problemOf(failure(409, 'STATE_CONFLICT', rule), { operation: 'recordConfirmationAttempt' })
        .message;
    expect(told('awaits_ops')).toMatch(/waiting for the office/);
    expect(told('already_confirmed')).toMatch(/rider has already confirmed/);
    expect(told('checkpoint_closed')).toMatch(/run .* has left/);
    expect(told('order_not_awaiting')).toMatch(/no longer waits for a call/);
    for (const rule of [
      'awaits_ops',
      'already_confirmed',
      'checkpoint_closed',
      'order_not_awaiting',
    ]) {
      expect(told(rule), rule).not.toMatch(/details changed/);
      expect(told(rule), rule).not.toMatch(/\b(key|token|role|server|etag)\b/i);
    }
  });
});

/** Every string of the words of the call form: each, and the result of each function called with what it can be given. */
function everyCallWord(): string[] {
  const strings: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === 'string') strings.push(value);
    else if (typeof value === 'function') {
      const said: unknown = (value as (argument: string) => unknown)('the amount');
      if (typeof said === 'string') strings.push(said);
    } else if (typeof value === 'object' && value !== null) Object.values(value).forEach(collect);
  };
  collect(CALL_WORDS);
  return strings;
}

/**
 * The words of the call form that are not a refusal (SLICE-002, Batch 11): the choice of a call that reached the recipient and agreed nothing, how the record tells it, and what the form says when the place, the
 * day or the answer changed under what an officer had entered. **Drafts for the Product Owner.** The tests pin what the words must never say: a missed call, a refusal, a charge or a time for a call that
 * reached the recipient and agreed nothing; and that none names a role, a key, a number or an engineer's word.
 */
describe('the words of the call form', () => {
  it('name the choice that agrees nothing as the review of Batch 10 named it', () => {
    expect(CALL_WORDS.noArrangement.label).toBe('No arrangement agreed');
    expect(CALL_WORDS.noArrangement.history).toBe(CALL_WORDS.noArrangement.label);
  });

  // Break caught (finding 01): a call that reached the recipient told as a failed one, a refusal, a charge, a penalty or a delivery time, which it is none of.
  it('never tell a call that reached the recipient and agreed nothing as missed, refused, charged or timed', () => {
    for (const [name, text] of Object.entries(CALL_WORDS.noArrangement)) {
      expect(text, name).not.toMatch(
        /\b(miss(ed)?|fail(ed|ure)?|refus(al|ed|e)|declin\w*|fee|fees|charge[ds]?|penalt\w*|tomorrow|slot|window|o'clock)\b|\d{1,2}:\d{2}|\bGHS\b/i,
      );
    }
  });

  // Break caught: a role, a permission key, an engineer's word or a number of a recipient in the words an officer reads.
  it('name no role, key, token or number', () => {
    for (const text of everyCallWord()) {
      expect(text, text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role|the server|token|idempotency|etag|If-Match|reschedule)\b/i,
      );
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\d{4,}/);
    }
  });

  // Break caught: a hold on an amount or a receiver told in words that do not say what to do next (a dead end), or an empty string drawn as a message.
  it('say what to do about what is held, and are none of them empty', () => {
    for (const text of everyCallWord()) expect(text.trim().length, text).toBeGreaterThan(0);
    expect(CALL_WORDS.review.amountHeld).toMatch(/still applies|change it|clear it/);
    expect(CALL_WORDS.review.receiverHeld).toMatch(/still applies|change it|clear it/);
    expect(CALL_WORDS.review.amountNeedsCheck).toMatch(/still applies|change it|clear it/);
    expect(CALL_WORDS.review.receiverNeedsCheck).toMatch(/still applies|change it|clear it/);
  });
});
