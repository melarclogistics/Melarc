import { describe, expect, it } from 'vitest';

import { parsePoolPage, type PoolOrderView } from '../../../../platform/dispatch/planning-shape';
import {
  orderId,
  poolItem,
  poolPage,
  ZONE_LABONE,
  ZONE_OSU,
  type PoolItemOptions,
} from '../../../../test-support/planning-fixture';
import { visitOf, type PickedVisit } from './planning-drafts';
import {
  changedVisitsOf,
  currentRowsOf,
  growthOf,
  provesAbsence,
  sightingsAfter,
  visitChangesOf,
  type PoolEvidence,
  type PoolRead,
  type Sightings,
} from './visit-changes';

/**
 * A visit the officer chose, read again (SLICE-002, Batch 10, B9-05): the pure rules that say when it is **changed**, from the rows of the pool as they were read and from nothing else. A visit that
 * was chosen whole is never merged with what the pool says later: it is told what changed, and the officer chooses it again or takes it out. **Only rows actually read prove a change**: a page that
 * was not read, or a read narrowed by a filter, never proves a parcel gone.
 */
const OSU = { id: ZONE_OSU, name: 'Osu', locality: 'Osu' };
const LABONE = { id: ZONE_LABONE, name: 'Labone', locality: 'Labone' };

/** A parcel of a visit as the server's pool lists it: the visit is named by the letter of the parcel whose id is its key, and every parcel of one visit has the recipient's name. */
const item = (letter: string, visit: string, size: number, zone: typeof OSU = OSU) =>
  poolItem({ letter, visit, visitSize: size, zone, name: `Recipient ${visit.toUpperCase()}` });

const rowsOf = (...items: unknown[]): PoolOrderView[] => {
  const page = parsePoolPage(poolPage(items));
  if (page === undefined) throw new Error('The fixture is not a pool the judge reads.');
  return [...page.items];
};

const chosenOf = (...items: unknown[]): PickedVisit => {
  const visit = visitOf(rowsOf(...items));
  if (visit === undefined) throw new Error('A visit needs a parcel.');
  return visit;
};

const FULL: PoolRead = { complete: true, zoneId: undefined, locality: undefined };
const PARTIAL: PoolRead = { complete: false, zoneId: undefined, locality: undefined };
const NONE_TAKEN: ReadonlyMap<string, string> = new Map();

const evidence = (
  rows: readonly PoolOrderView[],
  read: PoolRead = FULL,
  taken: ReadonlyMap<string, string> = NONE_TAKEN,
): PoolEvidence => ({ rows, read, taken });

/** Two parcels, P and Q, one visit of two (its key is P's) as the officer chose it. */
const P = item('p', 'p', 2);
const Q = item('q', 'p', 2);
const held = chosenOf(P, Q);

describe('a visit as it was chosen', () => {
  // Break caught: a flag on a visit nobody changed, which the officer could then never save.
  it('is unchanged while the rows say what they said when it was chosen, whatever was read', () => {
    for (const read of [FULL, PARTIAL]) {
      expect(visitChangesOf(held, evidence(rowsOf(P, Q), read))).toEqual([]);
    }
    // The rows of other visits, and the order they come in, change nothing.
    expect(
      visitChangesOf(held, evidence(rowsOf(item('d', 'd', 1), Q, P, item('e', 'e', 1)))),
    ).toEqual([]);
  });
});

