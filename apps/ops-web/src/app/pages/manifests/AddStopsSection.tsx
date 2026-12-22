import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button/Button';
import { OperationalCode } from '../../../components/ui/code/OperationalCode';
import { DataTable, type DataTableHandle } from '../../../components/ui/data-table/DataTable';
import { EmptyStateV2 } from '../../../components/ui/empty-state/EmptyStateV2';
import { focusFirstInvalid } from '../../../components/ui/form/use-submission';
import { Panel } from '../../../components/ui/panel/Panel';
import { useQueuePaging } from '../../../components/ui/queue-table/use-queue-paging';
import { CommandOutcomeNotice } from '../../../components/ui/reason-confirmation/command-outcome';
import { FreshnessLine } from '../../../components/ui/page-header/PageHeader';
import { BuilderRunList, type BuilderRunItem } from '../../../components/ui/templates/Builder';
import { QueuePager } from '../../../components/ui/templates/QueuePager';
import { useApiClient } from '../../../platform/api/api-client';
import { MAX_VIOLATIONS } from '../../../platform/api/api-response';
import { useConfirmedCommand } from '../../../platform/api/use-confirmed-command';
import {
  addPickupStops,
  type ManifestRecord,
  type StopsToAdd,
} from '../../../platform/manifest/manifest-commands';
import {
  heldStopCount,
  holdsItsRequest,
  MAX_STOPS,
} from '../../../platform/manifest/manifest-shape';
import { usePickupReasons, usePickupRequests } from '../../../platform/pickup/use-pickup-queries';
import { STOPS_WORDS } from '../../../platform/problem/manifest-copy';
import { copyFor } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant, todayText } from '../../../platform/time/format-time';
import { hubNameOf } from '../staff/staff-presentation';
import {
  carryoverBody,
  CarryoverReasons,
  marksOf,
  NoRequestsOnThisPage,
  PoolCard,
  poolColumns,
  poolViewOf,
  usePoolChoice,
  type Chosen,
} from './pool-choice';
import '../pickup/pickup-pages.css';
import './manifests-pages.css';

export interface AddStopsSectionProps {
  readonly record: ManifestRecord;
  /** The order of the stops is being changed: nothing is added under an order that is not saved. */
  readonly ordering: boolean;
  /** The requests were added: the draft as the API answered it, and the requests that were chosen, in the order they were sent. */
  readonly onAdded: (record: ManifestRecord, added: readonly Chosen[]) => void;
  /** The officer asks for the pickup run to be read again, after a conflict or an outcome nobody knows. */
  readonly onReload: () => unknown;
}

/** What is sent, held as sent: the version the officer saw and the list, so that a retry after a lost answer is the same request. */
interface AddCommand {
  readonly version: string;
  readonly body: StopsToAdd;
}

/**
 * Adds requests to a draft pickup run (`addPickupStops`; R14, `AC-SLICE-002-30`, **adapting the builder** `/manifests/new`): the pool of confirmed requests no pickup run holds, **the manifest's hub's**
 * (`listPickupRequests` with `state=CONFIRMED&manifested=false`, which the server narrows further), chosen from across its pages in the order they are to follow the last stop, the reason of each request
 * promised for an earlier day than the draft's, and the act under the version the page read and an `Idempotency-Key`.
 *
 * **The server decides eligibility and says it all at once**: a refused list adds nothing, and every refusal comes back at the place of the request it names (an indexed error), told there, with the
 * rest of the choice kept for review. A changed draft (a stale version) is told and read again with the pool, and **nothing is sent again by itself**: the officer adds again, on the version they now see. A lost answer is tried
 * again as the same request (the same key); a changed choice is a new request. Nothing is said of a rider but what the answer shows (a draft with a rider commits what is added to it, which the rule says before the act).
 * **Only a draft whose day has not passed gains requests, and only for a holder of the key** (the page does not draw the section for anyone else): the day's words are the page's hint, and the server judges.
 */
