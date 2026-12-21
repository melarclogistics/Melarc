import type {
  ConfirmationRecordView,
  MorningNoticeState,
} from '../../../../platform/dispatch/confirmation-shape';

/**
 * What the record of a parcel's call offers a session (SLICE-002, Batch 12): **each decision is made in one place**, so that what a read says of a hold or of a text changes one function and not the markup of
 * a section. The page offers what the held keys and the record's state allow and decides nothing else: the server judges every request, and a refusal is told in its own words.
 */

/**
 * What the call section offers (`ConfirmationRecordView`'s state and `held_for_arrangement`, and the key of the calls):
 * - `read-only`: the session lacks the key of the calls, so it reads the call and records nothing;
 * - `refused`: the parcel is refused, and a standing refusal is lifted by the two words of the hold section, never by a call;
 * - `awaits-office`: the parcel is held and **waits for Ops** (a day or a place asked for and not yet decided): the server refuses a call there (`awaits_ops`), so no form is drawn and the words say it;
 * - `follow-up`: the parcel is held because **a call reached the recipient and agreed nothing** (`held_for_arrangement`, told to staff and only when so): an officer's call is taken again, exactly as from the
 *   first call, so the form is drawn with the words of the hold above it;
 * - `open`: the claim, the takeover and the form. **`open` is not a promise that the server takes a call** (a senior decision is a senior officer's, a confirmed parcel may be confirmed already): it answers in its own words.
 * **Only a held parcel is decided by the field**: it opens nothing else, whatever it says.
 */
export type CallOffer = 'read-only' | 'refused' | 'awaits-office' | 'follow-up' | 'open';

export function callOfferOf(
  record: Pick<ConfirmationRecordView, 'state' | 'held_for_arrangement'>,
  canWork: boolean,
): CallOffer {
  if (!canWork) return 'read-only';
  if (record.state === 'REFUSED') return 'refused';
  if (record.state === 'DETAILS_CORRECTION_REQUIRED') {
    return record.held_for_arrangement ? 'follow-up' : 'awaits-office';
  }
  return 'open';
}

/**
 * Which texts of the day can be asked for early (`sendPreDeliverySms`), one decision for every state the record can tell, so that a state the contract adds is a compile error here. A text that is
 * waiting for its turn (not due, or due), or whose hub has set no time (`NOT_CONFIGURED`), is offered; a text that is decided (waiting to be sent, sent, delivered, held back, failed, not known) is not, and
 * neither is one that cannot go (`BLOCKED`) or that no text will now be sent for (`MISSED`): the early send replaces the scheduled one for the parcel and the day, and goes once.
 *
 * **`NOT_CONFIGURED` is offered because the record has judged the parcel** (Batch 13, C3, migration 0250: the state is told whether or not the hub has set a time, so a parcel something holds back is `BLOCKED`
 * with its reason and `NOT_CONFIGURED` is a parcel nothing holds back). The request does not look at the hub's time and judges the parcel again at the send (settings: `delivery_morning_sms_time`, unset: nothing is
 * sent by the schedule and an officer may still send one early).
 */
const EARLY_SEND_OFFERED: Readonly<Record<MorningNoticeState, boolean>> = {
  NOT_DUE: true,
  DUE: true,
  NOT_CONFIGURED: true,
  QUEUED: false,
  ACCEPTED: false,
  DELIVERED: false,
  SUPPRESSED: false,
  FAILED: false,
  UNCERTAIN: false,
  BLOCKED: false,
  MISSED: false,
};

export function earlySendOffered(state: MorningNoticeState, canWork: boolean): boolean {
  return canWork && EARLY_SEND_OFFERED[state];
}