describe('a visit that was split, regrouped or grew', () => {
  // Break caught (B9-05): a parcel that left the visit and a visit read "whole" because the parcels held are as many as the size the pool now gives, so that a visit that no longer exists as chosen was saved.
  it('is changed when a parcel of it now carries another visit, and when the size is not the one it was chosen with (a split)', () => {
    const rows = rowsOf(item('p', 'p', 1), item('q', 'q', 1));
    expect(visitChangesOf(held, evidence(rows, PARTIAL))).toEqual([
      { kind: 'moved', orderIds: [orderId('q')] },
      { kind: 'resized', now: 1, chosenWith: 2 },
    ]);
  });

  // Break caught: a regrouping (both parcels now under a visit with a third) taken as nothing, because no row carries the key it was chosen under.
  it('is changed when every parcel of it joined another visit, though no row carries its key (a regrouping)', () => {
    const rows = rowsOf(item('o', 'o', 3), item('p', 'o', 3), item('q', 'o', 3));
    expect(visitChangesOf(held, evidence(rows, PARTIAL))).toEqual([
      { kind: 'moved', orderIds: [orderId('p'), orderId('q')] },
    ]);
  });

  // Break caught: a parcel that joined a visit after it was chosen whole, merged without a word, or a new size adopted silently.
  it('is changed when parcels joined it after it was whole, and says the size it was chosen with (it grew)', () => {
    const rows = rowsOf(item('p', 'p', 3), item('q', 'p', 3), item('r', 'p', 3));
    expect(visitChangesOf(held, evidence(rows, PARTIAL))).toEqual([
      { kind: 'resized', now: 3, chosenWith: 2 },
    ]);
    expect(growthOf(held, rows, NONE_TAKEN)).toEqual([]);
  });

  // Break caught: a parcel swapped for another, with the size as it was, that nothing notices because the count still agrees.
  it('is changed when a parcel it did not hold joined it though its size did not change (a swap)', () => {
    const rows = rowsOf(item('p', 'p', 2), item('r', 'p', 2), item('q', 'q', 1));
    expect(visitChangesOf(held, evidence(rows, PARTIAL))).toEqual([
      { kind: 'moved', orderIds: [orderId('q')] },
      { kind: 'joined', orderIds: [orderId('r')] },
    ]);
    expect(growthOf(held, rows, NONE_TAKEN)).toEqual([]);
  });

  // Break caught: a change read from a filtered or a partial read being dropped because the page "cannot prove" it: a row that is there is evidence whatever was read.
  it('is changed on the rows alone, in a read narrowed by a zone and a place, and in one that is not whole', () => {
    const rows = rowsOf(item('p', 'p', 1), item('q', 'q', 1));
    for (const read of [PARTIAL, { ...FULL, zoneId: ZONE_OSU }, { ...FULL, locality: 'Osu' }]) {
      expect(visitChangesOf(held, evidence(rows, read)).map((change) => change.kind)).toEqual([
        'moved',
        'resized',
      ]);
    }
  });
});

describe('the later pages of the same visit', () => {
  const half = chosenOf(item('p', 'p', 2));

  // Break caught: the existing "a visit chosen across pages is whole" broken, so that a visit chosen when only its first parcel was read is flagged for the page that completes it.
  it('are taken in while the visit is not whole and its size is as it was chosen, and are no change', () => {
    const rows = rowsOf(item('p', 'p', 2), item('q', 'p', 2));
    expect(visitChangesOf(half, evidence(rows, PARTIAL))).toEqual([]);
    expect(growthOf(half, rows, NONE_TAKEN).map((row) => row.order_id)).toEqual([orderId('q')]);
  });

  // Break caught: more parcels than the size the visit was chosen with taken in silently, so that a visit chosen as two is saved as three.
  it('are not taken in when they would make the visit larger than it was chosen, and that is a change', () => {
    const rows = rowsOf(item('p', 'p', 2), item('q', 'p', 2), item('r', 'p', 2));
    expect(growthOf(half, rows, NONE_TAKEN)).toEqual([]);
    expect(visitChangesOf(half, evidence(rows, PARTIAL))).toEqual([
      { kind: 'joined', orderIds: [orderId('q'), orderId('r')] },
    ]);
  });

  // Break caught: a new size adopted silently while the later pages arrive, which is how a visit that shrank or grew was read as whole.
  it('are not taken in when the size under the key is not the size it was chosen with', () => {
    const rows = rowsOf(item('p', 'p', 3), item('q', 'p', 3));
    expect(growthOf(half, rows, NONE_TAKEN)).toEqual([]);
    expect(visitChangesOf(half, evidence(rows, PARTIAL))).toEqual([
      { kind: 'resized', now: 3, chosenWith: 2 },
    ]);
  });

  // Break caught: parcels merged into a visit that is already flagged (a held parcel moved on), which the officer would then never see as chosen.
  it('are not taken in by a visit that has already changed', () => {
    const rows = rowsOf(item('p', 'o', 3), item('q', 'p', 2));
    expect(growthOf(half, rows, NONE_TAKEN)).toEqual([]);
    expect(visitChangesOf(half, evidence(rows, PARTIAL))).toEqual([
      { kind: 'moved', orderIds: [orderId('p')] },
    ]);
  });

  // Break caught: a visit that is whole growing from the rows of a later read (it is not in the later pages: it is the same visit read again).
  it('are not taken in by a visit that is whole', () => {
    expect(growthOf(held, rowsOf(P, Q), NONE_TAKEN)).toEqual([]);
  });
});

