import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { MoneyAmount } from '../../../../components/ui/money/MoneyAmount';
import { Panel } from '../../../../components/ui/panel/Panel';
import { ReorderList, type ReorderItem } from '../../../../components/ui/reorder-list/ReorderList';
import type { Stage } from '../../../../components/ui/record-header/StageTracker';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { RecordPage } from '../../../../components/ui/templates/RecordPage';
import type { TimelineEntry } from '../../../../components/ui/timeline/Timeline';
import { useApiClient } from '../../../../platform/api/api-client';
import { setDeliveryStopOrder, type ReopenedRun } from '../../../../platform/dispatch/run-commands';
import { releaseOfferOf } from '../../../../platform/dispatch/run-release';
import type { NotRestoredView, RunRecord, RunView } from '../../../../platform/dispatch/run-shape';
import { runListKey } from '../../../../platform/dispatch/use-planning-queries';
import { readinessKey, runReadKey } from '../../../../platform/dispatch/use-run-queries';
import { MOVE_WORDS, RELEASE_WORDS } from '../../../../platform/problem/run-copy';
import { writeAnswer } from '../../../../platform/query/write-answer';
import { useRiderName } from '../../../../platform/rider/use-rider-queries';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { formatInstant, todayText } from '../../../../platform/time/format-time';
import { serviceDateText } from '../../pickup/pickup-presentation';
import { hubNameOf } from '../../staff/staff-presentation';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import '../dispatch-pages.css';
import './run-pages.css';
import { RunReceipt, RunRecall, RunReports } from './RunLoad';
import {
  AddParcelsDialog,
  AssignRiderRunDialog,
  CancelRunDialog,
  MoveParcelsDialog,
  ReleaseRunDialog,
  ReopenRunDialog,
  TakeOffDialog,
} from './RunPlanningDialogs';
import { MovedRunsStatus } from './MovedRunsStatus';
import { ReleaseControl, type ReleaseAct } from './ReleaseControl';
import { RunReadiness, useRunRiderReadiness } from './RunReadiness';
import { RefusalPanel, RunApprovalPanel, RunBlockers, type LastRefusal } from './RunReview';
import { RunStops } from './RunStops';
import { useMovedRuns } from './use-moved-runs';
import { WithRun } from './WithRun';
import {
  CHECKS_UNREAD_WORDS,
  checksUnread,
  END_CAUSE_WORDS,
  RUN_STATE_MAP,
  SKIP_WORDS,
  loadStageOf,
  pendingStops,
  ruleText,
  type LoadStage,
} from './run-presentation';

type DialogState =
  | { readonly kind: 'assign' }
  | { readonly kind: 'release' }
  | { readonly kind: 'add' }
  | { readonly kind: 'take-off'; readonly stopIds: readonly string[] }
  | { readonly kind: 'move'; readonly stopIds: readonly string[] }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'reopen' }
  | { readonly kind: 'save-order' }
  | undefined;

/** The stages of the way a load goes, for the tracker: draft, released for calls, approved, received by the rider, started. A cancelled run is told as the end it is. */
function stagesOf(run: RunView): {
  readonly label: string;
  readonly stages: readonly Stage[];
  readonly currentId: LoadStage;
} {
  const label = 'Progress of the delivery run';
  const draft: Stage = { id: 'draft', label: 'Draft' };
  const released: Stage = { id: 'released', label: 'Released for calls' };
  const approved: Stage = { id: 'approved', label: 'Load approved' };
  const received: Stage = { id: 'received', label: 'Received by the rider' };
  const started: Stage = { id: 'started', label: 'Started' };
  const current = loadStageOf(run);
  if (current === 'cancelled') {
    return {
      label,
      stages: [
        draft,
        ...(run.released_for_confirmation_at === null ? [] : [released]),
        { id: 'cancelled', label: 'Cancelled' },
      ],
      currentId: 'cancelled',
    };
  }
  return { label, stages: [draft, released, approved, received, started], currentId: current };
}

