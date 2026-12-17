import { describe, expect, it } from 'vitest';

import {
  blockerViewOf,
  refusalOfLoad,
  violationsOfLoad,
  type LoadViolationRow,
} from './load-approval.js';

const row = (
  code: string,
  rule: string,
  more: Partial<LoadViolationRow> = {},
): LoadViolationRow => ({
  stop_id: null,
  order_id: null,
  code,
  rule,
  carry_paths: [],
  kept_index: null,
  ...more,
});

describe('the one code a refused approval answers with', () => {
  // Break caught: a run-level refusal hiding the refusal the list precedence (D-02-24) puts first, or a code the client is not told of.
  it('takes the request’s fault first, then the money, then the state of the run and of each parcel', () => {
    const all = [
      row('DISPATCH_NOT_CLEARED', 'unreached'),
      row('OUTBOUND_CHARGE_UNPAID', 'outbound_unpaid'),
      row('NO_SERVICEABLE_MOTORCYCLE', 'motorcycle_reported'),
      row('RIDER_UNAVAILABLE', 'not_checked_in'),
      row('MANIFEST_EMPTY', 'empty'),
      row('SETTING_MISSING', 'operating_day_end'),
      row('SERVICE_DATE_NOT_PERMITTED', 'day_closed'),
      row('STATE_CONFLICT', 'parcel_held'),
      row('ORDER_NOT_COMMERCIALLY_CLEARED', 'not_commercially_cleared'),
      row('VALIDATION_FAILED', 'kept_not_eligible'),
    ];
    const order: string[] = [];
    let rest = all;
    while (rest.length > 0) {
      const code = refusalOfLoad(rest);
      order.push(code);
      rest = rest.filter((violation) => violation.code !== code);
    }
    expect(order).toEqual([
      'VALIDATION_FAILED',
      'ORDER_NOT_COMMERCIALLY_CLEARED',
      'STATE_CONFLICT',
      'SERVICE_DATE_NOT_PERMITTED',
      'SETTING_MISSING',
      'MANIFEST_EMPTY',
      'RIDER_UNAVAILABLE',
      'NO_SERVICEABLE_MOTORCYCLE',
      'OUTBOUND_CHARGE_UNPAID',
      'DISPATCH_NOT_CLEARED',
    ]);
  });

  // Break caught: a code the database gave that nothing answers for, served as whatever comes first.
  it('refuses to answer for a code it does not know, and for an empty refusal', () => {
    expect(() => refusalOfLoad([row('SOMETHING_ELSE', 'x')])).toThrow(/SOMETHING_ELSE/);
    expect(() => refusalOfLoad([])).toThrow();
  });
});

describe('what each violation tells the client', () => {
  // Break caught: a kept entry's fault named without its place, or a parcel's refusal without the parcel.
  it('places a kept entry at its place and every other violation at the run, with the parcel it is of', () => {
    expect(
      violationsOfLoad([
        row('VALIDATION_FAILED', 'kept_not_eligible', {
          stop_id: 's1',
          order_id: 'o1',
          kept_index: 1,
        }),
        row('DISPATCH_NOT_CLEARED', 'unreached', {
          stop_id: 's2',
          order_id: 'o2',
          carry_paths: ['NOBODY_REACHED'],
        }),
        row('STATE_CONFLICT', 'not_released'),
      ]),
    ).toEqual([
      {
        in: 'body',
        pointer: '/kept/1',
        rule: 'kept_not_eligible',
        code: 'VALIDATION_FAILED',
        stop_id: 's1',
        order_id: 'o1',
      },
      {
        in: 'path',
        pointer: '/id',
        rule: 'unreached',
        code: 'DISPATCH_NOT_CLEARED',
        stop_id: 's2',
        order_id: 'o2',
        carry_paths: ['NOBODY_REACHED'],
      },
      { in: 'path', pointer: '/id', rule: 'not_released', code: 'STATE_CONFLICT' },
    ]);
  });
});