describe('what a read that was not whole cannot prove', () => {
  // Break caught: a visit flagged as gone because it is not on the first page of three, which would flag every visit chosen on another page at every refresh.
  it('flags nothing for the absence of a parcel from pages that were not all read', () => {
    expect(visitChangesOf(held, evidence(rowsOf(item('d', 'd', 1)), PARTIAL))).toEqual([]);
    expect(visitChangesOf(held, evidence([], PARTIAL))).toEqual([]);
  });

  // Break caught: a parcel of another zone or place flagged gone by a read that was narrowed to a zone or a place and so never could have listed it.
  it('flags nothing for the absence from a read narrowed to another zone or to a place', () => {
    const others = rowsOf(item('f', 'f', 1, LABONE));
    expect(visitChangesOf(held, evidence(others, { ...FULL, zoneId: ZONE_LABONE }))).toEqual([]);
    expect(visitChangesOf(held, evidence(others, { ...FULL, locality: 'Labone' }))).toEqual([]);
    expect(
      visitChangesOf(held, evidence(others, { ...FULL, zoneId: ZONE_OSU, locality: 'Osu' })),
    ).toEqual([]);
  });

  // Break caught: the rule widened, or narrowed to nothing: a whole read of the parcel's own zone, or of every zone, is the proof the page already took.
  it('flags the parcels missing from a whole read of every zone, or of the zone they are in', () => {
    const others = rowsOf(item('d', 'd', 1));
    const gone = [{ kind: 'gone', orderIds: [orderId('p'), orderId('q')] }];
    expect(visitChangesOf(held, evidence(others, FULL))).toEqual(gone);
    expect(visitChangesOf(held, evidence(others, { ...FULL, zoneId: ZONE_OSU }))).toEqual(gone);
  });

  // Break caught: the proof table of the page copied wrongly (a locality, a zone of another parcel, a read not whole).
  it.each([
    ['whole, no filter', FULL, ZONE_OSU, true],
    ['not whole', PARTIAL, ZONE_OSU, false],
    ['whole, the parcel’s own zone', { ...FULL, zoneId: ZONE_OSU }, ZONE_OSU, true],
    ['whole, another zone', { ...FULL, zoneId: ZONE_LABONE }, ZONE_OSU, false],
    ['whole, a place', { ...FULL, locality: 'Osu' }, ZONE_OSU, false],
    [
      'whole, own zone and a place',
      { ...FULL, zoneId: ZONE_OSU, locality: 'Osu' },
      ZONE_OSU,
      false,
    ],
  ])('proves absence: %s', (_label, read, zone, proved) => {
    expect(provesAbsence(read, zone)).toBe(proved);
  });

  // Break caught: only part of a visit gone reported as the whole visit gone, or a parcel still read reported as gone.
  it('names only the parcels that are missing', () => {
    const rows = rowsOf(item('p', 'p', 2));
    expect(visitChangesOf(held, evidence(rows, FULL))).toEqual([
      { kind: 'gone', orderIds: [orderId('q')] },
    ]);
  });
});

describe('a parcel taken by a run this session saved', () => {
  const takenQ = new Map([[orderId('q'), 'ACC-DR-NNN333']]);

  // Break caught: a parcel on another run of this officer's own, offered for a second run, because the pool read has not caught up (or because a partial read was not looked at).
  it('is told with the run that holds it, whatever was read, and is not told again as gone', () => {
    const rows = rowsOf(item('p', 'p', 1));
    for (const read of [FULL, PARTIAL]) {
      const changes = visitChangesOf(held, evidence(rows, read, takenQ));
      expect(changes.filter((change) => change.kind === 'taken')).toEqual([
        { kind: 'taken', parcels: [{ orderId: orderId('q'), run: 'ACC-DR-NNN333' }] },
      ]);
      expect(changes.some((change) => change.kind === 'gone')).toBe(false);
    }
  });

  // Break caught: a parcel the pool lists again (the run was cancelled) flagged for ever, so that choosing the visit again could never clear it.
  it('is no longer told when the pool lists the parcel again', () => {
    expect(visitChangesOf(held, evidence(rowsOf(P, Q), FULL, takenQ))).toEqual([]);
  });

  // Break caught: a visit with a parcel on a run taking in more parcels of its key, or being chosen again as it is not.
  it('is not grown', () => {
    const half = chosenOf(item('p', 'p', 2));
    const takenP = new Map([[orderId('p'), 'ACC-DR-NNN333']]);
    expect(growthOf(half, rowsOf(item('q', 'p', 2)), takenP)).toEqual([]);
  });
});

