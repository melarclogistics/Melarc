import type {
  HandlingFlag,
  PoolOrderView,
  SizeClass,
} from '../../../../platform/dispatch/planning-shape';

/**
 * A visit the officer chose, read again (SLICE-002, Batch 10, B9-05; Batch 11, finding 05): **when it is changed**, as pure rules over the rows of the pool as they were read, over what the draft last
 * knew of its parcels and over what this session saved, and nothing else.
 *
 * A visit is chosen **whole**: its parcels, the facts each had when the officer chose it, the size the server gave it (`visit_size`) and the key the server groups it by (`visit_key`). The pool is read again
 * (the officer refreshes, a page arrives, the day is opened again, another zone is shown) and the server may say something else of those parcels: one has left the visit, two have joined another, a parcel has
 * come into it, **a parcel was corrected in place**. Such a visit is never merged with what the pool says now and never adopts the new size or the new facts: it is told as changed, in words, and the officer
 * chooses it again as it is now or takes it out. Only the **later pages of the same visit** are taken in on their own: while the visit is not whole and the size under its key is the size it was chosen with,
 * the parcels of its key that a later page shows are the rest of the visit the officer chose.
 *
 * **The key and the size do not say what a parcel is.** The server's key of a visit is the lowest order of its parcels and its size is how many they are, so a visit of one parcel keeps both whatever is
 * corrected of the parcel (from the office to the home, to another zone, to another landmark): the pool says the facts of the parcel beside them, and a visit is also judged by the facts each of its parcels
 * was chosen with (`ParcelFacts`).
 *
 * **What a read says, and what it leaves as it was.** A read **speaks for a parcel** when it lists it (the pool says what it is now) or when it was whole and narrowed by nothing that could hide the parcel
 * (`provesAbsence`: it proves it gone). It is **complete for a visit** when it speaks for every parcel the visit holds. **A read neither invents nor erases what it does not speak for**: the draft keeps what
 * the pool last said of each parcel it cares about (`Sightings`), a read changes only what it speaks for (`sightingsAfter`), and the changes of a visit are judged on that. A change that was told goes when a
 * read that speaks for the parcels says the visit is as it was chosen, or when the officer chooses the visit again as it is now, or takes it out; it does not go because the pool was read for something else.
 * Only rows actually read prove a change, and the absence of a parcel proves it gone only from a read that was whole and narrowed by nothing that could hide it: never from a page that was not read, never
 * from a read narrowed to another zone or to a place.
 *
 * **What the server knows, and what this module does not do** (Batch 12, finding F; contract 5.192.0). The save sends, with the orders, **the revision the pool gave each parcel when the officer chose it**
 * (`PickedParcel.revision`, `reviewed`: never the latest read's), and the server refuses the whole save when any of them is no longer the parcel's own (`parcel_changed`, each parcel at its place in the list). So a
 * change this module cannot see (**the recipient's number is not carried to the page**, so a number corrected on a visit of one parcel moves nothing here) is refused by the server, and is told by its word, by the
 * parcels it named (`revised`, held with the draft until the visit is chosen again or taken out). **The revision is opaque and is never compared here**: a read that gives a parcel another revision with the same
 * facts tells nothing, and what the rules below tell is what a read shows.
 */

/**
 * The facts of a parcel a run is planned on, as the pool carries them and the officer sees them: who it is for, where it goes (address, landmark, the note taken on a call, the zone), the day, how large it is
 * and how it is handled. **They are the judged words of the pool, in which a number typed into a name, an address, a landmark or a note is masked**: the draft holds no number in full. The rest of a pool's item
 * (the priority, where the call stands, the sender, a routing port's suggestion) is not a fact a run is planned on, and a change of it is not a change of the visit.
 */
export interface ParcelFacts {
  readonly recipient_name: string;
  readonly address: string;
  readonly landmark: string | null;
  readonly note: string | null;
  readonly zone_id: string;
  readonly zone_name: string;
  readonly committed_date: string;
  readonly size_class: SizeClass;
  readonly handling_flags: readonly HandlingFlag[];
}

