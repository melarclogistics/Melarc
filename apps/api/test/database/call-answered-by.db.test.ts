import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { startConsentWorld, type ConsentWorld } from './support/consent-routes.js';
import { API, OPS } from './support/staff-routes.js';

/**
 * SLICE-002, the independent review of PR #158 (23 December 2026), finding 3: **a call that agreed nothing keeps who answered it.** Kofi, a receiver the recipient named, answers the rider's or the officer's call and says
 * nothing is agreed; the form had no place to say so, and the record then read as if the recipient, or nobody, had spoken, so that the next officer could take Kofi's "nothing agreed" for Ama's. The call records the
 * receiver who answered (`answered_by`) as **staff-only history, never an agreement**: the parcel stays held and undated with its reason and age as they were (D-02-56), the attempt is recorded as it always was, and
 * no date, fee, notice, missed contact, refusal, confirmation, delegation, code or slot is made by it.
 *
 * Each case is the real route over a real PostgreSQL, with sessions of its own for each case. A row no route makes here is built by hand and said to be.
 */
/**
 * With `MELARC_CAPTURE_CONFIRMATION_FIXTURES=<an existing directory>` the real record of a call that a receiver answered is written there (`record-call-answered-by.json`: the portal's tests are built from it); without it
 * nothing is written.
 */
const CAPTURE_TO = process.env.MELARC_CAPTURE_CONFIRMATION_FIXTURES;

let world: ConsentWorld;

beforeAll(async () => {
  world = await startConsentWorld();
}, 300_000);

