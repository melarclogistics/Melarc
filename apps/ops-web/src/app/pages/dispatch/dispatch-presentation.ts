import type { StatusMap } from '../../../components/ui/status-badge/StatusBadge';
import type {
  ActorType,
  AttemptOutcome,
  CallerView,
  ExtensionBlocker,
  HeldCategory,
  HeldParcelView,
  MorningNoticeState,
  ReviewReason,
} from '../../../platform/dispatch/confirmation-shape';

/**
 * The words of the recipient-confirmation screens (SLICE-002, E2), in one place: drafts for the Product Owner (`OQ-048`). They name no role, key or person the API did not name, say what a
 * state means for the officer in plain words, and **tell a state they have no words for in sentence case, never hide it** (the message log's rule): a code the API adds is read, not lost.
 */

/** A code as a sentence: `RESOLVE_PHYSICAL_HOLD` as "Resolve physical hold". The words of a value this table has no words for. */
export function sentenceOf(code: string): string {
  const spaced = code.toLowerCase().replaceAll('_', ' ').trim();
  return spaced === '' ? code : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Where the delivery-morning text stands, in the words of the officer: `DUE` is the day's next check to decide, `MISSED` is a check that did not decide it or a load received without it. */
export const MORNING_NOTICE_MAP: StatusMap<MorningNoticeState> = {
  NOT_DUE: { tone: 'neutral', label: 'Not due yet' },
  DUE: { tone: 'neutral', label: 'Due: it goes at the next check' },
  QUEUED: { tone: 'info', label: 'Waiting to be sent' },
  ACCEPTED: { tone: 'success', label: 'Sent' },
  DELIVERED: { tone: 'success', label: 'Delivered' },
  SUPPRESSED: { tone: 'warning', label: 'Held back' },
  FAILED: { tone: 'danger', label: 'Failed' },
  UNCERTAIN: { tone: 'warning', label: 'Not known if it arrived' },
  BLOCKED: { tone: 'warning', label: 'Cannot go yet' },
  NOT_CONFIGURED: { tone: 'warning', label: 'No time is set for the hub' },
  MISSED: { tone: 'danger', label: 'Missed: no text went' },
};

/** What each reason a text cannot go yet means, and what to do. */
export const NOTICE_BLOCKER_WORDS: Readonly<Record<string, string>> = {
  NOT_DOORSTEP: 'This parcel is not for a doorstep delivery.',
  NOT_CLEARED: 'The delivery is not paid for or reserved yet.',
  NOT_PROMISED_TODAY: 'This parcel is not promised for today.',
  NOT_ON_A_RUN: 'This parcel is not on a draft run for today.',
  DAY_ENDED: 'The delivery day has ended.',
  HELD: 'The parcel is held.',
  AWAITS_OPS: 'The call needs the office before a text can go.',
  AMOUNT_UNRESOLVED: 'The amount the recipient owes is not settled.',
  NO_NUMBER: 'The recipient has no usable number.',
  OVERTAKEN: 'The load was received before the text went, so none is sent.',
  KILL_SWITCH: 'Texts of this kind are switched off.',
};

/** What the officer does next about the text, in one line. */
export function morningNextStep(state: MorningNoticeState): string | undefined {
  switch (state) {
    case 'DUE':
      return 'Nothing to do: the next check decides it.';
    case 'QUEUED':
      return 'Nothing to do: it is waiting to be sent.';
    case 'FAILED':
    case 'MISSED':
      return 'Tell the recipient yourself on the call: no text reached them.';
    case 'UNCERTAIN':
      return 'Do not send it again. Say it on the call.';
    case 'BLOCKED':
    case 'SUPPRESSED':
      return 'Settle what holds it; the text is not sent for you.';
    case 'NOT_CONFIGURED':
      return 'Ask for the hub’s time to be set.';
    default:
      return undefined;
  }
}

export const HELD_CATEGORY_MAP: StatusMap<HeldCategory> = {
  PHYSICAL: { tone: 'danger', label: 'Physical hold' },
  REFUSAL: { tone: 'danger', label: 'Refused' },
  DISPUTE: { tone: 'warning', label: 'Disputed' },
  ESCALATED: { tone: 'warning', label: 'For a senior decision' },
  ARRANGEMENT: { tone: 'warning', label: 'Arrangement to decide' },
  CONTACT: { tone: 'warning', label: 'Not reached' },
  SCHEDULED: { tone: 'info', label: 'Agreed for a later day' },
};

export const ISSUE_WORDS: Readonly<Record<string, string>> = {
  REFUSAL: 'Refused',
  FEE_DISPUTED: 'Fee disputed',
  ORDER_DENIED: 'Order denied',
};

/**
 * Why a parcel is held for arrangement, and the latest call as a line of its own (Batch 13, A1): the recipient was reached and no arrangement was agreed, and a later call that rang and was not answered
 * says nothing new about that. The reason of a held parcel is never the reason of its latest call unless the parcel is held for that call. Drafts for the Product Owner.
 */
export const ARRANGEMENT_WHY = 'The recipient was reached and no arrangement was agreed';
/**
 * The words of the latest call. A wrong number is told as one that needs correcting (**the number is made official only by the correction of the order**, so another call to it would reach the same place), and
 * someone else who answered as someone who agreed to nothing (Batch 14, item 03); every other reason is told as the catalogue words it. The server holds the parcel the same way whichever it is.
 */
export const latestCallText = (reason: string): string =>
  reason === 'NUMBER_INCORRECT'
    ? 'Number incorrect. It needs correcting before another call'
    : reason === 'THIRD_PARTY_ANSWERED'
      ? 'Someone else answered and agreed to nothing'
      : sentenceOf(reason);

/**
 * Why a held parcel's one extension is not on offer, in plain words (Batch 13, A2): the server's own reasons, the caller's standing first and then the parcel's facts. Drafts for the Product Owner; they name no key and no
 * person. The judge refuses a reason the contract does not name, so the table has words for every one that can arrive.
 */
export const EXTENSION_BLOCKER_WORDS: Readonly<Record<ExtensionBlocker, string>> = {
  authority: 'This account can’t grant it for this hub.',
  senior: 'Only a senior officer can grant it.',
  hold_settings: 'It can’t be granted yet: the days of the holding area are not set for this hub.',
  not_held: 'It can’t be granted: the parcel is not held for a call.',
  extension_physical_hold:
    'It can’t be granted: the parcel is missing, damaged or under a physical investigation, and waiting does not change that.',
  extension_order_denied:
    'It can’t be granted: the recipient denied this order, and waiting does not answer a denial.',
  extension_needs_vendor:
    'It can’t be granted: the sender is an individual, and there is no Vendor to agree to it.',
  extension_used: 'It has been used: a parcel has one extension, and there is no second.',
  extension_deadline_passed: 'It can’t be granted: the days of this hold have run out.',
};

/** The words of the reason the extension is not on offer; undefined where it is. */
export function extensionWhy(item: HeldParcelView): string | undefined {
  const blocked = item.extension_offer.blocked_by;
  return blocked === null ? undefined : EXTENSION_BLOCKER_WORDS[blocked];
}

/**
 * What granting the extension would change, from what the server told and nothing worked out here: the day the hold goes before a senior officer, and the last day a new delivery day may be agreed. Undefined where
 * the server told no date (the parcel's facts do not allow a grant).
 */
export function extensionChange(item: HeldParcelView): string | undefined {
  const offer = item.extension_offer;
  if (offer.review_on_if_granted === null) return undefined;
  const review = `If it is granted, the hold goes before a senior officer on ${offer.review_on_if_granted}${item.review_on === null ? '' : `, not ${item.review_on}`}.`;
  if (offer.delivery_date_limit_if_granted === null) {
    return `${review} The last day for a new delivery day does not change.`;
  }
  const days = `A new delivery day can then be agreed up to ${offer.delivery_date_limit_if_granted}${offer.delivery_window_ends_on === null ? '' : `, not ${offer.delivery_window_ends_on}`}.`;
  return `${review} ${days}`;
}

export const OUTCOME_WORDS: Readonly<Record<AttemptOutcome, string>> = {
  confirmed: 'Confirmed',
  reschedule: 'Asked for another day',
  address_correction: 'Gave another address',
  unreachable: 'Not reached',
};

export const ACTOR_WORDS: Readonly<Record<ActorType, string>> = {
  RIDER: 'The rider',
  OPS: 'The office',
};

export const CUSTODY_WORDS: Readonly<Record<string, string>> = {
  HUB: 'At the hub',
  RIDER: 'With the rider',
  STAFF: 'With a member of staff',
  UNDER_REPORT: 'Under a report',
};

/** What the server's next-step codes mean to the person who has to do it. A code with no words here is told in sentence case. */
export const NEXT_STEP_WORDS: Readonly<Record<string, string>> = {
  CALL_AGAIN: 'Call the recipient again',
  CALL_ON_THE_DAY: 'Call on the delivery day',
  DECIDE_ARRANGEMENT: 'Decide the arrangement',
  RESOLVE_DISPUTE: 'Settle the fee dispute',
  RESOLVE_PHYSICAL_HOLD: 'Resolve the physical hold',
  APPLY_SENDER_INSTRUCTION: 'Apply what the sender said',
  OPS_CONTACT_WITH_SENDER_HELP: 'Call again with the sender’s help',
  SENIOR_REVIEW_RETURN_RECOMMENDED: 'A senior decision is needed: a return is recommended',
  RECORD_AGREEMENT_AND_VENDOR_CONFIRMATION:
    'Record the recipient’s agreement and the sender’s confirmation',
};

export const nextStepText = (code: string): string => NEXT_STEP_WORDS[code] ?? sentenceOf(code);

/** Why a parcel is waiting for a senior decision: the reason the review opened for, never "not reached for 14 days" for every one. */
export const REVIEW_REASON_WORDS: Readonly<Record<ReviewReason, string>> = {
  NUMBER_UNREACHABLE_VENDOR_UNRESPONSIVE:
    'The number cannot be reached and the sender has not answered',
  RECIPIENT_NO_DATE: 'The recipient has not given a day',
  ADDRESS_UNRESOLVED: 'The address is not settled',
  HOLD_REVIEW_14_DAYS: 'The hold reached its 14-day review',
  HOLD_EXTENSION_EXPIRED: 'The extension ended',
};

export const CARRY_PATH_WORDS: Readonly<Record<string, string>> = {
  NOBODY_REACHED: 'Nobody could be reached',
  REACHED_BY_OPS: 'The office reached the recipient, then the rider could not',
  THIRD_PARTY_ANSWERED: 'Someone else answered',
};

export const INSTRUCTION_SOURCE_WORDS: Readonly<Record<string, string>> = {
  PORTAL: 'the portal',
  WHATSAPP: 'WhatsApp',
  TELEPHONE: 'a call',
  SMS_REPLY: 'a text reply',
};

export const INSTRUCTION_KIND_WORDS: Readonly<Record<string, string>> = {
  CORRECTED_NUMBER: 'A corrected number',
  ALTERNATIVE_CONTACT: 'Another contact',
  DIRECTIONS_HELPER: 'Someone to help with directions',
  CLARIFICATION: 'A clarification',
  NOTE: 'A note',
  NO_FURTHER_INFORMATION: 'Nothing more to add',
};

export const CONTACT_PURPOSE_WORDS: Readonly<Record<string, string>> = {
  ALTERNATIVE_LINE: 'Another line',
  DIRECTIONS_HELPER: 'Helps with directions',
  DESIGNATED_RECEIVER: 'Receives the parcel',
};

/** What became of one notice on one channel: it never says a message arrived when it was only accepted. */
export const NOTICE_OUTCOME_WORDS: Readonly<Record<string, string>> = {
  NOT_YET_QUEUED: 'Not queued yet',
  QUEUED: 'Waiting to be sent',
  ACCEPTED_BY_PROVIDER: 'Sent; not known if it arrived',
  DELIVERED: 'Delivered',
  IN_PORTAL: 'In the sender’s portal',
  UNCERTAIN: 'Not known if it arrived',
  WORDING_HELD: 'Held until its words are approved',
  NO_USABLE_NUMBER: 'The sender has no usable number',
  OVERTAKEN: 'No longer true, so not sent',
  HELD_BACK: 'Held back',
  FAILED: 'Failed',
  EXPIRED: 'Expired before it could go',
};

export const NOTICE_NEXT_ACTION_WORDS: Readonly<Record<string, string>> = {
  NONE: 'Nothing to do.',
  WAIT: 'Wait: it is on its way.',
  CONTACT_SENDER: 'Tell the sender yourself: the notice did not reach them.',
};

export const PORTAL_ACCESS_WORDS: Readonly<Record<string, string>> = {
  AVAILABLE: 'The sender can open their portal.',
  SUSPENDED: 'The sender’s portal is suspended.',
  NO_ACCOUNT: 'The sender has no portal.',
  UNKNOWN: 'It is not known if the sender can open their portal.',
};

/** Who is calling, **as the read gives it**: a type and whether it is the signed-in person's own. No name is made up, and the assigned rider is not assumed to be the caller. */
export function callerText(caller: CallerView): string {
  if (caller.mine) return caller.takeover ? 'You took this call over' : 'You are calling';
  const who = caller.actor_type === 'RIDER' ? 'The rider is calling' : 'An officer is calling';
  return caller.takeover ? `${who} (taken over)` : who;
}

/** The first line of a sender's channel list: what each channel did, joined. */
export const channelText = (channel: 'PORTAL' | 'SMS'): string =>
  channel === 'PORTAL' ? 'Portal' : 'Text';

/** What a call's state means for the officer, in one sentence under the code of the record. */
export const CALL_SENTENCE: Readonly<Record<string, string>> = {
  AWAITING_ATTEMPT: 'Waiting for the call.',
  ATTEMPTED_NO_ANSWER: 'The recipient was not reached. Call again.',
  CONFIRMED: 'Confirmed.',
  DETAILS_CORRECTION_REQUIRED: 'The details need correcting before the next call.',
  REFUSED:
    'Refused. It needs the recipient’s agreement and the sender’s confirmation before it is called again.',
  ESCALATED: 'Waiting for a senior decision.',
  MAX_ATTEMPTS_REACHED: 'No more calls can be made. A senior decision is needed.',
};
