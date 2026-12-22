/**
 * The ready pool's priority, visits and pages (SLICE-002, task C1; openapi.yaml `listReadyPool`; the owner's rounds R2 §2.6 and R3 §3.1; D-02-39).
 * Pure: it is handed the facts the database's reader gave and the cards, and derives. **Nothing here is stored and nothing is a rule**: the rank is a
 * recommendation Ops may depart from with a recorded reason, and a visit is what the pool groups by at the moment of the reading.
 */

import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';

/** The facts a priority is derived from. */
export interface RankFacts {
  /** The reason of the commitment in force, where it has been revised. */
  readonly change_reason_code: string | null;
  readonly commitment_sequence: number;
  /** The price in force carries a corridor's off-day fee. */
  readonly off_day_premium: boolean;
  /** Today is a batch day of the destination's corridor. */
  readonly batch_day: boolean;
}

export type PriorityFact = 'overdue_recovery' | 'premium' | 'batch_day' | 'postponed';

/**
 * The level of R2 §2.6 a parcel stands at (2 overdue recovery, 4 premium due today, 5 batch due today, 6 postponed now due, 7 other due today) and
 * the facts that made it. **Level 1** (repeated failures of ours, escalated: no miss ledger exists), **3** (a special commitment: none is recorded;
 * the strict window of R2 §2.6 is withdrawn, the Product Owner, 16 December 2026: Melarc offers no time slots) and **8** (a conditional parcel:
 * B6) have no source today and are never guessed.
 */
export interface Priority {
  readonly level: 2 | 4 | 5 | 6 | 7;
  readonly facts: readonly PriorityFact[];
}

export function priorityOf(subject: RankFacts): Priority {
  const facts: PriorityFact[] = [];
  if (subject.change_reason_code === 'MELARC_DELAY') facts.push('overdue_recovery');
  if (subject.off_day_premium) facts.push('premium');
  if (subject.batch_day) facts.push('batch_day');
  if (subject.commitment_sequence > 1) facts.push('postponed');
  const level = facts.includes('overdue_recovery')
    ? 2
    : facts.includes('premium')
      ? 4
      : facts.includes('batch_day')
        ? 5
        : facts.includes('postponed')
          ? 6
          : 7;
  return { level, facts };
}

export interface VisitSubject {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly recipient_name: string;
  readonly recipient_phone: string;
  readonly zone_name: string;
  readonly address: string;
  readonly landmark: string | null;
}

export interface Visit {
  /** The lowest order of the visit: opaque, and nothing of the recipient. */
  readonly key: string;
  readonly size: number;
}

const normal = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The visits of a set of parcels (D-02-39): the same hub, the same recipient (name **and** number) and the same place in force (zone, address and
 * landmark). **A telephone number alone makes no visit.** Each order stays its own stop, payment and outcome.
 */
export function visitsOf(subjects: readonly VisitSubject[]): ReadonlyMap<string, Visit> {
  const groups = new Map<string, string[]>();
  for (const subject of subjects) {
    const at = JSON.stringify([
      subject.responsible_hub_id,
      normal(subject.recipient_name),
      subject.recipient_phone.trim(),
      normal(subject.zone_name),
      normal(subject.address),
      normal(subject.landmark ?? ''),
    ]);
    const group = groups.get(at);
    if (group === undefined) groups.set(at, [subject.order_id]);
    else group.push(subject.order_id);
  }
  const visits = new Map<string, Visit>();
  for (const members of groups.values()) {
    const visit = { key: members.toSorted()[0] ?? '', size: members.length };
    for (const member of members) visits.set(member, visit);
  }
  return visits;
}

/** A parcel's place in the pool: its level, then its age, then its id. */
export interface PoolPosition {
  readonly level: number;
  /** The moment the order was made, as the database writes it with six decimals, so that text order is time order. */
  readonly createdAt: string;
  readonly id: string;
}

function compare(a: PoolPosition, b: PoolPosition): number {
  if (a.level !== b.level) return a.level - b.level;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function encodePoolToken(position: PoolPosition): string {
  return `${String(position.level)}.${encodePageToken({ createdAt: position.createdAt, id: position.id })}`;
}

export function decodePoolToken(token: string): PoolPosition | undefined {
  const match = /^([1-8])\.([A-Za-z0-9_-]+)$/.exec(token);
  if (match === null) return undefined;
  const position = decodePageToken(match[2] ?? '');
  if (position === undefined) return undefined;
  return { level: Number(match[1]), createdAt: position.createdAt, id: position.id };
}

/** One page of the pool in its order, after a position, and the token of the next. */
export function pageOfPool<T extends PoolPosition>(
  rows: readonly T[],
  after: PoolPosition | undefined,
  size: number,
): { readonly items: readonly T[]; readonly next: string | null } {
  const ordered = rows.toSorted(compare);
  const rest = after === undefined ? ordered : ordered.filter((row) => compare(row, after) > 0);
  const items = rest.slice(0, size);
  const last = items.at(-1);
  return { items, next: rest.length > size && last !== undefined ? encodePoolToken(last) : null };
}

/**
 * Whether taking `chosen` departs from the priority order (R2 §2.6): one of them stands at a lower level (a higher number) than a parcel of the same
 * zone that is left in the pool. Within a level, choosing by zone, age or route needs no reason.
 */
export function departsFromPriority(
  chosen: readonly string[],
  pool: readonly { readonly order_id: string; readonly zone: string; readonly level: number }[],
): boolean {
  const taken = new Set(chosen.map((id) => id.toLowerCase()));
  const left = pool.filter((row) => !taken.has(row.order_id));
  return pool
    .filter((row) => taken.has(row.order_id))
    .some((row) => left.some((other) => other.zone === row.zone && other.level < row.level));
}
