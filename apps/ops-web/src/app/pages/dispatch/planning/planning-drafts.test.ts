import { describe, expect, it } from 'vitest';

import { parsePoolPage, type PoolOrderView } from '../../../../platform/dispatch/planning-shape';
import {
  orderId,
  poolItem,
  poolPage,
  ZONE_LABONE,
  ZONE_OSU,
} from '../../../../test-support/planning-fixture';
import {
  isComplete,
  orderIdsOf,
  parcelOf,
  PlanningDrafts,
  visitOf,
  type Draft,
  type PickedVisit,
} from './planning-drafts';
import { changedVisitsOf, type PoolRead } from './visit-changes';

/**
 * The store of the runs an officer is building (SLICE-002, E3; Batch 10, B9-05): what it keeps of a visit chosen whole when the pool is read again. **A visit that was chosen is changed only by the
 * officer**: the later pages of the same visit are taken in on their own, and nothing else is (no new size is adopted, no parcel the officer did not choose is added, a visit chosen already is not
 * "brought up to date" by choosing it again from a search result).
 */
const OSU = { id: ZONE_OSU, name: 'Osu', locality: 'Osu' };
const KEY = 'hub-1|2026-12-21';

const item = (letter: string, visit: string, size: number) =>
  poolItem({ letter, visit, visitSize: size, zone: OSU, name: `Recipient ${visit.toUpperCase()}` });

const rowsOf = (...items: unknown[]): PoolOrderView[] => {
  const page = parsePoolPage(poolPage(items));
  if (page === undefined) throw new Error('The fixture is not a pool the judge reads.');
  return [...page.items];
};

const visitFrom = (...items: unknown[]): PickedVisit => {
  const visit = visitOf(rowsOf(...items));
  if (visit === undefined) throw new Error('A visit needs a parcel.');
  return visit;
};

const storeWith = (...visits: PickedVisit[]): PlanningDrafts => {
  const drafts = new PlanningDrafts();
  drafts.bind('session-1');
  for (const visit of visits) drafts.pickVisit(KEY, visit);
  return drafts;
};

const draftOf = (drafts: PlanningDrafts): Draft => {
  const [draft] = drafts.get(KEY).drafts;
  if (draft === undefined) throw new Error('A scope always holds a draft.');
  return draft;
};

const visitsOf = (drafts: PlanningDrafts): readonly PickedVisit[] => draftOf(drafts).visits;

describe('a visit chosen across pages', () => {
  // Break caught: the existing "a visit chosen across pages is whole" lost with the rule that stops a changed visit from being merged.
  it('takes in the rest of its parcels as a later page shows them, while its size is the one it was chosen with', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2)));
    expect(visitsOf(drafts).map(isComplete)).toEqual([false]);

    drafts.addMembers(KEY, rowsOf(item('p', 'p', 2), item('q', 'p', 2)));

    const [visit] = visitsOf(drafts);
    expect(visit?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p'), orderId('q')]);
    expect(visit?.size).toBe(2);
    expect(visit !== undefined && isComplete(visit)).toBe(true);
  });

  // Break caught (B9-05): a parcel that joined a whole visit added to it, and a new size adopted, with no word to the officer, so that a visit they chose as two was saved as three.
  it('adopts no new size and adds no parcel the officer did not choose to a visit that is whole', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2), item('q', 'p', 2)));

    drafts.addMembers(KEY, rowsOf(item('p', 'p', 3), item('q', 'p', 3), item('r', 'p', 3)));

    const [visit] = visitsOf(drafts);
    expect(visit?.size).toBe(2);
    expect(visit?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p'), orderId('q')]);
  });

  // Break caught: a new size adopted while the later pages of an unfinished visit arrive, which made a visit that shrank read as whole.
  it('adopts no new size when the visit is not whole either', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 3)));

    drafts.addMembers(KEY, rowsOf(item('p', 'p', 2), item('q', 'p', 2)));

    const [visit] = visitsOf(drafts);
    expect(visit?.size).toBe(3);
    expect(visit?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p')]);
  });

  // Break caught: parcels merged into a visit that one of its own parcels has already left.
  it('takes in nothing for a visit that a held parcel of has moved out of', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2)));

    drafts.addMembers(KEY, rowsOf(item('p', 'o', 3), item('q', 'p', 2)));

    expect(visitsOf(drafts)[0]?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p')]);
  });

  // Break caught: a parcel a run of this session holds taken into the visit that was chosen without it.
  it('takes in nothing for a visit with a parcel that a run saved here holds', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2)), visitFrom(item('d', 'd', 1)));
    drafts.saved(KEY, 'draft-other', [orderId('p')], 'ACC-DR-NNN333');
    drafts.addMembers(KEY, rowsOf(item('q', 'p', 2)));

    expect(visitsOf(drafts)[0]?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p')]);
  });
});

