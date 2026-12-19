import { cannotText } from './capability-words';
import type { CopyRule } from './problem-copy';

/**
 * The words of the screen of an order's promised days (SLICE-002, E5, R8), keyed by operation, context and code like the rest of the table and proposed for the Product Owner to review with the composed
 * screen. A refusal that declares a `details.rule` is worded by it (`problemOf` reads the rule as the context when the page gave none), and a rule with no words falls back to the words of its code.
 * **No wording names a role, a key, a price or a time**, and a refusal says what to do next (or that nothing can be done on this page), because a dead end misrepresents the policy.
 *
 * Each rule is in one table, {@link COMMITMENT_RULES}, with the words and **the page the officer may go to next** (the order's page for a price, the held parcels for a hold and a window): the words and the
 * link of a rule are never two lists that could part. The rules are the database's (`melarc.reschedule_judgement`, migration 0220 and its restatements) and the API's (`NEXT_ACTION_OF_RULE` of
 * `delivery-commitments.service.ts`); a rule the API adds and this table has no words for is told by its code, and by the rule itself in sentence case beside it (`DeliveryCommitmentPage`), never hidden.
 */
export type RuleLink = 'order' | 'held-parcels';

/** The field of the form a refusal is about, for a rule whose next act is to change what is in it. */
export type RuleField = 'day';

interface RuleWords {
  readonly text: string;
  /** The page the officer may go to next, where the session may open it. */
  readonly link?: RuleLink;
  /** The field of the form the officer changes next, which the page marks with the words of the refusal until it is changed. */
  readonly field?: RuleField;
  /** The refusal says the order changed under the officer's hand: the page reads the history again at once, and keeps what the officer chose. */
  readonly stale?: true;
}

const NOTHING_HERE = 'The owner sets it: there is nothing to do on this page.';

/** The refusals of a revision by their rule: what each says and where it leads. The conflicts are `STATE_CONFLICT`, the two days it will not promise are `SERVICE_DATE_NOT_PERMITTED`, and the pair of a party and a reason is `VALIDATION_FAILED`. */
export const COMMITMENT_RULES = {
  // A day Melarc will not promise.
  not_an_operating_day: {
    text: 'Melarc does not deliver on that day: it is a Sunday, or a day this area is not served. Choose a service day.',
    field: 'day',
  },
  past: { text: 'That day has passed. Choose a later day.', field: 'day' },
  no_change: {
    text: 'The order is promised for that day already. Choose another day.',
    field: 'day',
  },

  // The promise itself.
  no_commitment: { text: 'This order holds no promise yet, so there is no day to move.' },
  etag_mismatch: {
    text: 'The promise changed after you opened it: someone else may have moved it. Read it again to see the day it holds now. What you chose is kept, and nothing was changed.',
    stale: true,
  },
  stop_moved: {
    text: 'The parcel was moved to another run while you were choosing. Read it again, then move the day. What you chose is kept, and nothing was changed.',
    stale: true,
  },

  // A price is never moved here.
  price_would_change: {
    text: 'That day would change the price, because it adds or removes the corridor’s off-day fee, so it is not moved here. A change like that goes through the order’s change of terms: open the order.',
    link: 'order',
  },

  // The window of days for moving a day.
  window_unset: {
    text: `The hub has no window set for moving a day, so no day can be moved here yet. ${NOTHING_HERE}`,
  },
  window_invalid: {
    text: `The window set for moving a day is not valid, so no day can be moved here yet. ${NOTHING_HERE}`,
  },
  beyond_window: {
    text: 'That day is beyond the window for moving a day. Beyond it, the day waits for the Vendor’s agreement and for the one extension that a senior decision grants: see the held parcels.',
    link: 'held-parcels',
  },
  service_days_unknown: {
    text: `The days this area is served are not set, so the price of a day cannot be checked and no day can be moved here yet. ${NOTHING_HERE}`,
  },

  // Where the parcel is.
  not_before_dispatch: {
    text: 'The parcel is past dispatch, so its day cannot be moved here. It is handled at the next stop.',
  },
  run_not_draft: {
    text: 'The parcel is on a run that is no longer a draft, so its day cannot be moved here. It is handled at the next stop.',
  },
  held: {
    text: 'The parcel is held, so its day cannot be moved. Resolve the hold first: see the held parcels.',
    link: 'held-parcels',
  },
  held_through: {
    text: 'The parcel is held up to a later day, so it cannot be promised for that one. Choose a later day, or see the held parcels.',
    link: 'held-parcels',
    field: 'day',
  },

  // What was chosen.
  reason_party: {
    text: 'That reason does not belong to the one who asked. Choose who asked, then one of the reasons that are theirs.',
  },
} as const satisfies Readonly<Record<string, RuleWords>>;

