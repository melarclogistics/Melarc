import { useCallback, useMemo, useSyncExternalStore } from 'react';

import type {
  PoolConfirmationState,
  PoolOrderView,
} from '../../../../platform/dispatch/planning-shape';
import {
  factsOf,
  growthOf,
  NO_SIGHTINGS,
  sightingsAfter,
  sightingsAfterChoosing,
  sightingsKept,
  sightingsWith,
  type ParcelFacts,
  type PoolRead,
  type Sightings,
} from './visit-changes';

/**
 * The runs an officer is building and has not saved (SLICE-002, E3; Round 6 §6.1): **in the application's memory and nowhere else**: not the address, not a storage, not the server, so a reload, another tab and
 * another session start with none. Each draft keeps its own visits (in the order its stops will take), its own filters, its own reason and the place the officer was at, and **they are isolated by session, hub and
 * day**: a choice made for one hub is never offered to another (a run is for one hub), and a draft made under one session is gone when another signs in. Nothing here is a record: a draft reserves nothing, and
 * only a save does (`createDeliveryRun`).
 */

/**
 * What is kept of a parcel once it is chosen: enough to name it in the load and to send it, **and the facts the officer saw when they chose it** (`ParcelFacts`: who it is for, where it goes, the day, its size
 * and its handling), which a later read of the pool is compared with. All of it is the judged words of the pool, in which a number typed into a name, an address, a landmark or a note is masked, and nothing
 * of the recipient's number.
 */
export interface PickedParcel extends ParcelFacts {
  readonly order_id: string;
  readonly order_code: string;
  readonly priority_level: number;
  readonly confirmation_state: PoolConfirmationState;
  /** A routing port's suggestion, where one suggested. */
  readonly suggested_position: number | null;
  /**
   * **The revision the pool gave this parcel when the officer chose it** (Batch 12, finding F): opaque, kept with the facts it was chosen on and sent back as it was at the save (`reviewed`), so that a change
   * the officer never saw is one the API refuses. It is **never the latest read's** (a read changes what the draft knows of a parcel and never what the officer chose), and the page never reads it or compares it.
   */
  readonly revision: string;
}

/** A visit chosen **whole**: the server's key and the size it gave, and every parcel of it read so far. It is complete when the parcels read are the size. */
export interface PickedVisit {
  readonly key: string;
  readonly size: number;
  readonly zone_id: string;
  readonly zone_name: string;
  readonly parcels: readonly PickedParcel[];
}

export interface Draft {
  /** A local name for the draft: it is no record's identifier and goes nowhere. */
  readonly id: string;
  readonly label: string;
  /** The visits chosen, in the order the stops will take. */
  readonly visits: readonly PickedVisit[];
  readonly zoneId: string | undefined;
  readonly locality: string | undefined;
  /** What the officer said of leaving a higher-priority parcel of a zone in the pool. */
  readonly reason: string;
  /**
   * **What the pool last said of the parcels of this draft's visits, kept with the draft** (Batch 11, finding 05): a read of the pool changes what is known of the parcels it speaks for and leaves the rest as
   * it was, so that a visit told as changed stays told through a read for another zone, a page not read or a search, until a read that speaks for it says otherwise or the officer chooses it again or takes it out.
   */
  readonly seen: Sightings;
  /**
   * **The parcels the API refused as changed since the officer chose them** (`parcel_changed`, Batch 12, finding F), by the order, held with the draft: the page cannot see such a change (the revision is opaque), so the
   * API's word is what tells the visit as changed. A read does not clear it; choosing the visit again, which takes the revision of that moment, or taking it out, does.
   */
  readonly revised: ReadonlySet<string>;
}