describe('choosing a visit that is chosen already', () => {
  // Break caught: a visit chosen "brought up to date" by a second choice of it from a search result, which merged a size and parcels the officer never saw.
  it('leaves the visit as it was chosen', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2), item('q', 'p', 2)));

    drafts.pickVisit(KEY, visitFrom(item('p', 'p', 3), item('q', 'p', 3), item('r', 'p', 3)));

    const [visit] = visitsOf(drafts);
    expect(visit?.size).toBe(2);
    expect(visit?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p'), orderId('q')]);
  });
});

describe('choosing a changed visit again', () => {
  // Break caught: the visit put last, the order of the others lost, or the reason that the officer wrote lost with the visit.
  it('puts the visit as the pool has it now in the place of the held one, and keeps the other visits, their order and the reason', () => {
    const first = visitFrom(item('d', 'd', 1));
    const changed = visitFrom(item('p', 'p', 2), item('q', 'p', 2));
    const last = visitFrom(item('e', 'e', 1));
    const drafts = storeWith(first, changed, last);
    drafts.setReason(KEY, 'The road to Osu is shut until noon');

    drafts.replaceVisit(KEY, changed.key, visitFrom(item('p', 'p', 1)));

    const draft = draftOf(drafts);
    expect(draft.visits.map((visit) => visit.key)).toEqual([first.key, changed.key, last.key]);
    expect(orderIdsOf(draft)).toEqual([orderId('d'), orderId('p'), orderId('e')]);
    expect(draft.visits[1]?.size).toBe(1);
    expect(draft.reason).toBe('The road to Osu is shut until noon');
  });

  // Break caught: a regrouped visit chosen again under a new key that is chosen twice, so that its parcels went into the run twice.
  it('keeps one visit under each key when the new one is a visit chosen already', () => {
    const regrouped = visitFrom(item('p', 'p', 2), item('q', 'p', 2));
    const target = visitFrom(item('o', 'o', 3));
    const drafts = storeWith(regrouped, target);

    drafts.replaceVisit(
      KEY,
      regrouped.key,
      visitFrom(item('o', 'o', 3), item('p', 'o', 3), item('q', 'o', 3)),
    );

    const visits = visitsOf(drafts);
    expect(visits.map((visit) => visit.key)).toEqual([orderId('o')]);
    expect(visits[0]?.parcels).toHaveLength(3);
  });

  // Break caught: a visit that is not in the draft put into it by a choice that was meant to replace one.
  it('does nothing for a visit that is not chosen', () => {
    const drafts = storeWith(visitFrom(item('d', 'd', 1)));

    drafts.replaceVisit(KEY, orderId('p'), visitFrom(item('p', 'p', 1)));

    expect(visitsOf(drafts).map((visit) => visit.key)).toEqual([orderId('d')]);
  });
});

describe('what the draft keeps of a parcel', () => {
  // Break caught: a number typed into the name or the address of a parcel kept in the draft in full, from where the load, the labels and the dialogs draw it.
  it('is built from the judged words of the pool, in which a number is masked', () => {
    const [row] = rowsOf(
      poolItem({
        letter: 'p',
        name: 'Ama 024/412/3456',
        address: 'Plot 4, 024    412   3456 Oxford Street',
      }),
    );
    const parcel = row === undefined ? undefined : parcelOf(row);
    expect(parcel?.recipient_name).toBe('Ama *******456');
    expect(parcel?.address).toBe('Plot 4, *******456 Oxford Street');
    expect(JSON.stringify(parcel)).not.toMatch(/4123456|0244123456/);
  });
});

/**
 * **What the draft remembers of what the pool said (Batch 11, finding 05).** A draft keeps, for each parcel of each visit chosen, the facts the officer saw when they chose it, and, for each parcel it cares
 * about, what the pool last said of it. Both are the judged words of the pool, in which a number typed into a name, an address, a landmark or a note is masked: **the draft holds no number in full**. What a
 * read says is kept with the draft it was read for, and a read that does not speak of a parcel neither adds to nor takes from it.
 */
