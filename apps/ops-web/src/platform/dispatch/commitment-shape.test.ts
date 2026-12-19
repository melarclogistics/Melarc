import { describe, expect, it } from 'vitest';

import {
  APPROVER_ID,
  FULL_HISTORY,
  MOVED_ONCE,
  ONE_PROMISE,
  listBody,
  promise,
  revisedBody,
} from '../../test-support/commitment-data';
import {
  COMMITMENT_PARTIES,
  COMMITMENT_REASONS,
  REVISION_PARTIES,
  REVISION_REASONS,
  parseCommitmentList,
  parseRevised,
} from './commitment-shape';

/**
 * What the screen of an order's promised days believes of an answer (`commitment-shape.ts`): **the whole history, oldest first, with the one promise in force last**, and nothing it does not read. An
 * answer that is not the API's (a member left out, a value outside an enumeration, two promises in force, an order of promises that is not the order they were made in, a day that is not a day) is refused
 * whole, because the promise in force is what the one act of the page is offered on.
 */
/** The object as it is without one member: a body that lacks it, which is not the same as a body whose member is null. */
const without = (body: Record<string, unknown>, member: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(body).filter(([name]) => name !== member));

describe('the history of an order’s promises', () => {
  it('reads every promise oldest first and marks the one in force, by the read’s own field and no other', () => {
    const history = parseCommitmentList(listBody(MOVED_ONCE));
    expect(history?.items.map((each) => each.sequence)).toEqual([1, 2]);
    expect(history?.items.map((each) => each.superseded_at)).toEqual([
      '2026-12-16T09:30:00.000Z',
      null,
    ]);
    expect(history?.items[1]).toMatchObject({
      sequence: 2,
      default_date: '2026-12-18',
      requested_date: '2026-12-21',
      committed_date: '2026-12-21',
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      created_at: '2026-12-16T09:30:00.000Z',
    });
  });

  // Break caught: an officer's identifier drawn as if it were a name. The judge keeps no place for it, so no screen can show it.
  it('keeps no place for the identifier of the officer who approved', () => {
    const history = parseCommitmentList(listBody(MOVED_ONCE));
    expect(JSON.stringify(history)).not.toContain(APPROVER_ID);
    expect(history?.items[1]).not.toHaveProperty('approved_by_staff_id');
  });

  it('reads every kind of promise the API tells: the first, each reason of an officer and the system’s', () => {
    const history = parseCommitmentList(listBody(FULL_HISTORY));
    expect(history?.items.map((each) => each.change_reason_code)).toEqual([
      null,
      'CUSTOMER_DEFERRED',
      'SENDER_SCHEDULED',
      'CORRIDOR_SCHEDULE',
      'MELARC_DELAY',
      'CONTACT_UNSUCCESSFUL',
    ]);
    expect(history?.items.map((each) => each.requested_by_party)).toEqual([
      null,
      'RECIPIENT',
      'SENDER',
      'MELARC',
      'MELARC',
      'SYSTEM',
    ]);
  });

  it('reads an order that has no promise as an empty history, which is not a failure', () => {
    expect(parseCommitmentList(listBody([]))).toEqual({ items: [] });
  });

  // Break caught: a member left out of a promise read as nothing, so that a promise with no `superseded_at` is taken for the one in force and offered the act.
  it.each([
    'id',
    'sequence',
    'default_date',
    'requested_date',
    'committed_date',
    'change_reason_code',
    'requested_by_party',
    'approved_by_staff_id',
    'created_at',
    'superseded_at',
  ])('refuses a promise that lacks %s, whole', (member) => {
    expect(parseCommitmentList(listBody([without(promise(), member)]))).toBeUndefined();
  });

  // Break caught: a list read as whole when the API said there is more of it, so that the promise in force is missing from what is drawn.
  it('refuses a list that is not whole, or lacks a member of its own', () => {
    expect(parseCommitmentList({ items: ONE_PROMISE, next_page_token: 'page-2' })).toBeUndefined();
    expect(parseCommitmentList({ items: ONE_PROMISE })).toBeUndefined();
    expect(parseCommitmentList({ next_page_token: null })).toBeUndefined();
    expect(parseCommitmentList({ items: 'none', next_page_token: null })).toBeUndefined();
    expect(parseCommitmentList('not a list')).toBeUndefined();
    expect(parseCommitmentList(null)).toBeUndefined();
  });

  // Break caught: a value outside the contract's lists told as one of them (or hidden), which would draw a reason or a party nobody gave.
  it('refuses a reason or a party that is not the contract’s', () => {
    expect(
      parseCommitmentList(
        listBody([promise({ change_reason_code: 'BECAUSE', requested_by_party: 'RECIPIENT' })]),
      ),
    ).toBeUndefined();
    expect(
      parseCommitmentList(
        listBody([
          promise({ change_reason_code: 'CUSTOMER_DEFERRED', requested_by_party: 'COURT' }),
        ]),
      ),
    ).toBeUndefined();
    expect(
      parseCommitmentList(listBody([promise({ change_reason_code: 'customer_deferred' })])),
    ).toBeUndefined();
  });

  // Break caught: the day read as a day when it is not one (a time, a month that does not exist, a number), drawn on the page as the day Melarc promised.
  it('refuses a day that is not a day, in any of the three', () => {
    for (const field of ['default_date', 'committed_date', 'requested_date'] as const) {
      for (const value of ['2026-02-30', '2026-12-18T10:00:00Z', '18/12/2026', 20261218, '']) {
        expect(
          parseCommitmentList(listBody([promise({ [field]: value })])),
          `${field} ${String(value)}`,
        ).toBeUndefined();
      }
    }
    expect(parseCommitmentList(listBody([promise({ committed_date: null })]))).toBeUndefined();
    expect(parseCommitmentList(listBody([promise({ default_date: null })]))).toBeUndefined();
  });

  it('refuses an instant that is not an instant', () => {
    expect(parseCommitmentList(listBody([promise({ created_at: '2026-12-15' })]))).toBeUndefined();
    expect(
      parseCommitmentList(listBody([promise({ superseded_at: 'yesterday' })])),
    ).toBeUndefined();
  });

  // Break caught: the order of the promises taken from the page and not from the API's own number, so that a history that is not in the order the promises were made in is drawn as if it were.
  it('refuses promises that are not in the order they were made in, or whose number is not one', () => {
    const [first, second] = MOVED_ONCE;
    expect(parseCommitmentList(listBody([second, first]))).toBeUndefined();
    expect(
      parseCommitmentList(listBody([first, { ...(second as object), sequence: 1 }])),
    ).toBeUndefined();
    expect(parseCommitmentList(listBody([promise({ sequence: 0 })]))).toBeUndefined();
    expect(parseCommitmentList(listBody([promise({ sequence: 1.5 })]))).toBeUndefined();
    expect(parseCommitmentList(listBody([promise({ sequence: '1' })]))).toBeUndefined();
  });

  // Break caught: the act offered on a promise that is not the one in force, or on a history with two in force, or with none, because the judge let `superseded_at` be anything.
  it('refuses a history in which the promise in force is not the last, or there are two, or none', () => {
    const [first, second] = MOVED_ONCE;
    // The last one replaced, nothing in force.
    expect(
      parseCommitmentList(
        listBody([first, { ...(second as object), superseded_at: '2026-12-17T10:00:00.000Z' }]),
      ),
    ).toBeUndefined();
    // An earlier one still in force beside the last.
    expect(
      parseCommitmentList(listBody([{ ...(first as object), superseded_at: null }, second])),
    ).toBeUndefined();
    // A single promise that is replaced.
    expect(
      parseCommitmentList(listBody([promise({ superseded_at: '2026-12-16T09:30:00.000Z' })])),
    ).toBeUndefined();
  });

  // Break caught: a runaway answer drawn in full (a timeline of any length), for want of a bound on what one order's history can be.
  it('refuses a history longer than any order can have', () => {
    const many = Array.from({ length: 1001 }, (_, index) =>
      promise({
        sequence: index + 1,
        superseded_at: index === 1000 ? null : '2026-12-16T09:30:00.000Z',
      }),
    );
    expect(parseCommitmentList(listBody(many))).toBeUndefined();
  });

  it('holds the two lists of the revision to the three the contract names for it', () => {
    expect([...REVISION_REASONS]).toEqual([
      'CUSTOMER_DEFERRED',
      'SENDER_SCHEDULED',
      'CORRIDOR_SCHEDULE',
      'MELARC_DELAY',
    ]);
    expect([...REVISION_PARTIES]).toEqual(['SENDER', 'RECIPIENT', 'MELARC']);
    // The system's reason and the system as a party are told in the history and never offered.
    expect(COMMITMENT_REASONS).toContain('CONTACT_UNSUCCESSFUL');
    expect(REVISION_REASONS).not.toContain('CONTACT_UNSUCCESSFUL');
    expect(COMMITMENT_PARTIES).toContain('SYSTEM');
    expect(REVISION_PARTIES).not.toContain('SYSTEM');
  });
});