type KnownRule = keyof typeof COMMITMENT_RULES;

const isKnown = (rule: string | undefined): rule is KnownRule =>
  rule !== undefined && Object.hasOwn(COMMITMENT_RULES, rule);

/** Whether this table has words for the rule a refusal declares: one it has not is told in sentence case by the page, and never left out. */
export function isKnownRule(rule: string | undefined): boolean {
  return isKnown(rule);
}

/** The page a rule leads to, where it leads to one (`order`: the order's page; `held-parcels`: the held parcels), and nothing for a rule that leads nowhere or one this table has not heard of. */
export function linkOfRule(rule: string | undefined): RuleLink | undefined {
  if (!isKnown(rule)) return undefined;
  const words: RuleWords = COMMITMENT_RULES[rule];
  return words.link;
}

/** The field of the form a rule is about, where the next act is to change it (a day to choose again), and nothing for a rule that is about something else or that this table has not heard of. */
export function fieldOfRule(rule: string | undefined): RuleField | undefined {
  if (!isKnown(rule)) return undefined;
  const words: RuleWords = COMMITMENT_RULES[rule];
  return words.field;
}

/** Whether a refusal says the order changed after the officer read it (the version they hold is not the one it has, or the parcel was moved meanwhile): the page reads the history again at once. */
export function isStaleRule(rule: string | undefined): boolean {
  if (!isKnown(rule)) return false;
  const words: RuleWords = COMMITMENT_RULES[rule];
  return words.stale === true;
}

const REVISE = 'reviseDeliveryCommitment';
const READ = 'listDeliveryCommitments';

/**
 * A rule's words for the codes it can come with: a conflict is `STATE_CONFLICT`, a day Melarc will not promise is `SERVICE_DATE_NOT_PERMITTED`, the pair of a party and a reason is `VALIDATION_FAILED`, and any
 * other refusal needs no code. The table keeps a conflict and an invalid request from being worded as the operation's general failure, so each says which it is.
 */
const CODES = ['STATE_CONFLICT', 'VALIDATION_FAILED', 'SERVICE_DATE_NOT_PERMITTED'] as const;
const ruled = (rule: string, text: string): readonly CopyRule[] => [
  { operation: REVISE, context: rule, text },
  ...CODES.map((code) => ({ operation: REVISE, context: rule, code, text })),
];

export const COMMITMENT_COPY: readonly CopyRule[] = [
  // The read.
  { operation: READ, text: 'The days promised for this order could not be loaded.' },
  { operation: READ, code: 'NOT_FOUND', text: 'This order could not be found.' },
  {
    operation: READ,
    code: 'HUB_SCOPE_VIOLATION',
    text: 'This order belongs to a hub your account does not work in.',
  },

  // The act: what each refusal says.
  { operation: REVISE, text: 'The day could not be moved. Nothing was changed: try again.' },
  ...Object.entries(COMMITMENT_RULES).flatMap(([rule, { text }]) => ruled(rule, text)),
  // A refusal whose rule this table has no words for is told by its code.
  {
    operation: REVISE,
    code: 'STATE_CONFLICT',
    text: 'The order changed, or its day cannot be moved as it stands. Read it again to see where it stands. Nothing was changed.',
  },
  {
    operation: REVISE,
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'Melarc cannot promise that day. Choose another day.',
  },
  {
    operation: REVISE,
    code: 'VALIDATION_FAILED',
    text: 'Some of what was chosen was not accepted. Check the day, who asked and why.',
  },
  { operation: REVISE, code: 'COMMITMENT_REASON_REQUIRED', text: 'Choose why the day is moved.' },
  { operation: REVISE, code: 'NOT_FOUND', text: 'This order could not be found.' },
  {
    operation: REVISE,
    code: 'HUB_SCOPE_VIOLATION',
    text: 'This order belongs to a hub your account does not work in.',
  },
  // What a missing key says is the table's (`capability-words.ts`), told for the act.
  { operation: REVISE, code: 'PERMISSION_DENIED', text: cannotText('delivery.commitment.revise') },
];