describe('what the draft keeps of the facts of a parcel', () => {
  const FULL: PoolRead = { complete: true, zoneId: undefined, locality: undefined };
  const NONE_TAKEN: ReadonlyMap<string, string> = new Map();
  const SPLIT = rowsOf(item('p', 'p', 1), item('q', 'q', 1));
  const stateOf = (drafts: PlanningDrafts, rows: readonly PoolOrderView[], read: PoolRead) =>
    changedVisitsOf(visitsOf(drafts), {
      rows,
      read,
      taken: NONE_TAKEN,
      seen: draftOf(drafts).seen,
    });

  // Break caught: a parcel chosen with an address and nothing else of what the pool carried of its place, so that nothing could say it changed.
  it('remembers each parcel with the facts the officer saw when they chose it', () => {
    const [row] = rowsOf(
      poolItem({
        letter: 'p',
        zone: OSU,
        address: 'Office 4, Ring Road Central',
        landmark: 'Opposite the mosque',
        note: 'Ring the bell twice',
        committed: '2026-12-22',
        size: 'LARGE',
        handling: ['HIGH_VALUE'],
      }),
    );
    expect(row === undefined ? undefined : parcelOf(row)).toMatchObject({
      recipient_name: 'Recipient P',
      address: 'Office 4, Ring Road Central',
      landmark: 'Opposite the mosque',
      note: 'Ring the bell twice',
      zone_id: ZONE_OSU,
      zone_name: 'Osu',
      committed_date: '2026-12-22',
      size_class: 'LARGE',
      handling_flags: ['HIGH_VALUE'],
    });
  });

  // Break caught: the draft keeping a number typed into the landmark or the note, or into what the pool said of a parcel since, in full: it names the recipient and is nobody's to keep.
  it('holds no number in full, in what it remembers of the facts or of what the pool said', () => {
    const typed = poolItem({
      letter: 'p',
      name: 'Ama 024/412/3456',
      address: 'Plot 4, 024    412   3456 Oxford Street',
      landmark: 'Opposite the mosque, 024/412/3456',
      note: 'Call 024    412   3456 at the gate',
    });
    const drafts = storeWith(visitFrom(typed));
    drafts.noteRead(KEY, rowsOf(typed), FULL);
    const kept = JSON.stringify([draftOf(drafts).visits, [...draftOf(drafts).seen]]);
    expect(kept).not.toMatch(/4123456|0244123456|024\/412\/3456|024 {2,}412 {2,}3456/);
    expect(kept).toContain('*******456');
  });

  // Break caught (finding 05): what was known of a split lost when the pool is read for something else, so that the save opened on a visit the officer was told had changed.
  it('keeps what the pool said of a visit through a read that does not speak of it', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2), item('q', 'p', 2)));

    drafts.noteRead(KEY, SPLIT, FULL);
    const known = draftOf(drafts).seen;
    expect(stateOf(drafts, [], { ...FULL, zoneId: ZONE_LABONE }).size).toBe(1);

    // A read of another zone, and a page not read: the memory is the same memory.
    drafts.noteRead(KEY, rowsOf(item('f', 'f', 1)), { ...FULL, zoneId: ZONE_LABONE });
    drafts.noteRead(KEY, [], { complete: false, zoneId: undefined, locality: undefined });
    expect(draftOf(drafts).seen).toBe(known);
  });

  // Break caught: what one draft was told of its visits told to another, or the read of the draft that is open set on the first draft, so that the visits of the draft the officer is working on are judged by another's.
  it('keeps what the pool said for the draft it was read for, and for no other', () => {
    const drafts = storeWith(visitFrom(item('p', 'p', 2), item('q', 'p', 2)));
    drafts.newDraft(KEY);
    // The second draft is the open one, and holds another visit.
    drafts.pickVisit(KEY, visitFrom(item('d', 'd', 1)));

    drafts.noteRead(
      KEY,
      rowsOf(
        ...SPLIT,
        poolItem({
          letter: 'd',
          zone: OSU,
          name: 'Recipient D',
          address: 'House 12, Palm Street',
        }),
      ),
      FULL,
    );

    const [first, second] = drafts.get(KEY).drafts;
    // The first draft is as the officer left it: the read is for the one that is open.
    expect(first?.seen.get(orderId('q'))).toMatchObject({
      kind: 'listed',
      key: orderId('p'),
      size: 2,
    });
    expect([...(second?.seen.keys() ?? [])]).toEqual([orderId('d')]);
    expect(second?.seen.get(orderId('d'))).toMatchObject({
      facts: { address: 'House 12, Palm Street' },
    });
  });

  // Break caught: a visit chosen again that keeps being told as changed (what the pool said of it before the officer chose it as it is now), or one that is chosen with the memory of the one it replaced.
  it('starts what it remembers again with a visit chosen again, and lets go of it with a visit taken out', () => {
    const changed = visitFrom(item('p', 'p', 2), item('q', 'p', 2));
    const drafts = storeWith(changed, visitFrom(item('d', 'd', 1)));
    drafts.noteRead(KEY, rowsOf(...SPLIT, item('d', 'd', 1)), FULL);
    expect(stateOf(drafts, rowsOf(...SPLIT, item('d', 'd', 1)), FULL).size).toBe(1);

    drafts.replaceVisit(KEY, changed.key, visitFrom(item('p', 'p', 1)));

    expect(stateOf(drafts, rowsOf(item('p', 'p', 1), item('d', 'd', 1)), FULL).size).toBe(0);
    expect([...draftOf(drafts).seen.keys()].toSorted()).toEqual(
      [orderId('d'), orderId('p')].toSorted(),
    );

    drafts.dropVisit(KEY, orderId('p'));
    expect([...draftOf(drafts).seen.keys()]).toEqual([orderId('d')]);
  });

  // Break caught: a parcel that joined a visit the officer chose again still told as joined, because what the pool said of it before is not forgotten when the visit is chosen as it is now.
  it('forgets a parcel that is no longer of the visit when the visit is chosen again', () => {
    const changed = visitFrom(item('p', 'p', 2), item('q', 'p', 2));
    const drafts = storeWith(changed);
    drafts.noteRead(KEY, rowsOf(item('p', 'p', 3), item('q', 'p', 3), item('r', 'p', 3)), FULL);
    expect(draftOf(drafts).seen.has(orderId('r'))).toBe(true);

    drafts.replaceVisit(KEY, changed.key, visitFrom(item('p', 'p', 1)));

    expect(draftOf(drafts).seen.has(orderId('r'))).toBe(false);
    expect(draftOf(drafts).seen.has(orderId('q'))).toBe(false);
  });
});