export function AddStopsSection({ record, ordering, onAdded, onReload }: AddStopsSectionProps) {
  const client = useApiClient();
  const me = useSignedInSession();
  const { manifest, etag } = record;
  const hubs = me?.session.authorized_hubs ?? [];
  const room = Math.max(MAX_STOPS - heldStopCount(manifest.stops), 0);
  const passed = manifest.service_date < todayText();
  const canRead = me?.holds('pickup.read') === true;
  const readsPool = canRead && !passed && room > 0;

  const [invalid, setInvalid] = useState<{ readonly none?: string }>({});
  const [attempts, setAttempts] = useState(0);
  // What was sent, so that a refusal's places (positions in the list) are read against it and never against what the page holds now.
  const [sent, setSent] = useState<{ ids: readonly string[]; carryover: readonly string[] }>({
    ids: [],
    carryover: [],
  });
  const form = useRef<HTMLFormElement>(null);
  const poolTable = useRef<DataTableHandle>(null);

  const choice = usePoolChoice({
    hubId: manifest.responsible_hub_id,
    limit: room,
    onChange: () => {
      setInvalid({});
      command.dismiss();
    },
  });
  const { chosen } = choice;
  const paging = useQueuePaging(`add|${manifest.id}`);
  const pool = usePickupRequests({
    state: 'CONFIRMED',
    manifested: false,
    hubId: manifest.responsible_hub_id,
    ...(paging.pageToken === undefined ? {} : { pageToken: paging.pageToken }),
    enabled: readsPool,
  });
  const isCarriedOver = (promised: string): boolean => promised < manifest.service_date;
  const isLater = (promised: string): boolean => promised > manifest.service_date;
  const overdue = [...chosen.values()].filter((request) => isCarriedOver(request.promised));
  const reasons = usePickupReasons('PICKUP_CARRYOVER', overdue.length > 0);

  const command = useConfirmedCommand<AddCommand, ManifestRecord>({
    send: (sending, key) => addPickupStops(client, manifest.id, sending.version, sending.body, key),
    onDone: (answer) => {
      const added = [...chosen.values()];
      choice.clear();
      setInvalid({});
      onAdded(answer, added);
    },
    // The draft is read again (and the pool with it): what the officer chose is kept, and the next addition is theirs to make.
    onReload: () => onReload(),
    retryable: true,
    operation: 'addPickupStops',
  });

  const refused = command.phase === 'refused' || command.phase === 'conflict';
  const violations = refused ? (command.problem?.violations ?? []) : [];
  const marks = marksOf(violations, sent.ids, sent.carryover);
  const recovering = command.phase === 'unknown' || command.phase === 'conflict';
  const locked = command.locked;

  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    if (command.phase === 'refused') focusFirstInvalid(form.current);
    if (recovering) form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
  }, [command.phase, recovering]);
  // A move to another page leaves the pager button it was made from gone while the page loads: once it has been read, whatever it holds, focus goes to the results, once.
  const { takeFocus } = paging;
  const settled = !pool.isFetching && (pool.isSuccess || pool.isError);
  useEffect(() => {
    if (!settled || !takeFocus()) return;
    poolTable.current?.focusResults();
  }, [settled, pool.dataUpdatedAt, takeFocus]);

  if (me === undefined || !canRead) return null;

  /** A request chosen that the draft holds now (the answer to an addition that was lost, read again): it is flagged and kept, and what is sent is never sent with it. */
  const onTheRun = (id: string): boolean =>
    manifest.stops.some(
      (stop) => stop.pickup_request_id.toLowerCase() === id.toLowerCase() && holdsItsRequest(stop),
    );
  const alreadyThere = [...chosen.keys()].some(onTheRun);

  function submit(event: { preventDefault: () => void }): void {
    event.preventDefault();
    if (locked || ordering) return;
    const entriesRight = choice.checkEntries(overdue, reasons.data);
    setInvalid(chosen.size === 0 ? { none: STOPS_WORDS.add.chooseSome } : {});
    if (chosen.size === 0 || !entriesRight || alreadyThere) {
      setAttempts((count) => count + 1);
      return;
    }
    const ids = [...chosen.keys()];
    const entries = carryoverBody(overdue, choice.carryover);
    setSent({ ids, carryover: entries.map((entry) => entry.pickup_request_id) });
    void command.submit({
      version: etag,
      body: { pickup_request_ids: ids, ...(entries.length === 0 ? {} : { carryover: entries }) },
    });
  }

  const hubName = hubNameOf(manifest.responsible_hub_id, hubs);
  const view = poolViewOf(pool);
  const updatedAt =
    pool.dataUpdatedAt > 0 ? formatInstant(new Date(pool.dataUpdatedAt).toISOString()) : undefined;
  const items: BuilderRunItem[] = [...chosen.values()].map((request) => {
    const mark = marks.requests.get(request.id);
    return {
      id: request.id,
      code: request.code,
      title: request.sender,
      detail: request.address,
      ...(mark === undefined ? {} : { refusal: mark }),
      ...(onTheRun(request.id) ? { stale: STOPS_WORDS.add.onTheRun } : {}),
      remove: {
        label: `Remove ${request.code} from the choice`,
        disabled: locked,
        onClick: () => {
          choice.remove(request.id);
        },
      },
    };
  });

  const poolEmpty =
    paging.page > 1 ? (
      <NoRequestsOnThisPage page={paging.page} onFirstPage={paging.toFirstPage} />
    ) : (
      <EmptyStateV2 variant="empty" title="The pool is empty" headingLevel={3}>
        {`No confirmed pickup at ${hubName} is waiting for a pickup run. A confirmed pickup appears here until a pickup run holds it.`}
      </EmptyStateV2>
    );

  return (
    <Panel title={STOPS_WORDS.add.title} headingLevel={2} region>
      {passed ? (
        <p className="manifest-note">{STOPS_WORDS.add.pastDay}</p>
      ) : room === 0 ? (
        <p className="manifest-note">{STOPS_WORDS.add.full(MAX_STOPS)}</p>
      ) : (
        <form
          ref={form}
          noValidate
          aria-busy={command.phase === 'sending' ? true : undefined}
          onSubmit={submit}
        >
          <p className="manifest-note">{STOPS_WORDS.add.pool(hubName)}</p>
          <p className="manifest-note">{STOPS_WORDS.add.room(MAX_STOPS - room, MAX_STOPS)}</p>
          {invalid.none === undefined ? null : (
            <p className="manifest-carryover__error" role="alert">
              {invalid.none}
            </p>
          )}
          <FreshnessLine
            freshness={{
              state: pool.isFetching ? 'refreshing' : pool.isError ? 'failed' : 'idle',
              ...(updatedAt === undefined ? {} : { updatedAt }),
              // While the requests are being added the pool is left as it is: Refresh is disabled and the line says why.
              ...(locked ? { unavailable: STOPS_WORDS.add.refreshWaits } : {}),
              onRefresh: () => {
                if (!locked) void pool.refetch({ cancelRefetch: false });
              },
            }}
          />
          <DataTable
            ref={poolTable}
            label="Confirmed pickups waiting for a pickup run"
            columns={poolColumns(isCarriedOver, hubs, {
              is: isLater,
              words: STOPS_WORDS.add.laterDay,
            })}
            rows={view.rows}
            rowId={(row) => row.id}
            density="two-line"
            status={view.loading ? 'loading' : view.failure === undefined ? 'ready' : 'error'}
            loadingLabel="Loading the pool"
            {...(view.failure === undefined ? {} : { error: view.failure })}
            emptyState={poolEmpty}
            // The code is the heading of each card (under the panel's own, so level 3), outside the card’s control, for heading navigation.
            cardTitle={(row) => <OperationalCode>{row.code}</OperationalCode>}
            cardHeadingLevel={3}
            card={(row) => (
              <PoolCard
                request={row}
                carriedOver={isCarriedOver(row.scheduled_service_date)}
                hubs={hubs}
                laterWords={
                  isLater(row.scheduled_service_date) ? STOPS_WORDS.add.laterDay : undefined
                }
              />
            )}
            selection={{
              selectedIds: [...chosen.keys()],
              onChange: (ids) => {
                choice.choose(ids, pool.isSuccess ? pool.data.items : []);
              },
              selectLabel: (row) => `Choose ${row.code}`,
              isSelectable: (row) => (chosen.has(row.id) ? !locked : !choice.full && !locked),
            }}
            footer={
              <QueuePager
                label="Pages of the pool"
                noun={{ one: 'request', other: 'requests' }}
                shown={pool.isSuccess && !view.loading ? view.rows.length : undefined}
                page={paging.page}
                hasNext={pool.isSuccess && pool.data.nextPageToken !== null}
                onNext={() => {
                  if (pool.isSuccess && pool.data.nextPageToken !== null) {
                    paging.toNextPage(pool.data.nextPageToken);
                  }
                }}
                onPrevious={paging.toPreviousPage}
              />
            }
          />

          <h3>The requests to add</h3>
          <p className="manifest-note" role="status">
            {chosen.size === 0 ? STOPS_WORDS.add.noneChosen : STOPS_WORDS.add.chosen(chosen.size)}
          </p>
          {choice.full ? (
            <p className="manifest-support">{STOPS_WORDS.add.choiceFull(room)}</p>
          ) : null}
          <BuilderRunList
            label={STOPS_WORDS.add.listLabel}
            items={items}
            emptyText={STOPS_WORDS.add.emptyList}
          />
          {marks.list.map((text) => (
            <p key={text} className="manifest-carryover__error" role="alert">
              {text}
            </p>
          ))}
          {violations.length >= MAX_VIOLATIONS ? (
            <p className="manifest-support">{STOPS_WORDS.add.truncated(MAX_VIOLATIONS)}</p>
          ) : null}
          {overdue.length > 0 ? (
            <CarryoverReasons
              overdue={overdue}
              carryover={choice.carryover}
              errors={new Map([...marks.carryover, ...choice.entryErrors])}
              reasons={reasons}
              locked={locked}
              onEntry={choice.setEntry}
              headingId="add-carryover"
              noReasons={STOPS_WORDS.add.noReasons}
            />
          ) : null}
          {manifest.assigned_rider_id === undefined ? null : (
            <p className="manifest-support">{STOPS_WORDS.add.withRider}</p>
          )}
          {alreadyThere ? (
            <p className="manifest-carryover__error" role="alert">
              {STOPS_WORDS.add.removeOnTheRun}
            </p>
          ) : null}
          {ordering ? <p className="manifest-support">{STOPS_WORDS.add.ordering}</p> : null}
          <CommandOutcomeNotice
            command={command}
            unknownText={copyFor({ operation: 'addPickupStops', context: 'unknown-outcome' })}
          />
          <div className="pickup-act__buttons">
            {recovering ? (
              <Button key="check" type="button" data-recovery onClick={command.checkRecord}>
                {command.phase === 'conflict'
                  ? STOPS_WORDS.add.reloadRun
                  : STOPS_WORDS.add.checkRun}
              </Button>
            ) : (
              <Button
                key="add"
                type="submit"
                loading={command.phase === 'sending'}
                disabled={ordering}
              >
                {STOPS_WORDS.add.button}
              </Button>
            )}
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
          </div>
        </form>
      )}
    </Panel>
  );
}
