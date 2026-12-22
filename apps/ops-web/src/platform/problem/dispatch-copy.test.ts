import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { CALL_WORDS, DISPATCH_COPY, MORNING_WORDS } from './dispatch-copy';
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

/**
 * The refusals of the delivery text asked for early (`sendPreDeliverySms`), SLICE-002, Batch 12 (finding F3): the contract names **ten** rules (`not_on_a_run`, `not_promised_today`, `not_cleared`,
 * `not_doorstep`, `held`, `awaits_ops`, `amount_unresolved`, `no_number`, `day_ended`, and since Batch 14's repairs `text_missed`), and a hub that has set no time is asked for the early send like any other, so each is worded by what is true of the parcel.
 * A rule with no words of its own is told as the general conflict ("This record changed after you opened it"), which is not what happened, and a text that cannot go is never told as one that goes later.
 */
describe('the refusals of the delivery text asked for early', () => {
  const RULES = [
    'not_on_a_run',
    'not_promised_today',
    'not_cleared',
    'not_doorstep',
    'held',
    'awaits_ops',
    'amount_unresolved',
    'no_number',
    'day_ended',
    'text_missed',
  ] as const;
  const told = (rule: string): string =>
    problemOf(failure(409, 'STATE_CONFLICT', rule), { operation: 'sendPreDeliverySms' }).message;

  // Break caught (finding F3): a rule of the contract with no words, told as the general conflict, so that an officer is sent to "reload" a parcel that did not change; or two rules told in one sentence.
  it('word each of the ten rules the contract names by its own sentence, never as the general conflict', () => {
    const sentences = RULES.map(told);
    for (const [index, sentence] of sentences.entries()) {
      expect(sentence, RULES[index]).not.toMatch(/changed after you opened it|Reload it/);
      expect(sentence, RULES[index]).toMatch(/no text/);
    }
    expect(new Set(sentences).size).toBe(RULES.length);
  });

  // Break caught (finding F3): a text that cannot go told as one that goes later, which a hub with no time set never does.
  it('never promise that the text goes later, by the next check or by the schedule', () => {
    for (const rule of RULES) {
      expect(told(rule), rule).not.toMatch(
        /\b(next check|at the next|schedule[ds]?|automatic(ally)?|later|tomorrow)\b/i,
      );
    }
  });

  it('say what is true of a parcel that is not for a doorstep, not cleared, or waiting for the office', () => {
    expect(told('not_doorstep')).toMatch(/not for a doorstep delivery/);
    expect(told('not_cleared')).toMatch(/not paid for or reserved/);
    expect(told('awaits_ops')).toMatch(/needs the office/);
  });
});

/**
 * The words of the delivery text on the record that are not a refusal (SLICE-002, Batch 12, finding F3): **drafts for the Product Owner**. A hub that has set no time sends nothing by itself, and an officer
 * may still send the text (settings: `delivery_morning_sms_time`). The words say that nothing goes by itself and that the officer may send it now. **They never promise a scheduled send.** Since Batch 13 (C3, migration
 * 0250) the record judges the parcel whether or not the hub has a time, so `NOT_CONFIGURED` says that nothing holds the parcel back, and the words may say so; the request judges it again at the send.
 */
describe('the words of the delivery text of a hub that has set no time', () => {
  const words = Object.values(MORNING_WORDS.notConfigured);

  // Break caught (finding F3): a text of a hub with no time told as one that goes by itself ("it goes at the next check"), which nothing does until the hub has a time.
  it('say that nothing is sent by itself and never promise a scheduled send', () => {
    expect(MORNING_WORDS.notConfigured.nothingByItself).toMatch(/nothing is sent by itself/);
    for (const text of words) {
      expect(text, text).not.toMatch(
        /\b(next check|at the next|schedule[ds]?|automatic(ally)?|later today|tomorrow|goes at)\b/i,
      );
    }
  });

  // Break caught (Batch 13, C3): the offer told as a fact of the parcel without saying it is judged again at the send, or a send promised by the clock the hub has not set.
  it('offer the send as a fact of the parcel the record has judged, and say it is checked again at the send', () => {
    expect(MORNING_WORDS.notConfigured.maySend).toMatch(/\bnothing holds this parcel back\b/i);
    expect(MORNING_WORDS.notConfigured.maySend).toMatch(/\byou can send it now\b/i);
    expect(MORNING_WORDS.notConfigured.maySend).toMatch(/\bchecked again\b/i);
  });

  it('name no role, key, token or number, and are none of them empty', () => {
    for (const text of words) {
      expect(text.trim().length, text).toBeGreaterThan(0);
      expect(text, text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role|the server|token|idempotency|etag|If-Match)\b/i,
      );
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\d{2,}/);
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

  // Break caught (finding A): the words of a hold that names nothing telling it as a miss, a refusal, a charge or a promise, or a held parcel that waits for Ops told in words other than the server's own refusal
  // (the officer would read one sentence before a call and another after it).
  it('say what happened on a hold that names nothing, and say a held parcel waits for the office in the words of its refusal', () => {
    expect(CALL_WORDS.held.followUp).toBe(
      'A call reached the recipient and nothing was agreed. Record what is agreed on this call.',
    );
    expect(CALL_WORDS.held.followUp).not.toMatch(
      /\b(miss(ed)?|fail(ed|ure)?|refus(al|ed|e)|declin\w*|fee|fees|charge[ds]?|penalt\w*|tomorrow|slot|window|will be (confirmed|delivered))\b/i,
    );
    expect(CALL_WORDS.held.awaitsOffice).toBe(
      problemOf(failure(409, 'STATE_CONFLICT', 'awaits_ops'), {
        operation: 'recordConfirmationAttempt',
      }).message,
    );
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