describe('choosing a visit again as it is now', () => {
  // Break caught: a visit chosen again from another place than its own key (every row, or the rows of the first visit), which would put parcels in it that never were.
  it('is the rows now under its key', () => {
    const rows = rowsOf(item('d', 'd', 1), item('p', 'p', 1), item('q', 'q', 1));
    expect(currentRowsOf(held, rows).map((row) => row.order_id)).toEqual([orderId('p')]);
  });

  // Break caught: a regrouped visit that cannot be chosen again though all its parcels are under one visit now.
  it('is the visit all its parcels now share, when no row carries its key', () => {
    const rows = rowsOf(item('o', 'o', 3), item('p', 'o', 3), item('q', 'o', 3), item('d', 'd', 1));
    expect(currentRowsOf(held, rows).map((row) => row.order_id)).toEqual([
      orderId('o'),
      orderId('p'),
      orderId('q'),
    ]);
  });

  // Break caught: a guess between two visits (the parcels went to different ones), or a visit made of nothing that was read.
  it('is nothing when its parcels went to different visits, or none of it was read', () => {
    const apart = rowsOf(
      item('p', 'a', 1),
      item('q', 'b', 1),
      item('a', 'a', 1),
      item('b', 'b', 1),
    );
    expect(currentRowsOf(held, apart)).toEqual([]);
    expect(currentRowsOf(held, rowsOf(item('d', 'd', 1)))).toEqual([]);
    expect(currentRowsOf(held, [])).toEqual([]);
  });
});

describe('the changed visits of a draft', () => {
  // Break caught: a draft's visits that did not change listed with the ones that did, or a visit that can be chosen again offered nothing to choose it from.
  it('lists the visits that changed, with whether they can be chosen again, and no other', () => {
    const fine = chosenOf(item('d', 'd', 1));
    const gone = chosenOf(item('e', 'e', 1));
    const rows = rowsOf(item('d', 'd', 1), item('p', 'p', 1), item('q', 'q', 1));
    const changed = changedVisitsOf([fine, held, gone], evidence(rows, FULL));
    expect([...changed.keys()]).toEqual([held.key, gone.key]);
    expect(changed.get(held.key)?.canChooseAgain).toBe(true);
    expect(changed.get(held.key)?.changes.map((change) => change.kind)).toEqual([
      'moved',
      'resized',
    ]);
    expect(changed.get(gone.key)).toEqual({
      changes: [{ kind: 'gone', orderIds: [orderId('e')] }],
      canChooseAgain: false,
      // The read was whole and narrowed by nothing: it speaks for the parcel (it proves it gone), so nothing of the visit is left to choose again.
      complete: true,
    });
  });
});

/**
 * **The facts a run is planned on (Batch 11, finding 05).** The server's key of a visit is the lowest order of its parcels and its size is how many they are, so a visit of one parcel keeps both whatever is
 * corrected of the parcel. A visit chosen is therefore also judged by the facts of each of its parcels that the pool carries and the officer saw when they chose it: who it is for, where it goes (address,
 * landmark, the note taken on a call, zone) and the day, how large it is and how it is handled. The rest of the pool's item (the priority, where the call stands, the sender, a routing port's suggestion) is
 * not a fact a run is planned on, and a change of it is not a change of the visit.
 */
