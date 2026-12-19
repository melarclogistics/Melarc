import { describe, expect, it } from 'vitest';

import { parsePoolPage, type PoolOrderView } from '../../../../platform/dispatch/planning-shape';
import {
  orderId,
  poolItem,
  poolPage,
  ZONE_LABONE,
  ZONE_OSU,
} from '../../../../test-support/planning-fixture';
import { visitOf, type PickedVisit } from './planning-drafts';
import {
  changedVisitsOf,
  currentRowsOf,
  growthOf,
  provesAbsence,
  visitChangesOf,
  type PoolEvidence,
  type PoolRead,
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
    });
  });
});
