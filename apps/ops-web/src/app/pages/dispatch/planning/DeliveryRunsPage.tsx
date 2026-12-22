import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { Alert } from '../../../../components/ui/alert/Alert';
import { ButtonLink } from '../../../../components/ui/button/ButtonLink';
import { CardFacts } from '../../../../components/ui/card-facts/CardFacts';
import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import { Checkbox } from '../../../../components/ui/checkbox/Checkbox';
import {
  CellLines,
  NoWrap,
  RowTitle,
  type DataColumn,
} from '../../../../components/ui/data-table/DataTable';
import { DatePicker } from '../../../../components/ui/date-picker/DatePicker';
import { Field } from '../../../../components/ui/field/Field';
import { Link } from '../../../../components/ui/link/Link';
import { useQueuePaging } from '../../../../components/ui/queue-table/use-queue-paging';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { QueuePager } from '../../../../components/ui/templates/QueuePager';
import {
  QueueWorkspace,
  type QueueEmptiness,
  type QueueResult,
  type QueueWorkspaceHandle,
} from '../../../../components/ui/templates/QueueWorkspace';
import { OperationFailure } from '../../../../platform/api/api-response';
import { planningPathOf } from '../../../../platform/dispatch/planning-address';
import {
  RUN_LIST_STATES,
  type RunListState,
  type RunSummaryView,
} from '../../../../platform/dispatch/planning-shape';
import { useRuns } from '../../../../platform/dispatch/use-planning-queries';
import { useRiderReadiness } from '../../../../platform/dispatch/use-run-queries';
import { useActiveHub, useHubScope } from '../../../../platform/hub/active-hub';
import { useQueueContinuity } from '../../../../platform/pickup/queue-continuity-context';
import { calendarDateOf } from '../../../../platform/pickup/pickup-shape';
import { refusalText } from '../../../../platform/problem/capability-words';
import { problemOf, type Problem } from '../../../../platform/problem/problem-copy';
import { useRefreshQueueSummary } from '../../../../platform/queue-summary/use-queue-summary';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { formatInstant, todayText } from '../../../../platform/time/format-time';
import { serviceDateText } from '../../pickup/pickup-presentation';
import { requestOfClick, restoreQueuePlace } from '../../pickup/queue-return';
import { hubNameOf } from '../../staff/staff-presentation';
import { RUN_STATE_MAP, reviewAddressOf } from '../run/run-presentation';
import {
  parcelsText,
  PLANNING_WORDS,
  readinessText,
  releaseText,
  riderText,
} from './planning-presentation';
import './planning-pages.css';

/** The view that shows every state. */
const ALL_VIEW = 'all';
/** The value of the `date` filter that asks for every day: the page opens on today's. */
const ANY_DAY = 'any';

/** What the list tells of a run, made once from the record so that the row and the card cannot tell different things. */
interface RunFacts {
  readonly id: string;
  readonly code: string;
  readonly href: string;
  readonly state: RunListState;
  readonly serviceDate: string;
  readonly hub: string;
  readonly rider: string;
  readonly release: string;
  readonly readiness: string | undefined;
  readonly parcels: string;
  /** A run that can be reviewed for its load: a draft, or one whose load was received and which has not started. */
  readonly reviewable: boolean;
}

const hasReleaseWords = (run: RunSummaryView): string =>
  releaseText(
    run,
    run.released_for_confirmation_at === null
      ? undefined
      : formatInstant(run.released_for_confirmation_at),
  );

function factsOf(
  run: RunSummaryView,
  hubs: readonly { readonly id: string; readonly display_name: string }[],
  readiness: string | undefined,
): RunFacts {
  return {
    id: run.id,
    code: run.code,
    href: `/delivery-runs/${run.id}`,
    state: run.state,
    serviceDate: serviceDateText(run.service_date),
    hub: hubNameOf(run.responsible_hub_id, hubs),
    rider: riderText(run),
    release: hasReleaseWords(run),
    readiness,
    parcels:
      run.parcel_count === null
        ? PLANNING_WORDS.runs.summaryMissing
        : parcelsText(run.parcel_count),
    reviewable: run.state === 'DRAFT' || run.state === 'DISPATCHED',
  };
}

const State = ({ state }: { readonly state: RunListState }) => (
  <StatusBadge status={state} map={RUN_STATE_MAP} />
);

