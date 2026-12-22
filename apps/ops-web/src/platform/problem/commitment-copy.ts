import { cannotText } from './capability-words';
import type { CopyRule } from './problem-copy';

/**
 * The words of the screen of an order's promised days (SLICE-002, E5, R8), keyed by operation, context and code like the rest of the table and proposed for the Product Owner to review with the composed
 * screen. A refusal that declares a `details.rule` is worded by it (`problemOf` reads the rule as the context when the page gave none), and a rule with no words falls back to the words of its code.
 * **No wording names a role, a key, a price or a time**, and a refusal says what to do next (or that nothing can be done on this page), because a dead end misrepresents the policy.
 *
 * Each rule is in one table, {@link COMMITMENT_RULES}, with the words and **what the officer may do next** (the held parcels for a hold and a window, asking for a change of price for a price): the words and the
 * next act of a rule are never two lists that could part. The rules are the database's (`melarc.reschedule_judgement`, migration 0220 and its restatements) and the API's (`NEXT_ACTION_OF_RULE` of
 * `delivery-commitments.service.ts`); a rule the API adds and this table has no words for is told by its code, and by the rule itself in sentence case beside it (`DeliveryCommitmentPage`), never hidden.
 */
export type RuleLink = 'held-parcels';

/** The next act of a rule that is an act of this page and not another page: asking for the change of price that the day would make (B10-02). */
export type RuleAct = 'ask-price-change';

/** The field of the form a refusal is about, for a rule whose next act is to change what is in it. */
export type RuleField = 'day';

interface RuleWords {
  readonly text: string;
  /** The page the officer may go to next, where the session may open it. */
  readonly link?: RuleLink;
  /** The act of this page that the officer may take next, where the session may take it. */
  readonly act?: RuleAct;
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

  // A price is never moved here: it is asked for as a change of price (the order's change of terms, with a maker and a checker), from this page, for the day the officer chose (B10-02).
  price_would_change: {
    text: 'That day would change the price, because it adds or removes the corridor’s off-day fee, so it is not moved here and nothing was changed. You can ask for it as a change of price, which a senior officer decides: ask for the change below.',
    act: 'ask-price-change',
  },

