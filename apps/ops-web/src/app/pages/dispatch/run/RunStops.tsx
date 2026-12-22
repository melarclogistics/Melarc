import { useMemo } from 'react';

import { CardFacts } from '../../../../components/ui/card-facts/CardFacts';
import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import {
  CellLines,
  DataTable,
  NoWrap,
  RowTitle,
  type DataColumn,
} from '../../../../components/ui/data-table/DataTable';
import { MoneyAmount } from '../../../../components/ui/money/MoneyAmount';
import { StatusBadge, type StatusMap } from '../../../../components/ui/status-badge/StatusBadge';
import type { BlockerView, RunStopView, RunView } from '../../../../platform/dispatch/run-shape';
import { CALL_STATE_MAP } from '../../orders/orders-presentation';
import {
  CHECKS_UNREAD_WORDS,
  checksUnread,
  NEXT_ACTION_WORDS,
  SKIP_WORDS,
  pendingStops,
  referenceOf,
  ruleText,
  sentenceOf,
  visitOf,
} from './run-presentation';

/** What a parcel added after the release is marked with: a cue in words, so that the rider's calls already made are seen to stand and the new ones are seen to begin. */
const ADDED_MAP: StatusMap<'ADDED'> = {
  ADDED: { tone: 'info', label: 'Added after the release' },
};

const PAYER_WORDS = { SENDER: 'Sender pays', RECIPIENT: 'Recipient pays', SPLIT: 'Split' } as const;

/** The call of a parcel, on the page that is where the officer works it (R2): the run is named so that the way back can be. */
export const callPathOf = (run: RunView, orderId: string): string =>
  `/pre-dispatch-confirmation/${orderId}?run=${run.id}`;

/**
 * The blockers that are of one parcel, by its stop or its order, **or `null` when the checks of a draft were not read**: a parcel with no issue is a parcel the read found none for, and a parcel the page has
 * not been told of is not one.
 */
export const blockersOf = (run: RunView, stop: RunStopView): readonly BlockerView[] | null => {
  if (run.blockers === null) return checksUnread(run) ? null : [];
  return run.blockers.filter(
    (blocker) =>
      blocker.stop_id === stop.id ||
      (blocker.stop_id === null && blocker.order_id === stop.order_id),
  );
};