/** The facts of a parcel as the pool says them. */
export function factsOf(order: PoolOrderView): ParcelFacts {
  return {
    recipient_name: order.card.recipient_name,
    address: order.card.destination.address,
    landmark: order.card.destination.landmark ?? null,
    note: order.card.refined_location_note,
    zone_id: order.zone.id,
    zone_name: order.zone.name,
    committed_date: order.card.committed_date,
    size_class: order.card.size_class,
    handling_flags: order.card.handling_flags,
  };
}

/** One of the facts a run is planned on, by the words the page tells it in. */
export type FactName =
  'recipient' | 'address' | 'landmark' | 'note' | 'zone' | 'day' | 'size' | 'handling';

/** A fact that is not what the officer chose the parcel with: what it was and what it is now. A landmark or a note that is not there is `null`. */
export type FactChange =
  | {
      readonly fact: 'size';
      readonly was: SizeClass;
      readonly now: SizeClass;
    }
  | {
      readonly fact: 'handling';
      readonly was: readonly HandlingFlag[];
      readonly now: readonly HandlingFlag[];
    }
  | {
      readonly fact: Exclude<FactName, 'size' | 'handling'>;
      readonly was: string | null;
      readonly now: string | null;
    };

/** The words of a place and of a name are the same when they differ in case and in spaces only: the server groups a visit by this rule, and an officer cannot tell the two apart. */
const normal = (text: string | null): string =>
  (text ?? '').trim().replaceAll(/\s+/g, ' ').toLowerCase();

const sameFlags = (a: readonly HandlingFlag[], b: readonly HandlingFlag[]): boolean =>
  a.length === b.length && [...a].toSorted().join('|') === [...b].toSorted().join('|');

/** How the facts of a parcel now differ from the ones it was chosen with, in the order the page tells them. Nothing when they are the same. */
export function factChangesOf(was: ParcelFacts, now: ParcelFacts): readonly FactChange[] {
  const changes: FactChange[] = [];
  if (normal(was.recipient_name) !== normal(now.recipient_name)) {
    changes.push({ fact: 'recipient', was: was.recipient_name, now: now.recipient_name });
  }
  if (normal(was.address) !== normal(now.address)) {
    changes.push({ fact: 'address', was: was.address, now: now.address });
  }
  if (normal(was.landmark) !== normal(now.landmark)) {
    changes.push({ fact: 'landmark', was: was.landmark, now: now.landmark });
  }
  if (normal(was.note) !== normal(now.note)) {
    changes.push({ fact: 'note', was: was.note, now: now.note });
  }
  // A zone is told by its identifier: a zone that was renamed is the same zone.
  if (was.zone_id !== now.zone_id) {
    changes.push({ fact: 'zone', was: was.zone_name, now: now.zone_name });
  }
  if (was.committed_date !== now.committed_date) {
    changes.push({ fact: 'day', was: was.committed_date, now: now.committed_date });
  }
  if (was.size_class !== now.size_class) {
    changes.push({ fact: 'size', was: was.size_class, now: now.size_class });
  }
  if (!sameFlags(was.handling_flags, now.handling_flags)) {
    changes.push({ fact: 'handling', was: was.handling_flags, now: now.handling_flags });
  }
  return changes;
}

