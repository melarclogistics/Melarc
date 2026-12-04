import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import { CellLines, RowTitle, type DataColumn } from '../../../components/ui/data-table/DataTable';
import { EmptyStateV2 } from '../../../components/ui/empty-state/EmptyStateV2';
import { Link } from '../../../components/ui/link/Link';
import { useQueuePaging } from '../../../components/ui/queue-table/use-queue-paging';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { QueuePager } from '../../../components/ui/templates/QueuePager';
import {
  QueueWorkspace,
  type QueueEmptiness,
  type QueueResult,
  type QueueWorkspaceHandle,
} from '../../../components/ui/templates/QueueWorkspace';
import { useActiveHub, useHubScope } from '../../../platform/hub/active-hub';
import { refusalText } from '../../../platform/problem/capability-words';
import { problemOf } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import { useVendorOrganizations } from '../../../platform/vendor/vendor-organization-api';
import type {
  VendorOrganizationStatus,
  VendorOrganizationView,
} from '../../../platform/vendor/vendor-organization-shape';
import { hubNameOf } from '../staff/staff-presentation';
import { VENDOR_APPLICATION_MAP } from './vendor-presentation';
import './vendors.css';

/** The longest search the server accepts (`listVendorOrganizations`, `q`). */
const SEARCH_LIMIT = 128;

/**
 * The views of the one queue (the server's filter, `operational_status`): what waits for a decision is the default, because that is what an approver came for. A view that is not one of these is
 * no view, and the address says which is chosen, so a reload, a saved link and another officer's browser show the same queue.
 */
const VIEWS = {
  awaiting: { label: 'Awaiting approval', status: 'PENDING_SENIOR_OPS_REVIEW' },
  approved: { label: 'Approved', status: 'ACTIVE' },
  rejected: { label: 'Rejected', status: 'REJECTED' },
  all: { label: 'All', status: undefined },
} as const satisfies Record<
  string,
  { label: string; status: VendorOrganizationStatus | undefined }
>;

type View = keyof typeof VIEWS;
const VIEW_ORDER = Object.keys(VIEWS) as View[];
const DEFAULT_VIEW: View = 'awaiting';

function viewOf(text: string | null): View | undefined {
  return VIEW_ORDER.find((view) => view === text);
}

/** What the queue tells of an application, made once from the record so that the row and the card cannot tell different things. **No address, number or link**: the read carries none. */
interface ApplicationRow {
  readonly id: string;
  readonly name: string;
  readonly trading: string | undefined;
  readonly href: string;
  readonly status: VendorOrganizationStatus;
  readonly madeBy: string;
  readonly madeAt: string;
  readonly hub: string;
}

function rowOf(
  application: VendorOrganizationView,
  hubs: readonly { readonly id: string; readonly display_name: string }[],
): ApplicationRow {
  return {
    id: application.id,
    name: application.legal_name,
    trading: application.trading_name ?? undefined,
    href: `/admin/vendors/approvals/${application.id}`,
    status: application.operational_status,
    madeBy: application.created_by_name ?? 'An officer',
    madeAt: formatInstant(application.created_at) ?? '',
    hub: hubNameOf(application.responsible_hub_id, hubs),
  };
}

function Standing({ status }: { readonly status: VendorOrganizationStatus }) {
  return <StatusBadge status={status} map={VENDOR_APPLICATION_MAP} />;
}

/**
 * The facts of an application in four columns: the organisation (a link to the application, which is the row's header: a row opens a page and not a panel), where it stands, who made it and when,
 * and the hub. The organisation and its standing are what an officer finds an application by; who made it comes next and the hub last, which the table takes away first where the box is short.
 */
const COLUMNS: readonly DataColumn<ApplicationRow>[] = [
  {
    id: 'organisation',
    header: 'Organisation',
    rowHeader: true,
    cell: (row) => (
      <RowTitle
        title={row.name}
        to={row.href}
        {...(row.trading === undefined ? {} : { name: row.trading })}
      />
    ),
  },
  { id: 'application', header: 'Application', cell: (row) => <Standing status={row.status} /> },
  {
    id: 'made',
    header: 'Made by',
    priority: 2,
    cell: (row) => <CellLines first={row.madeBy} second={row.madeAt} />,
  },
  { id: 'hub', header: 'Hub', priority: 3, cell: (row) => row.hub },
];