const COLUMNS: readonly DataColumn<RunFacts>[] = [
  {
    id: 'run',
    header: 'Run / hub',
    rowHeader: true,
    cell: (row) => <RowTitle code={row.code} name={row.hub} to={row.href} />,
  },
  { id: 'state', header: 'State', cell: (row) => <State state={row.state} /> },
  { id: 'date', header: 'Service date', cell: (row) => <NoWrap>{row.serviceDate}</NoWrap> },
  {
    id: 'parcels',
    header: 'Parcels',
    priority: 3,
    cell: (row) => <NoWrap>{row.parcels}</NoWrap>,
  },
  {
    id: 'rider',
    header: 'Rider / calls',
    priority: 2,
    cell: (row) => (
      <CellLines
        first={row.rider}
        second={row.readiness === undefined ? row.release : `${row.release}. ${row.readiness}`}
      />
    ),
  },
];

function RunCard({ facts }: { readonly facts: RunFacts }) {
  return (
    <CardFacts
      head={<State state={facts.state} />}
      facts={[
        { label: 'Service date', value: facts.serviceDate },
        { label: 'Hub', value: facts.hub },
        { label: 'Parcels', value: facts.parcels },
        {
          label: 'Rider / calls',
          value: (
            <CellLines
              first={facts.rider}
              second={
                facts.readiness === undefined
                  ? facts.release
                  : `${facts.release}. ${facts.readiness}`
              }
            />
          ),
        },
      ]}
    />
  );
}

const stateOfText = (text: string | null): RunListState | undefined =>
  RUN_LIST_STATES.find((state) => state === text);

/** The filters of the address, as `?state=DRAFT&date=2026-12-21&unassigned=true`: **a value that is not one is no filter**. No date is today's; `date=any` is every day. */
function filtersOf(params: URLSearchParams): {
  readonly state: RunListState | undefined;
  readonly date: string | undefined;
  readonly anyDay: boolean;
  readonly unassigned: boolean;
} {
  const raw = params.get('date');
  return {
    state: stateOfText(params.get('state')),
    date: raw === ANY_DAY ? undefined : (calendarDateOf(raw) ?? todayText()),
    anyDay: raw === ANY_DAY,
    unassigned: params.get('unassigned') === 'true',
  };
}

function searchOf(filters: {
  readonly state: RunListState | undefined;
  readonly date: string | undefined;
  readonly anyDay: boolean;
  readonly unassigned: boolean;
}): string {
  const out = new URLSearchParams();
  if (filters.state !== undefined) out.set('state', filters.state);
  if (filters.anyDay) out.set('date', ANY_DAY);
  else if (filters.date !== undefined && filters.date !== todayText())
    out.set('date', filters.date);
  if (filters.unassigned) out.set('unassigned', 'true');
  const text = out.toString();
  return text === '' ? '' : `?${text}`;
}

/** Whether a date the date field gave is one a person has finished typing (a year of four figures). */
const isFinishedDate = (date: string): boolean =>
  calendarDateOf(date) !== undefined && Number(date.slice(0, 4)) >= 1000;

/** Whether the server refused the parameter the list sent with this name, as the real API names it (`/page_token`). */
const refusedParameter = (error: unknown, name: string): boolean =>
  error instanceof OperationFailure &&
  error.violations.some(
    (violation) =>
      violation.in === 'query' && (violation.pointer === `/${name}` || violation.pointer === name),
  );

function refusalWords(problem: Problem): string {
  return refusalText(problem.forbidden, 'dispatch.read', { doing: 'see delivery runs' });
}

/**
 * The day's delivery runs (surfaces/ops-portal.md, `/delivery-runs`, row R11; `listDeliveryRuns`): the runs of the hubs of the grant for **one day** (today's unless the address says another or `any`), oldest
 * first as the server lists them, narrowed by the three filters the operation has (`state`, `service_date`, `unassigned`) and by the hub the switcher chose. **The server filters and the page filters nothing.**
 *
 * **A row is a summary and no more**: the run's code, state, day, whether it has a rider and was released for calls, and how many parcels it holds. The list carries **no visits, no approval and no
 * collection**, so none is drawn and none is worked out (a draft is not taken for an unapproved or an approved run: whether its load is approved is read on its own page), and **no detail is read for a
 * row**: opening a run is the code's link. A rider's readiness for the day is the one read the strip adds (`listRiderReadiness`, once for the page, never for each row). Runs can be chosen, across pages, for the
 * review of their loads, **each reviewed and approved by its own act** on the review page (`/delivery-runs/review`); nothing is approved from the list.
 *
 * The page of results is a place the officer can come back to for one visit to a run, as the pickup runs' list is (`platform/pickup/queue-continuity.ts`, a memory of its own for this list).
 */
