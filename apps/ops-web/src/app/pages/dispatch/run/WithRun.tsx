import type { UseQueryResult } from '@tanstack/react-query';
import { useLayoutEffect, type ReactNode } from 'react';

import { PageHeading } from '../../../../components/PageHeading';
import { ForbiddenPage } from '../../../../components/ui/forbidden-state/ForbiddenState';
import { Link } from '../../../../components/ui/link/Link';
import { PageHeader } from '../../../../components/ui/page-header/PageHeader';
import {
  drawnData,
  ReadState,
  RefreshFailed,
} from '../../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../../components/ui/skeleton/Skeleton';
import { useDeliveryRun } from '../../../../platform/dispatch/use-run-queries';
import type { RunRecord } from '../../../../platform/dispatch/run-shape';
import { useQueueContinuity } from '../../../../platform/pickup/queue-continuity-context';
import { copyFor, problemOf } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { UUID } from '../../staff/WithProfile';
import '../dispatch-pages.css';
import { checksUnread } from './run-presentation';

/** The key of the list's own route (`route-registry.tsx` holds the route to it): the way back is offered to whoever may read the list. */
const LIST_PERMISSION = 'dispatch.read';

/**
 * The way back to the day's runs, above a run's heading. Given the run it is on, it names the list the officer left for it (the filters in the address) and says it is a return, so that the list
 * brings them to the page they were on (`platform/pickup/queue-continuity.ts`, the memory of the runs); a run reached any other way (the menu, a typed address, a new tab, a creation, a reload) has no
 * place to go back to, and the link is the plain list.
 */
export function BackToRuns({ runId }: { readonly runId?: string }) {
  const continuity = useQueueContinuity('runs');
  const back = runId === undefined ? undefined : continuity.backTo(runId);
  return (
    <p className="dispatch-back">
      <Link
        to={{ pathname: '/delivery-runs', search: back?.search ?? '' }}
        {...(back === undefined ? {} : { state: back.state })}
      >
        Back to delivery runs
      </Link>
    </p>
  );
}

/** Focus to the heading when a page replaces the one that was loading in the same place. */
function useFocusFallenToHeading(): void {
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      document.querySelector<HTMLElement>('h1')?.focus();
    }
  }, []);
}

/** A run that does not exist (or an address that is not a run's): a page of its own, not a part of one. */
export function RunNotFound({ runId }: { readonly runId?: string }) {
  useFocusFallenToHeading();
  return (
    <>
      <title>Delivery run not found · Melarc Ops Portal</title>
      <PageHeading>Delivery run not found</PageHeading>
      <p>{copyFor({ operation: 'getDeliveryRun', code: 'NOT_FOUND' })}</p>
      <BackToRuns {...(runId === undefined ? {} : { runId })} />
    </>
  );
}

function WayBack({ runId }: { readonly runId: string }) {
  const me = useSignedInSession();
  return me?.holds(LIST_PERMISSION) === true ? <BackToRuns runId={runId} /> : null;
}

function OutsideHubs({ runId }: { readonly runId: string }) {
  useFocusFallenToHeading();
  return (
    <>
      <ForbiddenPage kind="outside-hubs" />
      <WayBack runId={runId} />
    </>
  );
}

function NoAccess({ runId }: { readonly runId: string }) {
  useFocusFallenToHeading();
  return (
    <>
      <ForbiddenPage
        kind="permission-missing"
        permission="dispatch.read"
        capability="see delivery runs"
      />
      <WayBack runId={runId} />
    </>
  );
}

export interface WithRunProps {
  /** The run asked for. An address that is not an id is a run that is not there, and nothing is asked of the server. */
  readonly id: string;
  /** The body of the page, drawn once the run has been read. It gets the read itself and does not ask again. */
  readonly children: (record: RunRecord, query: UseQueryResult<RunRecord>) => ReactNode;
}

function Reading({ id, children }: WithRunProps) {
  const query = useDeliveryRun(id);

  if (query.status === 'error') {
    const problem = problemOf(query.error, { operation: 'getDeliveryRun' });
    if (problem.kind === 'not-found') return <RunNotFound runId={id} />;
    if (problem.kind === 'forbidden' && problem.forbidden === 'outside-hubs')
      return <OutsideHubs runId={id} />;
    if (problem.kind === 'forbidden' && problem.forbidden === 'permission-missing')
      return <NoAccess runId={id} />;
  }

  // A page that is kept after a read that failed again is a page that is drawn (`ReadState`): the run is shown as it was read, with a line that says so.
  const record = drawnData(query, { operation: 'getDeliveryRun' });
  return (
    <>
      <title>{`${record?.run.code ?? 'Delivery run'} · Melarc Ops Portal`}</title>
      <BackToRuns runId={id} />
      {record === undefined ? <PageHeader title="Delivery run" /> : null}
      {record === undefined ? (
        <ReadState<RunRecord>
          query={query}
          isEmpty={() => false}
          empty={null}
          loadingLabel="Loading the delivery run…"
          skeleton={<Skeleton lines={6} />}
          permission="dispatch.read"
          capability="see delivery runs"
          operation="getDeliveryRun"
        >
          {() => null}
        </ReadState>
      ) : (
        <>
          {/* A draft whose checks were not read tells a read that failed in its own words, with its own retry (`ChecksNotRead`): the kept line would say it a second time. */}
          {checksUnread(record.run) ? null : (
            <RefreshFailed query={query} operation="getDeliveryRun" />
          )}
          {children(record, query)}
        </>
      )}
    </>
  );
}

/**
 * A page about one delivery run, which reads it first (`getDeliveryRun`). The run is read once, with the version the page's acts take, and the page is given that read and does not ask again: a version
 * read twice is a version that changes under the person's hand. A run in a hub the session does not act in, and one that is not there, are pages of their own (`HUB_SCOPE_VIOLATION`, `NOT_FOUND`).
 */
export function WithRun(props: WithRunProps) {
  if (!UUID.test(props.id)) return <RunNotFound />;
  // A new read for each run, so that nothing of the last one is carried over.
  return <Reading key={props.id} {...props} />;
}
