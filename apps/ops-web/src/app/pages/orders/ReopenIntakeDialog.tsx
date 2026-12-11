import { useState } from 'react';

import { Field } from '../../../components/ui/field/Field';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { reopenIntake } from '../../../platform/hub-orders/orders-commands';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { ActDialog } from '../manifests/ManifestActDialogs';
import './orders-pages.css';

const R = WORDS.close.reopen;

interface ReopenCommand {
  readonly reason: string;
}

/**
 * A senior officer reopens a closed vendor (`reopenHubIntake`, `hub.intake.reopen`; SLICE-001, Stage 5, item 2; D-CL9): **a close is final, and this is the controlled way back.** The vendor goes back
 * to being itemized, the close it undoes is kept on record, the vendor is told nothing and its summary is not shown until it is closed again. **A reason in words is required** and is kept with the act,
 * which is sent on the version of the vendor the page read and under a key, so that a lost answer is never a second reopen and a vendor that changed since is told and never overwritten. The API refuses it
 * once an order has been paid for, reserved or sent out, or a change of who pays is waiting, and says which.
 */
export function ReopenIntakeDialog({
  intakeId,
  version,
  onCancel,
  onDone,
  onReload,
}: {
  readonly intakeId: string;
  /** The vendor's `ETag`, exactly as the read gave it. */
  readonly version: string;
  readonly onCancel: () => void;
  readonly onDone: () => void;
  /** The vendor is not as it was read: the page reads it again. */
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <ActDialog<ReopenCommand, undefined>
      open
      title={R.title}
      consequence={<p>{R.description}</p>}
      confirmLabel={R.confirm}
      confirmVariant="primary"
      cancelLabel={R.cancel}
      size="lg"
      operation="reopenHubIntake"
      retryable
      build={() => {
        const said = reason.trim();
        if (said === '') {
          setError(R.reasonRequired);
          return undefined;
        }
        return { reason: said };
      }}
      send={async (command, key) => {
        await reopenIntake(client, intakeId, command.reason, version, key);
        return undefined;
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.code === 'REASON_REQUIRED') setError(R.reasonRequired);
      }}
    >
      <Field
        label={R.reasonLabel}
        help={R.reasonHelp}
        required
        {...(error === undefined ? {} : { error })}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
    </ActDialog>
  );
}