/** One sentence of where the run stands and what is next, in plain words: read from the run's own facts, and never inferring an approval from a draft. */
function sentenceOf(run: RunView, riderName: string | undefined): string {
  const rider = riderName ?? 'The rider';
  switch (loadStageOf(run)) {
    case 'cancelled':
      return 'Cancelled. Its parcels are back in the pool wherever they are eligible.';
    case 'started':
      return run.state === 'COMPLETED'
        ? 'Completed.'
        : 'On the road. The rider started the run: what happens from here is not on this page.';
    case 'received':
      return `${rider} has received the load and starts the run from their own device. A recall is possible until then.`;
    case 'approved':
      return run.approval?.expired === true
        ? 'The approval’s day has ended, so it no longer stands.'
        : `The load is approved. The hub keeps the parcels until ${rider.toLowerCase() === 'the rider' ? 'the rider acknowledges' : `${rider} acknowledges`} them.`;
    case 'released':
      // What was not read is not nothing: a run whose checks were not read says so, and never that nothing is in the way.
      if (run.blockers === null) return CHECKS_UNREAD_WORDS.sentence;
      return run.blockers.length === 0
        ? 'Released for calls. Approve the load when you are satisfied with each parcel.'
        : 'Released for calls. Some parcels still need attention before the load can be approved.';
    case 'draft':
      return run.assigned_rider_id === null
        ? 'A draft with no rider yet. It can be saved as it is, or given a rider before it is released.'
        : `A draft for ${rider}. Release it for calls when the rider is ready.`;
  }
}

/** What the run records about itself, dated, oldest first: the facts it carries, and nothing made up. */
function historyOf(run: RunView): readonly TimelineEntry[] {
  const dated: { readonly key: string; readonly title: string; readonly at: string }[] = [];
  const add = (key: string, title: string, at: string | null) => {
    if (at !== null) dated.push({ key, title, at });
  };
  add('assigned', 'A rider was assigned', run.assigned_at);
  add('released', 'Released for calls', run.released_for_confirmation_at);
  for (const earlier of [...run.approval_history].reverse()) {
    add(`approved-${earlier.id}`, 'The load was approved', earlier.approved_at);
    add(
      `ended-${earlier.id}`,
      earlier.ended_cause === null
        ? 'The approval ended'
        : `The approval ended: ${END_CAUSE_WORDS[earlier.ended_cause]}`,
      earlier.ended_at,
    );
  }
  if (run.approval !== null) {
    add(`approved-${run.approval.id}`, 'The load was approved', run.approval.approved_at);
    add(
      `ended-${run.approval.id}`,
      run.approval.ended_cause === null
        ? 'The approval ended'
        : `The approval ended: ${END_CAUSE_WORDS[run.approval.ended_cause]}`,
      run.approval.ended_at,
    );
  }
  add('dispatched', 'The rider received the load', run.dispatched_at);
  add('started', 'The rider started the run', run.started_at);
  add('cancelled', 'Cancelled', run.cancelled_at);
  const unique = [...new Map(dated.map((entry) => [entry.key, entry])).values()];
  const ordered = unique.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return ordered.map((entry, index) => ({
    key: entry.key,
    title: entry.title,
    details: formatInstant(entry.at) ?? entry.at,
    current: index === ordered.length - 1,
  }));
}

/** What changed between two reads of a run, parcel by parcel, so that the rows that moved are marked and the officer looks at them before they act again. */
function signatureOf(run: RunView): ReadonlyMap<string, string> {
  return new Map(
    run.stops.map((stop) => [
      stop.id,
      [
        stop.state,
        stop.sequence,
        stop.confirmation_state,
        stop.card?.amount_due_minor,
        stop.new_since_release,
      ].join('|'),
    ]),
  );
}

/** The order the officer chose, kept through a refresh: the stops still pending keep their places in it, and any that came meanwhile follow, so that a newer run is never overwritten by a stale list. */
function reconcileOrder(pending: readonly string[], current: readonly string[]): string[] {
  const kept = pending.filter((id) => current.includes(id));
  return [...kept, ...current.filter((id) => !kept.includes(id))];
}

