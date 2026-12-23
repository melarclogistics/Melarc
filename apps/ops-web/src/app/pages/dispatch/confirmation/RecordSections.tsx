import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { ConfirmationDialog } from '../../../../components/ui/confirmation/ConfirmationDialog';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../../components/ui/field/Field';
import { Link } from '../../../../components/ui/link/Link';
import { Section } from './Section';
import { Select } from '../../../../components/ui/select/Select';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { Timeline, type TimelineEntry } from '../../../../components/ui/timeline/Timeline';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  escalateRecipientConfirmation,
  reinstateRefusedConfirmation,
  sendPreDeliverySms,
} from '../../../../platform/dispatch/confirmation-commands';
import {
  ESCALATION_REASONS,
  reachedWithNoArrangement,
  type AttemptView,
  type ConfirmationRecordView,
  type MorningNoticeView,
} from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS, MORNING_WORDS } from '../../../../platform/problem/dispatch-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { formatInstant } from '../../../../platform/time/format-time';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import { deliveryCommitmentPath, deliveryLocationChangePath } from '../order-day/order-day-paths';
import {
  CALL_SENTENCE,
  MORNING_NOTICE_MAP,
  morningNextStep,
  NOTICE_BLOCKER_WORDS,
  OUTCOME_WORDS,
  ACTOR_WORDS,
  REVIEW_REASON_WORDS,
} from '../dispatch-presentation';
import { earlySendOffered } from './record-offers';
import { answeredByText, askedByText, type ReceiverNames } from './ReceiverDay';

/** The parcel and where it goes: **the number to dial is here and in no list**. The label of the card is the read's own; no original is claimed that no read gives. */
export function ParcelFacts({ record }: { readonly record: ConfirmationRecordView }) {
  const { card } = record;
  const me = useSignedInSession();
  const place = [card.destination.address, card.destination.landmark].filter(Boolean).join(', ');
  return (
    <Section title="The parcel">
      <DescriptionList
        items={[
          { label: 'Recipient', value: card.recipient_name },
          { label: 'Number to dial', value: card.recipient_phone, code: true },
          { label: 'Where', value: place },
          ...(card.refined_location_note === null
            ? []
            : [{ label: 'Agreed place', value: card.refined_location_note }]),
          { label: 'Area', value: card.zone_name },
          { label: 'Promised for', value: card.committed_date },
          // The two screens of the order's place and day (E5): each is offered to a session that may open it, and the screen says what that session may do there.
          ...(me?.holds('dispatch.read') === true
            ? [
                {
                  label: 'A different place',
                  value: (
                    <Link to={deliveryLocationChangePath(card.order_id)}>
                      Requests to change the place
                    </Link>
                  ),
                },
              ]
            : []),
          ...(me?.holds('delivery.read') === true
            ? [
                {
                  label: 'The day',
                  value: (
                    <Link to={deliveryCommitmentPath(card.order_id)}>
                      The days promised, and moving the day
                    </Link>
                  ),
                },
              ]
            : []),
          {
            label: 'Who pays',
            value:
              card.payment_state === 'NOTHING_DUE'
                ? 'Nothing is due from the recipient'
                : 'The recipient pays at the door',
          },
          ...(card.sender_name === null ? [] : [{ label: 'Sender', value: card.sender_name }]),
        ]}
      />
    </Section>
  );
}

/**
 * What the call's state means for the officer, in one sentence under the code of the record. **A hold that came of a call which reached the recipient and agreed nothing says so**: the details do not
 * need correcting, the office has an arrangement to decide. It is the last call that counts (one kept as history counts for nothing) that says it; any other hold keeps the state's own sentence.
 */
export function callSentenceOf(record: ConfirmationRecordView): string {
  if (record.state === 'DETAILS_CORRECTION_REQUIRED') {
    const last = record.confirmation_attempts.findLast((attempt) => !attempt.superseded);
    if (last !== undefined && reachedWithNoArrangement(last)) {
      return CALL_WORDS.noArrangement.sentence;
    }
  }
  return CALL_SENTENCE[record.state] ?? '';
}

function attemptEntry(attempt: AttemptView, names: ReceiverNames): TimelineEntry {
  const when = formatInstant(attempt.attempted_at) ?? attempt.attempted_at;
  // A reschedule that names no day is a reached call with no arrangement agreed: not "asked for another day", and never a missed call, a refusal or a charge.
  const none = reachedWithNoArrangement(attempt);
  const title = none
    ? CALL_WORDS.noArrangement.history
    : `${OUTCOME_WORDS[attempt.outcome]}${attempt.reason_label === null ? '' : `: ${attempt.reason_label}`}`;
  return {
    key: attempt.attempt_id ?? attempt.attempted_at,
    title,
    details: (
      <>
        <span>
          {ACTOR_WORDS[attempt.performed_by_actor_type]}, {when}
          {attempt.takeover ? ', taken over' : ''}
        </span>
        {none ? <span> {CALL_WORDS.noArrangement.historyDetail}</span> : null}
        {none && answeredByText(attempt, names) !== undefined ? (
          <span> {answeredByText(attempt, names)}</span>
        ) : null}
        {none && !attempt.superseded ? <span> {CALL_WORDS.noArrangement.historyHeld}</span> : null}
        {attempt.requested_date === null ? null : (
          <span>
            {' '}
            Asked for {attempt.requested_date}. {askedByText(attempt, names)}
          </span>
        )}
        {attempt.note === null || attempt.note === '' ? null : <span> {attempt.note}</span>}
        {attempt.superseded ? (
          <span> This call was about earlier details, so it counts for nothing now.</span>
        ) : null}
      </>
    ),
  };
}

