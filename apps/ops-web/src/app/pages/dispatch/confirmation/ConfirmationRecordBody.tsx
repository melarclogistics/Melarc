import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '../../../../components/ui/button/Button';
import { ReadState } from '../../../../components/ui/read-state/ReadState';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { RecordPage } from '../../../../components/ui/templates/RecordPage';
import {
  confirmationQueueKey,
  confirmationRecordKey,
  useCallReasons,
  useConfirmationRecord,
  useContactException,
  useOrderContacts,
} from '../../../../platform/dispatch/use-confirmation-queries';
import type { ConfirmationRecordView } from '../../../../platform/dispatch/confirmation-shape';
import { writeAnswer } from '../../../../platform/query/write-answer';
import { useRefreshQueueSummary } from '../../../../platform/queue-summary/use-queue-summary';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { CALL_STATE_MAP } from '../../orders/orders-presentation';
import '../dispatch-pages.css';
import { CallSection, type ReceiverSelection, type SpeakerState } from './CallSection';
import { ContactsSection } from './ContactsSection';
import {
  AttemptsList,
  callSentenceOf,
  HoldSection,
  MorningTextSection,
  ParcelFacts,
} from './RecordSections';
import type { ReceiverNames } from './ReceiverDay';
import { SenderSection } from './SenderSection';

/**
 * The authorised record of one parcel's call (SLICE-002, E2; R2), in the queue's side panel and on its own page: the same composition. **Each part is read under its own key and each act needs its own**, so
 * a session that holds only some of them keeps what it may do and loses nothing it may: the call and the contacts are the calls' work key, the sender's exception is read under the delivery key, and applying a
 * corrected number needs the order's price read and its change. The record is read again after every act (and by the officer's own press), and **the call's claim, takeover, status and notices are read
 * again whether or not the record's version moved**, because the version covers the order and its confirmation and not who is calling.
 */
/** The last three digits of a number, to tell receivers apart without showing the number: nothing when there are not three. */
function numberEnding(phone: string): string | null {
  const digits = phone.replace(/\D/gu, '');
  return digits.length >= 3 ? digits.slice(-3) : null;
}

export function ConfirmationRecordBody({
  orderId,

  onChanged,
}: {
  readonly orderId: string;
  /** An act changed the parcel: the queue beside it reads again. */
  readonly onChanged?: () => void;
}) {
  const me = useSignedInSession();
  const client = useQueryClient();
  const refreshSummary = useRefreshQueueSummary();
  const record = useConfirmationRecord(orderId, me !== undefined);
  const canWork = me?.holds('dispatch.recipient_confirmation.work') ?? false;
  const canReadException = me?.holds('delivery.read') ?? false;
  const canApply =
    (me?.holds('pricing.read') ?? false) && (me?.holds('hub.intake.itemize') ?? false);
  const contacts = useOrderContacts(
    orderId,
    record.data?.delivery_day?.date ?? undefined,
    record.isSuccess,
  );
  const exception = useContactException(orderId, canReadException && record.isSuccess);
  const reasons = useCallReasons(canWork && record.isSuccess);
  // Who agreed, chosen where the number is read (the independent review of PR #158, finding 2): the call tells the contacts whether it asks and which receiver is chosen, and the contacts ask for a receiver by its identifier.
  const [speaker, setSpeaker] = useState<SpeakerState>({ asks: false, chosen: null });
  const [selection, setSelection] = useState<ReceiverSelection | null>(null);
  if (me === undefined) return null;
  // Every receiver of the parcel by contact, an ended one too: a call a receiver spoke on is told with its name, and the calls of an ended receiver are still its own.
  const receiverNames: ReceiverNames = new Map(
    (contacts.data?.items ?? [])
      .filter((each) => each.purpose === 'DESIGNATED_RECEIVER')
      .map((each) => [each.id, each.name] as const),
  );

  const changed = (): void => {
    void refreshSummary();
    onChanged?.();
  };
  const readAgain = async (): Promise<void> => {
    await Promise.all([
      record.refetch(),
      contacts.refetch(),
      canReadException ? exception.refetch() : undefined,
    ]);
    changed();
  };
  // A call can change what the sender is told (a place applied, a day moved, a notice decided) and who the parcel's contacts are (a receiver named on the call): both are read again with the queue, and the
  // record is the answer the call gave, written and not read.
  const recorded = (next: ConfirmationRecordView): void => {
    void writeAnswer(client, confirmationRecordKey(orderId), next);
    void client.invalidateQueries({ queryKey: confirmationQueueKey });
    void contacts.refetch();
    if (canReadException) void exception.refetch();
    changed();
  };

  return (
    <ReadState<ConfirmationRecordView>
      query={record}
      operation="getRecipientConfirmation"
      permission="dispatch.read"
      capability="see the calls to recipients"
      loadingLabel="Loading the call…"
      isEmpty={() => false}
      empty={null}
    >
      {(view) => (
        <RecordPage
          header={{
            code: view.card.order_code,
            status: <StatusBadge status={view.state} map={CALL_STATE_MAP} />,
            sentence: `${view.card.recipient_name}. ${callSentenceOf(view)}`.trim(),
          }}
          acts={{
            secondary: (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  void readAgain();
                }}
              >
                Read again
              </Button>
            ),
          }}
          main={
            <>
              <CallSection
                record={view}
                canWork={canWork}
                reasons={{
                  status: reasons.status,
                  reasons: reasons.data ?? [],
                  error: reasons.error,
                  refetch: () => {
                    void reasons.refetch();
                  },
                }}
                receivers={{
                  status: contacts.status,
                  list: (contacts.data?.items ?? [])
                    .filter(
                      (each) => each.purpose === 'DESIGNATED_RECEIVER' && each.state === 'ACTIVE',
                    )
                    .map((each) => ({
                      id: each.id,
                      name: each.name,
                      hint: numberEnding(each.phone),
                      digits: each.phone.replace(/\D/gu, ''),
                    })),
                  names: receiverNames,
                  refetch: () => {
                    void contacts.refetch();
                  },
                }}
                selection={selection}
                onSpeaker={setSpeaker}
                onRecorded={recorded}
                onReload={readAgain}
              />
              <HoldSection
                record={view}
                canWork={canWork}
                onChanged={() => void readAgain()}
                onReload={readAgain}
              />
              <AttemptsList record={view} receiverNames={receiverNames} />
              <SenderSection
                orderId={orderId}
                exception={exception}
                canRead={canReadException}
                canWork={canWork}
                canApply={canApply}
                onChanged={readAgain}
              />
            </>
          }
          side={
            <>
              <ParcelFacts record={view} />
              <MorningTextSection
                orderId={orderId}
                notice={view.morning_notice}
                canWork={canWork}
                onSent={() => {
                  void readAgain();
                }}
                onReload={readAgain}
              />
              <ContactsSection
                orderId={orderId}
                contacts={contacts}
                canWork={canWork}
                onChanged={readAgain}
                speaker={{
                  ...speaker,
                  choose: (id) => {
                    setSelection((current) => ({ id, turn: (current?.turn ?? 0) + 1 }));
                  },
                }}
              />
            </>
          }
        />
      )}
    </ReadState>
  );
}