describe('the facts a run is planned on', () => {
  const BASE: PoolItemOptions = {
    letter: 'a',
    zone: OSU,
    address: 'Office 4, Ring Road Central',
    landmark: 'Opposite the mosque',
    note: 'Ring the bell twice',
    committed: '2026-12-21',
    size: 'SMALL',
    handling: [],
  };
  const CODE = 'ACC-OR-AAA222';
  const chosen = chosenOf(poolItem(BASE));
  const told = (change: Partial<PoolItemOptions>) =>
    visitChangesOf(chosen, evidence(rowsOf(poolItem({ ...BASE, ...change })), PARTIAL));
  const factsOfParcel = (...changes: readonly unknown[]) => [
    { kind: 'facts', parcels: [{ orderId: orderId('a'), code: CODE, changes }] },
  ];

  const MATERIAL: readonly (readonly [string, Partial<PoolItemOptions>, unknown])[] = [
    [
      'the recipient’s name',
      { name: 'Recipient Z' },
      { fact: 'recipient', was: 'Recipient A', now: 'Recipient Z' },
    ],
    [
      'the address',
      { address: 'House 12, Palm Street' },
      { fact: 'address', was: 'Office 4, Ring Road Central', now: 'House 12, Palm Street' },
    ],
    [
      'the landmark',
      { landmark: 'Behind the clinic' },
      { fact: 'landmark', was: 'Opposite the mosque', now: 'Behind the clinic' },
    ],
    [
      'the note taken on a call',
      { note: 'Gate code is on the door' },
      { fact: 'note', was: 'Ring the bell twice', now: 'Gate code is on the door' },
    ],
    ['the zone', { zone: LABONE }, { fact: 'zone', was: 'Osu', now: 'Labone' }],
    ['the day', { committed: '2026-12-22' }, { fact: 'day', was: '2026-12-21', now: '2026-12-22' }],
    ['the size', { size: 'LARGE' }, { fact: 'size', was: 'SMALL', now: 'LARGE' }],
    [
      'the handling',
      { handling: ['HIGH_VALUE'] },
      { fact: 'handling', was: [], now: ['HIGH_VALUE'] },
    ],
  ];

  // Break caught (finding 05): a fact of the parcel left out of the comparison, so that a parcel corrected in that one is saved as the parcel that was chosen.
  it.each(MATERIAL)(
    'is changed when %s of a parcel changed, though its key and its size did not',
    (_label, change, fact) => {
      expect(told(change)).toEqual(factsOfParcel(fact));
    },
  );

  // Break caught: the changes of one parcel told as one, or only the first told, so that the officer who corrects one fact is told of another and not of both.
  it('says every fact that changed of a parcel, and of every parcel that changed', () => {
    const two = chosenOf(
      poolItem({ ...BASE, visit: 'a', visitSize: 2 }),
      poolItem({ ...BASE, letter: 'b', visit: 'a', visitSize: 2 }),
    );
    const rows = rowsOf(
      poolItem({
        ...BASE,
        visit: 'a',
        visitSize: 2,
        address: 'House 12, Palm Street',
        size: 'LARGE',
      }),
      poolItem({ ...BASE, letter: 'b', visit: 'a', visitSize: 2, landmark: 'Behind the clinic' }),
    );
    expect(visitChangesOf(two, evidence(rows, PARTIAL))).toEqual([
      {
        kind: 'facts',
        parcels: [
          {
            orderId: orderId('a'),
            code: CODE,
            changes: [
              { fact: 'address', was: 'Office 4, Ring Road Central', now: 'House 12, Palm Street' },
              { fact: 'size', was: 'SMALL', now: 'LARGE' },
            ],
          },
          {
            orderId: orderId('b'),
            code: 'ACC-OR-BBB222',
            changes: [{ fact: 'landmark', was: 'Opposite the mosque', now: 'Behind the clinic' }],
          },
        ],
      },
    ]);
  });

  // Break caught: the same handling marks listed in another order told as a change of the parcel, which nobody has done.
  it('is not changed when the pool lists the same handling marks in another order', () => {
    const marked = chosenOf(poolItem({ ...BASE, handling: ['HIGH_VALUE', 'SERIALIZED_GOODS'] }));
    const again = rowsOf(poolItem({ ...BASE, handling: ['SERIALIZED_GOODS', 'HIGH_VALUE'] }));
    expect(visitChangesOf(marked, evidence(again, PARTIAL))).toEqual([]);
  });

  // Break caught: a landmark given or taken away, or a note, read as nothing because the other side is empty.
  it('is changed when a landmark or a note was given where there was none, and when it was taken away', () => {
    const bare: PoolItemOptions = { letter: 'a', zone: OSU, address: BASE.address ?? '' };
    const barely = chosenOf(poolItem(bare));
    expect(
      visitChangesOf(
        barely,
        evidence(rowsOf(poolItem({ ...bare, landmark: 'Behind the clinic' })), PARTIAL),
      ),
    ).toEqual(factsOfParcel({ fact: 'landmark', was: null, now: 'Behind the clinic' }));
    expect(
      visitChangesOf(
        barely,
        evidence(rowsOf(poolItem({ ...bare, note: 'Gate code is on the door' })), PARTIAL),
      ),
    ).toEqual(factsOfParcel({ fact: 'note', was: null, now: 'Gate code is on the door' }));
    // The other way: the landmark and the note the visit was chosen with are not there any more.
    const stripped = rowsOf(
      poolItem({
        letter: 'a',
        zone: OSU,
        address: BASE.address ?? '',
        committed: '2026-12-21',
        size: 'SMALL',
        handling: [],
      }),
    );
    expect(visitChangesOf(chosen, evidence(stripped, PARTIAL))).toEqual(
      factsOfParcel(
        { fact: 'landmark', was: 'Opposite the mosque', now: null },
        { fact: 'note', was: 'Ring the bell twice', now: null },
      ),
    );
  });

  // Break caught: a fact that is no fact a run is planned on (the call, the sender, a recommendation, a routing port's suggestion), or a re-capitalised or re-spaced address, flagged as a change the officer can do nothing about.
  const NOT_MATERIAL: readonly (readonly [string, Partial<PoolItemOptions>])[] = [
    ['its priority', { level: 3, facts: ['premium'] }],
    ['where its call stands', { confirmation: 'CONFIRMED' }],
    ['the name of its sender', { sender: 'Another Sender Ltd' }],
    ['the place a routing port suggests for it', { suggested: 2 }],
    ['the case and the spaces of its address', { address: '  OFFICE 4,   ring road   central ' }],
    ['the case and the spaces of its name', { name: '  recipient   a ' }],
  ];
  it.each(NOT_MATERIAL)('is not changed by %s', (_label, change) => {
    expect(told(change)).toEqual([]);
  });
});

