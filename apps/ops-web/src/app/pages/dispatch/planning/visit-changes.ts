import type { PoolOrderView } from '../../../../platform/dispatch/planning-shape';

/**
 * A visit the officer chose, read again (SLICE-002, Batch 10, B9-05): **when it is changed**, as pure rules over the rows of the pool as they were read and over what this session saved, and nothing else.
 *
 * A visit is chosen **whole**: its parcels, the size the server gave it (`visit_size`) and the key the server groups it by (`visit_key`). The pool is read again (the officer refreshes, a page arrives, the
 * day is opened again) and the server may say something else of those parcels: one has left the visit, two have joined another, a parcel has come into it. **Such a visit is never merged with what the
 * pool says now and never adopts the new size**: it is told as changed, in words, and the officer chooses it again as it is now or takes it out. Only the **later pages of the same visit** are taken in on
 * their own: while the visit is not whole and the size under its key is the size it was chosen with, the parcels of its key that a later page shows are the rest of the visit the officer chose.
 *
 * **Only rows actually read prove a change** (positive evidence): a parcel whose row carries another key, rows under the key that give another size, a parcel that is in the pool now and was not chosen
 * with the visit, or a parcel a run saved in this visit holds. The absence of a parcel from the pool proves it gone only from a read that was **whole and narrowed by nothing that could hide it**
 * (`provesAbsence`): never from a page that was not read, never from a read narrowed to another zone or to a place.
 */

/** What the rules need of a visit that was chosen: its key, the size it was chosen with and the parcels held (with the zone each is in). The page's `PickedVisit` is one. */
export interface ChosenVisit {
  readonly key: string;
  readonly size: number;
  readonly parcels: readonly { readonly order_id: string; readonly zone_id: string }[];
}

/** One way a chosen visit differs from what the pool says now. The words are `visitChangeText`'s (`planning-presentation.ts`). */
export type VisitChange =
  /** A parcel of the visit is held by a run this session saved, and the pool does not list it. */
  | {
      readonly kind: 'taken';
      readonly parcels: readonly { readonly orderId: string; readonly run: string }[];
    }
  /** A parcel of the visit is not in a pool that was read whole, with no filter that could hide it. */
  | { readonly kind: 'gone'; readonly orderIds: readonly string[] }
  /** A parcel of the visit is in the pool under another visit's key now. */
  | { readonly kind: 'moved'; readonly orderIds: readonly string[] }
  /** The rows under the visit's key give a size other than the one it was chosen with. */
  | { readonly kind: 'resized'; readonly now: number; readonly chosenWith: number }
  /** Parcels the officer did not choose are under the visit's key now, and they are not the rest of an unfinished visit. */
  | { readonly kind: 'joined'; readonly orderIds: readonly string[] };

/** How much of the pool a read covered: what a parcel's absence from it can prove. */
export interface PoolRead {
  /** Every page was read, and none is being read now. */
  readonly complete: boolean;
  /** The zone the read was narrowed to, if any: a parcel of another zone could not have been in it. */
  readonly zoneId: string | undefined;
  /** The place the read was narrowed to, if any: a parcel's place is not held by the draft, so such a read proves nothing. */
  readonly locality: string | undefined;
}

export interface PoolEvidence {
  /** Every row of every page read so far. */
  readonly rows: readonly PoolOrderView[];
  readonly read: PoolRead;
  /** The parcels a run saved in this visit holds, with the run's code. */
  readonly taken: ReadonlyMap<string, string>;
}

/** A read that proves no absence: what the growth of a visit is judged against, which needs only the rows. */
export const NOTHING_PROVED: PoolRead = { complete: false, zoneId: undefined, locality: undefined };

/**
 * Whether a parcel of a zone that is not among the rows is proved gone by this read: the pool was read whole, and it was narrowed neither to a place nor to another zone. **This is the rule the page
 * had (`staleOf`), and it is not widened**: a page that was not read, or a filter that could have hidden the parcel, proves nothing.
 */
export const provesAbsence = (read: PoolRead, zoneId: string): boolean =>
  read.complete &&
  read.locality === undefined &&
  (read.zoneId === undefined || read.zoneId === zoneId);

/** The rows, each parcel once (a pool that moves between two pages may list one twice): the first reading of it is the one kept. */
function distinct(rows: readonly PoolOrderView[]): PoolOrderView[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.order_id)) return false;
    seen.add(row.order_id);
    return true;
  });
}

/** The rows by the parcel each is of, made once for all the visits of a draft. */
const indexOf = (rows: readonly PoolOrderView[]): ReadonlyMap<string, PoolOrderView> =>
  new Map(rows.map((row) => [row.order_id, row] as const));

/** What the rows under the visit's key say of its size and its members. */
function sizeChangesOf(visit: ChosenVisit, rows: readonly PoolOrderView[]): VisitChange[] {
  const under = rows.filter((row) => row.visit_key === visit.key);
  const differing = under.find((row) => row.visit_size !== visit.size);
  if (differing !== undefined) {
    return [{ kind: 'resized', now: differing.visit_size, chosenWith: visit.size }];
  }
  const held = new Set(visit.parcels.map((parcel) => parcel.order_id));
  const others = under.filter((row) => !held.has(row.order_id));
  if (others.length === 0) return [];
  // The later pages of the same visit: it is not whole, its size is as it was chosen, and the parcels that came fit within it.
  if (visit.parcels.length < visit.size && visit.parcels.length + others.length <= visit.size) {
    return [];
  }
  return [{ kind: 'joined', orderIds: others.map((row) => row.order_id) }];
}