describe('a visit that is told as changed takes in nothing', () => {
  // Break caught (finding 05): a visit already told as changed, that grew with the rows of a read that does not speak of the change, so that the parcel the officer was told about is saved with the rest.
  it('when a later page arrives, whatever the rows of that page say', () => {
    const FULL: PoolRead = { complete: true, zoneId: undefined, locality: undefined };
    const drafts = storeWith(visitFrom(item('p', 'p', 3)));
    drafts.noteRead(
      KEY,
      rowsOf(
        poolItem({
          letter: 'p',
          visit: 'p',
          visitSize: 3,
          zone: OSU,
          address: 'House 12, Palm Street',
          name: 'Recipient P',
        }),
      ),
      FULL,
    );

    drafts.addMembers(KEY, rowsOf(item('q', 'p', 3)));

    expect(visitsOf(drafts)[0]?.parcels.map((parcel) => parcel.order_id)).toEqual([orderId('p')]);
  });
});

/**
 * **The revision a parcel was chosen with** (SLICE-002, Batch 12, finding F; the review of Batch 11, F1). The draft keeps, with the facts the officer chose each parcel on, the opaque revision the pool gave it
 * then: it is what the save sends back (`reviewed`), so a change the officer never saw is one the API refuses. **It is never the latest read's** (a read changes what the draft knows of a parcel, and never what
 * the officer chose), a parcel of a later page of its visit takes the revision of the moment it was read, and a visit chosen again takes the revision of that moment. The page never compares a revision.
 * What the API refused as changed (`parcel_changed`) is told by the parcels it named, held with the draft until their visit is chosen again or taken out, and no read clears it.
 */
