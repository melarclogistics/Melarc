import { useQueries, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Link } from '../../../../components/ui/link/Link';
import { MoneyAmount } from '../../../../components/ui/money/MoneyAmount';
import { PageHeader } from '../../../../components/ui/page-header/PageHeader';
import { Panel } from '../../../../components/ui/panel/Panel';
import {
  drawnData,
  ReadState,
  RefreshFailed,
} from '../../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { useApiClient } from '../../../../platform/api/api-client';
import type { RunRecord } from '../../../../platform/dispatch/run-shape';
import { runKey, runQueryOptions, runReadKey } from '../../../../platform/dispatch/use-run-queries';
import { writeAnswer } from '../../../../platform/query/write-answer';
import { useRiderName } from '../../../../platform/rider/use-rider-queries';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { formatInstant } from '../../../../platform/time/format-time';
import { uuidOf } from '../../../../platform/staff/staff-shape';
import { serviceDateText } from '../../pickup/pickup-presentation';
import '../dispatch-pages.css';
import './run-pages.css';
import { RefusalPanel, RunApprovalPanel, RunBlockers, type LastRefusal } from './RunReview';
import { APPROVAL_STATE_MAP, RUN_STATE_MAP } from './run-presentation';

/** The most runs one review holds: a day has a handful, and a longer address is not one this page made. */
const MOST_RUNS = 12;

/** The runs chosen, as the address names them: identifiers only (no name, no number, nothing of a parcel), each once and a real one, in the order they were chosen. */
export function runsOf(params: URLSearchParams): readonly string[] {
  const ids: string[] = [];
  for (const raw of params.getAll('run')) {
    const id = uuidOf(raw);
    if (id !== undefined && !ids.includes(id)) ids.push(id);
    if (ids.length === MOST_RUNS) break;
  }
  return ids;
}