/**
 * How a chosen visit differs from what the pool says now, in the order the page tells it: a parcel a run holds, a parcel gone, a parcel in another visit, the size, parcels that joined. **Nothing is
 * changed in the visit and nothing is merged**: this only says. A change that is told once is not told again (a parcel on a run is not also gone from the pool).
 */
export function visitChangesOf(visit: ChosenVisit, evidence: PoolEvidence): readonly VisitChange[] {
  const rows = distinct(evidence.rows);
  return changesIn(visit, rows, indexOf(rows), evidence);
}

/** `visitChangesOf` over rows that are distinct already, with their index: what a draft's every visit is judged by, so that the pool is read through once and not once for each visit. */
function changesIn(
  visit: ChosenVisit,
  rows: readonly PoolOrderView[],
  byOrder: ReadonlyMap<string, PoolOrderView>,
  evidence: Pick<PoolEvidence, 'read' | 'taken'>,
): VisitChange[] {
  const changes: VisitChange[] = [];

  // The pool says the parcel is not available, and this session knows why: a run it saved holds it. A parcel the pool lists again (the run was cancelled) is the pool's to say, and is no longer told.
  const onRuns = visit.parcels.flatMap((parcel) => {
    const run = evidence.taken.get(parcel.order_id);
    return run === undefined || byOrder.has(parcel.order_id)
      ? []
      : [{ orderId: parcel.order_id, run }];
  });
  if (onRuns.length > 0) changes.push({ kind: 'taken', parcels: onRuns });
  const onRunIds = new Set(onRuns.map((parcel) => parcel.orderId));

  const gone = visit.parcels.filter(
    (parcel) =>
      !byOrder.has(parcel.order_id) &&
      !onRunIds.has(parcel.order_id) &&
      provesAbsence(evidence.read, parcel.zone_id),
  );
  if (gone.length > 0)
    changes.push({ kind: 'gone', orderIds: gone.map((parcel) => parcel.order_id) });

  const moved = visit.parcels.filter((parcel) => {
    const row = byOrder.get(parcel.order_id);
    return row !== undefined && row.visit_key !== visit.key;
  });
  if (moved.length > 0) {
    changes.push({ kind: 'moved', orderIds: moved.map((parcel) => parcel.order_id) });
  }

  changes.push(...sizeChangesOf(visit, rows));
  return changes;
}

/**
 * The rows a visit takes in on its own: **the later pages of the same visit**. Only a visit that is not whole takes any, only while nothing about it has changed (a held parcel in another visit, the size
 * under the key, a parcel a run holds), and only the parcels of its key that fit within the size it was chosen with. Anything else is a change (`visitChangesOf`) and is never merged.
 */
export function growthOf(
  visit: ChosenVisit,
  rows: readonly PoolOrderView[],
  taken: ReadonlyMap<string, string>,
): readonly PoolOrderView[] {
  if (visit.parcels.length >= visit.size) return [];
  if (visitChangesOf(visit, { rows, read: NOTHING_PROVED, taken }).length > 0) return [];
  const held = new Set(visit.parcels.map((parcel) => parcel.order_id));
  return distinct(rows).filter((row) => row.visit_key === visit.key && !held.has(row.order_id));
}

/**
 * The visit as the pool has it now, to choose it again from: the rows under its key; where none carries its key (it was regrouped), the visit that all its parcels still read now share. Nothing when there
 * is no such visit (nothing of it was read, or its parcels went to different visits): the officer takes it out and chooses the parcels from the pool.
 */
export function currentRowsOf(
  visit: ChosenVisit,
  rows: readonly PoolOrderView[],
): readonly PoolOrderView[] {
  const read = distinct(rows);
  return currentIn(visit, read, indexOf(read));
}

function currentIn(
  visit: ChosenVisit,
  read: readonly PoolOrderView[],
  byOrder: ReadonlyMap<string, PoolOrderView>,
): readonly PoolOrderView[] {
  const own = read.filter((row) => row.visit_key === visit.key);
  if (own.length > 0) return own;
  const keys = new Set(
    visit.parcels.flatMap((parcel) => {
      const row = byOrder.get(parcel.order_id);
      return row === undefined ? [] : [row.visit_key];
    }),
  );
  const [only] = keys;
  if (keys.size !== 1 || only === undefined) return [];
  return read.filter((row) => row.visit_key === only);
}

/** A chosen visit that changed: what changed, and whether there is a visit to choose again. */
export interface ChangedVisit {
  readonly changes: readonly VisitChange[];
  /** The pool has the visit now (`currentRowsOf`): where it has not, taking it out is the way forward. */
  readonly canChooseAgain: boolean;
}

/** The visits of a draft that changed, by their key, in their order. The ones that did not are not in it. */
export function changedVisitsOf(
  visits: readonly ChosenVisit[],
  evidence: PoolEvidence,
): ReadonlyMap<string, ChangedVisit> {
  const changed = new Map<string, ChangedVisit>();
  const rows = distinct(evidence.rows);
  const byOrder = indexOf(rows);
  for (const visit of visits) {
    const changes = changesIn(visit, rows, byOrder, evidence);
    if (changes.length === 0) continue;
    changed.set(visit.key, {
      changes,
      canChooseAgain: currentIn(visit, rows, byOrder).length > 0,
    });
  }
  return changed;
}
