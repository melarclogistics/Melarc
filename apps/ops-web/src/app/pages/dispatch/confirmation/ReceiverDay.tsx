import type {
  AttemptView,
  ConfirmationRecordView,
} from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { serviceDateText } from '../../pickup/pickup-presentation';

/**
 * **A day a receiver asked for that the ordinary rule did not accept** (SLICE-002, Batch 14's repairs, D2; contract 5.204.0). A designated receiver the recipient named may direct the place and give a day the ordinary rule accepts, as the
 * recipient may (the owner's decision 2 of 22 December 2026: that day is applied by the same rule); a day the rule does not accept is kept as the receiver's, nothing is moved and the parcel is held for the office. The next officer has to be able to read, from the record and with no query of the database, **who asked for the day, which day and the
 * promise that still stands**. Nothing here works anything out: the day, the promise and the speaker are the record's, a receiver is named only where the contacts name it, and what a call did not record is told as
 * not recorded and never as the recipient.
 */

/** The receivers of the parcel by contact, as the contacts read them: an ended receiver is here too, because the call was its own. A name that is not given is no name. */
export type ReceiverNames = ReadonlyMap<string, string | null>;

/**
 * The call that stands as a receiver's request for a day: **the last call that counts** (one kept as history counts for nothing) while the parcel is held for the office, when it is a reschedule that names a day
 * and the call recorded a receiver as the one who agreed. A later call, a parcel that is no longer held and a call of the recipient's own are none.
 */
export function receiverDayOf(record: ConfirmationRecordView): AttemptView | undefined {
  if (record.state !== 'DETAILS_CORRECTION_REQUIRED') return undefined;
  const last = record.confirmation_attempts.findLast((attempt) => !attempt.superseded);
  return last?.outcome === 'reschedule' &&
    last.requested_date !== null &&
    last.agreed_by === 'DESIGNATED_RECEIVER'
    ? last
    : undefined;
}

/** The receiver a call recorded, as the contacts name it: the name beside the part it plays, or the part alone. */
export function receiverWho(attempt: AttemptView, names: ReceiverNames): string {
  const named =
    attempt.receiver_contact_id === null ? undefined : names.get(attempt.receiver_contact_id);
  return CALL_WORDS.receiverDay.who(
    named === undefined || named === null || named.trim() === '' ? null : named.trim(),
  );
}

/**
 * The receiver who answered a call that agreed nothing, as the contacts name it (the independent review of PR #158, finding 3): the name beside the part it plays, or the part alone. **Nothing where the call recorded
 * nobody**: such a call is never told as the recipient's.
 */
export function answeredByText(attempt: AttemptView, names: ReceiverNames): string | undefined {
  if (attempt.answered_by_contact_id === null) return undefined;
  const named = names.get(attempt.answered_by_contact_id);
  return CALL_WORDS.history.answeredBy(
    CALL_WORDS.receiverDay.who(
      named === undefined || named === null || named.trim() === '' ? null : named.trim(),
    ),
  );
}

/** Who asked for the day a call named, in the calls so far: as the call recorded it, and **never the recipient for a call that recorded nobody**. */
export function askedByText(attempt: AttemptView, names: ReceiverNames): string {
  switch (attempt.agreed_by) {
    case 'RECIPIENT':
      return CALL_WORDS.history.askedByRecipient;
    case 'DESIGNATED_RECEIVER':
      return CALL_WORDS.history.askedBy(receiverWho(attempt, names));
    case null:
      return CALL_WORDS.history.askedByNobodyRecorded;
  }
}

/** The notice above a held parcel's call: who asked for the day, which day, and the promise that stands. Nothing where no receiver's day waits. */
export function ReceiverDayNotice({
  record,
  names,
}: {
  readonly record: ConfirmationRecordView;
  readonly names: ReceiverNames;
}) {
  const call = receiverDayOf(record);
  if (call === undefined || call.requested_date === null) return null;
  const words = CALL_WORDS.receiverDay;
  return (
    <div>
      <p className="dispatch-call__facts">
        <strong>{words.title}</strong>
      </p>
      <p className="dispatch-call__facts">
        {words.asked(receiverWho(call, names), serviceDateText(call.requested_date))}
      </p>
      <p className="dispatch-call__facts">
        {words.standing(serviceDateText(record.card.committed_date))}
      </p>
    </div>
  );
}
