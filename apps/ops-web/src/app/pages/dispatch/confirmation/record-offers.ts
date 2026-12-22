import type {
  ConfirmationRecordView,
  MorningNoticeView,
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
 * - `agreement-follow-up`: the parcel is held for Ops and **a change that raises what the recipient pays waits for exactly the recipient's agreement** (`agreement_follow_up`, told to staff and only when so, Batch 14's repairs, C2): the
 *   one call an officer may record is offered, and no form: the server refuses every other call on a held parcel (`awaits_ops`);
 * - `open`: the claim, the takeover and the form. **`open` is not a promise that the server takes a call** (a senior decision is a senior officer's, a confirmed parcel may be confirmed already): it answers in its own words.
 * **Only a held parcel is decided by the field**: it opens nothing else, whatever it says.
 */
export type CallOffer =
  'read-only' | 'refused' | 'awaits-office' | 'follow-up' | 'agreement-follow-up' | 'open';

export function callOfferOf(
  record: Pick<ConfirmationRecordView, 'state' | 'held_for_arrangement' | 'agreement_follow_up'>,
  canWork: boolean,
): CallOffer {
  if (!canWork) return 'read-only';
  if (record.state === 'REFUSED') return 'refused';
  if (record.state === 'DETAILS_CORRECTION_REQUIRED') {
    if (record.held_for_arrangement) return 'follow-up';
    return record.agreement_follow_up === null ? 'awaits-office' : 'agreement-follow-up';
  }
  return 'open';
}

/**
 * Whether the delivery text can be asked for early (`sendPreDeliverySms`): **the server says so** (`may_send_now`, Batch 14, item 05) and the session holds the key of the calls. The state is never the decision:
 * `NOT_DUE` is told both for a parcel of today's draft before the hub's time (an officer may send it now) and for a parcel of a draft of a later day (the send is refused: it judges today), and a text that is
 * decided, held back, failed, not known or missed is not on offer either. The page decides from neither the browser's clock nor the hub's time; the request judges the parcel again at the send, and the early
 * send replaces the scheduled one for the parcel and the day and goes once. (Before this the offer was a table of states, `NOT_DUE` offered for both days.)
 */
export function earlySendOffered(
  notice: Pick<MorningNoticeView, 'may_send_now'>,
  canWork: boolean,
): boolean {
  return canWork && notice.may_send_now;
}