afterAll(async () => {
  await world.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  world.routes.rows<T>(text, values);

interface Attempt {
  readonly outcome: string;
  readonly agreed_by?: string;
  readonly receiver_contact_id?: string;
  readonly answered_by?: { readonly receiver_contact_id: string };
}
interface ConfirmationRead {
  readonly state: string;
  readonly held_for_arrangement?: true;
  readonly confirmation_attempts: Attempt[];
}

/** A parcel on a released run of today, and the officer's own routes for it. */
async function oneParcel() {
  const kit = await world.freshKit();
  const ready = await world.releasedRun([world.parcel()]);
  const [order] = ready.orders as [string];
  return { kit, order, ready };
}

/** The recipient names a receiver for the parcel (a receiver is designated by the recipient alone), and the contact it makes. */
async function namesReceiver(
  kit: Awaited<ReturnType<typeof world.freshKit>>,
  order: string,
  name: string,
  phone: string,
  purpose = 'DESIGNATED_RECEIVER',
): Promise<string> {
  const named = await kit.officer.client.post(
    `${API}/orders/${order}/contacts`,
    { purpose, phone, name, source: 'RECIPIENT' },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(named.status, named.text).toBe(201);
  return (
    (
      await rows<{ id: string }>(
        `select id from order_contact where order_id = $1 and phone_as_entered = $2 and purpose = $3`,
        [order, phone, purpose],
      )
    )[0]?.id ?? ''
  );
}

const readOf = async (
  kit: Awaited<ReturnType<typeof world.freshKit>>,
  order: string,
): Promise<ConfirmationRead> => {
  const read = await kit.officer.client.get(`${API}/orders/${order}/confirmation`);
  expect(read.status, read.text).toBe(200);
  return read.json() as ConfirmationRead;
};

/** What a call that agreed nothing must leave alone: no agreement, no request for a place, no notice or message, and the promise as it was. */
const standing = async (order: string) => ({
  agreements: (await rows(`select 1 from recipient_agreement where order_id = $1`, [order])).length,
  requests: (await rows(`select 1 from location_change_request where order_id = $1`, [order]))
    .length,
  outbox: (
    await rows(`select 1 from outbox where payload ->> 'order' = $1 or aggregate_id::text = $1`, [
      order,
    ])
  ).length,
  promise: (
    await rows<{ day: string; sequence: number }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as day, sequence from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  ).map((row) => [row.day, row.sequence]),
});

const NO_ARRANGEMENT = { outcome: 'reschedule', note: 'Nothing could be arranged on this call' };

describe('who answered a call that agreed nothing', () => {
  // Break caught (the review of PR #158, finding 3): a receiver's "nothing agreed" recorded with nobody named, so that the next officer reads it as the recipient's; or recorded as an agreement, a day, a fee or a notice.
  it('keeps the receiver who answered as staff-only history, and moves nothing of the parcel', async () => {
    const { kit, order } = await oneParcel();
    const kofi = await namesReceiver(kit, order, 'Kofi Owusu', '0245550177');
    const before = await standing(order);
    const called = await kit.officerCall(order, {
      ...NO_ARRANGEMENT,
      answered_by: { receiver_contact_id: kofi },
    });
    expect(called.status, called.text).toBe(201);
    const record = await readOf(kit, order);
    // The hold is the one a call of no arrangement always made: undated, held for arrangement, with the call recorded as it was.
    expect(record.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(record.held_for_arrangement).toBe(true);
    const [attempt] = record.confirmation_attempts;
    expect(attempt).toMatchObject({
      outcome: 'reschedule',
      answered_by: { receiver_contact_id: kofi },
    });
    // It is history and never an agreement: nobody agreed, and it is not told as the recipient's.
    expect(attempt?.agreed_by).toBeUndefined();
    expect(attempt?.receiver_contact_id).toBeUndefined();
    if (CAPTURE_TO !== undefined) {
      const real = await kit.officer.client.get(`${API}/orders/${order}/confirmation`);
      writeFileSync(
        join(CAPTURE_TO, 'record-call-answered-by.json'),
        `${JSON.stringify(real.json(), null, 2)}\n`,
      );
    }
    expect(await standing(order)).toEqual(before);
    expect(
      await rows(
        `select recorded_by::text from recipient_call_speaker where attempt_id is not null and order_id = $1`,
        [order],
      ),
    ).toEqual([{ recorded_by: kit.officer.identity.id }]);
  });

  // Break caught: a call nobody was named on told as a receiver's, or the recipient's answer changed by the new member.
  it('tells a call that named nobody as one that says nothing of who answered', async () => {
    const { kit, order } = await oneParcel();
    const called = await kit.officerCall(order, NO_ARRANGEMENT);
    expect(called.status, called.text).toBe(201);
    const [attempt] = (await readOf(kit, order)).confirmation_attempts;
    expect(attempt?.answered_by).toBeUndefined();
    expect(attempt?.agreed_by).toBeUndefined();
    expect(
      await rows(`select 1 from recipient_call_speaker where order_id = $1`, [order]),
    ).toHaveLength(0);
  });

  // Break caught: a later call that reached nobody erasing who answered the first, or moving the hold the first one made.
  it('keeps who answered after a later call that reached nobody, and leaves the hold as it was', async () => {
    const { kit, order } = await oneParcel();
    const kofi = await namesReceiver(kit, order, 'Kofi Owusu', '0245550177');
    expect(
      (
        await kit.officerCall(order, {
          ...NO_ARRANGEMENT,
          answered_by: { receiver_contact_id: kofi },
        })
      ).status,
    ).toBe(201);
    const later = await kit.officerCall(order, {
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
    });
    expect(later.status, later.text).toBe(201);
    const record = await readOf(kit, order);
    expect(record.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(record.held_for_arrangement).toBe(true);
    const [first, second] = record.confirmation_attempts;
    expect(first?.answered_by?.receiver_contact_id).toBe(kofi);
    expect(second).toMatchObject({ outcome: 'unreachable' });
    expect(second?.answered_by).toBeUndefined();
  });

  // Break caught: the member accepted where nobody is asked who answered (a confirmed call, a day, a place, an agreement), so that a receiver is named for a call that carries an answer of its own.
  it('is carried by No arrangement agreed alone', async () => {
    const { kit, order } = await oneParcel();
    const kofi = await namesReceiver(kit, order, 'Kofi Owusu', '0245550177');
    const named = { answered_by: { receiver_contact_id: kofi } };
    const refused: [string, Record<string, unknown>][] = [
      ['a confirmed call', { outcome: 'confirmed', ...named }],
      [
        'a call that did not get through',
        { outcome: 'unreachable', reason_code: 'NO_ANSWER', ...named },
      ],
      ['a day', { outcome: 'reschedule', requested_date: world.days.day, ...named }],
      [
        'a place',
        { outcome: 'address_correction', corrected_address: { address: 'Office Tower' }, ...named },
      ],
      ['an agreement', { outcome: 'reschedule', agreement: { agreed_by: 'RECIPIENT' }, ...named }],
    ];
    for (const [what, body] of refused) {
      const answer = await kit.officerCall(order, body);
      expect(answer.status, what).toBe(400);
      expect(answer.text, what).toContain('answered_by');
    }
    expect(
      await rows(`select 1 from recipient_call_speaker where order_id = $1`, [order]),
    ).toHaveLength(0);
    expect((await readOf(kit, order)).confirmation_attempts).toHaveLength(0);
  });

  // Break caught: a contact that is not a receiver the recipient named for this parcel (an alternative line, an ended receiver, another parcel's receiver, an unknown identifier) taken as the one who answered.
  it('refuses a contact that is not an active receiver of this parcel, and records nothing', async () => {
    const { kit, order } = await oneParcel();
    const other = await oneParcel();
    const line = await namesReceiver(kit, order, 'Efua', '0245550199', 'ALTERNATIVE_LINE');
    const ended = await namesReceiver(kit, order, 'Yaw Mensah', '0245550188');
    const ending = await kit.officer.client.post(
      `${API}/orders/${order}/contacts/${ended}/end`,
      {},
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect([200, 201, 204], ending.text).toContain(ending.status);
    const foreign = await namesReceiver(other.kit, other.order, 'Esi Mensah', '0245550178');
    for (const [what, id] of [
      ['an alternative line', line],
      ['an ended receiver', ended],
      ['another parcel’s receiver', foreign],
      ['an unknown identifier', randomUUID()],
    ] as const) {
      const answer: TestResponse = await kit.officerCall(order, {
        ...NO_ARRANGEMENT,
        answered_by: { receiver_contact_id: id },
      });
      expect(answer.status, `${what}: ${answer.text}`).toBe(400);
    }
    expect(
      await rows(`select 1 from recipient_call_speaker where order_id = $1`, [order]),
    ).toHaveLength(0);
    expect((await readOf(kit, order)).confirmation_attempts).toHaveLength(0);
  });

  // Break caught: a retry of the call writing a second record, or telling another answer.
  it('answers a retry as the first, with one record of who answered', async () => {
    const { kit, order } = await oneParcel();
    const kofi = await namesReceiver(kit, order, 'Kofi Owusu', '0245550177');
    const key = randomUUID();
    const body = {
      contact_version: (await kit.record(order)).contact_version,
      ...NO_ARRANGEMENT,
      answered_by: { receiver_contact_id: kofi },
    };
    const send = () =>
      kit.officer.client.post(`${API}/orders/${order}/confirmation/attempts`, body, {
        origin: OPS,
        headers: { 'Idempotency-Key': key },
      });
    const first = await send();
    expect(first.status, first.text).toBe(201);
    const again = await send();
    expect(again.status, again.text).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(
      await rows(`select 1 from recipient_call_speaker where order_id = $1`, [order]),
    ).toHaveLength(1);
  });

  // Break caught: the record written by anyone but the one who made the call, changed or removed, or readable by the rider.
  it('is kept as it was, in the name of the officer who made the call, and is not the rider’s to read', async () => {
    const { kit, order, ready } = await oneParcel();
    const kofi = await namesReceiver(kit, order, 'Kofi Owusu', '0245550177');
    expect(
      (
        await kit.officerCall(order, {
          ...NO_ARRANGEMENT,
          answered_by: { receiver_contact_id: kofi },
        })
      ).status,
    ).toBe(201);
    // The table is never changed or removed (a row no route makes is tried by hand, as the owner).
    await expect(
      world.routes.admin.query(
        `update recipient_call_speaker set recorded_by = recorded_by where order_id = $1`,
        [order],
      ),
    ).rejects.toThrow();
    await expect(
      world.routes.admin.query(`delete from recipient_call_speaker where order_id = $1`, [order]),
    ).rejects.toThrow();
    // A rider who holds the parcel's call reads the record, and who answered is not in it.
    const read = await ready.rider.client.get(`${API}/orders/${order}/confirmation`);
    expect(read.text).not.toContain(kofi);
    expect(read.text).not.toContain('answered_by');
  });
});