/** An application as a card, for a room too narrow for the columns. It holds **no control**: the organisation is the card's heading, outside the card, and the link to the application. */
function ApplicationCard({ row }: { readonly row: ApplicationRow }) {
  return (
    <CardFacts
      head={<Standing status={row.status} />}
      {...(row.trading === undefined ? {} : { lead: row.trading })}
      facts={[
        { label: 'Made by', value: row.madeBy },
        { label: 'Made', value: row.madeAt },
        { label: 'Hub', value: row.hub },
      ]}
    />
  );
}

/**
 * Vendor approvals (surfaces/ops-portal.md section 7, `/admin/vendors/approvals`; SLICE-008, Milestone A): the applications of the hubs of the session's grant, oldest first, in four views of the one
 * queue, by the organisation's status: *Awaiting approval* (the default), *Approved*, *Rejected* and *All*. It is drawn by the queue workspace template (the reference pattern: *Staff*, the approver's
 * queue); the server filters and pages, and **this page draws what comes back, whole**: nothing is counted in the browser, so **no count is drawn on a tab** (the read states none), and nothing is
 * kept of an application once the page has gone (a reload, another browser and another officer's session read the same queue). It is read again on the officer's request and on coming back to it,
 * never on a timer, so that no row moves under an officer working on it. A hub outside the grant is an empty page and never an error.
 */