describe('the revision a parcel was chosen with', () => {
  const FULL: PoolRead = { complete: true, zoneId: undefined, locality: undefined };
  const itemWith = (letter: string, revision: string, visit = letter, size = 1) =>
    poolItem({
      letter,
      visit,
      visitSize: size,
      zone: OSU,
      name: `Recipient ${visit.toUpperCase()}`,
      revision,
    });
  const revisionsOf = (drafts: PlanningDrafts): (readonly [string, string])[] =>
    visitsOf(drafts).flatMap((visit) =>
      visit.parcels.map((parcel) => [parcel.order_id, parcel.revision] as const),
    );

  // Break caught: the revision of a parcel read from the pool when the page sends the save, so that a change the officer never saw would be sent as if they had.
  it('is the one the pool gave when the parcel was chosen, and no read changes it', () => {
    const drafts = storeWith(visitFrom(itemWith('a', 'ra-1')));
    expect(revisionsOf(drafts)).toEqual([[orderId('a'), 'ra-1']]);

    drafts.noteRead(KEY, rowsOf(itemWith('a', 'ra-2')), FULL);
    drafts.addMembers(KEY, rowsOf(itemWith('a', 'ra-3')));
    drafts.rememberPool(KEY, rowsOf(itemWith('a', 'ra-4')));
    expect(revisionsOf(drafts)).toEqual([[orderId('a'), 'ra-1']]);
    // The memory of what the pool last said is the pool's; what is sent is what was chosen.
    expect(
      changedVisitsOf(visitsOf(drafts), {
        rows: rowsOf(itemWith('a', 'ra-2')),
        read: FULL,
        taken: new Map(),
        seen: draftOf(drafts).seen,
      }).size,
    ).toBe(0);
  });

  // Break caught: a parcel of a later page given the revision of the first read of its visit (or none), which the API would refuse for a parcel nobody changed.
  it('is the one of the moment a parcel of a later page of its visit was read', () => {
    const drafts = storeWith(visitFrom(itemWith('p', 'rp-1', 'p', 2)));
    drafts.addMembers(KEY, rowsOf(itemWith('p', 'rp-2', 'p', 2), itemWith('q', 'rq-1', 'p', 2)));
    expect(revisionsOf(drafts)).toEqual([
      [orderId('p'), 'rp-1'],
      [orderId('q'), 'rq-1'],
    ]);
  });

  // Break caught: a visit chosen again that keeps the revision it was chosen with, so that the choice the officer made after looking would be refused again for the same parcel.
  it('is the one of the moment when the visit is chosen again as the pool has it now', () => {
    const drafts = storeWith(visitFrom(itemWith('a', 'ra-1')), visitFrom(itemWith('d', 'rd-1')));
    drafts.replaceVisit(KEY, orderId('a'), visitFrom(itemWith('a', 'ra-2')));
    expect(revisionsOf(drafts)).toEqual([
      [orderId('a'), 'ra-2'],
      [orderId('d'), 'rd-1'],
    ]);
  });

  // Break caught: a later page merged into a visit the API said changed, so that parcels the officer did not look at ride along with one they have not chosen again.
  it('takes in nothing from a later page for a visit the API named as changed', () => {
    const drafts = storeWith(visitFrom(itemWith('p', 'rp-1', 'p', 2)));
    const later = rowsOf(itemWith('p', 'rp-1', 'p', 2), itemWith('q', 'rq-1', 'p', 2));
    drafts.noteRevised(KEY, draftOf(drafts).id, [orderId('p')]);
    drafts.addMembers(KEY, later);
    expect(revisionsOf(drafts)).toEqual([[orderId('p'), 'rp-1']]);
    // Chosen again as the pool has it now, the visit is whole.
    drafts.replaceVisit(
      KEY,
      orderId('p'),
      visitFrom(itemWith('p', 'rp-2', 'p', 2), itemWith('q', 'rq-2', 'p', 2)),
    );
    expect(revisionsOf(drafts)).toEqual([
      [orderId('p'), 'rp-2'],
      [orderId('q'), 'rq-2'],
    ]);
  });

  // Break caught: the parcels the API named marked on a visit that does not hold them, or on a draft that was not the one saved.
  it('marks only the parcels of the draft that was saved, whatever the pool says, and lets go of a mark when the visit is chosen again or taken out', () => {
    const drafts = storeWith(visitFrom(itemWith('a', 'ra-1')), visitFrom(itemWith('d', 'rd-1')));
    const id = draftOf(drafts).id;
    drafts.noteRevised(KEY, id, [orderId('a'), orderId('zz')]);
    drafts.noteRevised(KEY, 'draft-99', [orderId('d')]);
    expect([...draftOf(drafts).revised]).toEqual([orderId('a')]);
    // A read speaks of what the pool says, and the API's word stays until the officer has chosen again.
    drafts.noteRead(KEY, rowsOf(itemWith('a', 'ra-1'), itemWith('d', 'rd-1')), FULL);
    expect([...draftOf(drafts).revised]).toEqual([orderId('a')]);
    expect([
      ...changedVisitsOf(visitsOf(drafts), {
        rows: rowsOf(itemWith('a', 'ra-1'), itemWith('d', 'rd-1')),
        read: FULL,
        taken: new Map(),
        seen: draftOf(drafts).seen,
        revised: draftOf(drafts).revised,
      }).keys(),
    ]).toEqual([orderId('a')]);

    drafts.replaceVisit(KEY, orderId('a'), visitFrom(itemWith('a', 'ra-2')));
    expect(draftOf(drafts).revised.size).toBe(0);
    drafts.noteRevised(KEY, id, [orderId('d')]);
    drafts.dropVisit(KEY, orderId('d'));
    expect(draftOf(drafts).revised.size).toBe(0);
  });
});