/**
 * **What a read says of a parcel, and what it leaves as it was (Batch 11, finding 05).** The pool is read again for many reasons (a refresh, another zone, another place, a page at a time), and each read
 * says something of **some** parcels only. A read **speaks for a parcel** when it lists it (the pool says what it is now), or when it was whole and narrowed by nothing that could hide the parcel (it proves
 * it gone). It is **complete for a visit** when it speaks for every parcel the visit holds. What a read does not speak for it neither invents nor erases: the draft keeps what the pool last said of each parcel
 * (`sightingsAfter`), and a visit's changes are judged on that, so that a known change goes only when a read that speaks for the parcels says the visit is as it was chosen.
 */
describe('what a read says of a parcel, and what it leaves as it was', () => {
  const SPLIT_ROWS = rowsOf(item('p', 'p', 1), item('q', 'q', 1));
  const OTHER_ZONE = rowsOf(item('f', 'f', 1, LABONE));
  const IN_LABONE: PoolRead = { ...FULL, zoneId: ZONE_LABONE };
  const after = (
    rows: readonly PoolOrderView[],
    read: PoolRead,
    seen?: Sightings,
    visits: readonly PickedVisit[] = [held],
  ): Sightings => sightingsAfter(visits, { rows, read, ...(seen === undefined ? {} : { seen }) });
  const kinds = (rows: readonly PoolOrderView[], read: PoolRead, seen?: Sightings) =>
    changedVisitsOf([held], {
      rows,
      read,
      taken: NONE_TAKEN,
      ...(seen === undefined ? {} : { seen }),
    })
      .get(held.key)
      ?.changes.map((change) => change.kind);

  // Break caught (finding 05): what was known of a split lost with the read it came from, so that the visit read as it was chosen as soon as the pool was read for another zone.
  it('keeps what it knew of a visit through a read that does not speak for it', () => {
    const known = after(SPLIT_ROWS, FULL);
    expect(kinds(SPLIT_ROWS, FULL)).toEqual(['moved', 'resized']);

    // Another zone's read lists none of its parcels and proves none gone: it says nothing of the visit.
    expect(kinds(OTHER_ZONE, IN_LABONE)).toBeUndefined();
    expect(kinds(OTHER_ZONE, IN_LABONE, known)).toEqual(['moved', 'resized']);
    expect(after(OTHER_ZONE, IN_LABONE, known)).toBe(known);
    // A page that was not read, and a read of a place, say nothing of it either.
    expect(kinds([], PARTIAL, known)).toEqual(['moved', 'resized']);
    expect(kinds([], { ...FULL, locality: 'Osu' }, known)).toEqual(['moved', 'resized']);
  });

  // Break caught: a read that lists one parcel of a visit taken for a read that says everything of it: what the other parcel was told to be is erased, or what the listed one says is not heard.
  it('changes only what it knew of the parcels a read speaks for', () => {
    const known = after(SPLIT_ROWS, FULL);
    // P is listed as a visit of two again: its size is no longer in question. Q is not listed: it is still in another visit.
    const [p] = rowsOf(item('p', 'p', 2));
    expect(p).toBeDefined();
    const half = p === undefined ? [] : [p];
    const next = after(half, PARTIAL, known);
    expect(kinds(half, PARTIAL, next)).toEqual(['moved']);
    // Q is listed in the visit again, and the visit is as it was chosen.
    const whole = rowsOf(P, Q);
    expect(kinds(whole, PARTIAL, after(whole, PARTIAL, next))).toBeUndefined();
  });

  // Break caught: a parcel proved gone by a whole read that is told as present again by a read that does not list it, or a parcel listed again that stays gone.
  it('keeps a parcel gone through a read that does not speak for it, and lists it again when a read does', () => {
    const gone = rowsOf(item('p', 'p', 2));
    const known = after(gone, FULL);
    expect(kinds(gone, FULL, known)).toEqual(['gone']);
    expect(kinds(OTHER_ZONE, IN_LABONE, after(OTHER_ZONE, IN_LABONE, known))).toEqual(['gone']);
    const back = rowsOf(P, Q);
    expect(kinds(back, PARTIAL, after(back, PARTIAL, known))).toBeUndefined();
  });

  // Break caught: a parcel that went to another zone proved gone by a read of the zone it left, which it can no longer be in.
  it('does not prove a parcel gone from the zone it left, when it was last seen in another', () => {
    const moved = rowsOf(
      poolItem({ letter: 'p', visit: 'p', visitSize: 2, zone: OSU, name: 'Recipient P' }),
      poolItem({ letter: 'q', visit: 'p', visitSize: 2, zone: LABONE, name: 'Recipient P' }),
    );
    const known = after(moved, PARTIAL);
    const inOsu = after(rowsOf(P), { ...FULL, zoneId: ZONE_OSU }, known);
    expect(kinds(rowsOf(P), { ...FULL, zoneId: ZONE_OSU }, inOsu)).toEqual(['facts']);
  });

  // Break caught: the draft keeping the pool, or the draft growing with every row of every read: what is kept is what the draft's own visits are judged on.
  it('keeps nothing of a parcel that is not of a visit of the draft', () => {
    const known = after(rowsOf(P, Q, item('d', 'd', 1)), PARTIAL);
    expect([...known.keys()]).toEqual([orderId('p'), orderId('q')]);
    expect([...after(rowsOf(P, Q), PARTIAL, known, []).keys()]).toEqual([]);
  });

  // Break caught: a read complete for a visit told as one that is not, so that the officer is told to show every zone for a visit the pool has said is gone; and the reverse.
  it('is complete for a visit when it speaks for every parcel of it, and for no visit it leaves a parcel of unspoken', () => {
    const complete = (rows: readonly PoolOrderView[], read: PoolRead, taken = NONE_TAKEN) =>
      changedVisitsOf([held], { rows, read, taken }).get(held.key)?.complete;
    const split = rowsOf(item('p', 'p', 1), item('q', 'q', 1));
    expect(complete(split, PARTIAL)).toBe(true);
    // One parcel listed, the other neither listed nor proved gone (the read is not whole): the read is not complete for the visit.
    expect(complete(rowsOf(item('p', 'p', 1)), PARTIAL)).toBe(false);
    // Both gone from a whole read of every zone: complete, and nothing of the visit is left to choose again.
    expect(complete([], FULL)).toBe(true);
    // A read of another zone speaks for none of it, unless a run this session saved holds it: that is known without any read.
    expect(complete(OTHER_ZONE, IN_LABONE)).toBeUndefined();
    expect(
      complete(
        OTHER_ZONE,
        IN_LABONE,
        new Map([
          [orderId('p'), 'ACC-DR-NNN333'],
          [orderId('q'), 'ACC-DR-NNN333'],
        ]),
      ),
    ).toBe(true);
  });
});

