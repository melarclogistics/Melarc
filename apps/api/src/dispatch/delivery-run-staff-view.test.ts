import { describe, expect, it } from 'vitest';

import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { DeliveryCardView } from './delivery-card.js';
import { beginCommand, type CommandScope } from './delivery-run-commands.js';
import {
  staffAnswerOf,
  staffStopOf,
  type DeliveryRunView,
  type DeliveryStopView,
} from './delivery-run-view.js';

/**
 * Batch 12, finding E: the stops of a run are told to staff in the staff form, by one function that serves a first answer and an answer an earlier build stored (a retry gives the stored one back through
 * `beginCommand`). The numbers are synthetic: zeros.
 */
const CARD: DeliveryCardView = {
  order_id: '00000000-0000-4000-8000-000000000001',
  order_code: 'ACC-OR-000001',
  sender_name: 'Shop 024 400 0001',
  recipient_name: 'Ama Mensah (call 024 400 0002)',
  recipient_phone: '+233244000003',
  destination: {
    address: 'Plot 7, call 0244000004 at the gate',
    landmark: 'near +233 24 400 0005',
  },
  refined_location_note: 'Ask 024-400-0006',
  zone_name: 'Accra Central',
  committed_date: '2026-12-21',
  payer: 'RECIPIENT',
  amount_due_minor: 3500,
  payment_state: 'DUE_AT_DOOR',
  size_class: 'SMALL',
  handling_flags: [],
  parcel_photo_evidence_id: null,
};
const STOP: DeliveryStopView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  order_id: CARD.order_id,
  sequence: 1,
  state: 'PENDING',
  refined_location_note: 'Ask 024-400-0006',
  skip_reason_code: null,
  visit_key: '00000000-0000-4000-8000-0000000000b1',
  new_since_release: false,
  confirmation_state: 'CONFIRMED',
  card: CARD,
  original: {
    recipient_name: 'Ama Mensah (call 024 400 0002)',
    recipient_phone: '+233244000009',
    destination: { address: 'Plot 7, call 0244000004 at the gate' },
  },
  differences: ['RECIPIENT_PHONE'],
  recipient_parcel_count: 2,
};
const STAFF_CARD = {
  order_id: CARD.order_id,
  order_code: 'ACC-OR-000001',
  sender_name: 'Shop *******001',
  recipient_name: 'Ama Mensah (call *******002)',
  recipient_phone_hint: '+233******003',
  destination: { address: 'Plot 7, call *******004 at the gate', landmark: 'near *********005' },
  refined_location_note: 'Ask *******006',
  zone_name: 'Accra Central',
  committed_date: '2026-12-21',
  payer: 'RECIPIENT',
  amount_due_minor: 3500,
  payment_state: 'DUE_AT_DOOR',
  size_class: 'SMALL',
  handling_flags: [],
  parcel_photo_evidence_id: null,
};
const STAFF_ORIGINAL = {
  recipient_name: 'Ama Mensah (call *******002)',
  destination: { address: 'Plot 7, call *******004 at the gate' },
};

describe('a stop as staff are told it', () => {
  // Break caught: the number to dial or a number in the words left in a staff stop, the label's number left on it, or a member (the visit, the difference, the count) lost on the way.
  it('has the masked card and the label with no number, and every other member as it was', () => {
    const staff = staffStopOf(STOP);
    expect(staff.card).toEqual(STAFF_CARD);
    expect(staff.original).toEqual(STAFF_ORIGINAL);
    expect(staff).toEqual({
      ...STOP,
      refined_location_note: 'Ask *******006',
      card: STAFF_CARD,
      original: STAFF_ORIGINAL,
    });
    expect(JSON.stringify(staff)).not.toContain('244000003');
    expect(JSON.stringify(staff)).not.toContain('244000009');
    // The stop it was made from is not changed.
    expect(STOP.card).toBe(CARD);
    expect(CARD.recipient_phone).toBe('+233244000003');
  });

  // Break caught: a stop already in the staff form changed by the second telling (a hint made of a hint, words masked again to something else).
  it('is the same again when told again', () => {
    const once = staffStopOf(STOP);
    expect(staffStopOf(once)).toEqual(once);
    expect(staffStopOf(staffStopOf(once))).toEqual(once);
  });

  // Break caught: a card or a label made up for a stop that has none (a taken-off stop, a rider's planning card).
  it('adds nothing to a stop that has no card and no label', () => {
    const bare: DeliveryStopView = {
      id: STOP.id,
      order_id: STOP.order_id,
      sequence: 2,
      state: 'SKIPPED',
      refined_location_note: null,
      skip_reason_code: 'STOP_REMOVED',
    };
    expect(staffStopOf(bare)).toEqual(bare);
    expect(Object.keys(staffStopOf(bare))).toEqual(Object.keys(bare));
  });
});

