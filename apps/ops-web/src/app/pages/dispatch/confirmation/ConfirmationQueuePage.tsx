import { useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { CardFacts } from '../../../../components/ui/card-facts/CardFacts';
import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import {
  CellLines,
  NoWrap,
  RowTitle,
  type DataColumn,
} from '../../../../components/ui/data-table/DataTable';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { useQueuePaging } from '../../../../components/ui/queue-table/use-queue-paging';
import { Select } from '../../../../components/ui/select/Select';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { QueuePager } from '../../../../components/ui/templates/QueuePager';
import {
  QueueWorkspace,
  type QueueEmptiness,
  type QueueResult,
  type QueueWorkspaceHandle,
} from '../../../../components/ui/templates/QueueWorkspace';
import { OperationFailure } from '../../../../platform/api/api-response';
import {
  CONFIRMATION_VIEWS,
  type ConfirmationItemView,
  type ConfirmationViewName,
} from '../../../../platform/dispatch/confirmation-shape';
import {
  confirmationQueueKey,
  useConfirmationQueue,
  useRecipientSearch,
  useRunOptions,
} from '../../../../platform/dispatch/use-confirmation-queries';
import { useActiveHub, useHubScope } from '../../../../platform/hub/active-hub';
import { useQueueContinuity } from '../../../../platform/pickup/queue-continuity-context';
import { refusalText } from '../../../../platform/problem/capability-words';
import { problemOf, type Problem } from '../../../../platform/problem/problem-copy';
import { useRefreshQueueSummary } from '../../../../platform/queue-summary/use-queue-summary';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { uuidOf } from '../../../../platform/staff/staff-shape';
import { formatInstant, todayText } from '../../../../platform/time/format-time';
import { useViewport } from '../../../../platform/viewport/use-viewport';
import { requestOfClick, restoreQueuePlace } from '../../pickup/queue-return';
import { CALL_STATE_MAP } from '../../orders/orders-presentation';
import {
  callerText,
  MORNING_NOTICE_MAP,
  nextStepText,
  OUTCOME_WORDS,
} from '../dispatch-presentation';
import '../dispatch-pages.css';
import { ConfirmationRecordBody } from './ConfirmationRecordBody';

const QUEUE = '/pre-dispatch-confirmation';

const VIEW_WORDS: Readonly<Record<ConfirmationViewName, { label: string; none: string }>> = {
  NEEDS_OPS: { label: 'Needs Ops', none: 'Nothing needs Ops right now.' },
  ON_HOLD: { label: 'On hold', none: 'No parcel is held right now.' },
  RIDER_CALLS: {
    label: 'Rider calls',
    none: 'No call is due from a rider today.',
  },
  CONFIRMED: { label: 'Confirmed', none: 'No parcel is confirmed yet.' },
  ALL: { label: 'All', none: 'Parcels waiting for a call appear here.' },
};

const viewOf = (text: string | null): ConfirmationViewName =>
  CONFIRMATION_VIEWS.find((each) => each === text) ?? 'NEEDS_OPS';

/** Whatever of a parcel moves without its record's version: who is calling, the text, the call's state. A row whose key changed between two reads is marked. */
const changeKey = (item: ConfirmationItemView): string =>
  [
    item.queue?.record_version ?? '',
    item.state,
    item.current_caller === null
      ? ''
      : `${item.current_caller.actor_type}|${item.current_caller.claimed_at}|${String(item.current_caller.takeover)}`,
    item.queue?.morning_notice?.state ?? '',
  ].join('~');

const refusalWords = (problem: Problem): string =>
  refusalText(problem.forbidden, 'dispatch.read', { doing: 'see the calls to recipients' });

/** Whether the server refused the parameter the list sent with this name, as the real API names it (`/page_token`). */
const refusedParameter = (error: unknown, name: string): boolean =>
  error instanceof OperationFailure &&
  error.violations.some(
    (violation) =>
      violation.in === 'query' && (violation.pointer === `/${name}` || violation.pointer === name),
  );

/**
 * The search of the queue (SLICE-002, E2; R1): a recipient by name, an order's reference or an exact number, asked of `lookupRecords` in the body and **kept nowhere else**: not the address, not a storage, not a
 * log. Only the recipient results are drawn. A number shared by several parcels lists them for the officer to choose from, never opens one for them, and says when more share it than the search lists (the
 * first 50): the queue then lists every one (`same_number_as`, under the same hub and run, across the views).
 */
function RecipientSearch({
  hubId,
  runId,
  onShowAll,
  onOpen,
}: {
  readonly hubId: string | undefined;
  readonly runId: string | undefined;
  readonly onShowAll: (orderId: string) => void;
  readonly onOpen: (orderId: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState('');
  const search = useRecipientSearch({
    q: asked,
    ...(hubId === undefined ? {} : { hubId }),
    ...(runId === undefined ? {} : { runId }),
  });
  const found = search.data;
  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = typed.trim();
    if (text.length >= 2) setAsked(text);
  }
  return (
    <section className="dispatch-search" aria-label="Find a recipient">
      <form
        className="dispatch-search__form"
        role="search"
        aria-label="Find a recipient"
        noValidate
        onSubmit={submit}
      >
        <Field
          label="Find a recipient"
          help="A name, an order’s reference or an exact number. It is not kept."
        >
          <Input
            type="search"
            name="recipient"
            autoComplete="off"
            maxLength={64}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
        </Field>
        <Button type="submit" variant="secondary" loading={search.isFetching}>
          Search
        </Button>
        {asked === '' ? null : (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setTyped('');
              setAsked('');
            }}
          >
            Clear the search
          </Button>
        )}
      </form>
      {search.isError ? (
        <Alert variant="danger">
          {problemOf(search.error, { operation: 'lookupRecords', context: 'recipients' }).message}
        </Alert>
      ) : null}
      {found === undefined ? null : found.results.length === 0 ? (
        <p>No parcel matches that.</p>
      ) : (
        <>
          {found.results.length > 1 ? <p>These parcels match. Choose the one you mean.</p> : null}
          <ul className="dispatch-search__results">
            {found.results.map((result) => (
              <li key={result.id}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    onOpen(result.id);
                  }}
                >
                  Open {result.code ?? 'the parcel'}, {result.title}
                </Button>{' '}
                {result.phone_hint === null ? null : <NoWrap>{result.phone_hint}</NoWrap>}
              </li>
            ))}
          </ul>
          {found.truncated ? (
            <Alert
              variant="danger"
              action={
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const first = found.results[0];
                    if (first !== undefined) onShowAll(first.id);
                  }}
                >
                  Show all of them
                </Button>
              }
            >
              More than 50 parcels have this number. Show all of them.
            </Alert>
          ) : null}
        </>
      )}
    </section>
  );
}

