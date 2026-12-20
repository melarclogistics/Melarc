import type {
  ConfirmationRecordView,
  MorningNoticeState,
} from '../../../../platform/dispatch/confirmation-shape';

/**
 * What the record of a parcel's call offers a session (SLICE-002, Batch 12): **each decision is made in one place**, so that what a read says of a hold or of a text changes one function and not the markup of
 * a section. The page offers what the held keys and the record's state allow and decides nothing else: the server judges every request, and a refusal is told in its own words.
 */

/**
 * What the call section offers: `read-only` (the session lacks the key of the calls, so it reads the call and records nothing), `refused` (the parcel is refused, and a standing refusal is lifted by the two
 * words of the hold section, never by a call) or `open` (the claim, the takeover and the form). **`open` is not a promise that the server will take a call**: a parcel held for the office answers a call it
 * does not take in its own words.
 */
export type CallOffer = 'read-only' | 'refused' | 'open';

export function callOfferOf(
  record: Pick<ConfirmationRecordView, 'state'>,
  canWork: boolean,
): CallOffer {
  if (!canWork) return 'read-only';
  return record.state === 'REFUSED' ? 'refused' : 'open';
}

/**
 * Which texts of the day can be asked for early (`sendPreDeliverySms`), one decision for every state the record can tell, so that a state the contract adds is a compile error here. A text that is
 * waiting for its turn (not due, or due), or whose hub has set no time (`NOT_CONFIGURED`), is offered; a text that is decided (waiting to be sent, sent, delivered, held back, failed, not known) is not, and
 * neither is one that cannot go (`BLOCKED`) or that no text will now be sent for (`MISSED`): the early send replaces the scheduled one for the parcel and the day, and goes once.
 *
 * **`NOT_CONFIGURED` is offered although the record does not say that nothing holds the parcel back**: the state is told before the parcel's blockers are judged, and the request does not look at the hub's time
 * (settings: `delivery_morning_sms_time`, unset: nothing is sent by the schedule and an officer may still send one early). So the page asks, and a parcel that cannot be sent a text answers the rule that holds it.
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
