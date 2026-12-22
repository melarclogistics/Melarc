import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { Checkbox } from '../../../../components/ui/checkbox/Checkbox';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { LoadingIndicator } from '../../../../components/ui/loading/LoadingIndicator';
import type { PickerOption } from '../../../../components/ui/picker/Picker';
import { ReasonSelect } from '../../../../components/ui/reason-select/ReasonSelect';
import { Select } from '../../../../components/ui/select/Select';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import { reviewedParcelsOf } from '../../../../platform/dispatch/planning-commands';
import { changedPositionsOf } from '../../../../platform/dispatch/planning-shape';
import {
  addDeliveryStops,
  assignDeliveryRider,
  cancelDeliveryRun,
  releaseDeliveryRunForConfirmation,
  removeDeliveryStops,
  reopenDeliveryRun,
  StopsAddFailure,
  transferDeliveryStops,
  type ReopenedRun,
  type StopsAddBody,
} from '../../../../platform/dispatch/run-commands';
import type { RunRecord, RunView } from '../../../../platform/dispatch/run-shape';
import { useRuns, usePoolPages } from '../../../../platform/dispatch/use-planning-queries';
import { useDeliveryRun, useRunReasons } from '../../../../platform/dispatch/use-run-queries';
import { copyFor, problemOf } from '../../../../platform/problem/problem-copy';
import { ADD_PARCELS_WORDS } from '../../../../platform/problem/run-copy';
import type { ReasonChoice } from '../../../../platform/reasons/reason-definitions';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import { RiderPicker } from '../../manifests/RiderPicker';
import { pendingStops, referenceOf, visitOf } from './run-presentation';

/**
 * The acts that plan a draft (SLICE-002, E3 R12), **each its own dialog over its own confirmed command**: assigning a rider, releasing the run for calls, adding parcels, taking them off, moving them to another
 * draft, cancelling the run and reopening it. They never share a button. Each is sent on **the version of the run the page read** and, where the operation takes one, under a key, so that a lost answer is never a
 * second act and a stale version is never a silent overwrite: a conflict says so and offers the record, and what the officer chose stays in the dialog to be looked at again against the run as it is now.
 */
interface ActProps {
  readonly run: RunView;
  /** The run's `ETag`, exactly as the read gave it. */
  readonly etag: string;
  readonly onDone: (record: RunRecord) => void;
  readonly onCancel: () => void;
  /** The run is not as it was read: the page reads it again. */
  readonly onReload: () => unknown;
}

interface Versioned {
  readonly version: string;
}

/* --------------------------------------------------------------------------------------------- the rider */

export function AssignRiderRunDialog({ run, etag, onDone, onCancel, onReload }: ActProps) {
  const client = useApiClient();
  const [rider, setRider] = useState<PickerOption | null>(null);
  const [missing, setMissing] = useState(false);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const error = missing ? 'Choose a rider.' : refused;
  return (
    <ActDialog<Versioned & { readonly riderId: string }, RunRecord>
      open
      title={
        run.assigned_rider_id === null ? 'Assign this rider?' : 'Give the run to another rider?'
      }
      consequence={
        <p>
          Assigning a rider does not release the run, send any message or move any parcel. A run
          that has been released asks the new rider to be ready at once.
        </p>
      }
      confirmLabel="Assign the rider"
      operation="assignDeliveryRider"
      retryable={false}
      build={() => {
        if (rider === null) {
          setMissing(true);
          return undefined;
        }
        return { riderId: rider.value, version: etag };
      }}
      send={(command) => assignDeliveryRider(client, run.id, command.version, command.riderId)}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        // The rider the server will not take is set aside, so that another is chosen and not the same one sent again.
        if (problem.code === 'RIDER_UNAVAILABLE' || problem.code === 'NO_SERVICEABLE_MOTORCYCLE') {
          setRider(null);
          setRefused(copyFor({ operation: 'assignDeliveryRider', code: problem.code }));
        }
      }}
    >
      <RiderPicker
        label="Rider"
        hubId={run.responsible_hub_id}
        value={rider}
        onChange={(next) => {
          setRider(next);
          setMissing(false);
          setRefused(undefined);
        }}
        {...(error === undefined ? {} : { error })}
      />
    </ActDialog>
  );
}