describe('the next permitted action of a blocker', () => {
  const action = (code: string, rule: string, paths: string[] = []): string =>
    blockerViewOf(row(code, rule, { carry_paths: paths })).next_action;

  // Break caught: a hard hold offered a conditional carry, or a choice offered where the facts meet no path (D-02-35; R6 6.3).
  it('offers carrying only where the facts meet a path, and never over a hold', () => {
    expect(action('DISPATCH_NOT_CLEARED', 'unreached', ['NOBODY_REACHED'])).toBe(
      'CHOOSE_CARRY_OR_REMOVE',
    );
    expect(action('DISPATCH_NOT_CLEARED', 'rider_call_owed', ['REACHED_BY_OPS'])).toBe(
      'CHOOSE_CARRY_OR_REMOVE',
    );
    expect(action('DISPATCH_NOT_CLEARED', 'unreached')).toBe('CALL_RECIPIENT');
    expect(action('DISPATCH_NOT_CLEARED', 'not_called')).toBe('CALL_RECIPIENT');
    expect(action('DISPATCH_NOT_CLEARED', 'rider_call_owed')).toBe('CALL_RECIPIENT');
    expect(action('DISPATCH_NOT_CLEARED', 'held_for_ops')).toBe('RESOLVE_CALL_OUTCOME');
  });

  // Break caught: a blocker with no way out named, or a parcel that cannot go offered anything but its removal.
  it('names what resolves each other blocker', () => {
    const pairs: [string, string, string][] = [
      ['STATE_CONFLICT', 'not_released', 'RELEASE_FOR_CALLS'],
      ['MANIFEST_EMPTY', 'empty', 'ADD_STOPS'],
      ['SETTING_MISSING', 'operating_day_end', 'SET_OPERATING_DAY_END'],
      ['SERVICE_DATE_NOT_PERMITTED', 'day_closed', 'PLAN_ANOTHER_DAY'],
      ['RIDER_UNAVAILABLE', 'no_rider', 'ASSIGN_RIDER'],
      ['RIDER_UNAVAILABLE', 'not_checked_in', 'CHECK_IN_RIDER'],
      ['RIDER_UNAVAILABLE', 'rider_not_active', 'ASSIGN_RIDER'],
      ['RIDER_UNAVAILABLE', 'no_device', 'ASSIGN_RIDER'],
      ['NO_SERVICEABLE_MOTORCYCLE', 'no_motorcycle', 'CHANGE_MOTORCYCLE_OR_RIDER'],
      ['NO_SERVICEABLE_MOTORCYCLE', 'motorcycle_reported', 'CHANGE_MOTORCYCLE_OR_RIDER'],
      ['NO_SERVICEABLE_MOTORCYCLE', 'motorcycle_not_checked', 'CHECK_IN_RIDER'],
      ['STATE_CONFLICT', 'reversed', 'REMOVE_STOP'],
      ['STATE_CONFLICT', 'date_mismatch', 'REMOVE_STOP'],
      ['STATE_CONFLICT', 'not_awaiting_dispatch', 'REMOVE_STOP'],
      ['STATE_CONFLICT', 'vendor_held', 'REMOVE_STOP'],
      ['STATE_CONFLICT', 'parcel_held', 'REMOVE_STOP'],
      ['STATE_CONFLICT', 'held_to_next_day', 'REMOVE_STOP'],
      ['STATE_CONFLICT', 'intake_open', 'CLOSE_INTAKE'],
      ['STATE_CONFLICT', 'payer_change_pending', 'DECIDE_CHANGE'],
      ['STATE_CONFLICT', 'terms_change_pending', 'DECIDE_CHANGE'],
      ['STATE_CONFLICT', 'discrepancy_open', 'RESOLVE_REPORT'],
      ['ORDER_NOT_COMMERCIALLY_CLEARED', 'not_commercially_cleared', 'RESOLVE_PAYMENT'],
      ['OUTBOUND_CHARGE_UNPAID', 'outbound_unpaid', 'REMOVE_STOP'],
    ];
    for (const [code, rule, expected] of pairs)
      expect([rule, action(code, rule)]).toEqual([rule, expected]);
    expect(() => blockerViewOf(row('STATE_CONFLICT', 'something_new'))).toThrow(/something_new/);
  });
});
