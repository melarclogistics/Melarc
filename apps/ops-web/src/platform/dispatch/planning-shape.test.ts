import { describe, expect, it } from 'vitest';

import {
  createdRun,
  HINT_IN_THE_ANSWER,
  NUMBER_IN_THE_ANSWER,
  orderId,
  poolItem,
  poolPage,
  runItem,
  runsPage,
  ZONE_LABONE,
} from '../../test-support/planning-fixture';
import {
  creationRefusalOf,
  parseCreatedRun,
  parsePoolPage,
  parseRunListPage,
} from './planning-shape';

/**
 * What the planning screens believe of an answer (SLICE-002, E3): the pool without the recipient's number, a run of the list without a total it does not have, and a refused creation read by the place of
 * each parcel. Each case breaks a rule of the judges, so that a screen that drew a number, a made-up count or a refusal of another parcel would fail here first.
 */
describe('the ready pool', () => {
  // Break caught: the whole delivery card (its number included) carried into a staff list.
  it('reads every parcel and keeps no number of a recipient', () => {
    const page = parsePoolPage(
      poolPage(
        [
          poolItem({ letter: 'a', level: 4, facts: ['premium'], suggested: 2 }),
          poolItem({ letter: 'b' }),
        ],
        'next-1',
      ),
    );
    expect(page?.items.map((item) => item.card.recipient_name)).toEqual([
      'Recipient A',
      'Recipient B',
    ]);
    expect(page?.next_page_token).toBe('next-1');
    expect(page?.items[0]).toMatchObject({
      visit_size: 1,
      priority: { level: 4, facts: ['premium'] },
      suggested_position: 2,
    });
    expect(JSON.stringify(page)).not.toContain(NUMBER_IN_THE_ANSWER.slice(-7));
    expect(JSON.stringify(page)).not.toContain('recipient_phone');
  });

  // Break caught: a parcel taken as one of a visit on the strength of anything but the server's key.
  it('takes the visit from the server’s key and its size, and a number alone makes none', () => {
    const page = parsePoolPage(
      poolPage([
        poolItem({ letter: 'a', visit: 'a', visitSize: 2 }),
        poolItem({ letter: 'b', visit: 'a', visitSize: 2 }),
        poolItem({ letter: 'c' }),
      ]),
    );
    expect(page?.items.map((item) => item.visit_key)).toEqual([
      orderId('a'),
      orderId('a'),
      orderId('c'),
    ]);
  });

  // Break caught: an answer that is not the API's drawn in part.
  // Break caught: the revision (Batch 12, F1) dropped from what the judge requires, or read as any text, so that a parcel drawn without it could be saved without the server being able to refuse a stale selection.
  it('keeps the revision the API gave a parcel, whole, and refuses a parcel without one', () => {
    const page = parsePoolPage(poolPage([poolItem({ letter: 'a' })]));
    expect(page?.items[0]?.revision).toBe(poolItem({ letter: 'a' }).revision);
    const withoutIt: Record<string, unknown> = { ...poolItem({ letter: 'b' }) };
    delete withoutIt.revision;
    expect(parsePoolPage(poolPage([withoutIt]))).toBeUndefined();
  });

  it('refuses the whole answer for one parcel that is not the API’s', () => {
    const good = poolItem({ letter: 'a' });
    for (const bad of [
      { ...poolItem({ letter: 'b' }), priority: { level: 9, facts: [] } },
      { ...poolItem({ letter: 'b' }), priority: { level: 4, facts: ['express'] } },
      { ...poolItem({ letter: 'b' }), confirmation_state: 'REFUSED' },
      { ...poolItem({ letter: 'b' }), visit_key: 'not-an-id' },
      { ...poolItem({ letter: 'b' }), visit_size: 0 },
      { ...poolItem({ letter: 'b' }), revision: '' },
      { ...poolItem({ letter: 'b' }), revision: 'x'.repeat(129) },
      { ...poolItem({ letter: 'b' }), revision: 12 },
      { ...poolItem({ letter: 'b' }), zone: { id: ZONE_LABONE } },
      { ...poolItem({ letter: 'b' }), card: { ...poolItem({ letter: 'c' }).card } },
    ]) {
      expect(parsePoolPage(poolPage([good, bad]))).toBeUndefined();
    }
    expect(parsePoolPage({ items: 'none', next_page_token: null })).toBeUndefined();
    expect(parsePoolPage(null)).toBeUndefined();
  });
});

/**
 * **The card of a parcel in either form** (contract 5.193.0). A staff read of the pool may carry the full `DeliveryCard` (the number in full) or the `MaskedDeliveryCard` (the number as a hint and none in full),
 * and the API will send staff the masked one: the judge reads the members both forms have and neither of the two in which they differ, so the portal takes both and holds nothing of a number or of its hint.
 * `test/dispatch-planning-contract.test.ts` holds the members the judge reads to both forms of the contract.
 */