export function ReleaseRunDialog({
  run,
  etag,
  onDone,
  onCancel,
  onReload,
  onRefused,
  onSending,
}: ActProps & {
  readonly onRefused?: () => void;
  /**
   * The act is on its way (true) or has come back, whatever it came back with (false): the page draws the two controls that open this question as busy while it is (`run-release.ts`), so that neither
   * can ask the same question again about an act that was already asked.
   */
  readonly onSending?: (sending: boolean) => void;
}) {
  const client = useApiClient();
  return (
    <ActDialog<Versioned, RunRecord>
      open
      title="Release this run for calls?"
      consequence={
        <p>
          The rider can then call these recipients, and calls already made stand. No message goes to
          any customer, and no parcel changes hands.
        </p>
      }
      confirmLabel="Release for calls"
      operation="releaseDeliveryRunForConfirmation"
      retryable
      build={() => ({ version: etag })}
      send={async (command, key) => {
        onSending?.(true);
        try {
          return await releaseDeliveryRunForConfirmation(client, run.id, command.version, key);
        } finally {
          onSending?.(false);
        }
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      {...(onRefused === undefined ? {} : { onRefused })}
    />
  );
}

/* ---------------------------------------------------------------------------------------- adding parcels */

export function AddParcelsDialog({ run, etag, onDone, onCancel, onReload }: ActProps) {
  const client = useApiClient();
  const pool = usePoolPages({ hubId: run.responsible_hub_id, serviceDate: run.service_date });
  const parcels = pool.data?.pages.flatMap((page) => page.items) ?? [];
  /**
   * What the officer chose, by the order, **with the revision the pool gave it when it was ticked** (Batch 12, finding F): that is what is sent back (`reviewed`), never the latest read's, so that a change the
   * officer never saw is one the API refuses. A parcel already chosen keeps the revision it was chosen with when another parcel of its visit is ticked.
   */
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(new Map());
  /** The parcels the API refused as changed since they were chosen: they are no longer chosen, and are marked until the officer chooses them again. */
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const [reason, setReason] = useState('');
  const [none, setNone] = useState(false);

  /** What is said under a parcel: its visit, when it has more than one parcel, and that it changed after it was chosen, when the API said so. */
  const helpOf = (parcel: (typeof parcels)[number]): string | undefined => {
    const visit =
      parcel.visit_size > 1
        ? `A visit of ${String(parcel.visit_size)} parcels to this recipient`
        : undefined;
    if (!changed.has(parcel.order_id)) return visit;
    return `${visit === undefined ? '' : `${visit}. `}${ADD_PARCELS_WORDS.changed}.`;
  };

  const choose = (orderId: string, on: boolean) => {
    setNone(false);
    const parcel = parcels.find((each) => each.order_id === orderId);
    const next = new Map(chosen);
    // The whole visit goes with the parcel chosen (the server's `visit_key`): a recipient's parcels are added together unless the officer narrows the choice.
    const group =
      parcel === undefined ? [] : parcels.filter((each) => each.visit_key === parcel.visit_key);
    if (on) {
      for (const each of group)
        if (!next.has(each.order_id)) next.set(each.order_id, each.revision);
    } else {
      next.delete(orderId);
      for (const each of group) next.delete(each.order_id);
    }
    setChosen(next);
    // A parcel chosen again, or left out, is no longer told as changed.
    const marked = new Set(changed);
    marked.delete(orderId);
    for (const each of group) marked.delete(each.order_id);
    setChanged(marked);
  };

  return (
    <ActDialog<
      Versioned & {
        readonly orderIds: readonly string[];
        readonly reviewed: NonNullable<StopsAddBody['reviewed']>;
        readonly reason: string;
      },
      RunRecord
    >
      open
      title="Add parcels to this run?"
      consequence={
        <p>
          Each parcel is judged again as it is added. Nothing is added unless every parcel can be. A
          release already made stays, and the calls of an added parcel begin at once.
        </p>
      }
      confirmLabel="Add the parcels"
      operation="addDeliveryStops"
      retryable
      size="lg"
      build={() => {
        if (chosen.size === 0) {
          setNone(true);
          return undefined;
        }
        // The revisions are part of the command: another list of them is another command, under a key of its own.
        const orderIds = [...chosen.keys()];
        return {
          orderIds,
          reviewed: reviewedParcelsOf(
            [...chosen].map(([order_id, revision]) => ({ order_id, revision })),
          ),
          reason: reason.trim(),
          version: etag,
        };
      }}
      send={async (command, key) => {
        try {
          return await addDeliveryStops(
            client,
            run.id,
            command.version,
            {
              order_ids: [...command.orderIds],
              reviewed: [...command.reviewed],
              ...(command.reason === '' ? {} : { priority_reason: command.reason }),
            },
            key,
          );
        } catch (error) {
          // **A parcel changed after the officer chose it** (`parcel_changed`): nothing was added. The parcels the API named, by their places in the list that was sent, are no longer chosen and are marked, the
          // other choices are kept, and the pool is read again, so that the officer sees them as they are now. Nothing is sent again by itself.
          if (error instanceof StopsAddFailure) {
            const named = changedPositionsOf(error.refusal).flatMap((place) => {
              const id = command.orderIds[place];
              return id === undefined ? [] : [id];
            });
            if (named.length > 0) {
              setChosen((current) => {
                const next = new Map(current);
                for (const id of named) next.delete(id);
                return next;
              });
              setChanged((current) => new Set([...current, ...named]));
              void pool.refetch();
            }
          }
          throw error;
        }
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      {pool.status === 'pending' ? (
        <LoadingIndicator label="Loading the parcels that can be added…" />
      ) : pool.status === 'error' ? (
        <Alert variant="danger" announce>
          <p>{problemOf(pool.error, { operation: 'listReadyPool', context: 'run-add' }).message}</p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              void pool.refetch();
            }}
          >
            Try again
          </Button>
        </Alert>
      ) : parcels.length === 0 ? (
        <p>No parcel is waiting in the pool for this day at this hub.</p>
      ) : (
        <fieldset className="dispatch-run-choices">
          <legend>Parcels in the pool for this day</legend>
          {none ? <p className="dispatch-run-error">Choose at least one parcel.</p> : null}
          {parcels.map((parcel) => (
            <Checkbox
              key={parcel.order_id}
              label={`${parcel.card.order_code} · ${parcel.card.recipient_name} · ${parcel.zone.name}`}
              help={helpOf(parcel)}
              // A parcel told as changed is chosen again once the pool has been read again: before that, what the officer would choose is what they were told had changed.
              disabled={changed.has(parcel.order_id) && pool.isFetching}
              checked={chosen.has(parcel.order_id)}
              onChange={(event) => {
                choose(parcel.order_id, event.target.checked);
              }}
            />
          ))}
          {pool.hasNextPage ? (
            <Button
              type="button"
              variant="secondary"
              loading={pool.isFetchingNextPage}
              onClick={() => {
                void pool.fetchNextPage();
              }}
            >
              Show more parcels
            </Button>
          ) : null}
        </fieldset>
      )}
      <Field
        label="Why a higher-priority parcel of a zone is left behind"
        help="Only if you add parcels and leave a higher-priority one of the same zone in the pool."
      >
        <Textarea
          name="priority_reason"
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </Field>
    </ActDialog>
  );
}

/* ---------------------------------------------------------------------------------- taking parcels off */

/** The stops a dialog was asked about that are still pending on the run as it reads now, and those that are not: **the affected rows to look at again before the act is sent**. */
function currentOf(run: RunView, stopIds: readonly string[]) {
  const pending = pendingStops(run).filter((stop) => stop.state === 'PENDING');
  const here = stopIds.filter((id) => pending.some((stop) => stop.id === id));
  const gone = stopIds.filter((id) => !pending.some((stop) => stop.id === id));
  return { here, gone };
}

function ParcelChoices({
  run,
  stopIds,
  chosen,
  onChoose,
  legend,
  gone,
}: {
  readonly run: RunView;
  readonly stopIds: readonly string[];
  readonly chosen: ReadonlySet<string>;
  readonly onChoose: (stopId: string, on: boolean) => void;
  readonly legend: string;
  readonly gone: readonly string[];
}) {
  return (
    <>
      <fieldset className="dispatch-run-choices">
        <legend>{legend}</legend>
        {stopIds.map((id) => {
          const stop = run.stops.find((each) => each.id === id);
          const label = `${referenceOf(run, { stop_id: id })}${stop?.card === null || stop?.card === undefined ? '' : ` · ${stop.card.recipient_name}`}`;
          return (
            <Checkbox
              key={id}
              label={label}
              checked={chosen.has(id)}
              disabled={gone.includes(id)}
              onChange={(event) => {
                onChoose(id, event.target.checked);
              }}
              {...(stop === undefined || visitOf(run, stop).length < 2
                ? {}
                : { help: 'Goes to the same recipient as another parcel of this run.' })}
            />
          );
        })}
      </fieldset>
      {gone.length === 0 ? null : (
        <Alert variant="danger" announce>
          <p>
            {`${gone.map((id) => referenceOf(run, { stop_id: id })).join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer waiting on this run, so ${gone.length === 1 ? 'it was' : 'they were'} left out. Check the list before you go on.`}
          </p>
        </Alert>
      )}
    </>
  );
}

export function TakeOffDialog({
  run,
  etag,
  stopIds,
  onDone,
  onCancel,
  onReload,
}: ActProps & { readonly stopIds: readonly string[] }) {
  const client = useApiClient();
  const reasons = useRunReasons('DELIVERY_STOP_REMOVAL');
  const { here, gone } = currentOf(run, stopIds);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(stopIds));
  const [code, setCode] = useState('');
  const [choice, setChoice] = useState<ReasonChoice | undefined>(undefined);
  const [note, setNote] = useState('');
  const [error, setError] = useState<
    { field: 'parcels' | 'reason' | 'note'; text: string } | undefined
  >(undefined);
  const taking = here.filter((id) => chosen.has(id));

  return (
    <ActDialog<
      Versioned & { readonly ids: readonly string[]; readonly code: string; readonly note: string },
      RunRecord
    >
      open
      title={
        taking.length === 1
          ? 'Take this parcel off the run?'
          : `Take ${String(taking.length)} parcels off the run?`
      }
      consequence={
        <p>
          The parcels are taken off together or not at all. Nothing is deleted: each stays in the
          run’s history, its order goes back to where it was and is in the pool again once it is
          eligible. A recipient’s parcels go together unless you narrow the choice.
        </p>
      }
      confirmLabel="Take off"
      confirmVariant="danger"
      operation="removeDeliveryStop"
      retryable
      build={() => {
        if (taking.length === 0) {
          setError({ field: 'parcels', text: 'Choose at least one parcel.' });
          return undefined;
        }
        if (code === '') {
          setError({ field: 'reason', text: 'Choose a reason.' });
          return undefined;
        }
        if (choice?.requiresNote === true && note.trim() === '') {
          setError({ field: 'note', text: 'This reason needs a note.' });
          return undefined;
        }
        return { ids: taking, code, note: note.trim(), version: etag };
      }}
      send={(command, key) =>
        removeDeliveryStops(
          client,
          run.id,
          command.version,
          {
            stop_ids: [...command.ids],
            reason_code: command.code,
            ...(command.note === '' ? {} : { note: command.note }),
          },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.code === 'REASON_NOT_ACTIVE') {
          setCode('');
          setChoice(undefined);
        }
      }}
    >
      <ParcelChoices
        run={run}
        stopIds={stopIds}
        chosen={chosen}
        gone={gone}
        legend="Parcels to take off"
        onChoose={(id, on) => {
          setError(undefined);
          const next = new Set(chosen);
          if (on) next.add(id);
          else next.delete(id);
          setChosen(next);
        }}
      />
      {error?.field === 'parcels' ? <p className="dispatch-run-error">{error.text}</p> : null}
      <ReasonSelect
        query={reasons}
        value={code}
        onChange={(next, reason) => {
          setCode(next);
          setChoice(reason);
          setError(undefined);
        }}
        {...(error?.field === 'reason' ? { error: error.text } : {})}
      />
      <Field
        label="Note"
        {...(choice?.requiresNote === true ? { required: true } : {})}
        {...(error?.field === 'note' ? { error: error.text } : {})}
      >
        <Textarea
          name="note"
          rows={2}
          maxLength={500}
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

/* ---------------------------------------------------------------------------- moving parcels to a draft */

/** The run the parcels left, as the move answered it, and **the run they went to** (and its code): the answer is the first's alone, so the page is told the second to read it too. */
export interface MovedParcels {
  readonly record: RunRecord;
  readonly targetId: string;
  readonly targetCode: string | undefined;
}

export function MoveParcelsDialog({
  run,
  etag,
  stopIds,
  onDone,
  onCancel,
  onReload,
}: Omit<ActProps, 'onDone'> & {
  readonly stopIds: readonly string[];
  readonly onDone: (moved: MovedParcels) => void;
}) {
  const client = useApiClient();
  const others = useRuns({
    hubId: run.responsible_hub_id,
    serviceDate: run.service_date,
    state: 'DRAFT',
  });
  const [target, setTarget] = useState('');
  // The other run is read for the version the move names for it: both runs' versions travel with the act, and both are read again after it.
  const targetRun = useDeliveryRun(target, { enabled: target !== '' });
  const { here, gone } = currentOf(run, stopIds);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(stopIds));
  const [error, setError] = useState<string | undefined>(undefined);
  const moving = here.filter((id) => chosen.has(id));
  const candidates = others.data?.items.filter((other) => other.id !== run.id) ?? [];

  return (
    <ActDialog<
      Versioned & {
        readonly ids: readonly string[];
        readonly targetId: string;
        readonly targetCode: string | undefined;
        readonly targetVersion: string;
      },
      MovedParcels
    >
      open
      title={
        moving.length === 1
          ? 'Move this parcel to another run?'
          : `Move ${String(moving.length)} parcels to another run?`
      }
      consequence={
        <p>
          The parcels move to the other draft in one act: both runs change or neither does. Each
          parcel is judged as an addition to the other run, and its calls and confirmations go with
          it.
        </p>
      }
      confirmLabel="Move the parcels"
      operation="transferDeliveryStops"
      retryable
      build={() => {
        if (moving.length === 0) {
          setError('Choose at least one parcel.');
          return undefined;
        }
        if (target === '' || targetRun.data === undefined) {
          setError('Choose the run the parcels go to, and wait until it has been read.');
          return undefined;
        }
        return {
          ids: moving,
          targetId: target,
          targetCode: candidates.find((other) => other.id === target)?.code,
          targetVersion: targetRun.data.etag,
          version: etag,
        };
      }}
      send={async (command, key) => ({
        record: await transferDeliveryStops(
          client,
          run.id,
          command.version,
          {
            stop_ids: [...command.ids],
            target_run_id: command.targetId,
            target_etag: command.targetVersion,
          },
          key,
        ),
        // The run they went to is the command's, never the field's now: the officer may have touched it while the answer was on its way.
        targetId: command.targetId,
        targetCode: command.targetCode,
      })}
      onDone={onDone}
      onCancel={onCancel}
      // The act is refused whole, so both runs are read again: the version of the other one is no longer the one the move named.
      onReload={() => Promise.all([onReload(), target === '' ? undefined : targetRun.refetch()])}
    >
      <ParcelChoices
        run={run}
        stopIds={stopIds}
        chosen={chosen}
        gone={gone}
        legend="Parcels to move"
        onChoose={(id, on) => {
          setError(undefined);
          const next = new Set(chosen);
          if (on) next.add(id);
          else next.delete(id);
          setChosen(next);
        }}
      />
      <Field
        label="Move to"
        required
        {...(error === undefined ? {} : { error })}
        help="Only the other drafts of this hub for the same day are listed."
      >
        <Select
          name="target"
          value={target}
          onChange={(event) => {
            setTarget(event.target.value);
            setError(undefined);
          }}
        >
          <option value="">Choose a run</option>
          {candidates.map((other) => (
            <option key={other.id} value={other.id}>
              {other.code}
              {other.parcel_count === null ? '' : ` · ${String(other.parcel_count)} parcels`}
              {other.assigned_rider_id === null ? ' · no rider' : ''}
            </option>
          ))}
        </Select>
      </Field>
      {others.status === 'pending' ? <LoadingIndicator label="Loading the other runs…" /> : null}
      {others.status === 'error' ? (
        <Alert variant="danger" announce>
          <p>{problemOf(others.error, { operation: 'listDeliveryRuns' }).message}</p>
        </Alert>
      ) : null}
      {others.status === 'success' && candidates.length === 0 ? (
        <p>There is no other draft run for this day at this hub.</p>
      ) : null}
      {target !== '' && targetRun.status === 'pending' ? (
        <LoadingIndicator label="Reading the other run…" />
      ) : null}
      {target !== '' && targetRun.status === 'error' ? (
        <Alert variant="danger" announce>
          <p>{problemOf(targetRun.error, { operation: 'getDeliveryRun' }).message}</p>
        </Alert>
      ) : null}
    </ActDialog>
  );
}

/* ------------------------------------------------------------------------------ cancelling and reopening */

export function CancelRunDialog({ run, etag, onDone, onCancel, onReload }: ActProps) {
  const client = useApiClient();
  const reasons = useRunReasons('DELIVERY_RUN_CANCELLATION');
  const [code, setCode] = useState('');
  const [choice, setChoice] = useState<ReasonChoice | undefined>(undefined);
  const [note, setNote] = useState('');
  const [references, setReferences] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState<
    { field: 'reason' | 'note' | 'references'; text: string } | undefined
  >(undefined);
  const stops = pendingStops(run);
  // A load the office approved and the rider has not yet received is cancelled when the hub has accounted for every one of its parcels, each with the reference of the hub's own count.
  const counted = run.approval?.state === 'APPROVED';

  return (
    <ActDialog<
      Versioned & {
        readonly code: string;
        readonly note: string;
        readonly accounted: readonly { readonly order_id: string; readonly reference: string }[];
      },
      RunRecord
    >
      open
      title="Cancel this run?"
      consequence={
        <p>
          Every parcel on the run is taken off and its order goes back to where it was, in the pool
          again once it is eligible. A run that has been received is recalled instead; it is not
          cancelled.
        </p>
      }
      confirmLabel="Cancel the run"
      confirmVariant="danger"
      operation="cancelDeliveryRun"
      retryable
      build={() => {
        if (code === '') {
          setError({ field: 'reason', text: 'Choose a reason.' });
          return undefined;
        }
        if (choice?.requiresNote === true && note.trim() === '') {
          setError({ field: 'note', text: 'This reason needs a note.' });
          return undefined;
        }
        const accounted = stops.map((stop) => ({
          order_id: stop.order_id,
          reference: (references[stop.order_id] ?? '').trim(),
        }));
        if (counted && accounted.some((entry) => entry.reference === '')) {
          setError({
            field: 'references',
            text: 'Give the reference of the hub’s count for every parcel.',
          });
          return undefined;
        }
        return { code, note: note.trim(), accounted: counted ? accounted : [], version: etag };
      }}
      send={(command, key) =>
        cancelDeliveryRun(
          client,
          run.id,
          command.version,
          {
            reason_code: command.code,
            ...(command.note === '' ? {} : { note: command.note }),
            ...(command.accounted.length === 0 ? {} : { accounted_for: [...command.accounted] }),
          },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.code === 'REASON_NOT_ACTIVE') {
          setCode('');
          setChoice(undefined);
        }
      }}
    >
      <ReasonSelect
        query={reasons}
        value={code}
        onChange={(next, reason) => {
          setCode(next);
          setChoice(reason);
          setError(undefined);
        }}
        {...(error?.field === 'reason' ? { error: error.text } : {})}
      />
      <Field
        label="Note"
        {...(choice?.requiresNote === true ? { required: true } : {})}
        {...(error?.field === 'note' ? { error: error.text } : {})}
      >
        <Textarea
          name="note"
          rows={2}
          maxLength={500}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
      {counted ? (
        <fieldset className="dispatch-run-choices">
          <legend>Every parcel accounted for at the hub</legend>
          <p>
            The load was approved, so each parcel is counted at the hub before the run is cancelled.
            Write the reference of the count beside each one.
          </p>
          {error?.field === 'references' ? (
            <p className="dispatch-run-error">{error.text}</p>
          ) : null}
          {stops.map((stop) => (
            <Field
              key={stop.id}
              label={`${stop.card?.order_code ?? 'Parcel'}: reference of the hub’s count`}
            >
              <Input
                name={`count-${stop.order_id}`}
                maxLength={200}
                value={references[stop.order_id] ?? ''}
                onChange={(event) => {
                  setReferences({ ...references, [stop.order_id]: event.target.value });
                  setError(undefined);
                }}
              />
            </Field>
          ))}
        </fieldset>
      ) : null}
    </ActDialog>
  );
}

export function ReopenRunDialog({
  run,
  etag,
  onDone,
  onCancel,
  onReload,
}: Omit<ActProps, 'onDone'> & { readonly onDone: (reopened: ReopenedRun) => void }) {
  const client = useApiClient();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <ActDialog<Versioned & { readonly note: string }, ReopenedRun>
      open
      title="Reopen this run?"
      consequence={
        <p>
          The same run comes back as a draft with its code, its day and its history. A day that has
          passed is not reopened. Each parcel the cancellation released is judged again: those that
          are eligible return after the last stop, and any that cannot are listed with why. The run
          is released again if it is to be called.
        </p>
      }
      confirmLabel="Reopen the run"
      confirmVariant="primary"
      operation="reopenDeliveryRun"
      retryable
      build={() => {
        if (note.trim() === '') {
          setError('Say why the run is reopened.');
          return undefined;
        }
        return { note: note.trim(), version: etag };
      }}
      send={(command, key) => reopenDeliveryRun(client, run.id, command.version, command.note, key)}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      <Field label="Why the run is reopened" required {...(error === undefined ? {} : { error })}>
        <Textarea
          name="note"
          rows={3}
          maxLength={500}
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
