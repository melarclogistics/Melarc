import { useState } from 'react';

import { Field } from '../../../components/ui/field/Field';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { returnPickupStopToPool } from '../../../platform/manifest/manifest-commands';
import type { StopView } from '../../../platform/manifest/manifest-shape';
import { ActDialog } from './ManifestActDialogs';
import { RETURN_TO_POOL_WORDS as W } from './manifest-presentation';

interface ReturnCommand {
  readonly note: string;
}

/**
 * Ops returns the request of a stop that was skipped because the run was cut short to the pool (`returnPickupStopToPool`, `pickup.stop.skip`; SLICE-001, Stage 5, item 5; D-CL5): the request goes back to the
 * pool of requests no run holds, with the same promise and no rider, and can go on the next run. **A note in words is required** and is kept with the act, which is sent on the version of the stop the page
 * read and under a key, so that a lost answer is never a second return and a stop that changed since is told and never overwritten. It cannot be undone, and the dialog says so.
 */
export function ReturnToPoolDialog({
  stopId,
  version,
  onCancel,
  onDone,
  onReload,
}: {
  readonly stopId: string;
  /** The stop's `ETag`, exactly as the read gave it. */
  readonly version: string;
  readonly onCancel: () => void;
  readonly onDone: (stop: StopView) => void;
  /** The stop is not as it was read: the page reads it again. */
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <ActDialog<ReturnCommand, StopView>
      open
      title={W.title}
      consequence={<p>{W.description}</p>}
      confirmLabel={W.confirm}
      confirmVariant="primary"
      cancelLabel={W.cancel}
      size="lg"
      operation="returnPickupStopToPool"
      retryable
      build={() => {
        const said = note.trim();
        if (said === '') {
          setError(W.noteRequired);
          return undefined;
        }
        return { note: said };
      }}
      send={(command, key) => returnPickupStopToPool(client, stopId, version, command.note, key)}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.code === 'REASON_REQUIRED') setError(W.noteRequired);
      }}
    >
      <Field
        label={W.noteLabel}
        help={W.noteHelp}
        required
        {...(error === undefined ? {} : { error })}
      >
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
