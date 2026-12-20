import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { DataTable, type DataColumn } from '../../../components/ui/data-table/DataTable';
import { Link } from '../../../components/ui/link/Link';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReorderList, type ReorderItem } from '../../../components/ui/reorder-list/ReorderList';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { useApiClient } from '../../../platform/api/api-client';
import { useConfirmedCommand } from '../../../platform/api/use-confirmed-command';
import {
  removePickupStop,
  setManifestStopOrder,
  type ManifestRecord,
} from '../../../platform/manifest/manifest-commands';
import type { StopView } from '../../../platform/manifest/manifest-shape';
import { useStopRequests } from '../../../platform/manifest/use-manifest-queries';
import type { PickupRequestView } from '../../../platform/pickup/pickup-shape';
import { usePickupReasons } from '../../../platform/pickup/use-pickup-queries';
import { STOPS_WORDS } from '../../../platform/problem/manifest-copy';
import { CommandOutcomeNotice } from '../../../components/ui/reason-confirmation/command-outcome';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import { NoteActDialog } from '../pickup/PickupActDialogs';
import {
  FAILURE_LABELS,
  isSystemSkip,
  isToBeWorked,
  skipReasonText,
  STOP_STATUS_MAP,
  stopsText,
  stopStatusOf,
} from './manifest-presentation';
import '../pickup/pickup-pages.css';
import './manifests-pages.css';

/** What the screen can tell of one stop's pickup, from the stop's own summary or from the request behind it. */
interface StopFacts {
  readonly stop: StopView;
  /** The pickup's operational code, when the stop or its request gave one. */
  readonly code: string | undefined;
  readonly sender: string | undefined;
  readonly place: string | undefined;
  /** Whether the request behind the stop is still being read. */
  readonly reading: boolean;
}

function factsOf(
  stop: StopView,
  requests: ReadonlyMap<string, PickupRequestView | null> | undefined,
  reading: boolean,
): StopFacts {
  const summary = stop.pickup_summary;
  if (summary !== undefined) {
    return {
      stop,
      code: summary.reference,
      sender: summary.sender_display_name,
      place: summary.resolved_pickup_location.address,
      reading: false,
    };
  }
  const request = requests?.get(stop.pickup_request_id.toLowerCase());
  if (request === undefined || request === null) {
    return {
      stop,
      code: undefined,
      sender: undefined,
      place: undefined,
      reading: reading && request === undefined,
    };
  }
  return {
    stop,
    code: request.code,
    sender: request.sender_name,
    place: request.resolved_pickup_location?.address,
    reading: false,
  };
}

function PickupCell({ facts }: { readonly facts: StopFacts }) {
  const href = `/pickup-requests/${facts.stop.pickup_request_id}`;
  return (
    <span className="manifest-stop-line">
      <span className="manifest-nowrap">
        <Link to={href}>{facts.code ?? 'Open the pickup request'}</Link>
      </span>
      {facts.sender === undefined ? null : <span className="manifest-support">{facts.sender}</span>}
      {facts.code === undefined ? (
        <span className="manifest-support">
          {facts.reading ? 'Reading the pickup…' : 'The pickup could not be read here.'}
        </span>
      ) : null}
    </span>
  );
}

/** The pickup's place, as the summary or the request gave it. */
const placeOf = (facts: StopFacts): string => facts.place ?? 'Not shown';

export interface StopsSectionProps {
  readonly record: ManifestRecord;
  /** The stops a refused dispatch named: marked in words, and not by colour alone. */
  readonly flagged: ReadonlySet<string>;
  /** The order was saved: the run as the server answered it, with its new version (the page keeps it as its read and says so). */
  readonly onSaved: (record: ManifestRecord) => void;
  /** The officer asks for the manifest to be read again, after a conflict or an outcome nobody knows. */
  readonly onReload: () => unknown;
  /** A stop was taken off: the draft as the API answered it, and the stop with the pickup's code where it is known. */
  readonly onRemoved: (record: ManifestRecord, removed: RemovedStop) => void;
  /** Whether the order of the stops is being changed, so that the page does not add requests under an order that is not saved. */
  readonly onOrdering?: (ordering: boolean) => void;
}

/** The stop an officer took off, as the page named it when the question was asked. */
export interface RemovedStop {
  readonly stop: StopView;
  readonly code: string | undefined;
}

