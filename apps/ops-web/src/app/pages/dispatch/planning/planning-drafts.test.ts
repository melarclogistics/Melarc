import { describe, expect, it } from 'vitest';

import { parsePoolPage, type PoolOrderView } from '../../../../platform/dispatch/planning-shape';
import { orderId, poolItem, poolPage, ZONE_OSU } from '../../../../test-support/planning-fixture';
import {
  isComplete,
  orderIdsOf,
  parcelOf,
  PlanningDrafts,
  visitOf,
  type Draft,
  type PickedVisit,
} from './planning-drafts';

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