export function VendorApprovalsPage() {
  const me = useSignedInSession();
  const [params, setParams] = useSearchParams();
  const view = viewOf(params.get('view')) ?? DEFAULT_VIEW;
  const q = (params.get('q') ?? '').trim();

  // The hub the person narrowed the screens to in the top bar, if they did: a filter of the queue like the view, so a change of hub is a new queue.
  const hubId = useActiveHub();
  const { hub, showAllHubs } = useHubScope();
  const signature = `${view}|${q}|${hubId ?? ''}`;
  // A page token belongs to the filters it was made with: a change of any of them starts again at the first page.
  const paging = useQueuePaging(signature);

  const status = VIEWS[view].status;
  const list = useVendorOrganizations({
    ...(status === undefined ? {} : { status }),
    ...(hubId === undefined ? {} : { hubId }),
    q,
    ...(paging.pageToken === undefined ? {} : { pageToken: paging.pageToken }),
    enabled: me !== undefined,
  });
  const [interacted, setInteracted] = useState(false);

  // A move to another page leaves the pager button it was made from gone (while the next page loads), and focus would fall to the top of the document: once the page has been
  // read, whatever it holds (rows, nothing, a failure), focus goes to the results, once.
  const workspace = useRef<QueueWorkspaceHandle>(null);
  const settled = !list.isFetching && (list.isSuccess || list.isError);
  const { takeFocus } = paging;
  useEffect(() => {
    if (!settled || !takeFocus()) return;
    workspace.current?.focusResults();
  }, [settled, list.dataUpdatedAt, takeFocus]);

  const hubs = me?.session.authorized_hubs;
  const rows = useMemo(
    () =>
      list.isSuccess && hubs !== undefined ? list.data.items.map((item) => rowOf(item, hubs)) : [],
    [list.isSuccess, list.data, hubs],
  );

  if (me === undefined || hubs === undefined) return null;
  const updatedAt =
    list.dataUpdatedAt > 0 ? formatInstant(new Date(list.dataUpdatedAt).toISOString()) : undefined;

  /** A change of view or of search. The address is their home, and the page starts again. */
  function change(next: { view?: View; q?: string }): void {
    setInteracted(true);
    const nextView = next.view ?? view;
    const nextQ = next.q ?? q;
    const out = new URLSearchParams();
    out.set('view', nextView);
    if (nextQ !== '') out.set('q', nextQ);
    setParams(out, { replace: true });
  }

  function showAll(): void {
    setInteracted(true);
    setParams(new URLSearchParams({ view: 'all' }), { replace: true });
  }

  const result: QueueResult<ApplicationRow> = (() => {
    // Any read of the page, a refresh asked for, a page or a search, is not drawn as if the earlier rows answered it: the loading treatment takes their place, and a failure takes their place if it fails.
    if (list.status === 'pending' || (list.isFetching && list.status === 'success')) {
      return { status: 'loading' };
    }
    if (list.status === 'error') {
      const problem = problemOf(list.error, { operation: 'listVendorOrganizations' });
      // A session that has ended or an answer that is stale is the session boundary's, which has already taken the person away.
      if (problem.kind === 'session-ended' || problem.kind === 'stale') {
        return { status: 'loading' };
      }
      const message =
        problem.kind === 'forbidden'
          ? refusalText(problem.forbidden, 'vendor.read', { of: 'vendor applications' })
          : problem.reference === undefined
            ? problem.message
            : `${problem.message} Reference: ${problem.reference}`;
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

  const filtering = q !== '' || view !== 'all';
  const emptiness = {
    noun: 'applications',
    none: 'Applications for the vendors at your hubs appear here once someone adds a vendor.',
    announce: interacted,
    // A page after the first that holds nothing is told as that, in the words of every list, and not as the queue being empty.
    laterPage: { page: paging.page, onFirstPage: paging.toFirstPage },
    // A chosen hub is a filter too: nothing at this hub says nothing of the others, so it is never "nothing is waiting".
    ...(hub === undefined ? {} : { hub: { name: hub.display_name, onShowAllHubs: showAllHubs } }),
  };
  const empty: QueueEmptiness = filtering
    ? {
        ...emptiness,
        filtered: true,
        onClearFilters: showAll,
        clearLabel: 'Show every application',
        filteredText: 'Nothing fits this view and search. Show every application to start again.',
      }
    : emptiness;
  // The queue worked down to nothing is the goal state of the first view, said as the success it is; a search of it, or a hub, is not.
  const allClear =
    hub === undefined && q === '' && view === 'awaiting' && paging.page === 1 ? (
      <EmptyStateV2
        variant="all-clear"
        title="No application is waiting for approval"
        headingLevel={3}
        announce={interacted}
      >
        A new vendor appears here as soon as someone adds it.
      </EmptyStateV2>
    ) : undefined;

  return (
    <>
      <title>Vendor approvals · Melarc Ops Portal</title>
      <QueueWorkspace<ApplicationRow>
        ref={workspace}
        header={{
          title: 'Vendor approvals',
          description: 'The applications of the vendors at your hubs, the oldest first.',
          breadcrumb: [{ label: 'Vendors', to: '/admin/vendors' }],
          freshness: {
            state: list.isFetching ? 'refreshing' : list.isError ? 'failed' : 'idle',
            ...(updatedAt === undefined ? {} : { updatedAt }),
            onRefresh: () => {
              void list.refetch({ cancelRefetch: false });
            },
          },
          ...(me.holds('vendor.organization.create')
            ? { actions: <ButtonLink to="/admin/vendors/new">New vendor</ButtonLink> }
            : {}),
        }}
        views={{
          label: 'Views of the vendor applications',
          value: view,
          onValueChange: (id) => {
            const next = viewOf(id);
            if (next !== undefined) change({ view: next });
          },
          // No count is drawn on a tab: the read states none, and a count that was not given is never drawn.
          tabs: VIEW_ORDER.map((key) => ({ id: key, label: VIEWS[key].label })),
        }}
        filters={{
          label: 'Filter the vendor applications',
          search: {
            label: 'Search by organisation or account',
            value: q,
            onSearch: (text) => {
              change({ q: text });
            },
            maxLength: SEARCH_LIMIT,
          },
          chips: q === '' ? [] : [{ id: 'q', label: `Search: ${q}` }],
          onRemove: () => {
            change({ q: '' });
          },
        }}
        result={result}
        empty={empty}
        {...(allClear === undefined ? {} : { emptyState: allClear })}
        table={{
          label: 'Vendor applications',
          columns: COLUMNS,
          rowId: (row) => row.id,
          density: 'two-line',
          card: (row) => <ApplicationCard row={row} />,
          // The rows open a page of their own (the link of the first line), so the lesser columns may go: their facts are in the record.
          opens: 'record',
          // The organisation is the heading of each card, for heading navigation, and the link to the application.
          cardTitle: (row) => <Link to={row.href}>{row.name}</Link>,
          footer: (
            <QueuePager
              label="Pages of vendor applications"
              noun={{ one: 'application', other: 'applications' }}
              shown={result.status === 'ready' && list.isSuccess ? rows.length : undefined}
              page={paging.page}
              hasNext={list.isSuccess && list.data.nextPageToken !== null}
              onNext={() => {
                if (list.isSuccess && list.data.nextPageToken !== null) {
                  paging.toNextPage(list.data.nextPageToken);
                }
              }}
              onPrevious={paging.toPreviousPage}
            />
          ),
        }}
      />
    </>
  );
}