describe('the card of a parcel of the pool, in either form', () => {
  /** The same two parcels, a visit of two, as the full card gives them or as the masked card does. */
  const parcels = (masked: boolean) => [
    poolItem({
      letter: 'a',
      visit: 'a',
      visitSize: 2,
      level: 4,
      facts: ['premium'],
      suggested: 2,
      landmark: 'By the mosque',
      note: 'Gate 4',
      size: 'LARGE',
      handling: ['HIGH_VALUE'],
      masked,
    }),
    poolItem({ letter: 'b', visit: 'a', visitSize: 2, masked }),
  ];

  // Break caught: a judge that asked for the number (or the hint) of the card it reads, so that the masked form the contract allows would be refused whole, and the pool would not open the day the API sends it.
  it('reads the masked form as it reads the full form: the same view of every parcel', () => {
    // The two answers are of the two forms: the masked card has the hint and no number, the full card the number and no hint.
    expect(parcels(true)[0]?.card).toHaveProperty('recipient_phone_hint', HINT_IN_THE_ANSWER);
    expect(parcels(true)[0]?.card).not.toHaveProperty('recipient_phone');
    expect(parcels(false)[0]?.card).toHaveProperty('recipient_phone', NUMBER_IN_THE_ANSWER);
    expect(parcels(false)[0]?.card).not.toHaveProperty('recipient_phone_hint');

    const full = parsePoolPage(poolPage(parcels(false), 'next-1'));
    const masked = parsePoolPage(poolPage(parcels(true), 'next-1'));
    expect(full?.items).toHaveLength(2);
    expect(masked).toEqual(full);
    expect(masked?.items[0]).toMatchObject({
      card: {
        recipient_name: 'Recipient A',
        destination: { address: 'A Demo Street, Osu', landmark: 'By the mosque' },
        refined_location_note: 'Gate 4',
        size_class: 'LARGE',
        handling_flags: ['HIGH_VALUE'],
      },
      visit_size: 2,
      priority: { level: 4, facts: ['premium'] },
      suggested_position: 2,
    });
  });

  // Break caught: the hint (or the number) kept in a view, which a page could then draw: a pool of two hundred parcels would put a masked number on a screen, in a test's snapshot or in a log.
  it('keeps nothing of the number or of its hint in what it reads, from either form', () => {
    for (const masked of [false, true]) {
      const page = parsePoolPage(poolPage(parcels(masked)));
      expect(page, `masked: ${String(masked)}`).toBeDefined();
      const text = JSON.stringify(page);
      expect(text).toContain('Recipient A');
      expect(text).not.toMatch(/phone|hint/i);
      expect(text).not.toContain(HINT_IN_THE_ANSWER);
      expect(text).not.toContain(NUMBER_IN_THE_ANSWER.slice(-7));
    }
  });

  // Break caught: a judge that took the form of the first parcel for the form of the page, or that refused one form among the other.
  it('reads a page whose parcels are of both forms', () => {
    const page = parsePoolPage(
      poolPage([poolItem({ letter: 'a' }), poolItem({ letter: 'b', masked: true })]),
    );
    expect(page?.items.map((item) => item.card.recipient_name)).toEqual([
      'Recipient A',
      'Recipient B',
    ]);
  });

  // Break caught: the judge of the masked form made so lenient that it takes what is not the API's (a size the contract does not have, or the card of another parcel).
  it('still refuses a parcel that is not the API’s, in the masked form', () => {
    const good = poolItem({ letter: 'a', masked: true });
    const card = poolItem({ letter: 'b', masked: true }).card;
    for (const bad of [
      { ...poolItem({ letter: 'b', masked: true }), card: { ...card, size_class: 'HUGE' } },
      {
        ...poolItem({ letter: 'b', masked: true }),
        card: poolItem({ letter: 'c', masked: true }).card,
      },
      { ...poolItem({ letter: 'b', masked: true }), card: { ...card, destination: 'nowhere' } },
    ]) {
      expect(parsePoolPage(poolPage([good, bad]))).toBeUndefined();
    }
  });
});