function RunCard({ record }: { readonly record: RunRecord }) {
  const { run } = record;
  const me = useSignedInSession();
  const queryClient = useQueryClient();
  const canDispatch = me?.holds('dispatch.run.dispatch') === true;
  const [refusal, setRefusal] = useState<LastRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const rider = useRiderName(run.assigned_rider_id ?? '', run.assigned_rider_id !== null);
  const approved = run.approval?.state === 'APPROVED' || run.approval?.state === 'RECEIVED';

  return (
    <Panel title={run.code} headingLevel={2} region>
      <p>
        <StatusBadge status={run.state} map={RUN_STATE_MAP} />{' '}
        {run.approval === null ? null : (
          <StatusBadge status={run.approval.state} map={APPROVAL_STATE_MAP} />
        )}
      </p>
      <DescriptionList
        items={[
          { label: 'Day', value: serviceDateText(run.service_date) },
          {
            label: 'Rider',
            value: run.assigned_rider_id === null ? 'None yet' : (rider.data ?? 'Assigned'),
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
        ]}
      />
      {run.receipt?.state === 'ACTIVE' ? (
        <p>{`Received by the rider ${formatInstant(run.receipt.received_at) ?? run.receipt.received_at}. The rider starts the run on their own device.`}</p>
      ) : null}
      {notice === undefined ? null : <Alert variant="success">{notice}</Alert>}
      {refusal === undefined ? null : (
        <RefusalPanel
          run={run}
          refusal={refusal}
          onDismiss={() => {
            setRefusal(undefined);
          }}
        />
      )}
      <RunBlockers run={run} openRunLink={`/delivery-runs/${run.id}`} />
      {run.state !== 'DRAFT' && !approved ? null : (
        <RunApprovalPanel
          record={record}
          canDispatch={canDispatch}
          onAnswered={(next) => {
            void writeAnswer(queryClient, runReadKey(run.id), next);
            setRefusal(undefined);
          }}
          onReload={() => queryClient.invalidateQueries({ queryKey: runKey(run.id) })}
          onRefused={(attempt) => {
            setRefusal(attempt);
            void queryClient.invalidateQueries({ queryKey: runKey(run.id) });
          }}
          onNotice={setNotice}
        />
      )}
      <p>
        <Link to={`/delivery-runs/${run.id}`}>{`Open ${run.code}`}</Link>
      </p>
    </Panel>
  );
}

/**
 * One run of the review, drawn from its read: **the read's own states** (loading in words, a failure with its retry, a refusal in plain words), and **the card kept when a read of it fails again**, with the line that
 * says so, so that what the officer chose and wrote is not lost with a lost connection.
 */
function RunRead({ query }: { readonly query: UseQueryResult<RunRecord> }) {
  const record = drawnData(query, { operation: 'getDeliveryRun' });
  if (record === undefined) {
    return (
      <ReadState<RunRecord>
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading the run…"
        skeleton={<Skeleton lines={6} />}
        permission="dispatch.read"
        capability="see delivery runs"
        operation="getDeliveryRun"
      >
        {() => null}
      </ReadState>
    );
  }
  return (
    <>
      <RefreshFailed query={query} operation="getDeliveryRun" />
      <RunCard record={record} />
    </>
  );
}

/**
 * `/delivery-runs/review?run=…&run=…` (SLICE-002, E4 R13; Round 6 §6.3): **several runs reviewed together and approved each by its own act**. The address holds the runs' identifiers and nothing else. Each run is read
 * for itself (the chosen runs only, never the day's), shown with its current facts, its blockers and its own choices; **one authorised approval is asked for each run, so that a refusal, a success or an outcome
 * nobody knows belongs to one run alone and a run that was approved is never asked again**. A blocked run stays pending beside the approved ones, and an approved run stays visible. There is no bulk act and
 * no endpoint for one. What a choice was made on is tied to the facts it was made against: when they change, the choice is cleared.
 */
export function RunsReviewPage() {
  const [params] = useSearchParams();
  const ids = runsOf(params);
  const client = useApiClient();
  const queryClient = useQueryClient();
  const reads = useQueries({ queries: ids.map((id) => runQueryOptions(client, id)) });
  // An approval that stands (its day not ended) or that the rider's receipt consumed: the runs whose load is approved as the officer reads it now.
  const approved = reads.filter((read) => {
    const approval = read.data?.run.approval;
    return approval?.state === 'RECEIVED' || (approval?.state === 'APPROVED' && !approval.expired);
  }).length;
  const attention = reads.filter(
    (read) =>
      read.isError || (read.data?.run.state === 'DRAFT' && read.data.run.blockers.length > 0),
  ).length;

  return (
    <>
      <title>Review runs · Melarc Ops Portal</title>
      <PageHeader
        title="Review runs"
        description="Each run is approved by its own act, with its own choices. A blocked run stays pending."
        breadcrumb={[{ label: 'Delivery runs', to: '/delivery-runs' }]}
        {...(ids.length === 0
          ? {}
          : {
              actions: (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    void queryClient.invalidateQueries({ queryKey: ['dispatch', 'run'] });
                  }}
                >
                  Read the runs again
                </Button>
              ),
            })}
      />
      {ids.length === 0 ? (
        <Panel title="No run chosen">
          <p>
            Choose the runs to review from <Link to="/delivery-runs">the day’s delivery runs</Link>.
          </p>
        </Panel>
      ) : (
        <>
          {/* The line is told when every run has been read or has failed: a count of runs still on their way is no count, and is never drawn as nought. */}
          {reads.some((read) => read.status === 'pending') ? null : (
            <p role="status">
              {`${String(approved)} approved. ${String(attention)} ${attention === 1 ? 'needs' : 'need'} attention.`}
            </p>
          )}
          {reads.map((read, index) => (
            <RunRead key={ids[index] ?? String(index)} query={read} />
          ))}
        </>
      )}
    </>
  );
}