export function DeliveryRunsPage() {
  const me = useSignedInSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filters = filtersOf(params);
  const { state, date, anyDay, unassigned } = filters;
  const hubId = useActiveHub();
  const { hub, showAllHubs } = useHubScope();
  const signature = `${state ?? ''}|${date ?? ''}|${unassigned ? 'u' : ''}|${hubId ?? ''}`;
  const continuity = useQueueContinuity('runs');
  const [arrival] = useState(() => continuity.returningTo(signature));
  const paging = useQueuePaging(signature, arrival?.tokens);
  const list = useRuns({
    ...(hubId === undefined ? {} : { hubId }),
    ...(date === undefined ? {} : { serviceDate: date }),
    ...(state === undefined ? {} : { state }),
    ...(unassigned ? { unassigned: true } : {}),
    ...(paging.pageToken === undefined ? {} : { pageToken: paging.pageToken }),
    enabled: me !== undefined,
  });
  // The riders' readiness for the day is read once for the page, for the hub the list is narrowed to (a verdict is of one day: not asked for every day).
  const readiness = useRiderReadiness({
    ...(date === undefined ? { serviceDate: '' } : { serviceDate: date }),
    ...(hubId === undefined ? {} : { hubId }),
    pageSize: 100,
    enabled: me !== undefined && date !== undefined && list.isSuccess,
  });
  const refreshSummary = useRefreshQueueSummary();
  const workspace = useRef<QueueWorkspaceHandle>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const [chosen, setChosen] = useState<{
    readonly signature: string;
    readonly runs: ReadonlyMap<string, RunListState>;
  }>({ signature, runs: new Map() });
  const chosenRuns = chosen.signature === signature ? chosen.runs : new Map<string, RunListState>();
  // The words of a review that was asked for with more runs than it holds: told where the act is, and gone when the choice changes. Nothing is cut and nothing is opened.
  const [reviewRefusal, setReviewRefusal] = useState<string | undefined>(undefined);

  const { discard } = continuity;
  useEffect(() => {
    discard();
  }, [discard]);
  const restored = useRef(arrival === undefined);
  const settled = !list.isFetching && (list.isSuccess || list.isError);
  const stillThere =
    signature === arrival?.signature &&
    paging.tokens.length === arrival.tokens.length &&
    paging.tokens.every((token, index) => token === arrival.tokens[index]);
  useEffect(() => {
    if (arrival === undefined || restored.current || !settled) return;
    restored.current = true;
    if (stillThere && workspace.current !== null) restoreQueuePlace(workspace.current, arrival);
  }, [arrival, settled, stillThere]);
  const { takeFocus } = paging;
  useEffect(() => {
    if (!settled || !takeFocus()) return;
    workspace.current?.focusResults();
  }, [settled, list.dataUpdatedAt, takeFocus]);

  const hubs = me?.session.authorized_hubs;
  const rows = useMemo(() => {
    if (!list.isSuccess || hubs === undefined) return [];
    const byRider = new Map(readiness.data?.items.map((item) => [item.rider_id, item]) ?? []);
    return list.data.items.map((run) =>
      factsOf(
        run,
        hubs,
        run.assigned_rider_id === null || run.state !== 'DRAFT'
          ? undefined
          : readinessText(byRider.get(run.assigned_rider_id)),
      ),
    );
  }, [list.isSuccess, list.data, hubs, readiness.data]);

  function leavePlace(event: MouseEvent<HTMLDivElement>): void {
    const runId = requestOfClick(event, {
      selector: 'a[href]',
      key: 'href',
      idOf: (link) => link.closest<HTMLElement>('[data-row-id]')?.dataset.rowId,
    });
    if (runId === undefined) return;
    continuity.leave({
      signature,
      search: searchOf(filters),
      tokens: paging.tokens,
      scrollY: window.scrollY,
      requestId: runId,
    });
  }

  function firstPage(): void {
    continuity.discard();
    paging.toFirstPage();
  }

  if (me === undefined || hubs === undefined) return null;
  const updatedAt =
    list.dataUpdatedAt > 0 ? formatInstant(new Date(list.dataUpdatedAt).toISOString()) : undefined;
  const cursorRefused = refusedParameter(list.error, 'page_token');

  function change(
    next: Partial<{ state: RunListState | ''; date: string; unassigned: boolean }>,
  ): void {
    continuity.discard();
    setInteracted(true);
    const nextState = next.state === undefined ? state : next.state === '' ? undefined : next.state;
    const nextDate = next.date ?? (anyDay ? ANY_DAY : date);
    setParams(
      new URLSearchParams(
        searchOf({
          state: nextState,
          date: nextDate === ANY_DAY ? undefined : nextDate,
          anyDay: nextDate === ANY_DAY,
          unassigned: next.unassigned ?? unassigned,
        }),
      ),
      { replace: true },
    );
  }

  const result: QueueResult<RunFacts> = (() => {
    if (list.status === 'pending' || (list.isFetching && list.status === 'success')) {
      return { status: 'loading' };
    }
    if (list.status === 'error') {
      const problem = problemOf(list.error, {
        operation: 'listDeliveryRuns',
        ...(cursorRefused ? { context: 'cursor' } : {}),
      });
      if (problem.kind === 'session-ended' || problem.kind === 'stale')
        return { status: 'loading' };
      const message =
        problem.kind === 'forbidden'
          ? refusalWords(problem)
          : problem.reference === undefined
            ? problem.message
            : `${problem.message} Reference: ${problem.reference}`;
      if (cursorRefused) {
        return { status: 'error', message, onRetry: firstPage, retryLabel: 'Back to first page' };
      }
      const retryable = problem.kind === 'unavailable' || problem.kind === 'rate-limited';
      return {
        status: 'error',
        message,
        ...(retryable
          ? {
              onRetry: () => {
                void list.refetch();
              },
            }
          : {}),
      };
    }
    return { status: 'ready', rows };
  })();

  const filtering =
    state !== undefined || unassigned || anyDay || (date !== undefined && date !== todayText());
  const describe = [
    ...(state === undefined ? [] : [`the state ${RUN_STATE_MAP[state].label}`]),
    ...(date === undefined ? ['any day'] : [`the day ${serviceDateText(date)}`]),
    ...(unassigned ? ['no rider'] : []),
  ].join(' and ');
  const emptiness = {
    noun: 'delivery runs',
    none: 'A delivery run is saved from the ready pool. It appears here once it is saved.',
    announce: interacted,
    laterPage: { page: paging.page, onFirstPage: firstPage },
    ...(hub === undefined ? {} : { hub: { name: hub.display_name, onShowAllHubs: showAllHubs } }),
  };
  const empty: QueueEmptiness = filtering
    ? {
        ...emptiness,
        filtered: true,
        onClearFilters: () => {
          setParams(new URLSearchParams(), { replace: true });
        },
        clearLabel: 'Show today’s runs',
        filteredText: `Nothing fits ${describe}. Show today’s runs to start again.`,
      }
    : emptiness;

  const chips = [
    ...(unassigned ? [{ id: 'unassigned', label: 'Without a rider' }] : []),
    ...(anyDay
      ? [{ id: 'date', label: 'Day: any' }]
      : date !== undefined && date !== todayText()
        ? [{ id: 'date', label: `Day: ${serviceDateText(date)}` }]
        : []),
  ];

  return (
    <>
      <title>{`${PLANNING_WORDS.runs.title} · Melarc Ops Portal`}</title>
      <div onClickCapture={leavePlace}>
        <QueueWorkspace<RunFacts>
          ref={workspace}
          header={{
            title: PLANNING_WORDS.runs.title,
            description: PLANNING_WORDS.runs.description,
            freshness: {
              state: list.isFetching ? 'refreshing' : list.isError ? 'failed' : 'idle',
              ...(updatedAt === undefined ? {} : { updatedAt }),
              onRefresh: () => {
                void refreshSummary();
                void list.refetch({ cancelRefetch: false });
              },
            },
            ...(me.holds('dispatch.run.create')
              ? {
                  actions: (
                    <ButtonLink to={planningPathOf('/delivery-runs/new', { day: date, hubId })}>
                      Build a delivery run
                    </ButtonLink>
                  ),
                }
              : {}),
          }}
          views={{
            label: 'Views of the delivery runs',
            value: state ?? ALL_VIEW,
            onValueChange: (id) => {
              change({ state: stateOfText(id) ?? '' });
            },
            tabs: [
              { id: ALL_VIEW, label: 'All' },
              ...RUN_LIST_STATES.map((key) => ({ id: key, label: RUN_STATE_MAP[key].label })),
            ],
          }}
          filters={{
            label: 'Filter the delivery runs',
            chips,
            onRemove: (id) => {
              if (id === 'unassigned') change({ unassigned: false });
              else change({ date: todayText() });
            },
            sortLabel: 'Oldest first',
            filterOpen,
            onFilterOpenChange: setFilterOpen,
            filterPanel: (
              <>
                <Field
                  label="Day"
                  help="Day, month and year. Today’s runs are shown unless you choose another day."
                >
                  <DatePicker
                    value={date ?? null}
                    onChange={(next) => {
                      if (next !== null && isFinishedDate(next)) {
                        change({ date: next });
                        setFilterOpen(false);
                      }
                    }}
                  />
                </Field>
                <Checkbox
                  label="Every day"
                  checked={anyDay}
                  onChange={(event) => {
                    change({ date: event.target.checked ? ANY_DAY : todayText() });
                  }}
                />
                <Checkbox
                  label="Only runs without a rider"
                  checked={unassigned}
                  onChange={(event) => {
                    change({ unassigned: event.target.checked });
                  }}
                />
              </>
            ),
          }}
          notice={
            <>
              <p className="planning-note">
                {PLANNING_WORDS.runs.approvalNote}{' '}
                <Link to={planningPathOf('/ready-pool', { day: date, hubId })}>
                  Open the ready pool
                </Link>
              </p>
              {reviewRefusal === undefined ? null : (
                <Alert variant="danger" announce>
                  <p>{reviewRefusal}</p>
                </Alert>
              )}
            </>
          }
          result={result}
          empty={empty}
          table={{
            label: 'Delivery runs',
            columns: COLUMNS,
            rowId: (row) => row.id,
            density: 'two-line',
            card: (row) => <RunCard facts={row} />,
            opens: 'record',
            cardTitle: (row) => (
              <Link to={row.href}>
                <OperationalCode>{row.code}</OperationalCode>
              </Link>
            ),
            selection: {
              selectedIds: [...chosenRuns.keys()],
              onChange: (ids) => {
                setReviewRefusal(undefined);
                const known = new Map<string, RunListState>();
                for (const id of ids) {
                  const row = rows.find((candidate) => candidate.id === id);
                  const was = chosenRuns.get(id);
                  const stateOf = row?.state ?? was;
                  if (stateOf !== undefined) known.set(id, stateOf);
                }
                setChosen({ signature, runs: known });
              },
              selectLabel: (row) => `Choose ${row.code} for review`,
              isSelectable: (row) => row.reviewable,
              bulkActions: [
                {
                  id: 'review',
                  primary: true,
                  label: (count) => `Review ${String(count)} ${count === 1 ? 'run' : 'runs'}`,
                  eligible: (ids) =>
                    ids.filter((id) => {
                      const was = chosenRuns.get(id);
                      return was === 'DRAFT' || was === 'DISPATCHED';
                    }),
                  note: (left) =>
                    `${String(left)} cannot be reviewed: only a draft, or a run whose load was received and has not started, is reviewed.`,
                  onRun: (ids) => {
                    // Every run chosen is in the address, or the review is not opened and the choice is kept (a hundred at most).
                    const address = reviewAddressOf(ids);
                    if ('refused' in address) {
                      setReviewRefusal(address.refused);
                      return;
                    }
                    setReviewRefusal(undefined);
                    void navigate(address.href);
                  },
                },
              ],
            },
            footer: (
              <QueuePager
                label="Pages of delivery runs"
                noun={{ one: 'delivery run', other: 'delivery runs' }}
                shown={result.status === 'ready' && list.isSuccess ? rows.length : undefined}
                page={paging.page}
                hasNext={list.isSuccess && list.data.next_page_token !== null}
                onNext={() => {
                  if (list.isSuccess && list.data.next_page_token !== null) {
                    paging.toNextPage(list.data.next_page_token);
                  }
                }}
                onPrevious={paging.toPreviousPage}
              />
            ),
          }}
        />
      </div>
    </>
  );
}
