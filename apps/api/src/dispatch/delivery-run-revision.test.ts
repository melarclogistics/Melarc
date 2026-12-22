import { describe, expect, it } from 'vitest';

import { ApiException } from '../platform/http/api-exception.js';
import { checkedReviewed, judgeReviewed, type ReviewedParcel } from './delivery-run-revision.js';

const id = (n: number): string => `20000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const entry = (n: number, revision = `r${String(n)}`): ReviewedParcel => ({
  order_id: id(n),
  revision,
});

/**
 * The list a save sends back of what the planner reviewed (F1 of the review of Batch 11): the shape of the list against the request's orders, judged before any work. Whether a parcel changed
 * is the database's (`visit-revision.db.test.ts`).
 */
describe('the list of reviewed parcels', () => {
  it('is whole when it names every order of the request once, in any order and in either case', () => {
    expect(judgeReviewed([id(1), id(2)], [entry(2), entry(1)])).toEqual([]);
    expect(
      judgeReviewed([id(1).toUpperCase(), id(2)], [{ order_id: id(1), revision: 'a' }, entry(2)]),
    ).toEqual([]);
  });

  it('is incomplete when an order of the request has no entry, told at the list', () => {
    expect(judgeReviewed([id(1), id(2)], [entry(1)])).toEqual([
      { in: 'body', pointer: '/reviewed', rule: 'reviewed_incomplete' },
    ]);
  });

  it('is foreign where it names an order the request does not, told at the entry', () => {
    expect(judgeReviewed([id(1)], [entry(1), entry(9)])).toEqual([
      { in: 'body', pointer: '/reviewed/1', rule: 'reviewed_foreign' },
    ]);
  });

  it('is a duplicate where it names an order twice, told at the second entry', () => {
    expect(judgeReviewed([id(1), id(2)], [entry(1), entry(2), entry(1, 'again')])).toEqual([
      { in: 'body', pointer: '/reviewed/2', rule: 'reviewed_duplicate' },
    ]);
  });

  it('tells each fault once, in the order of the list, and the missing order last', () => {
    expect(judgeReviewed([id(1), id(2), id(3)], [entry(1), entry(9), entry(1)])).toEqual([
      { in: 'body', pointer: '/reviewed/1', rule: 'reviewed_foreign' },
      { in: 'body', pointer: '/reviewed/2', rule: 'reviewed_duplicate' },
      { in: 'body', pointer: '/reviewed', rule: 'reviewed_incomplete' },
    ]);
  });

  it('leaves an order the request names twice to the rules that judge the orders', () => {
    expect(judgeReviewed([id(1), id(1)], [entry(1)])).toEqual([]);
  });
});

describe('the list as a request is judged on it', () => {
  it('is no list when none was sent, which is the request as it always was', () => {
    expect(checkedReviewed([id(1)], undefined)).toBeUndefined();
  });

  it('is the list with its identifiers in lower case when it is the request’s', () => {
    expect(
      checkedReviewed([id(1)], [{ order_id: id(1).toUpperCase(), revision: 'Keep-This-Case' }]),
    ).toEqual([{ order_id: id(1), revision: 'Keep-This-Case' }]);
  });

  it('is VALIDATION_FAILED, naming each fault, when it is not the request’s', () => {
    let refusal: unknown;
    try {
      checkedReviewed([id(1), id(2)], [entry(1)]);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ApiException);
    const failed = refusal as ApiException;
    expect(failed.getStatus()).toBe(400);
    expect(failed.code).toBe('VALIDATION_FAILED');
    expect(failed.details).toEqual({
      violations: [{ in: 'body', pointer: '/reviewed', rule: 'reviewed_incomplete' }],
    });
  });
});