describe('the answer of a staff command', () => {
  const run = (stops: readonly DeliveryStopView[]): DeliveryRunView =>
    ({
      id: '00000000-0000-4000-8000-0000000000c1',
      code: 'ACC-DR-000001',
      state: 'DRAFT',
      stops,
    }) as DeliveryRunView;

  // Break caught: a stored run answer given to staff with its cards whole; the etag, the run's other members or a member of the answer (the parcels not restored) lost.
  it('tells the stops of a run in the staff form and leaves the rest of the answer as it is', () => {
    const answer = {
      run: { ...run([STOP]), not_restored: [{ order_id: 'x', rules: ['held'] }] },
      etag: '"v1"',
    };
    const staff = staffAnswerOf(answer);
    expect(staff.run.stops?.[0]?.card).toEqual(STAFF_CARD);
    expect(staff.run.stops?.[0]?.original).toEqual(STAFF_ORIGINAL);
    expect(staff).toEqual({
      run: {
        ...answer.run,
        stops: [
          {
            ...STOP,
            refined_location_note: 'Ask *******006',
            card: STAFF_CARD,
            original: STAFF_ORIGINAL,
          },
        ],
      },
      etag: '"v1"',
    });
    expect(answer.run.stops?.[0]?.card).toBe(CARD);
  });

  // Break caught: an answer that holds no run (a refusal that was stored, a text, nothing) changed or refused.
  it.each([
    ['a refusal that was stored', { refused: { code: 'STATE_CONFLICT', violations: [] } }],
    ['an answer with no run', { confirmation_state: 'CONFIRMED' }],
    ['a run with no stops', { run: { id: 'a' }, etag: '"v"' }],
    ['a text', 'ok'],
    ['nothing', null],
  ])('leaves %s as it is', (_what, answer) => {
    expect(staffAnswerOf(answer)).toBe(answer);
  });
});

describe('the door a retry comes through', () => {
  const handle = {} as TransactionHandle;
  const scope = (principalType: CommandScope['principalType']): CommandScope => ({
    principalType,
    principalId: '00000000-0000-4000-8000-0000000000d1',
    operationId: 'cancelDeliveryRun',
    key: 'a-key',
  });
  const replaying = (answer: unknown): IdempotencyStore =>
    ({
      begin: () =>
        Promise.resolve({
          outcome: 'REPLAY',
          response: { status: 200, body: new TextEncoder().encode(JSON.stringify(answer)) },
        }),
    }) as unknown as IdempotencyStore;
  const stored = { run: { id: 'r', stops: [STOP] }, etag: '"v1"' };

  // Break caught: a staff session given a stored answer of an earlier build as it was stored (the number to dial, the whole words, the label's number).
  it('gives a staff session the staff form of the answer it stored, whenever it stored it', async () => {
    const replay = await beginCommand<typeof stored>(
      replaying(stored),
      handle,
      scope('STAFF'),
      'f',
    );
    expect(replay?.run.stops[0]?.card).toEqual(STAFF_CARD);
    expect(replay?.run.stops[0]?.original).toEqual(STAFF_ORIGINAL);
    expect(replay?.etag).toBe('"v1"');
  });

  // Break caught: the staff form applied again to an answer stored in it, and changing it.
  it('gives the same answer again when the stored one is already the staff form', async () => {
    const already = { run: { id: 'r', stops: [staffStopOf(STOP)] }, etag: '"v1"' };
    expect(await beginCommand(replaying(already), handle, scope('STAFF'), 'f')).toEqual(already);
  });

  // Break caught: the rider's own answer (or a vendor's) made the staff form: the rider calls the recipient and needs the number.
  it.each(['RIDER', 'VENDOR'] as const)('gives a %s the answer as it stored it', async (who) => {
    expect(await beginCommand(replaying(stored), handle, scope(who), 'f')).toEqual(stored);
  });
});
