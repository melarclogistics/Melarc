import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { problemOf, PROBLEM_COPY } from './problem-copy';
import { MOVE_WORDS, RELEASE_WORDS, RUN_COPY } from './run-copy';

/**
 * The words of the run's page and the review of its load (SLICE-002, E3 R12 and E4 R13), in the one table the Ops Portal keeps, keyed by operation, context and code. Proposed for the Product Owner to
 * review with the composed screens. The tests pin that every act and read of these pages has words of its own, that none names a role, a key or a token, that a refusal which declares a rule is worded
 * by the rule and a conflict by its code, and that no two rules speak for one place.
 */
const OPERATIONS = [
  'getDeliveryRun',
  'listRiderReadiness',
  'listReasonDefinitions',
  'listReadyPool',
  'setDeliveryStopOrder',
  'addDeliveryStops',
  'removeDeliveryStop',
  'transferDeliveryStops',
  'cancelDeliveryRun',
  'reopenDeliveryRun',
  'assignDeliveryRider',
  'releaseDeliveryRunForConfirmation',
  'recordRiderReadiness',
  'reportMotorcycleIssue',
  'clearMotorcycleForService',
  'approveDeliveryRunLoad',
  'withdrawDeliveryRunApproval',
  'recordDeliveryRunLoadReceipt',
  'resolveLoadDiscrepancy',
  'recallDeliveryRunLoad',
];

const failure = (status: number, code: string, rule?: string): OperationFailure =>
  new OperationFailure(
    new ApiError({ kind: 'http', status, code }),
    [],
    rule === undefined ? {} : { rule },
  );

