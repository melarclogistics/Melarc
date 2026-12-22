import { Button } from '../../../../components/ui/button/Button';
import { CommandOutcomeNotice } from '../../../../components/ui/reason-confirmation/command-outcome';
import { useApiClient } from '../../../../platform/api/api-client';
import { useConfirmedCommand } from '../../../../platform/api/use-confirmed-command';
import {
  recordConfirmationAttempt,
  type ConfirmationAttemptBody,
} from '../../../../platform/dispatch/confirmation-commands';
import type {
  AgreementFollowUpView,
  ConfirmationRecordView,
} from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { serviceDateText } from '../../pickup/pickup-presentation';
import { cedisText } from './call-form-model';

/**
 * **The call a held parcel takes while a change waits for the recipient's agreement** (SLICE-002, Batch 14's repairs, C2): the recipient's own word, to exactly the amount of the change, for exactly its place (or its
 * day, where it moves one), about the version the record reads now. It is what the server's `agreement_follow_up` offers and nothing more: no outcome to choose, no amount to type, no place to change, no receiver
 * and no time. **The page works out none of it**: the amount, the place and the day are the API's, the officer says only that the recipient agreed to exactly that, and the server judges the call (it is refused for
 * any other place, amount or speaker). It applies no place and no day and leaves the request that waits as it is.
 */
export function agreementFollowUpBody(
  version: string,
  followUp: AgreementFollowUpView,
): ConfirmationAttemptBody {
  const agreement = {
    agreed_by: 'RECIPIENT',
    amount_due_minor: followUp.amount_due_minor,
  } as const;
  return followUp.moves_day
    ? {
        contact_version: version,
        outcome: 'reschedule',
        requested_date: followUp.service_date,
        agreement,
      }
    : {
        contact_version: version,
        outcome: 'address_correction',
        corrected_address: {
          address: followUp.place.address,
          ...(followUp.place.landmark === undefined ? {} : { landmark: followUp.place.landmark }),
        },
        agreement,
      };
}

interface FollowUpCommand {
  readonly body: ConfirmationAttemptBody;
}

export function AgreementFollowUp({
  record,
  followUp,
  onRecorded,
  onReload,
}: {
  readonly record: ConfirmationRecordView;
  readonly followUp: AgreementFollowUpView;
  readonly onRecorded: (record: ConfirmationRecordView) => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const command = useConfirmedCommand<FollowUpCommand, ConfirmationRecordView>({
    send: (sent, key) => recordConfirmationAttempt(client, record.order_id, sent.body, key),
    onDone: onRecorded,
    onReload,
    retryable: true,
    operation: 'recordConfirmationAttempt',
  });
  const W = CALL_WORDS.agreementFollowUp;
  const amount = cedisText(followUp.amount_due_minor);
  const day = serviceDateText(followUp.service_date);
  return (
    <div className="dispatch-call__follow-up" role="group" aria-label={W.title}>
      <p>
        <strong>{W.title}</strong>
      </p>
      <p>
        {followUp.moves_day
          ? W.askDay(amount, day)
          : W.askPlace(amount, followUp.place.address, day)}
      </p>
      <p>{W.only}</p>
      <CommandOutcomeNotice command={command} />
      {command.phase === 'unknown' ? (
        <div className="dispatch-call__recovery">
          <Button type="button" variant="secondary" data-recovery onClick={command.checkRecord}>
            Check the record
          </Button>
          {command.canRetry ? (
            <Button
              type="button"
              onClick={() => {
                void command.retry();
              }}
            >
              Try again
            </Button>
          ) : null}
        </div>
      ) : command.phase === 'conflict' ? (
        <div className="dispatch-call__recovery">
          <Button type="button" data-recovery onClick={command.checkRecord}>
            Read the record again
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          loading={command.phase === 'sending'}
          disabled={command.locked}
          onClick={() => {
            void command.submit({ body: agreementFollowUpBody(record.contact_version, followUp) });
          }}
        >
          {W.act(amount)}
        </Button>
      )}
    </div>
  );
}