  // The window of days for moving a day.
  window_unset: {
    text: `The hub has no window set for moving a day, so no day can be moved here yet. ${NOTHING_HERE}`,
  },
  window_invalid: {
    text: `The window set for moving a day is not valid, so no day can be moved here yet. ${NOTHING_HERE}`,
  },
  // Only what is true of every parcel (B10-07): the sender may be an individual, and an extension may be spent already, so no agreement and no grant is promised. The held parcels are where a parcel beyond the window is handled.
  beyond_window: {
    text: 'That day is beyond the window for moving a day, so it is not moved and nothing was changed. A parcel beyond the window is not decided on this page: see the held parcels for where it is handled.',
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

/** The page a rule leads to, where it leads to one (`held-parcels`: the held parcels), and nothing for a rule that leads nowhere or one this table has not heard of. */
export function linkOfRule(rule: string | undefined): RuleLink | undefined {
  if (!isKnown(rule)) return undefined;
  const words: RuleWords = COMMITMENT_RULES[rule];
  return words.link;
}

/** The act of this page a rule leads to, where it leads to one (`ask-price-change`), and nothing for a rule that leads to a page or nowhere, or one this table has not heard of. */
export function actOfRule(rule: string | undefined): RuleAct | undefined {
  if (!isKnown(rule)) return undefined;
  const words: RuleWords = COMMITMENT_RULES[rule];
  return words.act;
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

/** A rule of the request for a day, worded under the codes it comes with: a conflict is `STATE_CONFLICT`, a price that moved while it was made is `VALIDATION_FAILED`, and a day that keeps the price `NO_PRICING_CHANGE`. */
const ASK_CODES = ['STATE_CONFLICT', 'VALIDATION_FAILED', 'NO_PRICING_CHANGE'] as const;
const askRuled = (rule: string, text: string): readonly CopyRule[] => [
  { operation: DAY_PRICE_REQUEST, context: rule, text },
  ...ASK_CODES.map((code) => ({ operation: DAY_PRICE_REQUEST, context: rule, code, text })),
];

/**
 * **The request for a day that changes the price** (B10-02): the same operation as the request for another address (`requestOrderTermsChange`, whose refusals `orders-copy.ts` tells as an address), asked for a
 * day. Its words are under a key of their own, which the page gives as the operation of its command, so that a rule the two share ("another address cannot be sent to") is not told of a day. The part before the
 * colon is the operation of the contract; `test/dispatch-commitment-contract.test.ts` holds it to it.
 */
export const DAY_PRICE_REQUEST = 'requestOrderTermsChange:day';

/**
 * The rules a request of a day can be refused with, **each as the API or the database names it** (`order-terms-changes.service.ts` and the guard of `order_terms_change`, migration 0222), told for the day, each saying
 * that nothing was asked for and what to do next. A rule this table has no words for is told by its code and, beside it, in sentence case by the page: never hidden.
 */
export const DAY_PRICE_RULES = {
  stale:
    'The order changed after you opened it, so nothing was asked for. It is read again: look at it, then ask again.',
  terms_inconsistent:
    'The price for that day moved while the request was being made, so nothing was asked for. The order is read again: ask again.',
  configuration_moved:
    'The rates or the zones changed while the request was being made, so nothing was asked for. The order is read again: ask again.',
  correction_open:
    'Another change to this order is already waiting for a decision, so nothing was asked for. Wait for it to be decided, then ask again.',
  day_not_repriced:
    'That day cannot be asked for as a change of price: it is not a day that changes the price now. Nothing was asked for. Cancel, then choose another day or move the day from this page.',
  no_pricing_change:
    'That day keeps the price, so it is not a change of price. Nothing was asked for: move the day from this page instead.',
  order_not_correctable:
    'This order has been paid for, kept back or taken back, so its price cannot be changed here. Nothing was asked for.',
  order_dispatched:
    'This order is already out for delivery, so its day cannot be changed here. Nothing was asked for.',
  lane_not_supported:
    'Only an order delivered to the door can have its day changed this way. Nothing was asked for.',
  not_priced: 'The price of that day could not be worked out, so nothing was asked for.',
  order_not_frozen:
    'The price of this order is not fixed yet, so there is no price to change. Nothing was asked for: change the order from its page instead.',
} as const satisfies Readonly<Record<string, string>>;

type KnownDayPriceRule = keyof typeof DAY_PRICE_RULES;

const isKnownDay = (rule: string | undefined): rule is KnownDayPriceRule =>
  rule !== undefined && Object.hasOwn(DAY_PRICE_RULES, rule);

/** Whether this table has words, for a day, for the rule a refusal of the request declares: one it has not is told in sentence case beside the words of its code. */
export function isKnownDayPriceRule(rule: string | undefined): boolean {
  return isKnownDay(rule);
}

/** Whether a refusal of the request says the order changed after the officer read it (or that its price, its rates or its zones moved while the request was made): the order is read again at once, and the note is kept. */
export function isStaleDayPriceRule(rule: string | undefined): boolean {
  return rule === 'stale' || rule === 'terms_inconsistent' || rule === 'configuration_moved';
}

/**
 * Plain words of what this screen draws that is not a refusal: **drafts for the Product Owner** (`OQ-048`), in one place. They name no role, key or person the API did not name, say only what the reads and
 * the answers carry, and **never present what is not known as known**: an order whose code is not shown to the account says so; a move recorded and later replaced is told as both and never as the day the
 * order is promised for; a request that changes a price says a senior officer decides it and that nothing changes until then.
 */
export const COMMITMENT_WORDS = {
  /** The order the page is about, named by its code from a read of the order (B10-08): never from the address, a link or a label. */
  identity: {
    sentence: (code: string): string => `Order ${code}.`,
    reading: 'Reading the order’s code…',
    withheld: 'The order’s code is not shown to your account.',
    unread: 'The order’s code could not be read just now.',
    /** The line a question names the order by. */
    question: (code: string): string => `This is about order ${code}.`,
  },
  /** A move whose answer was lost, sent again after a later move had replaced it (B10-04): the first move succeeded, and it is not the day the order is promised for. */
  replay: {
    recorded: (day: string): string =>
      `Your move to ${day} was recorded: the first request did succeed.`,
    replaced: 'A later move has replaced it, so it is not the day the order is promised for now.',
    reading: 'Reading the days promised…',
    failed:
      'The days promised could not be read just now, so the day the order is promised for now is not shown. Nothing was sent again.',
    readAgain: 'Read the days again',
    current: (day: string): string => `The order is promised for ${day} now.`,
    standing: 'The days promised are being read again.',
    held: 'The form to move the day comes back once the days promised are read.',
  },
  /** The review of a request for a day that changes the price (B10-02). */
  priceReview: {
    act: 'Ask for the change of price',
    title: 'Ask for a change of price?',
    consequence: [
      'The new day changes the price of this order. A senior officer decides this request, and nothing changes until then: the order keeps the day and the price it has now.',
      'The price for the new day, and who would pay it, are worked out when you ask, and the senior officer sees them.',
    ],
    facts: {
      now: 'Promised now',
      newDay: 'New day',
      askedBy: 'Asked by',
      why: 'Why the day is moved',
    },
    noteLabel: 'Note for the senior officer',
    noteHelp: 'Why this day, in a few words. One line; leave out telephone numbers and addresses.',
    noteRequired: 'Write a note for the senior officer.',
    noteRefused:
      'The note was not accepted as written. Keep it to one line, and leave out addresses and telephone numbers.',
    confirm: 'Ask a senior officer',
    cancel: 'Cancel',
    readingOrder: 'Reading the order…',
    orderRefused: 'The order could not be read, so a change of price cannot be asked for yet.',
    readOrderAgain: 'Read the order again',
    /** What the answer of the request says, once it is made: the prices and who pays are the server's. */
    asked: {
      lead: 'Asked. A senior officer will decide. Until then the order keeps its day and its price.',
      facts: {
        newDay: 'Would be promised for',
        priceNow: 'Price now',
        priceAfter: 'Price after',
        difference: 'Difference',
        payAfter: 'Paid like this after',
        told: 'People told',
      },
      open: 'Open the request',
      findIt: 'A senior officer finds it among the changes waiting for a decision.',
    },
  },
} as const;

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

  // The request for a day that changes the price: told for the day (B10-02).
  {
    operation: DAY_PRICE_REQUEST,
    text: 'The request was not sent. Nothing was changed: try again.',
  },
  ...Object.entries(DAY_PRICE_RULES).flatMap(([rule, text]) => askRuled(rule, text)),
  {
    operation: DAY_PRICE_REQUEST,
    code: 'STATE_CONFLICT',
    text: 'The order changed, or this day cannot be asked for as it stands. Nothing was asked for. Read the order again to see where it stands.',
  },
  {
    operation: DAY_PRICE_REQUEST,
    code: 'NO_PRICING_CHANGE',
    text: DAY_PRICE_RULES.no_pricing_change,
  },
  {
    operation: DAY_PRICE_REQUEST,
    code: 'VALIDATION_FAILED',
    text: COMMITMENT_WORDS.priceReview.noteRefused,
  },
  {
    operation: DAY_PRICE_REQUEST,
    code: 'REASON_REQUIRED',
    text: COMMITMENT_WORDS.priceReview.noteRequired,
  },
  { operation: DAY_PRICE_REQUEST, code: 'NOT_FOUND', text: 'This order could not be found.' },
  {
    operation: DAY_PRICE_REQUEST,
    code: 'HUB_SCOPE_VIOLATION',
    text: 'This order belongs to a hub your account does not work in.',
  },
  {
    operation: DAY_PRICE_REQUEST,
    code: 'PERMISSION_DENIED',
    text: cannotText(
      'pricing.reprice.request',
      'ask for an order to be moved to a day that changes its price',
    ),
  },
];
