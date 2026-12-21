import { describe, expect, it } from 'vitest';

import {
  assessOrders,
  judgeRunStopOrder,
  judgeStaffStopOrder,
  refusalOfAssessment,
  type DeliveryOrderFacts,
} from './delivery-run-eligibility.js';

const HUB = '10000000-0000-4000-8000-000000000001';
const OTHER_HUB = '10000000-0000-4000-8000-000000000002';
const DAY = '2026-12-15';

const id = (n: number): string => `20000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

/** A doorstep order that may go on a run of `DAY`, with what a case changes. */
const order = (n: number, facts: Partial<DeliveryOrderFacts> = {}): DeliveryOrderFacts => ({
  order_id: id(n),
  responsible_hub_id: HUB,
  lane: 'DOORSTEP',
  commercial_state: 'NO_VENDOR_CHARGE',
  fulfilment_state: 'AWAITING_RECIPIENT_CONFIRMATION',
  committed_date: DAY,
  confirmation_state: 'AWAITING_ATTEMPT',
  vendor_held: false,
  parcel_held: false,
  dispute_held: false,
  held_through: null,
  claim_run_id: null,
  claim_stop_id: null,
  ...facts,
});

const assess = (orders: readonly DeliveryOrderFacts[], ids = orders.map((o) => o.order_id)) =>
  assessOrders({ ids, serviceDate: DAY, found: new Map(orders.map((o) => [o.order_id, o])) });

const rules = (orders: readonly DeliveryOrderFacts[], ids?: readonly string[]) =>
  assess(orders, ids as string[] | undefined).violations.map(
    (v) => `${v.pointer} ${v.rule} ${v.code}`,
  );

describe('which orders a delivery run takes', () => {
  // Break caught: a rule that refuses a good order: an unconfirmed, awaiting-call, ready, fixture-outbound or confirmed order is plannable.
  // AC-SLICE-002-07: clause: an outbound (THIRD_PARTY_HANDOFF) order, arranged by the fixture, is plannable beside doorstep orders; the carriers and the run approved as one are owed.
  it('takes a cleared order of the day whether its recipient was called or not', () => {
    const orders = [
      order(1),
      order(2, { confirmation_state: 'CONFIRMED', fulfilment_state: 'READY_FOR_DISPATCH' }),
      order(3, { commercial_state: 'PREPAID' }),
      order(4, { commercial_state: 'CREDIT_RESERVED' }),
      order(5, {
        lane: 'THIRD_PARTY_HANDOFF',
        fulfilment_state: 'READY_FOR_DISPATCH',
        confirmation_state: null,
      }),
    ];
    expect(assess(orders)).toEqual({ violations: [], hubId: HUB });
  });

  // Break caught: a restriction that outlives the day it holds a parcel through, or one that lifts a day early.
  it('lets a parcel a cancelled run carried take a run of the day after the one it was held through', () => {
    expect(assess([order(1, { held_through: '2026-12-14' })])).toEqual({
      violations: [],
      hubId: HUB,
    });
    expect(rules([order(1, { held_through: DAY })])).toEqual([
      '/order_ids/0 held_to_next_day VALIDATION_FAILED',
    ]);
  });

  // Break caught: a refused order slipping onto a run because one rule is missing; each case is refused by exactly its own rule and place.
  it.each([
    ['not found', [], [id(1)], '/order_ids/0 not_available VALIDATION_FAILED'],
    [
      'reversed',
      [order(1, { commercial_state: 'REVERSED' })],
      undefined,
      '/order_ids/0 not_available VALIDATION_FAILED',
    ],
    [
      'already delivered',
      [order(1, { fulfilment_state: 'DELIVERED' })],
      undefined,
      '/order_ids/0 not_awaiting_dispatch VALIDATION_FAILED',
    ],
    [
      'a doorstep order with no confirmation record yet',
      [order(1, { confirmation_state: null })],
      undefined,
      '/order_ids/0 not_awaiting_dispatch VALIDATION_FAILED',
    ],
    [
      'an outbound order not yet ready',
      [order(1, { lane: 'THIRD_PARTY_HANDOFF', confirmation_state: null })],
      undefined,
      '/order_ids/0 not_awaiting_dispatch VALIDATION_FAILED',
    ],
    [
      'vendor suspended',
      [order(1, { vendor_held: true })],
      undefined,
      '/order_ids/0 held VALIDATION_FAILED',
    ],
    [
      'a missing or damaged parcel',
      [order(1, { parcel_held: true })],
      undefined,
      '/order_ids/0 held VALIDATION_FAILED',
    ],
    [
      'a dispute no resolution has closed, whatever the call says now',
      [order(1, { dispute_held: true, confirmation_state: 'CONFIRMED' })],
      undefined,
      '/order_ids/0 held VALIDATION_FAILED',
    ],
    [
      'a parcel a cancelled run carried, on the day of that run',
      [order(1, { held_through: DAY, confirmation_state: 'CONFIRMED' })],
      undefined,
      '/order_ids/0 held_to_next_day VALIDATION_FAILED',
    ],
    [
      'a parcel a cancelled run carried, held through a day after the run it asks for',
      [order(1, { held_through: '2026-12-31' })],
      undefined,
      '/order_ids/0 held_to_next_day VALIDATION_FAILED',
    ],
    [
      'an unanswered call',
      [order(1, { confirmation_state: 'ATTEMPTED_NO_ANSWER' })],
      undefined,
      '/order_ids/0 held VALIDATION_FAILED',
    ],
    [
      'details to correct',
      [order(1, { confirmation_state: 'DETAILS_CORRECTION_REQUIRED' })],
      undefined,
      '/order_ids/0 held VALIDATION_FAILED',
    ],
    [
      'a refusal',
      [order(1, { confirmation_state: 'REFUSED' })],
      undefined,
      '/order_ids/0 held VALIDATION_FAILED',
    ],
    [
      'not commercially cleared',
      [order(1, { commercial_state: 'PAYMENT_REQUIRED' })],
      undefined,
      '/order_ids/0 not_commercially_cleared ORDER_NOT_COMMERCIALLY_CLEARED',
    ],
    [
      'promised another day',
      [order(1, { committed_date: '2026-12-16' })],
      undefined,
      '/order_ids/0 date_mismatch VALIDATION_FAILED',
    ],
    [
      'on another run',
      [order(1, { claim_run_id: id(90), claim_stop_id: id(91) })],
      undefined,
      '/order_ids/0 already_on_a_run STATE_CONFLICT',
    ],
  ] as const)('refuses an order that is %s', (_case, orders, ids, expected) => {
    expect(rules(orders, ids)).toEqual([expected]);
  });

  // Break caught: the claim named for an order that is refused anyway (it would tell the caller about another run for nothing), and duplicates or a
  // second hub judged by the order's own facts.
  it('judges the claim last, names a second mention once and refuses a second hub', () => {
    expect(
      rules([
        order(1, { committed_date: '2026-12-16', claim_run_id: id(90), claim_stop_id: id(91) }),
      ]),
    ).toEqual(['/order_ids/0 date_mismatch VALIDATION_FAILED']);
    expect(
      rules([order(1), order(2, { responsible_hub_id: OTHER_HUB })], [id(1), id(1), id(2)]),
    ).toEqual([
      '/order_ids/1 duplicate VALIDATION_FAILED',
      '/order_ids/2 hub_mismatch VALIDATION_FAILED',
    ]);
  });

  it('reads the run hub from the first order it can read', () => {
    const assessed = assess([order(2, { responsible_hub_id: OTHER_HUB })], [id(1), id(2)]);
    expect(assessed.hubId).toBe(OTHER_HUB);
  });

  // Break caught: a claim refusal that names no run, so that Ops cannot find where the order is.
  // AC-SLICE-002-11: a claimed order is refused naming the run and the stop that hold it.
  it('names the run and the stop that hold a claimed order', () => {
    const [violation] = assess([
      order(1, { claim_run_id: id(90), claim_stop_id: id(91) }),
    ]).violations;
    expect(violation).toMatchObject({ delivery_run_id: id(90), delivery_stop_id: id(91) });
  });

  // Break caught: the answer taking the code of the first order instead of the fixed precedence (D-02-24).
  it('answers one code by precedence and keeps every violation', () => {
    const { violations } = assess([
      order(1, { claim_run_id: id(90), claim_stop_id: id(91) }),
      order(2, { commercial_state: 'PRICED' }),
      order(3, { vendor_held: true }),
    ]);
    expect(refusalOfAssessment(violations)).toBe('VALIDATION_FAILED');
    expect(refusalOfAssessment(violations.slice(0, 2))).toBe('ORDER_NOT_COMMERCIALLY_CLEARED');
    expect(refusalOfAssessment(violations.slice(0, 1))).toBe('STATE_CONFLICT');
  });
});

describe('the order of a run’s stops', () => {
  const stop = (n: number, state = 'PENDING') => ({ id: id(n), sequence: n, state });
  const staff = (ordered: readonly string[], stops: ReturnType<typeof stop>[]) =>
    judgeStaffStopOrder({ ordered, stops }).map((v) => `${v.pointer} ${v.rule}`);
  const judge = (ordered: readonly string[], stops = [stop(1), stop(2), stop(3)]) =>
    judgeRunStopOrder({ ordered, stops }).map((v) => `${v.pointer} ${v.rule}`);

  // AC-SLICE-002-10: clause: the sequence of a draft is a plan, accepted in any order of its stops.
  it('takes every stop once, in any order', () => {
    expect(judge([id(3), id(1), id(2)])).toEqual([]);
  });

  // Break caught: a partial or foreign list accepted, which would leave two stops at one place or drop one.
  it('names a repeat, a stranger and a missing stop', () => {
    expect(judge([id(1), id(1), id(9)])).toEqual([
      '/ordered_stop_ids/1 duplicate',
      '/ordered_stop_ids/2 not_on_run',
      '/ordered_stop_ids incomplete',
    ]);
  });

  // Break caught: a run that holds history made impossible to reorder because its stops are more than the list may hold (the audit's M1), or its
  // history moved by the shorter list.
  it('takes the pending stops alone where the run holds history, and every stop where it does not', () => {
    const history = [stop(1), stop(2, 'SKIPPED'), stop(3), stop(4)];
    expect(staff([id(4), id(1), id(3)], history)).toEqual([]);
    expect(staff([id(4), id(3), id(1), id(2)], history)).toEqual([
      '/ordered_stop_ids/3 resolved_stop_moved',
    ]);
    expect(staff([id(3), id(1)], history)).toEqual(['/ordered_stop_ids incomplete']);
    expect(staff([id(1), id(1), id(3)], history)).toEqual([
      '/ordered_stop_ids/1 duplicate',
      '/ordered_stop_ids incomplete',
    ]);
    expect(staff([id(1), id(3), id(9)], history)).toEqual([
      '/ordered_stop_ids/2 not_on_run',
      '/ordered_stop_ids incomplete',
    ]);
    // No history: the whole list, as it has always been.
    expect(staff([id(3), id(1), id(2)], [stop(1), stop(2), stop(3)])).toEqual([]);
  });

  // Break caught: a removed stop moved, which would rewrite the run's history.
  it('keeps a skipped stop at its place', () => {
    const stops = [stop(1), stop(2, 'SKIPPED'), stop(3)];
    expect(judge([id(3), id(2), id(1)], stops)).toEqual([]);
    expect(judge([id(2), id(1), id(3)], stops)).toEqual([
      '/ordered_stop_ids/0 resolved_stop_moved',
    ]);
  });
});
