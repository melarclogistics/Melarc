import type {
  CommitmentParty,
  CommitmentReason,
  CommitmentView,
  RevisionParty,
  RevisionReason,
} from '../../../../platform/dispatch/commitment-shape';
import { serviceDateText } from '../../pickup/pickup-presentation';

/**
 * The words of the screen of an order's promised days (SLICE-002, E5, R8), in one place: **drafts for the Product Owner** (`OQ-048`). They name no role, key or person the API did not name, say what a
 * promise means in plain words, tell **who asked and why as a pair**, and **tell a part or a pair they have no words for as it is, never hide it** (the message log's rule): a value the API adds is read, not lost.
 * The refusals of the revision are `platform/problem/commitment-copy.ts`; what the session may not do is `capability-words.ts`.
 */

/** The place of a promise in the order they were made in, as the API numbers it: `1st`, `2nd`, `3rd`, `4th`, `11th`, `21st`. */
export function ordinalText(place: number): string {
  const lastTwo = place % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${String(place)}th`;
  const ending: Readonly<Record<number, string>> = { 1: 'st', 2: 'nd', 3: 'rd' };
  return `${String(place)}${ending[place % 10] ?? 'th'}`;
}

/** Who asked, as the officer chooses it. **The system is never one of them**: it moves a day on its own, and only the history says so. */
export const PARTY_OPTION_WORDS: Readonly<Record<RevisionParty, string>> = {
  RECIPIENT: 'The recipient',
  SENDER: 'The sender',
  MELARC: 'Melarc',
};

/** Why, as the officer chooses it among the reasons of the party that asked. **`CONTACT_UNSUCCESSFUL` is the system's alone and has no words here**: it is told in the history. */
export const REASON_OPTION_WORDS: Readonly<Record<RevisionReason, string>> = {
  CUSTOMER_DEFERRED: 'The recipient asked for another day',
  SENDER_SCHEDULED: 'The sender scheduled another day',
  CORRIDOR_SCHEDULE: 'The corridor’s schedule',
  MELARC_DELAY: 'Melarc could not keep the day',
};

/** What each pair of a party and a reason that belongs to it means, **told as one sentence**. A day moved at the recipient's request is not a Melarc miss (the Ops surface says so). */
const STORIES: Readonly<Record<string, string>> = {
  'RECIPIENT/CUSTOMER_DEFERRED':
    'The recipient asked for another day. A day moved at the recipient’s request is not a Melarc miss.',
  'SENDER/SENDER_SCHEDULED': 'The sender scheduled another day.',
  'MELARC/CORRIDOR_SCHEDULE': 'The corridor’s schedule moved the day.',
  'MELARC/MELARC_DELAY': 'Melarc could not keep the day.',
  'SYSTEM/CONTACT_UNSUCCESSFUL': 'Nobody was reached, and the next day was queued by the system.',
};

/** A party told on its own, for a promise whose reason is missing or does not belong to it. */
const PARTY_ALONE: Readonly<Record<CommitmentParty, string>> = {
  RECIPIENT: 'The recipient asked.',
  SENDER: 'The sender asked.',
  MELARC: 'Melarc moved it.',
  SYSTEM: 'The system moved it.',
};

/** A reason told on its own, for a promise whose party is missing or is not the one it belongs to. */
const REASON_ALONE: Readonly<Record<CommitmentReason, string>> = {
  CUSTOMER_DEFERRED: 'Reason: the recipient asked for another day. This is not a Melarc miss.',
  SENDER_SCHEDULED: 'Reason: the sender scheduled another day.',
  CORRIDOR_SCHEDULE: 'Reason: the corridor’s schedule.',
  MELARC_DELAY: 'Reason: Melarc could not keep the day.',
  CONTACT_UNSUCCESSFUL: 'Reason: nobody was reached, and the next day was queued.',
};

/**
 * Who asked for a promise and why, in plain words. **The first promise has neither** (nobody asked: it is the day it was promised at the start); **a later one that has neither says there is no
 * reason recorded** and never reads as the first; a pair that fits is one sentence; a part or a pair that does not fit is told as it is, each part on its own.
 */
export function storyOf(promise: CommitmentView): string {
  const party = promise.requested_by_party;
  const reason = promise.change_reason_code;
  if (party === null && reason === null) {
    return promise.sequence === 1
      ? 'The day it was promised at the start.'
      : 'No reason is recorded for this change.';
  }
  if (party !== null && reason !== null) {
    const key = `${party}/${reason}`;
    if (Object.hasOwn(STORIES, key)) return STORIES[key] ?? '';
  }
  return [party === null ? '' : PARTY_ALONE[party], reason === null ? '' : REASON_ALONE[reason]]
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * **The first promise**: the one numbered 1, and no other (B10-07). The day it promised is "the first promised day", which is **not the standard service day** (`default_date`): a day asked for at intake gives
 * a first promise that is another day (migration 0217). A history that does not hold the first promise has no first day, and none is made up from the oldest promise that is there.
 */
export function firstPromiseOf(items: readonly CommitmentView[]): CommitmentView | undefined {
  return items.find((each) => each.sequence === 1);
}

/**
 * Where the order stands, in one sentence for the header: the day it is promised for (the promise in force, which is the last) and, once the day was moved, the day it was first promised for (**the first
 * promise's own committed day**, never the standard service day). An order with no promise says so. **No window, no extension and no count is made of the days between**: no read gives them.
 */
export function standingSentence(items: readonly CommitmentView[]): string {
  const inForce = items.at(-1);
  if (inForce === undefined) return 'No day is promised for this order yet.';
  const now = `Promised for ${serviceDateText(inForce.committed_date)}.`;
  const first = firstPromiseOf(items);
  return first === undefined || inForce.sequence === first.sequence
    ? now
    : `${now} First promised for ${serviceDateText(first.committed_date)}.`;
}