/** Every call of the parcel, newest first, **a call about earlier details kept and said**. */
export function AttemptsList({
  record,
  receiverNames,
}: {
  readonly record: ConfirmationRecordView;
  /** The receivers of the parcel by contact: a call a receiver spoke on is told with the receiver's name where the contacts give it. */
  readonly receiverNames: ReceiverNames;
}) {
  const attempts = [...record.confirmation_attempts].reverse();
  return (
    <Section title="Calls so far">
      {attempts.length === 0 ? (
        <p>Nobody has called this recipient yet.</p>
      ) : (
        <Timeline
          label="Calls to this recipient"
          entries={attempts.map((each) => attemptEntry(each, receiverNames))}
        />
      )}
    </Section>
  );
}

/**
 * Where the delivery-morning text stands and what to do about it: **no blind resend.** The text is decided by the check and goes once; the early send is offered only while nothing is decided, and a refusal
 * says what to settle first. A failed, missed or uncertain text is told on the call, and nothing here sends it again.
 */
export function MorningTextSection({
  orderId,
  notice,
  canWork,
  onSent,
  onReload,
}: {
  readonly orderId: string;
  readonly notice: MorningNoticeView | null;
  readonly canWork: boolean;
  readonly onSent: (notice: MorningNoticeView) => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [asking, setAsking] = useState(false);
  if (notice === null) {
    return (
      <Section title="Delivery text">
        <p>No delivery text is planned for this parcel.</p>
      </Section>
    );
  }
  const next = morningNextStep(notice.state);
  const offered = earlySendOffered(notice, canWork);
  // A text of a later day reads "not due yet" and is not on offer: it goes on its own day, and nothing here sends it early.
  const later = notice.state === 'NOT_DUE' && !notice.may_send_now;
  // The hub has set no time: nothing is sent by itself, and the officer may ask (the record does not say that nothing holds the parcel back, so no word claims that the text can go).
  const unset = notice.state === 'NOT_CONFIGURED';
  return (
    <Section title="Delivery text">
      <p>
        <StatusBadge status={notice.state} map={MORNING_NOTICE_MAP} />
      </p>
      {notice.reason === undefined ? null : (
        <p>{NOTICE_BLOCKER_WORDS[notice.reason] ?? 'It is held back.'}</p>
      )}
      {next === undefined ? null : <p>{next}</p>}
      {later ? <p>{MORNING_WORDS.laterDay}</p> : null}
      {unset ? <p>{MORNING_WORDS.notConfigured.nothingByItself}</p> : null}
      {unset && offered ? <p>{MORNING_WORDS.notConfigured.maySend}</p> : null}
      {notice.at === undefined ? null : <p>As of {formatInstant(notice.at) ?? notice.at}.</p>}
      {offered ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setAsking(true);
          }}
        >
          Send the text now
        </Button>
      ) : null}
      {asking ? (
        <ConfirmationDialog<MorningNoticeView>
          open
          title="Send the delivery text now?"
          consequence={
            unset ? (
              <p>{MORNING_WORDS.notConfigured.consequence}</p>
            ) : (
              <p>
                The recipient is told the parcel comes today and what they owe. It goes once: the
                next check will not send it again.
              </p>
            )
          }
          confirmLabel="Send the text"
          operation="sendPreDeliverySms"
          retryable
          send={(_command, key) => sendPreDeliverySms(client, orderId, key)}
          onDone={(next) => {
            setAsking(false);
            onSent(next);
          }}
          onCancel={() => {
            setAsking(false);
          }}
          onReload={onReload}
        />
      ) : null}
    </Section>
  );
}

type Word = 'RECIPIENT' | 'VENDOR';

const WORD_TEXT: Readonly<
  Record<Word, { readonly title: string; readonly label: string; readonly confirm: string }>
> = {
  RECIPIENT: {
    title: 'Record the recipient’s agreement?',
    label: 'What the recipient said',
    confirm: 'Record the agreement',
  },
  VENDOR: {
    title: 'Record the sender’s confirmation?',
    label: 'What the sender said',
    confirm: 'Record the confirmation',
  },
};

