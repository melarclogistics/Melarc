import { useQueries, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useSearchParams } from 'react-router';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Icon } from '../../../../components/ui/icon/Icon';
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
import {
  CHECKS_UNREAD_WORDS,
  checksUnread,
  groupsOf,
  groupTextOf,
  isApprovedStanding,
  LOAD_BADGE_MAP,
  loadBadgeOf,
  loadStandingOf,
  MOST_RUNS_IN_A_REVIEW,
  RUN_STATE_MAP,
  type ReviewGroup,
} from './run-presentation';

/**
 * The runs chosen, as the address names them: identifiers only (no name, no number, nothing of a parcel), each once and a real one, in the order they were chosen. **None is dropped**: how many one review holds
 * is `MOST_RUNS_IN_A_REVIEW`'s to say, and the page that is asked for more says so and reads none (a run that is dropped without a word is a run nobody reviews).
 */
export function runsOf(params: URLSearchParams): readonly string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of params.getAll('run')) {
    const id = uuidOf(raw);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function RunCard({
  record,
  query,
}: {
  readonly record: RunRecord;
  readonly query: UseQueryResult<RunRecord>;
}) {
  const { run } = record;
  const me = useSignedInSession();
  const queryClient = useQueryClient();
  const canDispatch = me?.holds('dispatch.run.dispatch') === true;
  const [refusal, setRefusal] = useState<LastRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const rider = useRiderName(run.assigned_rider_id ?? '', run.assigned_rider_id !== null);
  // Where the load stands is decided once, and the badge, the panel and the total of the review all ask it (`loadStandingOf`): a card and the count cannot tell one run two ways.
  const standing = loadStandingOf(run);
  const badge = loadBadgeOf(run);

  return (
    <Panel title={run.code} headingLevel={2} region>
      <p>
        <StatusBadge status={run.state} map={RUN_STATE_MAP} />{' '}
        {badge === undefined ? null : <StatusBadge status={badge} map={LOAD_BADGE_MAP} />}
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
      <RunBlockers
        run={run}
        openRunLink={`/delivery-runs/${run.id}`}
        read={{ reading: query.isFetching, onRead: () => query.refetch() }}
      />
      {run.state !== 'DRAFT' && !isApprovedStanding(standing) ? null : (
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
      {/* A draft whose checks were not read tells its failed read in its own words, with its own retry: the kept line would say it a second time. */}
      {checksUnread(record.run) ? null : <RefreshFailed query={query} operation="getDeliveryRun" />}
      <RunCard record={record} query={query} />
    </>
  );
}

/** What the runs of one group add up to, **told for that group alone**. A run still being read is no run of any count: the line is told when every run of the group has been read or has failed. */
function tallyOf(reads: readonly UseQueryResult<RunRecord>[]) {
  let approved = 0;
  let attention = 0;
  let unread = 0;
  for (const read of reads) {
    const run = read.data?.run;
    // An approval that stands (its day not ended) or that the rider's receipt consumed: the runs whose load is approved as the officer reads it now, **the same classification as the card's badge**.
    const standing = run === undefined ? undefined : loadStandingOf(run);
    if (standing !== undefined && isApprovedStanding(standing)) approved += 1;
    if (run !== undefined && checksUnread(run)) unread += 1;
    if (
      read.isError ||
      standing === 'expired' ||
      (run?.state === 'DRAFT' && run.blockers !== null && run.blockers.length > 0)
    ) {
      attention += 1;
    }
  }
  return { approved, attention, unread };
}

/**
 * The runs of one group, each read for itself (**this group's reads are the only ones asked for**: at most `RUNS_IN_A_GROUP`, and the reads of a group that is not on screen wait). A group the officer has
 * been to stays in the page (hidden while another is shown), so that what they chose and wrote for a run is still there when they come back; it is read again when it is shown again.
 */
function GroupReads({
  group,
  total,
  active,
}: {
  readonly group: ReviewGroup;
  readonly total: number;
  readonly active: boolean;
}) {
  const client = useApiClient();
  const reads = useQueries({
    queries: group.ids.map((id) => ({ ...runQueryOptions(client, id), enabled: active })),
  });
  const { approved, attention, unread } = tallyOf(reads);
  const others = total - group.ids.length;
  const settled = !reads.some((read) => read.status === 'pending');

  return (
    <div hidden={!active}>
      {/* The line is told when every run has been read or has failed: a count of runs still on their way is no count, and is never drawn as nought. A line about some of the runs says which, and how many are not counted. */}
      {!settled ? null : (
        <p role="status">
          {others === 0
            ? `${String(approved)} approved. ${String(attention)} ${attention === 1 ? 'needs' : 'need'} attention.`
            : `In ${group.ids.length === 1 ? 'this run' : `these ${String(group.ids.length)} runs`}: ${String(approved)} approved. ${String(attention)} ${attention === 1 ? 'needs' : 'need'} attention.`}
          {unread === 0 ? '' : ` ${CHECKS_UNREAD_WORDS.count(unread)}`}
          {others === 0
            ? ''
            : ` ${String(others)} ${others === 1 ? 'run is' : 'runs are'} in the other groups and not counted here.`}
        </p>
      )}
      {reads.map((read, index) => (
        <RunRead key={group.ids[index] ?? String(index)} query={read} />
      ))}
    </div>
  );
}

/** The way between the groups: which runs of how many are on screen, how many remain to be reviewed, and the buttons. Drawn above the runs and below them, where the officer who has worked down the page is. */
function GroupPager({
  label,
  text,
  remaining,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  statusRef,
}: {
  readonly label: string;
  readonly text: string | undefined;
  readonly remaining: string | undefined;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly statusRef?: RefObject<HTMLParagraphElement | null>;
}) {
  return (
    <nav className="dispatch-run-groups" aria-label={label}>
      {text === undefined ? null : (
        <p ref={statusRef} role="status" tabIndex={-1}>
          {text}
          {remaining === undefined ? '' : ` ${remaining}`}
        </p>
      )}
      <div className="dispatch-run-acts">
        {hasPrevious ? (
          <Button type="button" variant="secondary" onClick={onPrevious}>
            <Icon name="previous" size="sm" />
            Previous runs
          </Button>
        ) : null}
        {hasNext ? (
          <Button type="button" variant="secondary" onClick={onNext}>
            Next runs
            <Icon name="next" size="sm" />
          </Button>
        ) : null}
      </div>
    </nav>
  );
}

/**
 * The runs of a review, **in groups of at most twelve** (`groupsOf`): the whole selection stays in the address and every run of it is reachable, and the page reads and draws one group at a time, so that the reads
 * stay few. It says which runs of how many are on screen and how many remain to be reviewed, and the line that counts the approved and the ones that need attention counts the group on screen and says so.
 */
function Review({ ids }: { readonly ids: readonly string[] }) {
  const groups = groupsOf(ids);
  const [shown, setShown] = useState(0);
  // The groups the officer has been to, in the order of the page: they stay drawn (and wait, hidden, while another is shown) so that what was chosen and written for a run is there when they come back.
  const [been, setBeen] = useState<ReadonlySet<number>>(new Set([0]));
  const status = useRef<HTMLParagraphElement>(null);
  const moved = useRef(false);
  const group = groups[shown];

  useEffect(() => {
    // The officer pressed a button that may be gone now (the last group has no Next): focus goes to the line that says where they are, so that the keyboard goes on from there.
    if (moved.current) status.current?.focus();
  }, [shown]);

  if (group === undefined) return null;
  const go = (to: number) => {
    moved.current = true;
    setShown(to);
    setBeen((before) => new Set([...before, to]));
  };
  const unvisited = groups
    .filter((_, index) => !been.has(index))
    .reduce((count, other) => count + other.ids.length, 0);
  const pager = {
    hasPrevious: shown > 0,
    hasNext: shown < groups.length - 1,
    onPrevious: () => {
      go(shown - 1);
    },
    onNext: () => {
      go(shown + 1);
    },
  };

  return (
    <>
      {groups.length === 1 ? null : (
        <GroupPager
          label="Groups of runs"
          text={`${groupTextOf(group, ids.length)}.`}
          remaining={
            unvisited === 0
              ? 'Every run of the selection has been shown.'
              : `${String(unvisited)} ${unvisited === 1 ? 'run remains' : 'runs remain'} to be reviewed in the other groups.`
          }
          statusRef={status}
          {...pager}
        />
      )}
      {groups.map((each, index) =>
        been.has(index) ? (
          <GroupReads key={each.first} group={each} total={ids.length} active={index === shown} />
        ) : null,
      )}
      {groups.length === 1 ? null : (
        <GroupPager label="Move to other runs" text={undefined} remaining={undefined} {...pager} />
      )}
    </>
  );
}

/**
 * `/delivery-runs/review?run=…&run=…` (SLICE-002, E4 R13; Round 6 §6.3): **several runs reviewed together and approved each by its own act**. The address holds the runs' identifiers and nothing else. Each run is read
 * for itself (the chosen runs only, never the day's), shown with its current facts, its blockers and its own choices; **one authorised approval is asked for each run, so that a refusal, a success or an outcome
 * nobody knows belongs to one run alone and a run that was approved is never asked again**. A blocked run stays pending beside the approved ones, and an approved run stays visible. There is no bulk act and
 * no endpoint for one. What a choice was made on is tied to the facts it was made against: when they change, the choice is cleared. **A review holds at most a hundred runs and shows twelve at a time** (groups,
 * each reading its own runs): none is left out without a word, and an address that names more is refused in words and reads nothing.
 */
export function RunsReviewPage() {
  const [params] = useSearchParams();
  const ids = runsOf(params);
  const queryClient = useQueryClient();
  const tooMany = ids.length > MOST_RUNS_IN_A_REVIEW;

  return (
    <>
      <title>Review runs · Melarc Ops Portal</title>
      <PageHeader
        title="Review runs"
        description="Each run is approved by its own act, with its own choices. A blocked run stays pending."
        breadcrumb={[{ label: 'Delivery runs', to: '/delivery-runs' }]}
        {...(ids.length === 0 || tooMany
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
      ) : tooMany ? (
        <Panel title="Too many runs for one review">
          <p>
            {`The address names ${String(ids.length)} runs. One review holds at most ${String(MOST_RUNS_IN_A_REVIEW)}, so that none is left out unseen, and none was read. Choose fewer runs from `}
            <Link to="/delivery-runs">the day’s delivery runs</Link>.
          </p>
        </Panel>
      ) : (
        // A new selection is a new review: nothing of the groups of the last one is carried over.
        <Review key={ids.join(',')} ids={ids} />
      )}
    </>
  );
}