/** What the rules need of a visit that was chosen: its key, the size it was chosen with and the parcels held, each with the facts it was chosen with. The page's `PickedVisit` is one. */
export interface ChosenVisit {
  readonly key: string;
  readonly size: number;
  readonly parcels: readonly (ParcelFacts & {
    readonly order_id: string;
    readonly order_code: string;
  })[];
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
  /** A parcel of the visit is not what the officer chose it as: a fact the run is planned on was corrected, whatever the key and the size say. */
  | {
      readonly kind: 'facts';
      readonly parcels: readonly {
        readonly orderId: string;
        readonly code: string;
        readonly changes: readonly FactChange[];
      }[];
    }
  /** The rows under the visit's key give a size other than the one it was chosen with. */
  | { readonly kind: 'resized'; readonly now: number; readonly chosenWith: number }
  /** Parcels the officer did not choose are under the visit's key now, and they are not the rest of an unfinished visit. */
  | { readonly kind: 'joined'; readonly orderIds: readonly string[] }
  /**
   * **The API refused a save of the visit because a parcel of it changed after it was chosen** (`parcel_changed`, Batch 12, finding F): the page cannot see such a change (the revision is opaque, and a number
   * corrected on a parcel shows nothing), so the API's word is what tells it, by the parcels it named.
   */
  | { readonly kind: 'revised'; readonly orderIds: readonly string[] };

/** How much of the pool a read covered: what a parcel's absence from it can prove. */
export interface PoolRead {
  /** Every page was read, and none is being read now. */
  readonly complete: boolean;
  /** The zone the read was narrowed to, if any: a parcel of another zone could not have been in it. */
  readonly zoneId: string | undefined;
  /** The place the read was narrowed to, if any: a parcel's place is not held by the draft, so such a read proves nothing. */
  readonly locality: string | undefined;
}

/** A parcel as the pool last listed it: the key and the size of its visit, and its facts. */
export interface Sighting {
  readonly kind: 'listed';
  readonly order_id: string;
  readonly key: string;
  readonly size: number;
  readonly facts: ParcelFacts;
}

/** A parcel a read proved gone from the pool, with the zone it was last known in. */
export interface Absence {
  readonly kind: 'gone';
  readonly order_id: string;
  readonly zone_id: string;
}

export type Seen = Sighting | Absence;

/**
 * **What the pool last said of each parcel a draft cares about**, by the parcel: the parcels its visits hold, and the parcels it saw under a key of one of its visits (a parcel that joined). A draft keeps
 * these with its visits, so that a read that does not speak of a parcel leaves what was known of it. They are the judged words of the pool, never a number in full.
 */
export type Sightings = ReadonlyMap<string, Seen>;

export const NO_SIGHTINGS: Sightings = new Map();

export interface PoolEvidence {
  /** Every row of every page read so far. */
  readonly rows: readonly PoolOrderView[];
  readonly read: PoolRead;
  /** The parcels a run saved in this visit holds, with the run's code. */
  readonly taken: ReadonlyMap<string, string>;
  /** What the draft knew of its parcels before this read: what the read does not speak for is as it was. Without it the read is all the draft knows. */
  readonly seen?: Sightings;
  /** The parcels the API refused as changed since they were chosen (`Draft.revised`): a read does not clear them. */
  readonly revised?: ReadonlySet<string>;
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

/** A parcel as a row of the pool lists it. */
export const sightingOf = (row: PoolOrderView): Sighting => ({
  kind: 'listed',
  order_id: row.order_id,
  key: row.visit_key,
  size: row.visit_size,
  facts: factsOf(row),
});

/** The parcels of a visit as it was chosen: what the officer saw of each, with the key and the size of the visit. A draft starts what it knows of a visit with it. */
export function sightingsOfVisit(visit: ChosenVisit): readonly Sighting[] {
  return visit.parcels.map((parcel): Sighting => ({
    kind: 'listed',
    order_id: parcel.order_id,
    key: visit.key,
    size: visit.size,
    facts: {
      recipient_name: parcel.recipient_name,
      address: parcel.address,
      landmark: parcel.landmark,
      note: parcel.note,
      zone_id: parcel.zone_id,
      zone_name: parcel.zone_name,
      committed_date: parcel.committed_date,
      size_class: parcel.size_class,
      handling_flags: parcel.handling_flags,
    },
  }));
}

const sameFacts = (a: ParcelFacts, b: ParcelFacts): boolean =>
  a.recipient_name === b.recipient_name &&
  a.address === b.address &&
  a.landmark === b.landmark &&
  a.note === b.note &&
  a.zone_id === b.zone_id &&
  a.zone_name === b.zone_name &&
  a.committed_date === b.committed_date &&
  a.size_class === b.size_class &&
  a.handling_flags.length === b.handling_flags.length &&
  a.handling_flags.every((flag, index) => flag === b.handling_flags[index]);

const sameSeen = (a: Seen, b: Seen): boolean => {
  if (a.kind === 'gone') return b.kind === 'gone' && a.zone_id === b.zone_id;
  return b.kind === 'listed' && a.key === b.key && a.size === b.size && sameFacts(a.facts, b.facts);
};

const NONE_REVISED: ReadonlySet<string> = new Set();

const sameSightings = (a: Sightings, b: Sightings): boolean =>
  a.size === b.size &&
  [...b].every(([id, seen]) => {
    const earlier = a.get(id);
    return earlier !== undefined && sameSeen(earlier, seen);
  });

/** The zone a parcel was last known in: where it was last listed, or where it was proved gone from, or the zone it was chosen in. A read of this zone is the one that can prove it gone. */
const lastZoneOf = (seen: Seen | undefined, chosenIn: string): string =>
  seen === undefined ? chosenIn : seen.kind === 'listed' ? seen.facts.zone_id : seen.zone_id;

/**
 * What the draft knows of its parcels after a read: **the read's word for each parcel it speaks for, and what the draft knew for every other**. The parcels cared about are those of the visits (held) and
 * those seen under a key of one of them (a parcel that joined). A parcel the read lists is what it lists; a held parcel the read does not list, from a read whole and narrowed by nothing that could hide it
 * (the zone the parcel was last known in), is gone; a parcel the read does not speak for is as it was. The same memory is given back when nothing changed.
 */
export function sightingsAfter(
  visits: readonly ChosenVisit[],
  evidence: Pick<PoolEvidence, 'rows' | 'read' | 'seen'>,
): Sightings {
  const previous = evidence.seen ?? NO_SIGHTINGS;
  const rows = distinct(evidence.rows);
  const listed = indexOf(rows);
  const held = new Map(
    visits.flatMap((visit) => visit.parcels.map((parcel) => [parcel.order_id, parcel] as const)),
  );
  const keys = new Set(visits.map((visit) => visit.key));
  const next = new Map<string, Seen>();

  // What the draft knew, of what it still cares about.
  for (const [id, seen] of previous) {
    if (held.has(id) || (seen.kind === 'listed' && keys.has(seen.key))) next.set(id, seen);
  }
  // What this read lists: the pool says what each is now. A parcel it lists that the draft does not care about is no longer what the draft knew it as.
  for (const row of rows) {
    if (held.has(row.order_id) || keys.has(row.visit_key)) next.set(row.order_id, sightingOf(row));
    else next.delete(row.order_id);
  }
  // What this read proves: a parcel it does not list, from a whole read of the zone it was last known in, is not in the pool. A held parcel is gone; another is not under a key of the draft's any more.
  for (const [id, seen] of [...next]) {
    if (seen.kind === 'gone' || listed.has(id)) continue;
    if (!provesAbsence(evidence.read, seen.facts.zone_id)) continue;
    if (held.has(id)) next.set(id, { kind: 'gone', order_id: id, zone_id: seen.facts.zone_id });
    else next.delete(id);
  }
  // A held parcel the draft knows nothing of (a draft made by hand): the zone it was chosen in is the zone a whole read proves it gone from.
  for (const [id, parcel] of held) {
    if (next.has(id) || listed.has(id) || !provesAbsence(evidence.read, parcel.zone_id)) continue;
    next.set(id, { kind: 'gone', order_id: id, zone_id: parcel.zone_id });
  }
  return sameSightings(previous, next) ? previous : next;
}

/** What a draft knows after a visit was chosen or chosen again: the parcels of the visits it holds and the parcels seen under their keys, and nothing of a visit that left. */
export function sightingsKept(visits: readonly ChosenVisit[], seen: Sightings): Sightings {
  const held = new Set(visits.flatMap((visit) => visit.parcels.map((parcel) => parcel.order_id)));
  const keys = new Set(visits.map((visit) => visit.key));
  const kept = new Map(
    [...seen].filter(
      ([id, each]) => held.has(id) || (each.kind === 'listed' && keys.has(each.key)),
    ),
  );
  return sameSightings(seen, kept) ? seen : kept;
}

/**
 * What a draft knows after the officer chose a visit again as the pool has it now: the parcels of the visits it holds, as they are chosen, and nothing of a parcel it does not hold (what the pool said of one
 * that joined the visit is answered by the choice: the visit now holds every parcel under its key that was read).
 */
export function sightingsAfterChoosing(
  visits: readonly ChosenVisit[],
  seen: Sightings,
  chosen: ChosenVisit,
): Sightings {
  const held = new Set(visits.flatMap((visit) => visit.parcels.map((parcel) => parcel.order_id)));
  const kept = new Map([...seen].filter(([id]) => held.has(id)));
  for (const sighting of sightingsOfVisit(chosen)) kept.set(sighting.order_id, sighting);
  return kept;
}

/** What a draft knows after a visit was chosen: what it knew, and the parcels of the visit as they were chosen. */
export function sightingsWith(seen: Sightings, visit: ChosenVisit): Sightings {
  const next = new Map(seen);
  for (const sighting of sightingsOfVisit(visit)) next.set(sighting.order_id, sighting);
  return next;
}

/** What the rules judge a visit by: the draft's memory of its parcels after this read, the rows this read lists (by parcel), and what this session saved. */
interface Judged {
  readonly seen: Sightings;
  readonly current: ReadonlyMap<string, PoolOrderView>;
  readonly read: PoolRead;
  readonly taken: ReadonlyMap<string, string>;
  readonly revised: ReadonlySet<string>;
}

/** What the rows and the memory say of the size and the members of a visit's key. */
function sizeChangesOf(visit: ChosenVisit, seen: Sightings): VisitChange[] {
  const under = [...seen.values()].filter(
    (each): each is Sighting => each.kind === 'listed' && each.key === visit.key,
  );
  const differing = under.find((each) => each.size !== visit.size);
  if (differing !== undefined) {
    return [{ kind: 'resized', now: differing.size, chosenWith: visit.size }];
  }
  const held = new Set(visit.parcels.map((parcel) => parcel.order_id));
  const others = under.filter((each) => !held.has(each.order_id));
  if (others.length === 0) return [];
  // The later pages of the same visit: it is not whole, its size is as it was chosen, and the parcels that came fit within it.
  if (visit.parcels.length < visit.size && visit.parcels.length + others.length <= visit.size) {
    return [];
  }
  return [{ kind: 'joined', orderIds: others.map((each) => each.order_id) }];
}

/**
 * The parcels of a visit that are not what the officer chose them as, each with what changed of it. **A parcel that is in the visit's key**: one that left the visit is told as having moved, and what it is
 * now is the other visit's to tell.
 */
function factChangesOfVisit(visit: ChosenVisit, seen: Sightings): VisitChange[] {
  const parcels = visit.parcels.flatMap((parcel) => {
    const each = seen.get(parcel.order_id);
    if (each?.kind !== 'listed' || each.key !== visit.key) return [];
    const changes = factChangesOf(parcel, each.facts);
    return changes.length === 0
      ? []
      : [{ orderId: parcel.order_id, code: parcel.order_code, changes }];
  });
  return parcels.length === 0 ? [] : [{ kind: 'facts', parcels }];
}

/**
 * How a chosen visit differs from what the pool says now, in the order the page tells it: a parcel a run holds, a parcel gone, a parcel in another visit, a parcel corrected, the size, parcels that joined.
 * **Nothing is changed in the visit and nothing is merged**: this only says. A change that is told once is not told again (a parcel on a run is not also gone from the pool).
 */
export function visitChangesOf(visit: ChosenVisit, evidence: PoolEvidence): readonly VisitChange[] {
  const rows = distinct(evidence.rows);
  const seen = sightingsAfter([visit], { ...evidence, rows });
  return changesIn(visit, {
    seen,
    current: indexOf(rows),
    read: evidence.read,
    taken: evidence.taken,
    revised: evidence.revised ?? NONE_REVISED,
  });
}

/** `visitChangesOf` over what a draft's every visit is judged by, so that the pool is read through once and not once for each visit. */
function changesIn(visit: ChosenVisit, judged: Judged): VisitChange[] {
  const { seen, current, taken } = judged;
  const changes: VisitChange[] = [];

  // The pool says the parcel is not available, and this session knows why: a run it saved holds it. A parcel the pool lists again (the run was cancelled) is the pool's to say, and is no longer told.
  const onRuns = visit.parcels.flatMap((parcel) => {
    const run = taken.get(parcel.order_id);
    return run === undefined || current.has(parcel.order_id)
      ? []
      : [{ orderId: parcel.order_id, run }];
  });
  if (onRuns.length > 0) changes.push({ kind: 'taken', parcels: onRuns });
  const onRunIds = new Set(onRuns.map((parcel) => parcel.orderId));

  const gone = visit.parcels.filter(
    (parcel) => seen.get(parcel.order_id)?.kind === 'gone' && !onRunIds.has(parcel.order_id),
  );
  if (gone.length > 0)
    changes.push({ kind: 'gone', orderIds: gone.map((parcel) => parcel.order_id) });

  const moved = visit.parcels.filter((parcel) => {
    const each = seen.get(parcel.order_id);
    return each?.kind === 'listed' && each.key !== visit.key;
  });
  if (moved.length > 0) {
    changes.push({ kind: 'moved', orderIds: moved.map((parcel) => parcel.order_id) });
  }

  changes.push(...factChangesOfVisit(visit, seen), ...sizeChangesOf(visit, seen));

  // The API's own word (`parcel_changed`), for what the page cannot see: it stands until the visit is chosen again or taken out.
  const revised = visit.parcels.filter((parcel) => judged.revised.has(parcel.order_id));
  if (revised.length > 0) {
    changes.push({ kind: 'revised', orderIds: revised.map((parcel) => parcel.order_id) });
  }
  return changes;
}

/**
 * The rows a visit takes in on its own: **the later pages of the same visit**. Only a visit that is not whole takes any, only while nothing about it has changed (a held parcel in another visit, a parcel
 * corrected, the size under the key, a parcel a run holds), and only the parcels of its key that fit within the size it was chosen with. Anything else is a change (`visitChangesOf`) and is never merged.
 * `seen` is what the draft knew before these rows.
 */
export function growthOf(
  visit: ChosenVisit,
  rows: readonly PoolOrderView[],
  taken: ReadonlyMap<string, string>,
  seen?: Sightings,
  revised?: ReadonlySet<string>,
): readonly PoolOrderView[] {
  if (visit.parcels.length >= visit.size) return [];
  const evidence: PoolEvidence = {
    rows,
    read: NOTHING_PROVED,
    taken,
    ...(seen === undefined ? {} : { seen }),
    ...(revised === undefined ? {} : { revised }),
  };
  if (visitChangesOf(visit, evidence).length > 0) return [];
  const held = new Set(visit.parcels.map((parcel) => parcel.order_id));
  return distinct(rows).filter((row) => row.visit_key === visit.key && !held.has(row.order_id));
}

/**
 * The visit as the pool has it now, to choose it from again: the rows under its key; where none carries its key (it was regrouped), the visit that all its parcels still read now share. Nothing when there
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
  /**
   * **The read in hand is complete for the visit**: it speaks for every parcel the visit holds (it lists the parcel, it proves it gone, or a run this session saved holds it). Where it is not, a visit that
   * cannot be chosen again is not in what is shown, and showing every zone and place is the way to see it; where it is, nothing of the visit is left in the pool.
   */
  readonly complete: boolean;
}

/** Whether the read in hand speaks for every parcel of the visit: the rule of a read that is complete for a visit. */
function completeFor(visit: ChosenVisit, judged: Judged): boolean {
  return visit.parcels.every(
    (parcel) =>
      judged.current.has(parcel.order_id) ||
      judged.taken.has(parcel.order_id) ||
      provesAbsence(judged.read, lastZoneOf(judged.seen.get(parcel.order_id), parcel.zone_id)),
  );
}

/**
 * The visits of a draft that changed, by their key, in their order. The ones that did not are not in it. **The read in hand says only what it speaks for**: what the draft knew of the rest (`evidence.seen`)
 * stands, so that a visit told as changed is told until a read that speaks for it says otherwise, and not until the pool is read for something else.
 */
export function changedVisitsOf(
  visits: readonly ChosenVisit[],
  evidence: PoolEvidence,
): ReadonlyMap<string, ChangedVisit> {
  const changed = new Map<string, ChangedVisit>();
  const rows = distinct(evidence.rows);
  const current = indexOf(rows);
  const judged: Judged = {
    seen: sightingsAfter(visits, { ...evidence, rows }),
    current,
    read: evidence.read,
    taken: evidence.taken,
    revised: evidence.revised ?? NONE_REVISED,
  };
  for (const visit of visits) {
    const changes = changesIn(visit, judged);
    if (changes.length === 0) continue;
    changed.set(visit.key, {
      changes,
      canChooseAgain: currentIn(visit, rows, current).length > 0,
      complete: completeFor(visit, judged),
    });
  }
  return changed;
}