/**
 * **A parcel that joined a visit, and what became of it (Batch 11, finding 05).** What the draft knew of a parcel it did not choose, found under the key of a visit it holds, is kept like the rest and goes
 * like the rest: when the pool lists the parcel under another key, or a whole read proves it gone.
 */
describe('a parcel that joined a visit the officer chose', () => {
  const kindsAfter = (...reads: readonly (readonly [readonly PoolOrderView[], PoolRead])[]) => {
    let seen: Sightings | undefined;
    for (const [rows, read] of reads)
      seen = sightingsAfter([held], { rows, read, ...(seen === undefined ? {} : { seen }) });
    const [rows, read] = reads.at(-1) ?? [[], PARTIAL];
    return changedVisitsOf([held], {
      rows,
      read,
      taken: NONE_TAKEN,
      ...(seen === undefined ? {} : { seen }),
    })
      .get(held.key)
      ?.changes.map((change) => change.kind);
  };
  const JOINED = rowsOf(item('p', 'p', 3), item('q', 'p', 3), item('r', 'p', 3));

  // Break caught: a parcel that joined and was told, forgotten by a read that does not list it (another zone), so that the visit is saved as two when the pool says three.
  it('is still told after a read that does not speak for it', () => {
    expect(
      kindsAfter(
        [JOINED, FULL],
        [rowsOf(item('f', 'f', 1, LABONE)), { ...FULL, zoneId: ZONE_LABONE }],
      ),
    ).toEqual(['resized']);
  });

  // Break caught: a parcel that went to another visit again still told as joined this one, because the row that said so was never replaced.
  it('is told no more once the pool lists it under another visit', () => {
    expect(kindsAfter([JOINED, PARTIAL], [rowsOf(item('r', 'r', 1)), PARTIAL])).toEqual([
      'resized',
    ]);
    expect(
      kindsAfter(
        [JOINED, PARTIAL],
        [rowsOf(item('p', 'p', 2), item('q', 'p', 2), item('r', 'r', 1)), PARTIAL],
      ),
    ).toBeUndefined();
  });

  // Break caught: a parcel that left the pool altogether still told as joined, which no officer could ever clear.
  it('is told no more once a read that speaks for it says it is gone', () => {
    expect(
      kindsAfter([JOINED, PARTIAL], [rowsOf(item('p', 'p', 2), item('q', 'p', 2)), FULL]),
    ).toBeUndefined();
  });
});