/** What one hub and day hold: the drafts, which is open, and what the pool read so far has shown of its zones. */
export interface ScopeState {
  readonly drafts: readonly Draft[];
  readonly activeId: string;
  readonly counter: number;
  /** Zones (id and name) and localities of the parcels read for this hub and day, so that the filters can offer every one seen even when one filter narrows the pool. */
  readonly zones: ReadonlyMap<string, string>;
  readonly localities: readonly string[];
  /** Parcels a save reserved in this visit, with the code of the run that holds them: the other drafts flag them as taken. */
  readonly taken: ReadonlyMap<string, string>;
}

const newDraftOf = (number: number): Draft => ({
  id: `draft-${String(number)}`,
  label: `Run ${String(number)}`,
  visits: [],
  zoneId: undefined,
  locality: undefined,
  reason: '',
  seen: NO_SIGHTINGS,
  revised: new Set<string>(),
});

const initialScope = (): ScopeState => ({
  drafts: [newDraftOf(1)],
  activeId: 'draft-1',
  counter: 1,
  zones: new Map(),
  localities: [],
  taken: new Map(),
});

export const parcelOf = (order: PoolOrderView): PickedParcel => ({
  order_id: order.order_id,
  order_code: order.card.order_code,
  ...factsOf(order),
  priority_level: order.priority.level,
  confirmation_state: order.confirmation_state,
  suggested_position: order.suggested_position ?? null,
  revision: order.revision,
});

/** The visit of the parcels read so far under one key, as the officer chooses it. */
export function visitOf(orders: readonly PoolOrderView[]): PickedVisit | undefined {
  const [first] = orders;
  if (first === undefined) return undefined;
  return {
    key: first.visit_key,
    size: first.visit_size,
    zone_id: first.zone.id,
    zone_name: first.zone.name,
    parcels: orders.map(parcelOf),
  };
}

/** The parcels the API refused as changed, without the parcels of the visits that are chosen again or leave: what is chosen again is as the pool has it now, and what left is no longer the draft's. */
function revisedWithout(
  revised: ReadonlySet<string>,
  visits: readonly PickedVisit[],
): ReadonlySet<string> {
  const gone = new Set(visits.flatMap((visit) => visit.parcels.map((parcel) => parcel.order_id)));
  const kept = [...revised].filter((id) => !gone.has(id));
  return kept.length === revised.size ? revised : new Set(kept);
}

export const isComplete = (visit: PickedVisit): boolean => visit.parcels.length >= visit.size;

export const parcelCount = (draft: Draft): number =>
  draft.visits.reduce((total, visit) => total + visit.parcels.length, 0);

/** The orders of a draft in the order the stops will take: each visit's parcels together, the visits in their order. */
export const orderIdsOf = (draft: Draft): readonly string[] =>
  draft.visits.flatMap((visit) => visit.parcels.map((parcel) => parcel.order_id));

type Listener = () => void;