/**
 * The stops of a run, in their order (surfaces/ops-portal.md section 7, `/manifests/{id}`): the place, the pickup (by its code, never its id),
 * its state as a labelled badge, when the rider arrived, and why it was skipped, with the officer's own note, which is staff's alone. **A stop
 * skipped because its request was cancelled is told as that**, as a stop that needs nothing, and keeps its place when the stops are ordered.
 * Each stop still to be worked of a run in progress offers the Ops skip to a holder of `pickup.stop.skip`.
 *
 * **The order is changed apart from the reading** (`setManifestStopOrder`, a draft only, a holder of `pickup.manifest.create`): "Change the
 * order" turns the table into the reordering control, the order is sent whole with the version read, and "Save this order" is the act. A stop
 * that is no longer to be worked is held in its place and the others are ordered around it; whether the order is acceptable is the server's.
 */
export function StopsSection({
  record,
  flagged,
  onSaved,
  onReload,
  onRemoved,
  onOrdering,
}: StopsSectionProps) {
  const client = useApiClient();
  const me = useSignedInSession();
  const { manifest, etag } = record;
  const stops = manifest.stops;
  const requests = useStopRequests(stops);
  const wantsCatalogue = stops.some(
    (stop) => stop.skipped !== undefined && !isSystemSkip(stop.skipped.reason_code),
  );
  // The labels of the officers' reasons come from the catalogue, when the session may read it; a session that may not is told the skip without them.
  const catalogue = usePickupReasons(
    'PICKUP_STOP_SKIP',
    wantsCatalogue && me?.holds('settings.reason.read') === true,
  );
  const [order, setOrder] = useState<readonly string[] | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  /** Set when the changes are put aside: focus goes to the heading of the stops, where the officer was working (the control they pressed is gone, and the table is drawn in its place). */
  const returnFocus = useRef(false);
  const reordering = order !== undefined;
  // The stop whose removal is being asked about: the question names it, and the note and the key belong to it.
  const [removing, setRemoving] = useState<StopFacts | undefined>(undefined);
  useEffect(() => {
    onOrdering?.(reordering);
  }, [reordering, onOrdering]);
  useEffect(() => {
    if (reordering || !returnFocus.current) return;
    returnFocus.current = false;
    heading.current?.focus();
  }, [reordering]);

  const command = useConfirmedCommand<
    { readonly orderedStopIds: readonly string[]; readonly version: string },
    ManifestRecord
  >({
    send: (sent, key) =>
      setManifestStopOrder(client, manifest.id, sent.version, sent.orderedStopIds, key),
    onDone: (answer) => {
      setOrder(undefined);
      onSaved(answer);
    },
    onReload: () => {
      setOrder(undefined);
      return onReload();
    },
    retryable: true,
    operation: 'setManifestStopOrder',
  });

  useEffect(() => {
    if (command.phase === 'unknown' || command.phase === 'conflict') {
      document.querySelector<HTMLElement>('[data-reorder-recovery]')?.focus();
    }
  }, [command.phase]);

  const canSkip =
    me !== undefined && manifest.state === 'IN_PROGRESS' && me.holds('pickup.stop.skip');
  // A draft's stop still to be worked is taken off by a holder of the key of the draft's own acts, whatever day the draft is for (taking a stop off a draft whose day has passed is how its requests
  // are planned again). The server decides: a stop resolved meanwhile, or a draft that moved, is refused and told.
  const canRemove =
    me !== undefined && manifest.state === 'DRAFT' && me.holds('pickup.manifest.create');
  const manifestId = manifest.id;

  /** The act of a stop that is still to be worked of a run in progress: the Ops skip, to a holder of its key. A link, for it goes to the page that asks why. */
  const skipAct = useCallback(
    (row: StopFacts) =>
      canSkip && isToBeWorked(row.stop) ? (
        <ButtonLink
          to={`/manifests/${manifestId}/stops/${row.stop.id}/skip`}
          variant="secondary"
          aria-label={`Skip stop ${String(row.stop.sequence)}${row.code === undefined ? '' : `, ${row.code}`}`}
        >
          Skip this stop
        </ButtonLink>
      ) : null,
    [canSkip, manifestId],
  );

  /** The act of a stop of a draft that is still to be worked: it is taken off with a note, and kept as history. */
  const removeAct = useCallback(
    (row: StopFacts) =>
      canRemove && row.stop.state === 'PENDING' ? (
        <Button
          type="button"
          variant="secondary"
          aria-label={STOPS_WORDS.remove.label(row.stop.sequence, row.code)}
          onClick={() => {
            setRemoving(row);
          }}
        >
          {STOPS_WORDS.remove.button}
        </Button>
      ) : null,
    [canRemove],
  );

  // Every column stays (none is marked lesser): what the officer reads of a stop is its place and its state, and none of them is lesser. Under 40rem of the table's own box each stop is a card.
  // **The columns are kept while what they draw is the same**: the table draws a cell by the identity of its column's function, so columns made afresh by each render would replace every cell, the
  // control an officer pressed among them, and the question it opens would have no control to give focus back to.
  const columns = useMemo<readonly DataColumn<StopFacts>[]>(
    () => [
      {
        id: 'stop',
        header: 'Stop',
        rowHeader: true,
        align: 'end',
        // The stop's own page, where its parcel photos open one at a time (S1.30).
        cell: (row) => (
          <Link to={`/manifests/${manifestId}/stops/${row.stop.id}`}>
            {String(row.stop.sequence)}
          </Link>
        ),
      },
      { id: 'pickup', header: 'Pickup', cell: (row) => <PickupCell facts={row} /> },
      { id: 'place', header: 'Place', cell: (row) => placeOf(row) },
      {
        id: 'state',
        header: 'State',
        cell: (row) => (
          <StopState facts={row} flagged={flagged.has(row.stop.id)} catalogue={catalogue.data} />
        ),
      },
      ...(canSkip || canRemove
        ? [
            {
              id: 'actions',
              header: 'Actions',
              cell: (row) => (canSkip ? skipAct(row) : removeAct(row)),
            } satisfies DataColumn<StopFacts>,
          ]
        : []),
    ],
    [manifestId, flagged, catalogue.data, canSkip, canRemove, skipAct, removeAct],
  );

  if (me === undefined) return null;
  const canOrder =
    manifest.state === 'DRAFT' && me.holds('pickup.manifest.create') && stops.length > 1;
  const facts = stops.map((stop) => factsOf(stop, requests.data, requests.isFetching));
  const byId = new Map(facts.map((entry) => [entry.stop.id, entry]));

  // The places the server named when it refused the order, as the numbers an officer sees.
  const named = new Set(
    (command.problem?.violations ?? [])
      .map((violation) => /^\/ordered_stop_ids\/(\d+)$/.exec(violation.pointer)?.[1])
      .filter((index): index is string => index !== undefined)
      .map((index) => Number(index) + 1),
  );

  const items: ReorderItem[] = (order ?? stops.map((stop) => stop.id)).flatMap((id) => {
    const entry = byId.get(id);
    if (entry === undefined) return [];
    const movable = isToBeWorked(entry.stop);
    return [
      {
        id,
        label: entry.code ?? `the stop that was number ${String(entry.stop.sequence)}`,
        fixed: !movable,
        ...(movable
          ? {}
          : {
              fixedNote: `${STOP_STATUS_MAP[stopStatusOf(entry.stop)].label}: it keeps its place.`,
            }),
        content: (
          <span className="manifest-stop-line">
            <PickupCell facts={entry} />
            <span className="manifest-support">{placeOf(entry)}</span>
          </span>
        ),
      },
    ];
  });

  const original = stops.map((stop) => stop.id);
  const unchanged = order === undefined || order.every((id, index) => id === original[index]);

  return (
    <Panel title="Stops" headingLevel={2} region headingRef={heading}>
      <p className="manifest-note">
        {stopsText(stops.length)}, in the order the rider is shown them.
      </p>
      {requests.isError ? (
        <Alert variant="danger">
          <p>
            The pickups behind some stops could not be loaded, so those stops are named by their
            place in the order.{' '}
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void requests.refetch();
              }}
            >
              Try again
            </Button>
          </p>
        </Alert>
      ) : null}

      {reordering ? (
        <>
          <p className="manifest-note">
            Use the buttons to move a stop. Nothing changes until you save the order.
          </p>
          <ReorderList
            label="Stops, in order"
            items={items}
            disabled={command.locked}
            onChange={(ids) => {
              setOrder(ids);
              command.dismiss();
            }}
          />
          <div className="manifest-stop__actions">
            <CommandOutcomeNotice command={command} />
          </div>
          {named.size > 0 ? (
            <p className="manifest-note">
              {`The server did not accept the place${named.size === 1 ? '' : 's'} numbered ${[...named].join(', ')}.`}
            </p>
          ) : null}
          <div className="pickup-act__buttons">
            {command.phase === 'unknown' ? (
              <>
                <Button
                  key="check"
                  type="button"
                  variant="secondary"
                  data-reorder-recovery
                  onClick={command.checkRecord}
                >
                  Check the pickup run
                </Button>
                {command.canRetry ? (
                  <Button
                    key="retry"
                    type="button"
                    onClick={() => {
                      void command.retry();
                    }}
                  >
                    Try again
                  </Button>
                ) : null}
              </>
            ) : command.phase === 'conflict' ? (
              <Button
                key="reload"
                type="button"
                data-reorder-recovery
                onClick={command.checkRecord}
              >
                Reload the pickup run
              </Button>
            ) : (
              <>
                <Button
                  key="save"
                  type="button"
                  disabled={unchanged}
                  loading={command.phase === 'sending'}
                  onClick={() => {
                    if (!command.locked) {
                      void command.submit({ orderedStopIds: order, version: etag });
                    }
                  }}
                >
                  Save this order
                </Button>
                <Button
                  key="discard"
                  type="button"
                  variant="secondary"
                  disabled={command.locked}
                  onClick={() => {
                    returnFocus.current = true;
                    setOrder(undefined);
                    command.dismiss();
                  }}
                >
                  Discard the changes
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <DataTable<StopFacts>
            label="Stops"
            columns={columns}
            rows={facts}
            rowId={(row) => row.stop.id}
            density="two-line"
            cardHeadingLevel={3}
            cardTitle={(row) => (
              <Link
                to={`/manifests/${manifest.id}/stops/${row.stop.id}`}
              >{`Stop ${String(row.stop.sequence)}`}</Link>
            )}
            card={(row) => (
              <span className="manifest-stop-line">
                <PickupCell facts={row} />
                <span className="manifest-support">{placeOf(row)}</span>
                <StopState
                  facts={row}
                  flagged={flagged.has(row.stop.id)}
                  catalogue={catalogue.data}
                />
                {skipAct(row)}
                {removeAct(row)}
              </span>
            )}
          />
          {canOrder ? (
            <div className="pickup-act__buttons">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setOrder(stops.map((stop) => stop.id));
                }}
              >
                Change the order
              </Button>
            </div>
          ) : null}
        </>
      )}
      {removing === undefined ? null : (
        <NoteActDialog<ManifestRecord>
          open
          title={STOPS_WORDS.remove.title(removing.stop.sequence)}
          consequence={
            <p>{STOPS_WORDS.remove.consequence(manifest.assigned_rider_id !== undefined)}</p>
          }
          confirmLabel={STOPS_WORDS.remove.confirm}
          noteLabel={STOPS_WORDS.remove.noteLabel}
          noteHelp={STOPS_WORDS.remove.noteHelp}
          operation="removePickupStop"
          notePointer="/note"
          version={etag}
          retryable
          send={(note, version, key) =>
            removePickupStop(client, manifest.id, version, removing.stop.id, note, key)
          }
          onDone={(answer) => {
            setRemoving(undefined);
            onRemoved(answer, { stop: removing.stop, code: removing.code });
          }}
          onCancel={() => {
            setRemoving(undefined);
          }}
          onReload={() => {
            setRemoving(undefined);
            return onReload();
          }}
        />
      )}
    </Panel>
  );
}

function StopState({
  facts,
  flagged,
  catalogue,
}: {
  readonly facts: StopFacts;
  readonly flagged: boolean;
  readonly catalogue: Parameters<typeof skipReasonText>[1];
}) {
  const { stop } = facts;
  const skip = skipReasonText(stop, catalogue);
  return (
    <span className={flagged ? 'manifest-stop-line manifest-marked' : 'manifest-stop-line'}>
      <span>
        <StatusBadge status={stopStatusOf(stop)} map={STOP_STATUS_MAP} />
      </span>
      {flagged ? (
        <span>The dispatch was refused because this pickup is no longer confirmed.</span>
      ) : null}
      {stop.arrived_at === undefined ? null : (
        <span className="manifest-support">
          {`Rider arrived ${formatInstant(stop.arrived_at) ?? ''}`.trim()}
        </span>
      )}
      {stop.failure_category === undefined ? null : (
        <span className="manifest-support">{FAILURE_LABELS[stop.failure_category]}</span>
      )}
      {skip === undefined ? null : <span className="manifest-support">{skip}</span>}
      {stop.skipped?.note === undefined ? null : (
        <span className="manifest-support">{`Note: ${stop.skipped.note}`}</span>
      )}
    </span>
  );
}