describe('the words of the run’s pages', () => {
  it('are in the table the screens read', () => {
    for (const rule of RUN_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  // Break caught: a rule written for a place nothing asks for, which is words nobody will ever read.
  it('have no rule for an operation these pages do not call', () => {
    for (const rule of RUN_COPY) expect(OPERATIONS, rule.text).toContain(rule.operation);
  });

  // Break caught: an act whose failure falls back to the words of nothing in particular: "something went wrong" over a load that may or may not have been approved.
  it('say, for every act and read these pages make, what failed and what to do', () => {
    // The two reads that these pages share with other pages are worded for the part of the page that asks (a context), and the rest by the operation alone.
    const BY_CONTEXT = ['listReasonDefinitions', 'listReadyPool'];
    for (const operation of OPERATIONS.filter((name) => !BY_CONTEXT.includes(name))) {
      const general = RUN_COPY.find(
        (rule) =>
          rule.operation === operation && rule.context === undefined && rule.code === undefined,
      );
      expect(general, operation).toBeDefined();
      expect(problemOf(failure(500, 'INTERNAL_ERROR'), { operation }).message).toBe(general?.text);
    }
    for (const [operation, context] of [
      ['listReasonDefinitions', 'run-removal'],
      ['listReasonDefinitions', 'run-cancellation'],
      ['listReadyPool', 'run-add'],
    ] as const) {
      expect(
        RUN_COPY.find((rule) => rule.operation === operation && rule.context === context),
        `${operation} ${context}`,
      ).toBeDefined();
    }
  });

  it('have no two rules for the same place', () => {
    const seen = new Set<string>();
    for (const rule of RUN_COPY) {
      const place = `${rule.operation ?? ''}|${rule.context ?? ''}|${rule.code ?? ''}`;
      expect(seen.has(place), place).toBe(false);
      seen.add(place);
    }
  });

  // Break caught: a role, a permission key, an engineer's word or a delivery time in the words an officer reads.
  it('name no role, key, token, price or delivery time', () => {
    for (const rule of RUN_COPY) {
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

  // Break caught: a refusal because the facts moved told as a general failure to try again, which approves nothing and teaches nothing.
  it('word an approval refused because the facts moved by the rule, and a conflict by its code', () => {
    const moved = problemOf(failure(409, 'STATE_CONFLICT', 'facts_changed'), {
      operation: 'approveDeliveryRunLoad',
    }).message;
    expect(moved).toMatch(/changed before the approval was asked for/);
    const another = problemOf(failure(409, 'STATE_CONFLICT', 'approval_replaced'), {
      operation: 'approveDeliveryRunLoad',
    }).message;
    expect(another).toMatch(/Another approval is live/);
    // A conflict with a rule these words do not know is worded by the code of the operation, never by the rule's own text.
    const unknown = problemOf(failure(409, 'STATE_CONFLICT', 'a_rule_nobody_has_worded'), {
      operation: 'approveDeliveryRunLoad',
    }).message;
    expect(unknown).toMatch(/not as you were shown it/);
    expect(unknown).not.toContain('a_rule_nobody_has_worded');
  });

  // Break caught: a refusal of an approval that names no check, so that the page's list reads as an afterthought; each code of the first failure has its own words.
  it('word each code an approval can be refused with, and say the checks are listed', () => {
    for (const code of [
      'DISPATCH_NOT_CLEARED',
      'ORDER_NOT_COMMERCIALLY_CLEARED',
      'RIDER_UNAVAILABLE',
      'NO_SERVICEABLE_MOTORCYCLE',
      'VALIDATION_FAILED',
    ]) {
      const message = problemOf(failure(422, code), {
        operation: 'approveDeliveryRunLoad',
      }).message;
      expect(message, code).toMatch(/Every check that failed is listed below\./);
      expect(message, code).toMatch(/^The load was not approved/);
    }
  });

  // Break caught: a diagnostic of the server reaching the officer through the words of a refusal.
  it('never carry the failure’s own message', () => {
    const message = problemOf(failure(422, 'DISPATCH_NOT_CLEARED'), {
      operation: 'approveDeliveryRunLoad',
    }).message;
    expect(message).not.toContain('The API answered');
    expect(message).not.toContain('DISPATCH_NOT_CLEARED');
  });
});

/**
 * What the run's page says after parcels were moved to another draft (Batch 11, finding 07): **first only what the answer of the move shows**, then what each read showed once it answered. The words say a
 * failed refresh is no failed move, and that nothing was moved a second time.
 */
describe('the words of what follows a move to another draft', () => {
  const ALL = [
    MOVE_WORDS.moved,
    MOVE_WORDS.reading,
    MOVE_WORDS.bothRead,
    MOVE_WORDS.thisRunNotRead,
    MOVE_WORDS.otherRunNotRead('ACC-DR-9XM4TQ'),
    MOVE_WORDS.otherRunNotRead(undefined),
    MOVE_WORDS.readOtherAgain,
  ];

  // Break caught (finding 07): the words said the moment the move is answered claiming a read, so that "read again" is said before anything was read.
  it('say nothing of a read in what the answer of the move shows, and say a read only for what answered', () => {
    expect(MOVE_WORDS.moved).toBe('The parcels were moved.');
    expect(MOVE_WORDS.moved).not.toMatch(/read/i);
    expect(MOVE_WORDS.reading).toBe('Reading the runs again…');
    expect(MOVE_WORDS.bothRead).toBe('Both runs were read again.');
  });

  // Break caught (finding 07): a read that failed told as if the move had, so that an officer moves the parcels a second time; or told without the run it is of.
  it('tell a failed refresh as one: the move is done, nothing is moved a second time, and the run is named where it is known', () => {
    const named = MOVE_WORDS.otherRunNotRead('ACC-DR-9XM4TQ');
    expect(named).toBe(
      'The run the parcels went to (ACC-DR-9XM4TQ) could not be read again just now, so this page cannot say what it holds. The move itself is done, and nothing was moved a second time.',
    );
    expect(MOVE_WORDS.otherRunNotRead(undefined)).toBe(
      'The run the parcels went to could not be read again just now, so this page cannot say what it holds. The move itself is done, and nothing was moved a second time.',
    );
    expect(MOVE_WORDS.thisRunNotRead).toMatch(/not known yet/);
    expect(MOVE_WORDS.readOtherAgain).toBe('Read the other run again');
  });

  // Break caught: a role, a key, an engineer's word or a delivery time in the words an officer reads.
  it('name no role, key, token, server, price or delivery time', () => {
    for (const text of ALL) {
      expect(text, text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role)\b/,
      );
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match)\b/i);
      expect(text, text).not.toMatch(/\bGHS\s?\d|\d{1,2}:\d{2}/);
    }
  });
});

/**
 * What the two controls that release a run for calls say when they cannot be pressed (Batch 12, finding F): one table for both places, drafts for the Product Owner. The words say why and name the day where the
 * day is the reason, and they never name a role, a key or a time.
 */
describe('the words of a release that cannot be pressed', () => {
  const DAY = 'Sat 19 Dec 2026';
  const ALL = [
    RELEASE_WORDS.held('day_to_come', DAY),
    RELEASE_WORDS.held('day_passed', DAY),
    RELEASE_WORDS.held('rider_not_ready', DAY),
  ];

  // Break caught: a run of another day told with the rider's readiness (which cannot be mended for a day that is not today), or the two kinds of other day told as one.
  it('say a day to come, a day that has passed and a rider who is not ready, each in its own words and the day by its name', () => {
    expect(ALL[0]).toBe(
      'This run is for Sat 19 Dec 2026. A run is released for calls on its own day.',
    );
    expect(ALL[1]).toBe(
      'This run was for Sat 19 Dec 2026. A run is released for calls on its own day only, and that day has passed.',
    );
    expect(ALL[2]).toBe('The rider is not ready yet: what is missing is listed under the rider.');
    expect(new Set(ALL).size).toBe(3);
    expect(ALL[2]).not.toContain(DAY);
  });

  // Break caught: a role, a key, an engineer's word or a time in the words an officer reads.
  it('name no role, key, token, server, price or time', () => {
    for (const text of ALL) {
      expect(text, text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role)\b/,
      );
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match)\b/i);
      expect(text, text).not.toMatch(/\bGHS\s?\d|\d{1,2}:\d{2}/);
    }
  });
});

/**
 * What the run's page says when an addition is refused because a parcel changed after it was chosen (Batch 12, finding F): worded by the rule the API declares, as nothing added, with what to do next, in the
 * same words whether the refusal came as a conflict or as a refused request.
 */
describe('the words of an addition refused for a parcel that changed', () => {
  const REFUSED =
    'A parcel changed after you chose it, so nothing was added. The parcels that changed are marked: look at them, then choose them again.';

  // Break caught: a refusal that means "look at it and choose it again" told as the run having changed under the officer's hand, with a button to read the run and nothing said of the parcel.
  it('tell nothing was added, which parcels are marked and what to do, by the rule', () => {
    const words = problemOf(failure(409, 'STATE_CONFLICT', 'parcel_changed'), {
      operation: 'addDeliveryStops',
    }).message;
    expect(words).toBe(REFUSED);
    expect(
      problemOf(failure(409, 'STATE_CONFLICT'), { operation: 'addDeliveryStops' }).message,
    ).not.toBe(REFUSED);
  });

  // Break caught: a role, a key, a revision or an engineer's word in the words an officer reads.
  it('name no role, key, revision, server or time', () => {
    for (const text of [REFUSED]) {
      expect(text, text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role)\b/,
      );
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match|revision)\b/i);
      expect(text, text).not.toMatch(/\d{1,2}:\d{2}/);
    }
  });
});