/** The store of the drafts. One for the application, bound to one session: another session finds it empty. */
export class PlanningDrafts {
  #session: string | undefined;
  readonly #scopes = new Map<string, ScopeState>();
  readonly #listeners = new Set<Listener>();
  /** How far down the page the officer was when they left each draft: a place, which changes nothing that is drawn, so it is kept apart from the state. */
  readonly #scrolls = new Map<string, number>();
  /** What every call of `get` for a scope gives until the scope changes: one object, so that a render and the next see the same. */
  #dirty = false;

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #emit(): void {
    this.#dirty = [...this.#scopes.values()].some((scope) =>
      scope.drafts.some((draft) => draft.visits.length > 0),
    );
    for (const listener of this.#listeners) listener();
  }

  /** Tells the store whose it is: another session than the one it holds finds nothing, and the earlier one's drafts are gone. */
  bind(session: string | undefined): void {
    if (session === this.#session) return;
    this.#session = session;
    // Nobody under the earlier session is left to be told (the session boundary has taken its screens away), and this is asked while a screen renders.
    this.#scopes.clear();
    this.#scrolls.clear();
    this.#dirty = false;
  }

  clear(): void {
    this.#scopes.clear();
    this.#scrolls.clear();
    this.#session = undefined;
    this.#emit();
  }

  /** Whether any draft holds a choice that was not saved: leaving the planning screens then asks first. */
  get unsaved(): boolean {
    return this.#dirty;
  }

  get = (key: string): ScopeState => {
    const held = this.#scopes.get(key);
    if (held !== undefined) return held;
    // The first read of a scope makes its first draft; the same object is given until an act changes it, so a render and the next one agree.
    const made = initialScope();
    this.#scopes.set(key, made);
    return made;
  };

  #set(key: string, next: ScopeState): void {
    this.#scopes.set(key, next);
    this.#emit();
  }

  #updateActive(key: string, change: (draft: Draft) => Draft): void {
    const scope = this.get(key);
    this.#set(key, {
      ...scope,
      drafts: scope.drafts.map((draft) => (draft.id === scope.activeId ? change(draft) : draft)),
    });
  }

  newDraft(key: string): void {
    const scope = this.get(key);
    const counter = scope.counter + 1;
    const draft = newDraftOf(counter);
    this.#set(key, { ...scope, drafts: [...scope.drafts, draft], activeId: draft.id, counter });
  }

  switchTo(key: string, id: string): void {
    const scope = this.get(key);
    if (scope.activeId === id || !scope.drafts.some((draft) => draft.id === id)) return;
    this.#set(key, { ...scope, activeId: id });
  }

  /**
   * Chooses a visit whole: put last in the order. **A visit chosen already is left as it is**: what it holds is what the officer chose, and it changes only by the officer's own act (`replaceVisit`, which
   * chooses it again as the pool has it now), never by being chosen a second time from another place.
   */
  pickVisit(key: string, visit: PickedVisit): void {
    this.#updateActive(key, (draft) =>
      draft.visits.some((each) => each.key === visit.key)
        ? draft
        : {
            ...draft,
            visits: [...draft.visits, visit],
            // What the draft knows of the visit starts with what the officer saw of it.
            seen: sightingsWith(draft.seen, visit),
          },
    );
  }

  /**
   * Gives each visit chosen the parcels of it that a later page of the pool has now shown, so that a visit chosen across pages is whole: **the later pages of the same visit and nothing else**
   * (`growthOf`). A visit that changed (a parcel of it in another visit, a size other than the one it was chosen with, a parcel that joined it after it was whole, a parcel a saved run holds) takes in
   * nothing and adopts no size: the page tells the officer what changed and the officer chooses it again or takes it out.
   */
  addMembers(key: string, orders: readonly PoolOrderView[]): void {
    const scope = this.get(key);
    const draft = scope.drafts.find((each) => each.id === scope.activeId);
    if (draft === undefined || draft.visits.length === 0) return;
    const visits = draft.visits.map((visit) => {
      const more = growthOf(visit, orders, scope.taken, draft.seen, draft.revised);
      return more.length === 0
        ? visit
        : { ...visit, parcels: [...visit.parcels, ...more.map(parcelOf)] };
    });
    if (visits.some((visit, index) => visit !== draft.visits[index])) {
      this.#updateActive(key, (current) => ({ ...current, visits }));
    }
  }

  /**
   * The officer chose a changed visit again as the pool has it now: it takes the place of the held one (the order of the stops and the rest of the draft, its reason among it, stay as they are). A visit
   * chosen already under the new key (the held one was regrouped into it) is not chosen twice: the new one takes the held one's place and the other goes. **This is the act that reconciles a visit**: what
   * the draft remembers of its parcels (the facts the officer saw) and what it knows of what the pool said are both the pool's as it is now, and what was told of the visit before goes with it.
   */
  replaceVisit(key: string, heldKey: string, visit: PickedVisit): void {
    this.#updateActive(key, (draft) => {
      if (!draft.visits.some((each) => each.key === heldKey)) return draft;
      const visits = draft.visits.flatMap((each) => {
        if (each.key === heldKey) return [visit];
        return each.key === visit.key ? [] : [each];
      });
      return {
        ...draft,
        visits,
        seen: sightingsAfterChoosing(visits, draft.seen, visit),
        // What the API said of the visit that was held, and of one that this choice put aside, is answered by the choice: the new visit holds the parcels as the pool has them now.
        revised: revisedWithout(draft.revised, [
          ...draft.visits.filter((each) => each.key === heldKey || each.key === visit.key),
          visit,
        ]),
      };
    });
  }

  dropVisit(key: string, visitKey: string): void {
    this.#updateActive(key, (draft) => {
      const visits = draft.visits.filter((visit) => visit.key !== visitKey);
      return {
        ...draft,
        visits,
        seen: sightingsKept(visits, draft.seen),
        revised: revisedWithout(
          draft.revised,
          draft.visits.filter((visit) => visit.key === visitKey),
        ),
      };
    });
  }

  /**
   * What the pool said when it was read, for the open draft: **it changes what the draft knows of the parcels the read speaks for and leaves the rest as it was** (`sightingsAfter`): a read for another zone,
   * a page not read or a place does not take back what was told of a visit, and a read whole of the zone says a parcel is gone. Nothing is set, and nobody is told, when nothing changed.
   */
  noteRead(key: string, rows: readonly PoolOrderView[], read: PoolRead): void {
    const scope = this.get(key);
    const draft = scope.drafts.find((each) => each.id === scope.activeId);
    if (draft === undefined) return;
    const seen = sightingsAfter(draft.visits, { rows, read, seen: draft.seen });
    if (seen === draft.seen) return;
    this.#updateActive(key, (current) => ({ ...current, seen }));
  }

  /**
   * **The API refused a save as changed since the officer chose it** (`parcel_changed`, Batch 12, finding F), and named these parcels: the draft that was saved holds them as told (only the parcels it holds), so that
   * their visits are told as changed until the officer chooses them again or takes them out. Nothing is set, and nobody is told, when nothing is new.
   */
  noteRevised(key: string, draftId: string, orderIds: readonly string[]): void {
    const scope = this.get(key);
    const draft = scope.drafts.find((each) => each.id === draftId);
    if (draft === undefined) return;
    const held = new Set(
      draft.visits.flatMap((visit) => visit.parcels.map((parcel) => parcel.order_id)),
    );
    const added = orderIds.filter((id) => held.has(id) && !draft.revised.has(id));
    if (added.length === 0) return;
    this.#set(key, {
      ...scope,
      drafts: scope.drafts.map((each) =>
        each.id === draftId ? { ...each, revised: new Set([...each.revised, ...added]) } : each,
      ),
    });
  }

  /** Moves a visit one place earlier (`-1`) or later (`1`) in the order the stops will take. */
  moveVisit(key: string, visitKey: string, by: -1 | 1): void {
    this.#updateActive(key, (draft) => {
      const at = draft.visits.findIndex((visit) => visit.key === visitKey);
      const to = at + by;
      if (at < 0 || to < 0 || to >= draft.visits.length) return draft;
      const visits = [...draft.visits];
      const [moved] = visits.splice(at, 1);
      if (moved === undefined) return draft;
      visits.splice(to, 0, moved);
      return { ...draft, visits };
    });
  }

  /** Orders the visits by the place a routing port suggested for them where it suggested one; a visit it did not place keeps its place after the placed ones. */
  followSuggestions(key: string): void {
    this.#updateActive(key, (draft) => {
      const place = (visit: PickedVisit): number =>
        Math.min(
          ...visit.parcels.map((parcel) => parcel.suggested_position ?? Number.POSITIVE_INFINITY),
        );
      const visits = draft.visits
        .map((visit, index) => ({ visit, index, place: place(visit) }))
        .toSorted((a, b) => (a.place === b.place ? a.index - b.index : a.place - b.place))
        .map((entry) => entry.visit);
      return { ...draft, visits };
    });
  }

  setFilters(
    key: string,
    filters: { readonly zoneId?: string | undefined; readonly locality?: string | undefined },
  ): void {
    this.#updateActive(key, (draft) => ({
      ...draft,
      zoneId: filters.zoneId,
      locality: filters.locality,
    }));
  }

  setReason(key: string, reason: string): void {
    this.#updateActive(key, (draft) => ({ ...draft, reason }));
  }

  rememberScroll(key: string, id: string, scrollY: number): void {
    this.#scrolls.set(`${key}|${id}`, scrollY);
  }

  scrollOf(key: string, id: string): number {
    return this.#scrolls.get(`${key}|${id}`) ?? 0;
  }

  /** Remembers the zones and localities of the parcels read, for the filters. */
  rememberPool(key: string, orders: readonly PoolOrderView[]): void {
    const scope = this.get(key);
    const zones = new Map(scope.zones);
    const localities = new Set(scope.localities);
    for (const order of orders) {
      zones.set(order.zone.id, order.zone.name);
      if (order.zone.locality !== null) localities.add(order.zone.locality);
    }
    if (zones.size === scope.zones.size && localities.size === scope.localities.length) return;
    this.#set(key, {
      ...scope,
      zones,
      localities: [...localities].toSorted((a, b) => a.localeCompare(b)),
    });
  }

  /** A draft was saved (it is a run now): it goes, and its parcels are marked as taken in the others. */
  saved(key: string, id: string, orderIds: readonly string[], runCode: string): void {
    const scope = this.get(key);
    const rest = scope.drafts.filter((draft) => draft.id !== id);
    const taken = new Map(scope.taken);
    for (const orderId of orderIds) taken.set(orderId, runCode);
    const drafts = rest.length === 0 ? [newDraftOf(scope.counter + 1)] : rest;
    const counter = rest.length === 0 ? scope.counter + 1 : scope.counter;
    this.#set(key, {
      ...scope,
      drafts,
      counter,
      taken,
      activeId: scope.activeId === id ? (drafts[0]?.id ?? scope.activeId) : scope.activeId,
    });
  }

  /** The officer let a draft go: with what was chosen in it. */
  discard(key: string, id: string): void {
    const scope = this.get(key);
    const rest = scope.drafts.filter((draft) => draft.id !== id);
    const drafts = rest.length === 0 ? [newDraftOf(scope.counter + 1)] : rest;
    const counter = rest.length === 0 ? scope.counter + 1 : scope.counter;
    this.#set(key, {
      ...scope,
      drafts,
      counter,
      activeId: scope.activeId === id ? (drafts[0]?.id ?? scope.activeId) : scope.activeId,
    });
  }
}