/** One word of the two that lift a refusal, with its note. The parcel is called again only once both are recorded. */
function WordDialog({
  orderId,
  word,
  onDone,
  onCancel,
  onReload,
}: {
  readonly orderId: string;
  readonly word: Word;
  readonly onDone: (reinstated: boolean) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const text = WORD_TEXT[word];
  return (
    <ActDialog<{ readonly note: string }, { readonly reinstated: boolean }>
      open
      title={text.title}
      consequence={
        <p>
          A refusal is lifted by the recipient’s agreement and the sender’s confirmation together.
          One without the other changes nothing.
        </p>
      }
      confirmLabel={text.confirm}
      operation="reinstateRefusedConfirmation"
      retryable
      build={() => {
        const said = note.trim();
        if (said === '') {
          setError('Write what was said.');
          return undefined;
        }
        return { note: said };
      }}
      send={(command, key) =>
        reinstateRefusedConfirmation(client, orderId, { party: word, note: command.note }, key)
      }
      onDone={(result) => {
        onDone(result.reinstated);
      }}
      onCancel={onCancel}
      onReload={onReload}
    >
      <Field label={text.label} required {...(error === undefined ? {} : { error })}>
        <Textarea
          name="note"
          rows={3}
          maxLength={1000}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
    </ActDialog>
  );
}

/**
 * What a refused or a stuck parcel offers: both words after a refusal (**neither an extension nor a fresh call lifts a standing refusal**), and a senior decision where the avenues are used up.
 * A parcel the sender's confirmation or the recipient's agreement has not answered says which word is missing.
 */
export function HoldSection({
  record,
  canWork,
  onChanged,
  onReload,
}: {
  readonly record: ConfirmationRecordView;
  readonly canWork: boolean;
  readonly onChanged: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [word, setWord] = useState<Word | null>(null);
  const [escalating, setEscalating] = useState(false);
  const [reason, setReason] = useState<(typeof ESCALATION_REASONS)[number] | ''>('');
  const [note, setNote] = useState('');
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [escalationError, setEscalationError] = useState<string | undefined>(undefined);
  const refused = record.state === 'REFUSED';
  const escalatable =
    canWork && !refused && record.state !== 'CONFIRMED' && record.state !== 'ESCALATED';
  if (!refused && !escalatable && record.state !== 'ESCALATED') return null;
  return (
    <Section title={refused ? 'A refusal to answer' : 'Senior decision'}>
      {said === undefined ? null : <Alert variant="success">{said}</Alert>}
      {record.state === 'ESCALATED' ? <p>This parcel is waiting for a senior decision.</p> : null}
      {refused ? (
        <>
          <p>
            The recipient refused. The parcel is called again only after the recipient’s agreement
            and the sender’s confirmation are both recorded. An extension or a new call does not
            change that.
          </p>
          {canWork ? (
            <div className="dispatch-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setWord('RECIPIENT');
                }}
              >
                Record the recipient’s agreement
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setWord('VENDOR');
                }}
              >
                Record the sender’s confirmation
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      {escalatable ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setEscalating(true);
          }}
        >
          Send for a senior decision
        </Button>
      ) : null}
      {word === null ? null : (
        <WordDialog
          orderId={record.order_id}
          word={word}
          onCancel={() => {
            setWord(null);
          }}
          onReload={onReload}
          onDone={(reinstated) => {
            setWord(null);
            setSaid(
              reinstated
                ? 'Both words are recorded. The parcel will be called again.'
                : 'Recorded. The other word is still needed.',
            );
            onChanged();
          }}
        />
      )}
      {escalating ? (
        <ActDialog<
          { readonly reason: (typeof ESCALATION_REASONS)[number]; readonly note: string },
          void
        >
          open
          title="Send this parcel for a senior decision?"
          consequence={<p>Use this only where the ways of reaching the recipient are used up.</p>}
          confirmLabel="Send for a decision"
          operation="escalateRecipientConfirmation"
          retryable
          build={() => {
            const said = note.trim();
            if (reason === '' || said === '') {
              setEscalationError(reason === '' ? 'Choose a reason.' : 'Write a note.');
              return undefined;
            }
            return { reason, note: said };
          }}
          send={(command, key) =>
            escalateRecipientConfirmation(
              client,
              record.order_id,
              { reason_code: command.reason, note: command.note },
              key,
            )
          }
          onDone={() => {
            setEscalating(false);
            setSaid('Sent for a senior decision.');
            onChanged();
          }}
          onCancel={() => {
            setEscalating(false);
          }}
          onReload={onReload}
        >
          <Field
            label="Why"
            required
            {...(escalationError === undefined ? {} : { error: escalationError })}
          >
            <Select
              name="reason"
              value={reason}
              onChange={(event) => {
                setReason(event.target.value as typeof reason);
                setEscalationError(undefined);
              }}
            >
              <option value="">Choose a reason</option>
              {ESCALATION_REASONS.map((each) => (
                <option key={each} value={each}>
                  {REVIEW_REASON_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note" required>
            <Textarea
              name="note"
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
                setEscalationError(undefined);
              }}
            />
          </Field>
        </ActDialog>
      ) : null}
    </Section>
  );
}