function Facts({ item }: { readonly item: ConfirmationItemView }) {
  const { queue } = item;
  return (
    <CardFacts
      head={<StatusBadge status={item.state} map={CALL_STATE_MAP} />}
      lead={item.card.recipient_name}
      facts={[
        { label: 'Number', value: item.card.recipient_phone_hint },
        { label: 'Area', value: item.card.zone_name },
        ...(queue?.next_step === undefined
          ? []
          : [{ label: 'Next', value: nextStepText(queue.next_step) }]),
        ...(item.current_caller === null
          ? []
          : [{ label: 'Calling', value: callerText(item.current_caller) }]),
        ...(queue?.morning_notice === undefined
          ? []
          : [
              {
                label: 'Text',
                value: <StatusBadge status={queue.morning_notice.state} map={MORNING_NOTICE_MAP} />,
              },
            ]),
      ]}
    />
  );
}

/**
 * Recipient confirmation (`/pre-dispatch-confirmation`; SLICE-002, E2, R1): the parcels before departure at the hubs of the grant, **opening on Needs Ops** (what an officer can act on now, the unassigned
 * parcels included), in the five views the server makes (`listRecipientConfirmations`), each with the distinct parcels it holds: **the counts overlap and are never summed**. A search finds a parcel by name,
 * reference or exact number; every parcel of a shared number is one click away. A row opens the authorised record beside the list (a page of its own on a narrow screen), and the list keeps its view, run,
 * place and focus for the officer who comes back. **No number in full is on this page**: the list carries a masked hint, and the number to dial is the record's.
 */