/**
 * **A parcel the API refused as changed** (SLICE-002, Batch 12, finding F). The page never compares a revision (it is opaque: a number corrected on a parcel is a change the pool shows nothing of), so a visit
 * is told as changed for this reason only when the API named one of its parcels (`parcel_changed`), whatever the pool says of it. A visit told so takes in nothing, and the officer chooses it again or takes
 * it out.
 */
describe('a parcel the API refused as changed', () => {
  // Break caught: a visit flagged because the pool gives a parcel another revision with the same words, which the page cannot tell from a harmless one and the contract says no client compares.
  it('is not told by a read that gives a parcel another revision with the same words', () => {
    const visits = [chosenOf(poolItem({ letter: 'a', zone: OSU, revision: 'ra-1' }))];
    const rows = rowsOf(
      poolItem({ letter: 'a', zone: OSU, revision: 'ra-2' }),
      poolItem({ letter: 'd', zone: OSU }),
    );
    expect(changedVisitsOf(visits, evidence(rows)).size).toBe(0);
    expect(changedVisitsOf(visits, evidence(rows, PARTIAL)).size).toBe(0);
  });

  // Break caught: the API's word lost between the refusal and the officer's look, or a visit told as changed that the API did not name.
  it('tells exactly the visits that hold a parcel it named, whatever the read says', () => {
    const visits = [
      chosenOf(poolItem({ letter: 'a', zone: OSU })),
      chosenOf(poolItem({ letter: 'd', zone: OSU })),
    ];
    const rows = rowsOf(poolItem({ letter: 'a', zone: OSU }), poolItem({ letter: 'd', zone: OSU }));
    const changed = changedVisitsOf(visits, {
      ...evidence(rows),
      revised: new Set([orderId('a')]),
    });
    expect([...changed.keys()]).toEqual([orderId('a')]);
    expect(changed.get(orderId('a'))).toMatchObject({
      changes: [{ kind: 'revised', orderIds: [orderId('a')] }],
      canChooseAgain: true,
    });
  });

  // Break caught: a later page merged into a visit the API said changed, so that parcels the officer did not look at ride along with one they have not chosen again.
  it('takes in nothing from a later page', () => {
    const visit = chosenOf(item('p', 'p', 2));
    const rows = rowsOf(item('p', 'p', 2), item('q', 'p', 2));
    expect(growthOf(visit, rows, NONE_TAKEN).map((row) => row.order_id)).toEqual([orderId('q')]);
    expect(growthOf(visit, rows, NONE_TAKEN, undefined, new Set([orderId('p')]))).toEqual([]);
  });
});