/** The application's one store of drafts. A test lets go of it with `clearPlanningDrafts`. */
const store = new PlanningDrafts();

export function clearPlanningDrafts(): void {
  store.clear();
}

/** Whether any draft holds a choice that was not saved. */
export function useUnsavedDrafts(): boolean {
  return useSyncExternalStore(store.subscribe, () => store.unsaved);
}

export interface PlanningScope {
  readonly state: ScopeState;
  readonly active: Draft;
  readonly drafts: PlanningDrafts;
}

/** The drafts of one hub and day for one session, with the one that is open. */
export function usePlanningScope(
  session: string,
  hubId: string | undefined,
  day: string,
): PlanningScope {
  store.bind(session);
  const key = `${hubId ?? ''}|${day}`;
  const state = useSyncExternalStore(
    store.subscribe,
    useCallback(() => store.get(key), [key]),
  );
  const active = state.drafts.find((draft) => draft.id === state.activeId) ?? state.drafts[0];
  return useMemo(() => {
    if (active === undefined) throw new Error('A scope always holds a draft.');
    return { state, active, drafts: store };
  }, [state, active]);
}

/** The key a scope is held under, for the calls that name it. */
export const scopeKeyOf = (hubId: string | undefined, day: string): string =>
  `${hubId ?? ''}|${day}`;