function RunBody({
  record,
  query,
}: {
  readonly record: RunRecord;
  readonly query: UseQueryResult<RunRecord>;
}) {
  const { run, etag } = record;
  const me = useSignedInSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const holds = me?.holds;
  const canEdit = holds?.('dispatch.run.create') === true;
  const canSequence = holds?.('dispatch.run.sequence') === true;
  const canAssign = holds?.('dispatch.run.assign') === true;
  const canRecord = holds?.('dispatch.readiness.record') === true;
  const canClear = holds?.('dispatch.motorcycle.clear') === true;
  const canSubstitute = holds?.('dispatch.motorcycle.substitute') === true;
  const canDispatch = holds?.('dispatch.run.dispatch') === true;

  const [dialog, setDialog] = useState<DialogState>(undefined);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [notice, setNotice] = useState<ReactNode>(undefined);
  const [refusal, setRefusal] = useState<LastRefusal | undefined>(undefined);
  const [order, setOrder] = useState<readonly string[] | undefined>(undefined);
  const [reorderStale, setReorderStale] = useState(false);
  /** The release is on its way: told by its question (`ReleaseRunDialog`), and drawn on both controls that open it. */
  const [releasing, setReleasing] = useState(false);
  const [changed, setChanged] = useState<readonly string[]>([]);
  const noticeBox = useRef<HTMLDivElement>(null);
  const previous = useRef<ReadonlyMap<string, string> | undefined>(undefined);
  const wasUnread = useRef(false);
  const previousEtag = useRef(etag);
  const riderName = useRiderName(run.assigned_rider_id ?? '', run.assigned_rider_id !== null);
  const { verdict } = useRunRiderReadiness(run);
  const hubs = me?.session.authorized_hubs ?? [];
  // What follows a move to another draft: the run they went to is read, and what each read answered is what is said (`use-moved-runs.ts`).
  const movedRuns = useMovedRuns();

  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);

  // The rows that moved since the last read are marked; the order the officer is working on is kept through the read, reconciled with the stops that are there now.
  useEffect(() => {
    const signature = signatureOf(run);
    const before = previous.current;
    previous.current = signature;
    // The read that completes the answer of an act (the page drew the answer, whose checks were not read, and read the run again) changes no row of its own: the rows the act changed stay marked, and the
    // rows it finds changed besides are marked with them.
    const completes = wasUnread.current && !checksUnread(run);
    wasUnread.current = checksUnread(run);
    if (before !== undefined) {
      const moved = [...signature]
        .filter(([id, value]) => before.get(id) !== value)
        .map(([id]) => id);
      setChanged((marked) => (completes ? [...new Set([...marked, ...moved])] : moved));
    }
    if (previousEtag.current !== etag) {
      previousEtag.current = etag;
      setOrder((kept) => {
        if (kept === undefined) return kept;
        const current = pendingStops(run)
          .filter((stop) => stop.state === 'PENDING')
          .map((stop) => stop.id);
        const next = reconcileOrder(kept, current);
        if (next.length !== kept.length || next.some((id, index) => id !== kept[index])) {
          setReorderStale(true);
        }
        return next;
      });
      // A selection of parcels that are no longer pending is no selection of them.
      setSelected((chosen) =>
        chosen.filter((id) => run.stops.some((stop) => stop.id === id && stop.state === 'PENDING')),
      );
    }
  }, [run, etag]);

  const reload = async () => {
    const again = await query.refetch();
    // A read of this run that came back says what blocks its approval: what said, after a move, that it could not be read is mended.
    if (!again.isError) movedRuns.checksRead();
    return again;
  };
  /**
   * An act was done. Its answer is the new truth for the stops and the version, and goes into the run's read through the one door; **most acts answer the run without the checks** (what blocks an approval,
   * and the token it is asked with), so the run is read again at once and that read replaces the answer: the checks are never carried over from an earlier read into a later load, and until the read has
   * told, they are unread and the page says so. What shows the runs beside this page (the day's list, the riders' readiness) is read again too. **A move also reads the run the parcels went to, and the page
   * says that a run was read again only once its read has answered** (`use-moved-runs.ts`): a cache told to read again is no evidence that anything was read.
   */
  const answered = (
    next: RunRecord,
    text?: ReactNode,
    onRead?: (outcome: 'read' | 'failed') => void,
  ) => {
    void writeAnswer(queryClient, runReadKey(run.id), next).then(async () => {
      if (onRead === undefined) {
        if (next.run.blockers === null) void query.refetch();
        return;
      }
      // An act that tells what it read is told whether the read answered: a run read again is a run whose read came back, not a run a cache was told to read.
      const again = await query.refetch();
      onRead(again.isError ? 'failed' : 'read');
    });
    setDialog(undefined);
    setSelected([]);
    setOrder(undefined);
    setReorderStale(false);
    setRefusal(undefined);
    if (text !== undefined) setNotice(text);
    void queryClient.invalidateQueries({ queryKey: readinessKey });
    void queryClient.invalidateQueries({ queryKey: runListKey });
  };
  const notRestored = (rows: readonly NotRestoredView[]): ReactNode =>
    rows.length === 0 ? null : (
      <>
        {' '}
        {`${String(rows.length)} ${rows.length === 1 ? 'parcel' : 'parcels'} could not come back: `}
        {rows
          .map(
            (row) =>
              `${run.stops.find((stop) => stop.order_id === row.order_id)?.card?.order_code ?? 'A parcel'} (${row.rules.map(ruleText).join(' ')})`,
          )
          .join('; ')}
      </>
    );

  const draft = run.state === 'DRAFT';
  const pending = pendingStops(run).filter((stop) => stop.state === 'PENDING');
  const needsRider = draft && run.assigned_rider_id === null;
  // **One answer for both controls that release the run** (Batch 12, finding F): the one at the head of the page and the one beside the blocker *The run has not been released for calls* are drawn from it, with
  // the same words when it is held. It is made from the run, the day it is in Accra, the rider's readiness as the server gave it and whether the release is on its way, and the server judges every release.
  const releaseOffer = releaseOfferOf({ run, today: todayText(), verdict, sending: releasing });
  const releaseWords =
    releaseOffer.kind === 'held'
      ? RELEASE_WORDS.held(releaseOffer.hold, serviceDateText(run.service_date))
      : undefined;
  // Only a session that holds the key of the release is offered either control.
  const releaseAct: ReleaseAct | undefined = canAssign
    ? {
        offer: releaseOffer,
        words: releaseWords,
        onRelease: () => {
          setDialog({ kind: 'release' });
        },
      }
    : undefined;

  const primary =
    run.state === 'CANCELLED' && canEdit ? (
      <Button
        type="button"
        onClick={() => {
          setDialog({ kind: 'reopen' });
        }}
      >
        Reopen this run
      </Button>
    ) : needsRider && canAssign ? (
      <Button
        type="button"
        onClick={() => {
          setDialog({ kind: 'assign' });
        }}
      >
        Assign a rider
      </Button>
    ) : releaseAct !== undefined && releaseAct.offer.kind !== 'none' ? (
      // Its reason, when it is held, is the line under the acts (`note`): the record page's own place for it.
      <ReleaseControl act={releaseAct} variant="primary" />
    ) : undefined;
  const secondary = draft ? (
    <>
      {canEdit ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setDialog({ kind: 'add' });
          }}
        >
          Add parcels
        </Button>
      ) : null}
      {canSequence && pending.length > 1 && order === undefined ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setOrder(pending.map((stop) => stop.id));
            setReorderStale(false);
          }}
        >
          Change the order
        </Button>
      ) : null}
      {canAssign && run.assigned_rider_id !== null ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setDialog({ kind: 'assign' });
          }}
        >
          Give the run to another rider
        </Button>
      ) : null}
    </>
  ) : undefined;
  const menu =
    draft && canEdit
      ? {
          label: `More actions for ${run.code}`,
          items: [
            {
              id: 'cancel',
              label: 'Cancel this run',
              destructive: false as const,
              onSelect: () => {
                setDialog({ kind: 'cancel' });
              },
            },
          ],
        }
      : undefined;
  // The words of a release that is held are the same where the blocker says them (`releaseWords`); otherwise the line says what saving or releasing does not do.
  const note =
    releaseWords ??
    (draft
      ? 'Saving or releasing a run sends nothing to any customer and moves no parcel.'
      : undefined);

  const stagesFor = stagesOf(run);
  const rows = (
    <>
      {reorderStale ? (
        <Alert variant="danger" announce>
          <p>
            The run changed while you were ordering the parcels. Your order is kept: check it, then
            save it again. Nothing was overwritten.
          </p>
        </Alert>
      ) : null}
      {order === undefined ? (
        <RunStops
          run={run}
          canEdit={canEdit}
          selectedIds={selected}
          onSelect={setSelected}
          onTakeOff={(ids) => {
            setDialog({ kind: 'take-off', stopIds: ids });
          }}
          onMove={(ids) => {
            setDialog({ kind: 'move', stopIds: ids });
          }}
          changedIds={changed}
        />
      ) : (
        <>
          <ReorderList
            label="Order of the parcels"
            items={order.map((id, index): ReorderItem => {
              const stop = run.stops.find((each) => each.id === id);
              const code = stop?.card?.order_code ?? `Stop ${String(index + 1)}`;
              return {
                id,
                label: `Stop ${String(index + 1)}, ${code}`,
                content: (
                  <span>
                    {code}
                    {stop?.card === null || stop?.card === undefined
                      ? ''
                      : ` · ${stop.card.recipient_name} · ${stop.card.zone_name}`}
                  </span>
                ),
              };
            })}
            onChange={(next) => {
              setOrder(next);
              setReorderStale(false);
            }}
          />
          <div className="dispatch-run-acts">
            <Button
              type="button"
              onClick={() => {
                setDialog({ kind: 'save-order' });
              }}
            >
              Save the order
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOrder(undefined);
                setReorderStale(false);
              }}
            >
              Leave the order as it was
            </Button>
          </div>
        </>
      )}
    </>
  );

  const main = (
    <>
      {refusal === undefined ? null : (
        <RefusalPanel
          run={run}
          refusal={refusal}
          onDismiss={() => {
            setRefusal(undefined);
          }}
        />
      )}
      <RunBlockers
        run={run}
        read={{ reading: query.isFetching, onRead: reload }}
        acts={{
          canEdit,
          canAssign,
          onTakeOff: (ids) => {
            setDialog({ kind: 'take-off', stopIds: ids });
          },
          ...(releaseAct === undefined ? {} : { release: releaseAct }),
          onAssign: () => {
            setDialog({ kind: 'assign' });
          },
          onAdd: () => {
            setDialog({ kind: 'add' });
          },
        }}
      />
      <Panel title="Parcels">
        {run.stops.length === 0 ? <p>This run has no parcel. Add parcels from the pool.</p> : rows}
        {run.stops.some((stop) => stop.state === 'SKIPPED') ? (
          <p>
            {`Parcels taken off stay in the list, marked: ${[...new Set(run.stops.filter((stop) => stop.state === 'SKIPPED').map((stop) => SKIP_WORDS[stop.skip_reason_code ?? ''] ?? 'Taken off'))].join('; ')}.`}
          </p>
        ) : null}
      </Panel>
      <div id="readiness">
        <RunReadiness
          run={run}
          canRecord={canRecord}
          canClear={canClear}
          canSubstitute={canSubstitute}
          onChanged={() => {
            void reload();
          }}
        />
      </div>
      {run.approval !== null || (draft && run.released_for_confirmation_at !== null) ? (
        <RunApprovalPanel
          record={record}
          canDispatch={canDispatch}
          onAnswered={(next) => {
            answered(next);
          }}
          onReload={reload}
          onRefused={(attempt) => {
            setRefusal(attempt);
            // The refused attempt is told as it was, and the run is read again: the facts it was refused for are the ones that stand now.
            void reload();
          }}
          onNotice={setNotice}
        />
      ) : null}
      <RunReceipt
        record={record}
        canDispatch={canDispatch}
        onAnswered={(next) => {
          answered(next);
        }}
        onReload={reload}
        onNotice={setNotice}
      />
      <RunReports
        record={record}
        canDispatch={canDispatch}
        onAnswered={(next) => {
          answered(next);
        }}
        onReload={reload}
        onNotice={setNotice}
      />
      <RunRecall
        record={record}
        canDispatch={canDispatch}
        onAnswered={(next) => {
          answered(next);
        }}
        onReload={reload}
        onNotice={setNotice}
      />
    </>
  );

  const side = (
    <Panel title="The run">
      <DescriptionList
        items={[
          { label: 'Day', value: serviceDateText(run.service_date) },
          { label: 'Hub', value: hubNameOf(run.responsible_hub_id, hubs) },
          {
            label: 'Rider',
            value: run.assigned_rider_id === null ? 'None yet' : (riderName.data ?? 'Assigned'),
          },
          {
            label: 'Parcels',
            value: run.parcel_count === null ? 'Not told' : String(run.parcel_count),
          },
          {
            label: 'Visits',
            value: run.visit_count === null ? 'Not told' : String(run.visit_count),
          },
          {
            label: 'Possible collection',
            value:
              run.possible_collection_minor === null ? (
                'Not told'
              ) : (
                <MoneyAmount amountMinor={run.possible_collection_minor} currency="GHS" />
              ),
          },
          {
            label: 'The rider’s pickups',
            value:
              run.rider_pickups === null
                ? run.assigned_rider_id === null
                  ? 'None until a rider is assigned'
                  : 'Not told'
                : `${String(run.rider_pickups.stop_count)} ${run.rider_pickups.stop_count === 1 ? 'pickup' : 'pickups'}, ${String(run.rider_pickups.declared_package_count)} ${run.rider_pickups.declared_package_count === 1 ? 'package' : 'packages'} declared`,
          },
          {
            label: 'Released for calls',
            value:
              run.released_for_confirmation_at === null
                ? 'Not yet'
                : (formatInstant(run.released_for_confirmation_at) ??
                  run.released_for_confirmation_at),
          },
        ]}
      />
    </Panel>
  );

  const actions = {
    ...(primary === undefined ? {} : { primary }),
    ...(secondary === undefined ? {} : { secondary }),
    ...(menu === undefined ? {} : { menu }),
    ...(note === undefined ? {} : { note }),
  };

  return (
    <>
      <RecordPage
        header={{
          code: run.code,
          status: <StatusBadge status={run.state} map={RUN_STATE_MAP} />,
          sentence: sentenceOf(run, riderName.data),
          stages: stagesFor,
        }}
        acts={actions}
        notice={
          notice === undefined ? undefined : (
            <>
              <div ref={noticeBox} tabIndex={-1}>
                <Alert variant="success">{notice}</Alert>
              </div>
              {/* What follows a move is told while its notice is the one on the page: another act's notice takes it away. */}
              {notice === MOVE_WORDS.moved && movedRuns.moved !== undefined ? (
                <MovedRunsStatus moved={movedRuns.moved} onReadOther={movedRuns.readOtherAgain} />
              ) : null}
            </>
          )
        }
        main={main}
        side={side}
        activity={{ title: 'History', entries: historyOf(run) }}
      />
      {dialog?.kind === 'assign' ? (
        <AssignRiderRunDialog
          run={run}
          etag={etag}
          onDone={(next) => {
            answered(next, 'The rider is assigned. Nothing was sent to anyone.');
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {dialog?.kind === 'release' ? (
        <ReleaseRunDialog
          run={run}
          etag={etag}
          onDone={(next) => {
            answered(
              next,
              'The run is released: the rider can now call these recipients. No customer was messaged.',
            );
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
          onRefused={() => {
            void queryClient.invalidateQueries({ queryKey: readinessKey });
          }}
          onSending={setReleasing}
        />
      ) : null}
      {dialog?.kind === 'add' ? (
        <AddParcelsDialog
          run={run}
          etag={etag}
          onDone={(next) => {
            answered(next, 'The parcels are added.');
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {dialog?.kind === 'take-off' ? (
        <TakeOffDialog
          run={run}
          etag={etag}
          stopIds={dialog.stopIds}
          onDone={(next) => {
            answered(next, 'The parcels are taken off the run and stay in its history.');
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {dialog?.kind === 'move' ? (
        <MoveParcelsDialog
          run={run}
          etag={etag}
          stopIds={dialog.stopIds}
          onDone={(moved) => {
            // Only what the answer shows is said now: the parcels were moved. This run's read (its answer carries no checks) and the run they went to are read, and each is told once it has answered.
            let turn = 0;
            answered(moved.record, MOVE_WORDS.moved, (outcome) => {
              movedRuns.thisRunRead(turn, outcome);
            });
            turn = movedRuns.begin({ id: moved.targetId, code: moved.targetCode });
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {dialog?.kind === 'cancel' ? (
        <CancelRunDialog
          run={run}
          etag={etag}
          onDone={(next) => {
            answered(next, 'The run is cancelled. Its parcels are back where they were.');
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {dialog?.kind === 'reopen' ? (
        <ReopenRunDialog
          run={run}
          etag={etag}
          onDone={(reopened: ReopenedRun) => {
            answered(
              reopened.record,
              <>The run is a draft again.{notRestored(reopened.notRestored)}</>,
            );
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {dialog?.kind === 'save-order' && order !== undefined ? (
        <ActDialog<{ readonly ids: readonly string[]; readonly version: string }, RunRecord>
          open
          title="Save this order?"
          consequence={
            <p>
              The parcels are worked in this order. The order is a plan, not a rule: the rider may
              work them as they see fit. A change of order does not end an approval.
            </p>
          }
          confirmLabel="Save the order"
          operation="setDeliveryStopOrder"
          retryable
          build={() => ({ ids: order, version: etag })}
          send={(command, key) =>
            setDeliveryStopOrder(client, run.id, command.version, command.ids, key)
          }
          onDone={(next) => {
            answered(next, 'The order is saved.');
          }}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={reload}
        />
      ) : null}
    </>
  );
}

/**
 * `/delivery-runs/{id}` (SLICE-002, E3 R12 and E4 R13; surfaces/ops-portal.md, the corrected E1 rows): **one run on one page, from its planning to the receipt and the recall of its load**, in the record template
 * (the code, the state, one sentence of where it stands, the stages, one primary act, the others and a menu; the parcels beside the facts and the history). Each act is its own control with its own
 * confirmation and its own headers (`run-commands.ts`): assigning a rider, releasing for calls, adding parcels, taking them off, moving them to another draft, cancelling, reopening, ordering, the rider's
 * check-in and motorcycle, and, for a session that holds the dispatch key (no bundle does: a reader keeps every read and is offered none of these), the approval, its withdrawal, the receipt recorded for
 * the rider, the reports against the load and the recall. **There is no start control: only the rider starts a run.**
 *
 * The page decides nothing: counts, collection, blockers, carry offers, next actions and every refusal are the server's, and a version is the `ETag` of the read the act names. A refresh keeps what the
 * officer was doing (the order they were arranging, the parcels they chose) and marks the rows that changed, so that a newer version is never overwritten without being looked at.
 */
export function DeliveryRunPage() {
  const { id } = useParams();
  return (
    <WithRun id={id ?? ''}>{(record, query) => <RunBody record={record} query={query} />}</WithRun>
  );
}