/** The issues of one parcel as a line of words each: the rule and the action it leaves open. Text only: the actions are the blockers' panel's. */
function Issues({ blockers }: { readonly blockers: readonly BlockerView[] | null }) {
  if (blockers === null) return <span>{CHECKS_UNREAD_WORDS.parcel}</span>;
  if (blockers.length === 0) return <span>None</span>;
  return (
    <ul className="dispatch-run-issues">
      {blockers.map((blocker) => (
        <li key={`${blocker.rule}:${blocker.stop_id ?? blocker.order_id ?? ''}`}>
          <span>{ruleText(blocker.rule)}</span>{' '}
          <span className="dispatch-run-issues__next">
            {NEXT_ACTION_WORDS[blocker.next_action]}.
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the parcel's label said, where it differs from what the parcel says now: the name and the place, and that the number differs, never a number. */
function Differences({ stop }: { readonly stop: RunStopView }) {
  if (stop.differences.length === 0 || stop.original === null) return null;
  return (
    <span className="dispatch-run-differences">
      {stop.differences.includes('RECIPIENT_NAME') ? (
        <span>{`The label said ${stop.original.recipient_name}.`}</span>
      ) : null}{' '}
      {stop.differences.includes('DESTINATION') ? (
        <span>{`The label said ${stop.original.address}.`}</span>
      ) : null}{' '}
      {stop.differences.includes('RECIPIENT_PHONE') ? (
        <span>The recipient’s number differs from the label’s.</span>
      ) : null}
    </span>
  );
}

function Where({ stop }: { readonly stop: RunStopView }) {
  const card = stop.card;
  if (card === null) return <span>{stop.state === 'SKIPPED' ? 'Taken off' : 'Not told'}</span>;
  const visit =
    stop.recipient_parcel_count !== null && stop.recipient_parcel_count > 1
      ? ` · ${String(stop.recipient_parcel_count)} parcels to this recipient`
      : '';
  return (
    <>
      <CellLines first={card.address} second={`${card.zone_name}${visit}`} />
      <Differences stop={stop} />
    </>
  );
}

export interface RunStopsProps {
  readonly run: RunView;
  /** The session may change the draft (`dispatch.run.create`): rows can be chosen to take off or move. */
  readonly canEdit: boolean;
  readonly selectedIds: readonly string[];
  readonly onSelect: (stopIds: readonly string[]) => void;
  readonly onTakeOff: (stopIds: readonly string[]) => void;
  readonly onMove: (stopIds: readonly string[]) => void;
  /** Rows whose facts changed since the last read: each is highlighted, and the words say so beside it. */
  readonly changedIds?: readonly string[];
}

/**
 * The parcels of a run, in the order they are worked, with **where each one's call stands (the state in effect), who pays and what it may collect, the label's details beside the parcel's where they differ
 * and every issue the approval would be refused for**, each with the reference of its parcel. A parcel added after the release is marked, and its calls are not those of the release. **A parcel is
 * chosen with the rest of its visit** (the server's `visit_key`; a number alone makes no visit), so that a recipient's parcels are taken off or moved together unless the officer narrows the choice in
 * the dialog. A parcel taken off stays, marked, and is never chosen. The counts and the collection are the server's and are told above this list, not worked out from it.
 */
export function RunStops({
  run,
  canEdit,
  selectedIds,
  onSelect,
  onTakeOff,
  onMove,
  changedIds,
}: RunStopsProps) {
  const rows = useMemo(() => [...run.stops].sort((a, b) => a.sequence - b.sequence), [run.stops]);
  const editable = canEdit && run.state === 'DRAFT';

  const columns: readonly DataColumn<RunStopView>[] = [
    {
      id: 'parcel',
      header: 'Parcel',
      rowHeader: true,
      cell: (stop) =>
        stop.card === null ? (
          <RowTitle title={`Stop ${String(stop.sequence)}`} />
        ) : (
          <>
            <RowTitle
              code={stop.card.order_code}
              name={stop.card.recipient_name}
              to={callPathOf(run, stop.order_id)}
            />
            {stop.new_since_release ? <StatusBadge status="ADDED" map={ADDED_MAP} /> : null}
          </>
        ),
    },
    { id: 'where', header: 'Where', kind: 'prose', cell: (stop) => <Where stop={stop} /> },
    {
      id: 'call',
      header: 'Call',
      priority: 2,
      cell: (stop) =>
        stop.state === 'SKIPPED' ? (
          <span>{SKIP_WORDS[stop.skip_reason_code ?? ''] ?? 'Taken off'}</span>
        ) : stop.confirmation_state === null ? (
          <span>Not told</span>
        ) : (
          <StatusBadge status={stop.confirmation_state} map={CALL_STATE_MAP} />
        ),
    },
    {
      id: 'collect',
      header: 'May collect',
      kind: 'count',
      align: 'end',
      priority: 2,
      cell: (stop) =>
        stop.card === null ? null : (
          <CellLines
            oneLine
            first={<MoneyAmount amountMinor={stop.card.amount_due_minor} currency="GHS" />}
            second={PAYER_WORDS[stop.card.payer]}
          />
        ),
    },
    {
      id: 'issues',
      header: 'Issues',
      kind: 'prose',
      cell: (stop) =>
        stop.state === 'SKIPPED' ? null : <Issues blockers={blockersOf(run, stop)} />,
    },
  ];

  return (
    <DataTable<RunStopView>
      label="Parcels of the run"
      columns={columns}
      rows={rows}
      rowId={(stop) => stop.id}
      density="two-line"
      opens="record"
      {...(changedIds === undefined ? {} : { changedIds })}
      card={(stop) => (
        <CardFacts
          head={
            stop.state === 'SKIPPED' || stop.confirmation_state === null ? undefined : (
              <StatusBadge status={stop.confirmation_state} map={CALL_STATE_MAP} />
            )
          }
          lead={stop.card?.recipient_name}
          facts={[
            { label: 'Where', value: <Where stop={stop} /> },
            ...(stop.card === null
              ? []
              : [
                  {
                    label: 'May collect',
                    value: (
                      <NoWrap>
                        <MoneyAmount amountMinor={stop.card.amount_due_minor} currency="GHS" />
                      </NoWrap>
                    ),
                  },
                ]),
            ...(stop.state === 'SKIPPED'
              ? [
                  {
                    label: 'Taken off',
                    value:
                      SKIP_WORDS[stop.skip_reason_code ?? ''] ??
                      sentenceOf(stop.skip_reason_code ?? 'taken off'),
                  },
                ]
              : [{ label: 'Issues', value: <Issues blockers={blockersOf(run, stop)} /> }]),
          ]}
        />
      )}
      cardTitle={(stop) => (
        <OperationalCode>
          {stop.card?.order_code ?? `Stop ${String(stop.sequence)}`}
        </OperationalCode>
      )}
      {...(editable
        ? {
            selection: {
              selectedIds,
              // The whole visit goes with the parcel chosen: the rest of a recipient's parcels are chosen with it, and taken from the choice with it.
              onChange: (next: readonly string[]) => {
                const before = new Set(selectedIds);
                const after = new Set(next);
                const chosen = new Set(after);
                for (const id of after) {
                  if (before.has(id)) continue;
                  const stop = rows.find((each) => each.id === id);
                  if (stop !== undefined)
                    for (const mate of visitOf(run, stop)) chosen.add(mate.id);
                }
                for (const id of before) {
                  if (after.has(id)) continue;
                  const stop = rows.find((each) => each.id === id);
                  if (stop !== undefined)
                    for (const mate of visitOf(run, stop)) chosen.delete(mate.id);
                }
                onSelect([...chosen]);
              },
              selectLabel: (stop: RunStopView) =>
                `Select ${stop.card?.order_code ?? `stop ${String(stop.sequence)}`}`,
              isSelectable: (stop: RunStopView) => stop.state === 'PENDING',
              bulkActions: [
                {
                  id: 'take-off',
                  label: (count: number) => `Take ${String(count)} off the run`,
                  onRun: onTakeOff,
                },
                {
                  id: 'move',
                  label: (count: number) => `Move ${String(count)} to another run`,
                  onRun: onMove,
                },
              ],
            },
          }
        : {})}
    />
  );
}

/** Names the parcels of a list of stops, by the code a person says aloud: "ACC-OR-7KQ2MZ, ACC-OR-9XM4TQ". */
export function referencesOf(run: RunView, stopIds: readonly string[]): string {
  const names = stopIds.map((stopId) => referenceOf(run, { stop_id: stopId }));
  return names.join(', ');
}

/** How many parcels are on the load: the stops not taken off. The page's own count is only used to size a list; **the figure drawn for the run is the server's `parcel_count`**. */
export const loadedCount = (run: RunView): number => pendingStops(run).length;