describe('the free text of a parcel of the pool (B9-07)', () => {
  const typed = [
    ['slashes', '024/412/3456'],
    ['repeated spaces', '024    412   3456'],
  ] as const;

  // Break caught: a number typed into the words of a parcel (a name, an address, a landmark, a note) read off a staff list in full because only the one dedicated number was taken out of the card.
  it.each(typed)(
    'masks a number written with %s in the name, the sender, the address, the landmark and the note',
    (_label, number) => {
      const page = parsePoolPage(
        poolPage([
          poolItem({
            letter: 'a',
            name: `Ama ${number}`,
            sender: `Shop ${number}`,
            address: `Plot 4, ${number} Oxford Street`,
            landmark: `Near the mosque ${number}`,
            note: `Call ${number} at the gate`,
          }),
        ]),
      );
      const card = page?.items[0]?.card;
      expect(card?.recipient_name).toBe('Ama *******456');
      expect(card?.sender_name).toBe('Shop *******456');
      expect(card?.destination.address).toBe('Plot 4, *******456 Oxford Street');
      expect(card?.destination.landmark).toBe('Near the mosque *******456');
      expect(card?.refined_location_note).toBe('Call *******456 at the gate');
      expect(JSON.stringify(page)).not.toMatch(/4123456|0244123456|412 {1,3}3456/);
    },
  );

  // Break caught: a mask that reaches a code, a price, a date, a zone or an ordinary address, so that a parcel cannot be told from another, or a place is lost.
  it('keeps the code, the zone, the ordinary address and the ids as they were', () => {
    const page = parsePoolPage(
      poolPage([
        poolItem({
          letter: 'a',
          name: 'Ama Mensah',
          address: 'Plot 4 Block 7, Spintex Road',
          landmark: 'Opposite the mosque',
          note: 'Deliver on 2026-12-20 at 10:30, pay GHS 35.00',
        }),
      ]),
    );
    const item = page?.items[0];
    expect(item?.card).toMatchObject({
      order_id: orderId('a'),
      order_code: 'ACC-OR-AAA222',
      recipient_name: 'Ama Mensah',
      destination: { address: 'Plot 4 Block 7, Spintex Road', landmark: 'Opposite the mosque' },
      refined_location_note: 'Deliver on 2026-12-20 at 10:30, pay GHS 35.00',
      zone_name: 'Osu',
    });
    expect(item?.order_id).toBe(orderId('a'));
    expect(item?.visit_key).toBe(orderId('a'));
  });

  // Break caught: a number masked twice (the API's own list masks it, and so does the judge) turned into something else.
  it('leaves words the API already masked as they are', () => {
    const page = parsePoolPage(poolPage([poolItem({ letter: 'a', name: 'Ama *******456' })]));
    expect(page?.items[0]?.card.recipient_name).toBe('Ama *******456');
  });
});

describe('the runs of the list', () => {
  // Break caught: a total the list did not state drawn as 0, and an approval worked out from the state.
  it('says a parcel count it was not given as none, and carries no visit, approval or collection', () => {
    const page = parseRunListPage(
      runsPage([
        runItem({
          letter: 'a',
          parcels: 4,
          rider: orderId('r'),
          released: '2026-12-21T07:30:00.000Z',
        }),
        runItem({ letter: 'b', parcels: null }),
      ]),
    );
    expect(page?.items.map((run) => run.parcel_count)).toEqual([4, null]);
    expect(page?.items[0]).toMatchObject({ state: 'DRAFT', assigned_rider_id: orderId('r') });
    for (const run of page?.items ?? []) {
      expect(Object.keys(run)).not.toEqual(
        expect.arrayContaining(['visit_count', 'approval', 'possible_collection_minor']),
      );
    }
  });

  it('refuses a state the contract does not have, and a code that is not one', () => {
    expect(
      parseRunListPage(runsPage([{ ...runItem({ letter: 'a' }), state: 'APPROVED' }])),
    ).toBeUndefined();
    expect(parseRunListPage(runsPage([{ ...runItem({ letter: 'a' }), code: '' }]))).toBeUndefined();
  });

  it('reads a creation’s answer as the draft with its stops', () => {
    const made = parseCreatedRun(createdRun([orderId('a'), orderId('b')]), '"v1"');
    expect(made).toMatchObject({ etag: '"v1"', stop_count: 2, run: { state: 'DRAFT' } });
  });
});

describe('the refusal of a creation', () => {
  // Break caught: a refused parcel named by its identifier from the page's memory of another list, or only the first of the violations kept.
  it('names every parcel by its place in the list that was sent, with the run that holds it', () => {
    const refusal = creationRefusalOf({
      code: 'STATE_CONFLICT',
      message: 'Diagnostic text that must never be read.',
      details: {
        violations: [
          { in: 'body', pointer: '/order_ids/0', rule: 'held', code: 'VALIDATION_FAILED' },
          {
            in: 'body',
            pointer: '/order_ids/3',
            rule: 'already_on_a_run',
            code: 'STATE_CONFLICT',
            delivery_run_id: orderId('r'),
            delivery_stop_id: orderId('s'),
          },
          { in: 'body', pointer: '/service_date', rule: 'past' },
          { in: 'body', pointer: '/order_ids/x', rule: 'held' },
          { in: 'body', pointer: '/order_ids/2', rule: 'not a rule!' },
        ],
      },
    });
    expect(refusal.parcels).toEqual([
      {
        position: 0,
        rule: 'held',
        code: 'VALIDATION_FAILED',
        delivery_run_id: null,
        delivery_stop_id: null,
      },
      {
        position: 3,
        rule: 'already_on_a_run',
        code: 'STATE_CONFLICT',
        delivery_run_id: orderId('r'),
        delivery_stop_id: orderId('s'),
      },
    ]);
    expect(refusal.fields).toEqual([{ pointer: '/service_date', rule: 'past' }]);
    expect(JSON.stringify(refusal)).not.toContain('Diagnostic');
  });

  it('reads nothing from a body that is not an error', () => {
    expect(creationRefusalOf(undefined)).toEqual({ parcels: [], fields: [] });
    expect(creationRefusalOf({ details: { violations: 'none' } })).toEqual({
      parcels: [],
      fields: [],
    });
  });
});