export function ConfirmationQueuePage() {
  const me = useSignedInSession();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const viewport = useViewport();
  const anchor = uuidOf(params.get('same_number_as') ?? undefined);
  const runId = uuidOf(params.get('run') ?? undefined);
  const view: ConfirmationViewName = anchor === undefined ? viewOf(params.get('view')) : 'ALL';
  const hubId = useActiveHub();
  const { hub, showAllHubs } = useHubScope();
  const signature = `${view}|${hubId ?? ''}|${runId ?? ''}|${anchor ?? ''}`;
  const continuity = useQueueContinuity('confirmation');
  const [arrival] = useState(() => continuity.returningTo(signature));
  const paging = useQueuePaging(signature, arrival?.tokens);
  const list = useConfirmationQueue({
    view,
    ...(hubId === undefined ? {} : { hubId }),
    ...(runId === undefined ? {} : { runId }),
    ...(anchor === undefined ? {} : { sameNumberAs: anchor }),
    ...(paging.pageToken === undefined ? {} : { pageToken: paging.pageToken }),
    enabled: me !== undefined,
  });
  const runs = useRunOptions(hubId, todayText(), me?.holds('dispatch.read') ?? false);
  const refreshSummary = useRefreshQueueSummary();
  const workspace = useRef<QueueWorkspaceHandle>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [open, setOpen] = useState<{ readonly id: string; readonly key: string } | undefined>(
    undefined,
  );
  const [afterAct, setAfterAct] = useState(false);
  const [staleAfterAct, setStaleAfterAct] = useState<string | undefined>(undefined);
  const pageKey = `${signature}|${paging.pageToken ?? ''}`;

  // A place is for one arrival at the queue: whether this one used it or it was not for this one, it is let go of once the list is on screen.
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

  // The rows that changed since the last read are marked, by what moves without the record's version as well as by the version.
  const previous = useRef<ReadonlyMap<string, string>>(new Map());
  const [changed, setChanged] = useState<readonly string[]>([]);
  useEffect(() => {
    if (list.data === undefined) return;
    const next = new Map(list.data.items.map((item) => [item.order_id, changeKey(item)] as const));
    setChanged(
      [...next]
        .filter(([id, key]) => previous.current.has(id) && previous.current.get(id) !== key)
        .map(([id]) => id),
    );
    previous.current = next;
  }, [list.data, list.dataUpdatedAt]);

  if (me === undefined) return null;
  const rows = list.data?.items ?? [];
  const selectedId = open?.key === pageKey ? open.id : undefined;
  const selected =
    selectedId === undefined ? undefined : rows.find((row) => row.order_id === selectedId);
  const counts = list.data?.counts_by_view ?? null;

  function refresh(): Promise<unknown> {
    setStaleAfterAct(undefined);
    setAfterAct(true);
    void refreshSummary();
    return list
      .refetch()
      .then((read) => {
        if (read.isError) setStaleAfterAct(pageKey);
      })
      .finally(() => {
        setAfterAct(false);
      });
  }
  function change(next: {
    view?: ConfirmationViewName;
    run?: string | null;
    anchor?: string | null;
  }): void {
    continuity.discard();
    const search = new URLSearchParams();
    const nextView = next.view ?? view;
    const nextRun = next.run === undefined ? runId : (next.run ?? undefined);
    const nextAnchor = next.anchor === undefined ? anchor : (next.anchor ?? undefined);
    if (nextAnchor !== undefined) search.set('same_number_as', nextAnchor);
    else if (nextView !== 'NEEDS_OPS') search.set('view', nextView);
    if (nextRun !== undefined) search.set('run', nextRun);
    setOpen(undefined);
    setParams(search, { replace: true });
  }
  function toRecord(orderId: string): void {
    continuity.leave({
      signature,
      search: params.toString() === '' ? '' : `?${params.toString()}`,
      tokens: paging.tokens,
      scrollY: window.scrollY,
      requestId: orderId,
    });
    void navigate(`${QUEUE}/${orderId}`);
  }
  /** Opening a record by its link leaves where the officer was, for the visit. */
  function leavePlace(event: MouseEvent<HTMLDivElement>): void {
    const orderId = requestOfClick(event, {
      selector: `a[href^="${QUEUE}/"]`,
      key: 'href',
      idOf: (link) => uuidOf(link.getAttribute('href')?.split('/').pop() ?? undefined),
    });
    if (orderId === undefined) return;
    continuity.leave({
      signature,
      search: params.toString() === '' ? '' : `?${params.toString()}`,
      tokens: paging.tokens,
      scrollY: window.scrollY,
      requestId: orderId,
    });
  }

  const cursorRefused = refusedParameter(list.error, 'page_token');
  const result: QueueResult<ConfirmationItemView> = (() => {
    if (list.status === 'pending') return { status: 'loading' };
    if (list.isFetching && list.status === 'success') {
      return afterAct ? { status: 'ready', rows, refreshing: true } : { status: 'loading' };
    }
    if (
      list.status === 'error' &&
      list.data !== undefined &&
      (afterAct || staleAfterAct === pageKey)
    ) {
      return {
        status: 'ready',
        rows,
        refreshing: afterAct,
        stale: {
          message: 'The parcels could not be read again, so these rows may be out of date.',
          onRefresh: () => {
            void refresh();
          },
        },
      };
    }
    if (list.status === 'error') {
      const problem = problemOf(list.error, {
        operation: 'listRecipientConfirmations',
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
        return {
          status: 'error',
          message,
          onRetry: paging.toFirstPage,
          retryLabel: 'Back to first page',
        };
      }
      const retryable = problem.kind === 'unavailable' || problem.kind === 'rate-limited';
      return {
        status: 'error',
        message,
        ...(retryable ? { onRetry: () => void list.refetch() } : {}),
      };
    }
    return { status: 'ready', rows };
  })();

  const runName = runs.data?.find((each) => each.id === runId)?.code;
  const empty: QueueEmptiness = {
    noun: 'parcels',
    none: VIEW_WORDS[view].none,
    laterPage: { page: paging.page, onFirstPage: paging.toFirstPage },
    ...(hub === undefined ? {} : { hub: { name: hub.display_name, onShowAllHubs: showAllHubs } }),
  };
  const readAt = list.data?.read_at ?? null;
  const updatedAt = readAt === null ? undefined : formatInstant(readAt);

  const columns: readonly DataColumn<ConfirmationItemView>[] = [
    {
      id: 'parcel',
      header: 'Parcel / recipient',
      rowHeader: true,
      cell: (item) => <RowTitle code={item.card.order_code} name={item.card.recipient_name} />,
    },
    {
      id: 'call',
      header: 'Call',
      kind: 'prose',
      cell: (item) => (
        <CellLines
          first={<StatusBadge status={item.state} map={CALL_STATE_MAP} />}
          second={
            item.last_outcome === null
              ? undefined
              : `${OUTCOME_WORDS[item.last_outcome]}${item.last_attempted_by === null ? '' : item.last_attempted_by === 'RIDER' ? ' (rider)' : ' (office)'}`
          }
        />
      ),
    },
    {
      id: 'number',
      header: 'Number',
      priority: 2,
      cell: (item) => <NoWrap>{item.card.recipient_phone_hint}</NoWrap>,
    },
    {
      id: 'next',
      header: 'Next',
      kind: 'prose',
      cell: (item) => (
        <CellLines
          first={item.queue?.next_step === undefined ? '—' : nextStepText(item.queue.next_step)}
          second={item.current_caller === null ? undefined : callerText(item.current_caller)}
        />
      ),
    },
    {
      id: 'run',
      header: 'Run',
      priority: 3,
      cell: (item) => (
        <CellLines
          first={
            item.delivery_run_id === null
              ? 'On no run'
              : (runs.data?.find((each) => each.id === item.delivery_run_id)?.code ?? 'On a run')
          }
          second={item.queue?.rider?.name}
        />
      ),
    },
    {
      id: 'text',
      header: 'Delivery text',
      priority: 3,
      cell: (item) =>
        item.queue?.morning_notice === undefined ? (
          '—'
        ) : (
          <StatusBadge status={item.queue.morning_notice.state} map={MORNING_NOTICE_MAP} />
        ),
    },
  ];

  const holdNote: ReactNode =
    view !== 'ON_HOLD' || anchor !== undefined ? null : (
      <p>
        Every held parcel is listed by heading, with its reason and next step, on{' '}
        <Link to="/held-parcels">the held parcels page</Link>.
      </p>
    );
  const banner: ReactNode =
    anchor === undefined ? (
      holdNote
    ) : (
      <Alert
        variant="success"
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              change({ anchor: null });
            }}
          >
            Back to the queue
          </Button>
        }
      >
        Showing every parcel that shares one number, in every view. Choose the parcel you mean.
      </Alert>
    );

  return (
    <div onClick={leavePlace} role="presentation">
      <title>Recipient confirmation · Melarc Ops Portal</title>
      <QueueWorkspace<ConfirmationItemView>
        ref={workspace}
        header={{
          title: 'Recipient confirmation',
          description:
            'The parcels waiting for a call before dispatch at your hubs, oldest first. Needs Ops is what an officer can act on now.',
          freshness: {
            state: list.isFetching ? 'refreshing' : list.isError ? 'failed' : 'idle',
            ...(updatedAt === undefined ? {} : { updatedAt }),
            onRefresh: () => {
              void refresh();
            },
          },
        }}
        views={{
          label: 'Views of the calls to recipients',
          value: view,
          onValueChange: (id) => {
            change({ view: viewOf(id), anchor: null });
          },
          tabs: CONFIRMATION_VIEWS.map((each) => ({
            id: each,
            label: VIEW_WORDS[each].label,
            ...(counts === null
              ? {}
              : {
                  count: {
                    NEEDS_OPS: counts.needs_ops,
                    ON_HOLD: counts.on_hold,
                    RIDER_CALLS: counts.rider_calls,
                    CONFIRMED: counts.confirmed,
                    ALL: counts.all,
                  }[each],
                }),
          })),
        }}
        filters={{
          label: 'Filter the parcels',
          chips: runId === undefined ? [] : [{ id: 'run', label: `Run: ${runName ?? 'chosen'}` }],
          onRemove: () => {
            change({ run: null });
          },
          filterOpen,
          onFilterOpenChange: setFilterOpen,
          filterPanel: (
            <Field label="Run">
              <Select
                value={runId ?? ''}
                onChange={(event) => {
                  change({ run: event.target.value === '' ? null : event.target.value });
                  setFilterOpen(false);
                }}
              >
                <option value="">Every parcel, on a run or not</option>
                {(runs.data ?? []).map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.code}
                  </option>
                ))}
              </Select>
            </Field>
          ),
        }}
        notice={
          <>
            {banner}
            <RecipientSearch
              // A changed anchor, hub or run starts the search again (a new instance): what was found is not what the queue now shows, and the officer chooses a parcel again.
              key={`${hubId ?? ''}|${runId ?? ''}|${anchor ?? ''}`}
              hubId={hubId}
              runId={runId}
              onShowAll={(orderId) => {
                change({ anchor: orderId });
              }}
              onOpen={toRecord}
            />
          </>
        }
        result={result}
        empty={empty}
        table={{
          label: 'Parcels waiting for a call',
          rowId: (item) => item.order_id,
          columns,
          density: 'two-line',
          changedIds: changed,
          openLabel: (item) => `Open ${item.card.order_code}, ${item.card.recipient_name}`,
          onOpen: (item) => {
            if (viewport === 'narrow') toRecord(item.order_id);
            else setOpen({ id: item.order_id, key: pageKey });
          },
          card: (item) => <Facts item={item} />,
          cardTitle: (item) => <OperationalCode>{item.card.order_code}</OperationalCode>,
          footer: (
            <QueuePager
              label="Pages of parcels"
              noun={{ one: 'parcel', other: 'parcels' }}
              shown={result.status === 'ready' && list.data !== undefined ? rows.length : undefined}
              page={paging.page}
              hasNext={list.data !== undefined && list.data.next_page_token !== null}
              onNext={() => {
                if (list.data !== undefined && list.data.next_page_token !== null) {
                  paging.toNextPage(list.data.next_page_token);
                }
              }}
              onPrevious={paging.toPreviousPage}
            />
          ),
        }}
        panel={{
          open: selected !== undefined,
          onClose: () => {
            setOpen(undefined);
          },
          code: selected?.card.order_code ?? '',
          ...(selected === undefined
            ? {}
            : { status: <StatusBadge status={selected.state} map={CALL_STATE_MAP} /> }),
          ...(selected === undefined ? {} : { fullPage: { to: `${QUEUE}/${selected.order_id}` } }),
          children:
            selected === undefined ? null : (
              <ConfirmationRecordBody
                key={selected.order_id}
                orderId={selected.order_id}
                onChanged={() => {
                  void queryClient.invalidateQueries({ queryKey: confirmationQueueKey });
                  void refresh();
                }}
              />
            ),
        }}
      />
      <p className="dispatch-back">
        <Link to="/escalations">Parcels waiting for a senior decision</Link>
      </p>
    </div>
  );
}