describe('what a revision answers', () => {
  it('reads the new promise, the day before it, the first day and whether the confirmation was reset', () => {
    const revised = parseRevised(revisedBody());
    expect(revised).toMatchObject({
      previous_committed_date: '2026-12-21',
      original_committed_date: '2026-12-18',
      confirmation_reset: true,
    });
    expect(revised?.commitment).toMatchObject({
      sequence: 3,
      committed_date: '2026-12-22',
      change_reason_code: 'SENDER_SCHEDULED',
      requested_by_party: 'SENDER',
      superseded_at: null,
    });
    expect(parseRevised(revisedBody({ confirmation_reset: false }))?.confirmation_reset).toBe(
      false,
    );
  });

  // Break caught: an answer that is not the API's taken for a revision that was done, which the screen then reports as done.
  it('refuses an answer that lacks a member, or whose member is not what the contract gives', () => {
    for (const member of [
      'commitment',
      'previous_committed_date',
      'original_committed_date',
      'confirmation_reset',
    ]) {
      expect(parseRevised(without(revisedBody(), member)), member).toBeUndefined();
    }
    expect(parseRevised(revisedBody({ confirmation_reset: 'yes' }))).toBeUndefined();
    expect(parseRevised(revisedBody({ previous_committed_date: 'Friday' }))).toBeUndefined();
    expect(parseRevised(revisedBody({ original_committed_date: null }))).toBeUndefined();
    expect(parseRevised(revisedBody({ commitment: { id: 'x' } }))).toBeUndefined();
    expect(parseRevised('done')).toBeUndefined();
    expect(parseRevised(null)).toBeUndefined();
  });

  // Break caught: a revision answered with a promise that is itself already replaced, or the first promise, which a revision never writes.
  it('refuses a new promise that is replaced already, or is the first', () => {
    expect(
      parseRevised(
        revisedBody({
          commitment: promise({ sequence: 3, superseded_at: '2026-12-17T09:00:00.000Z' }),
        }),
      ),
    ).toBeUndefined();
    expect(parseRevised(revisedBody({ commitment: promise({ sequence: 1 }) }))).toBeUndefined();
  });
});
