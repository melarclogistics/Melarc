import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';

import { PageHeading } from '../../../components/PageHeading';
import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import {
  CellLines,
  NoWrap,
  RowTitle,
  type DataColumn,
} from '../../../components/ui/data-table/DataTable';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { HubFloor } from '../../../components/ui/hub-floor/HubFloor';
import { Link } from '../../../components/ui/link/Link';
import { formatMinor } from '../../../components/ui/money/money-value';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import {
  decideOrderTermsChange,
  type TermsChangeWithVersion,
} from '../../../platform/hub-orders/orders-commands';
import {
  TERMS_VIEWS,
  type AllocationView,
  type TermsChangeView,
  type TermsFilter,
  type TermsSideView,
} from '../../../platform/hub-orders/orders-shape';
import {
  useTermsChange,
  useTermsChanges,
  type TermsChangeRecordView,
} from '../../../platform/hub-orders/use-orders-queries';
import type { WorkListParams } from '../../../platform/pickup-work/use-pickup-work-queries';
import { refusalText } from '../../../platform/problem/capability-words';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { serviceDateText } from '../pickup/pickup-presentation';
import { UUID } from '../staff/WithProfile';
import { WorkList, type PanelTools, type WorkView } from '../pickup-work/WorkList';
import { Cedis } from './Cedis';
import { NoticeLines } from './NoticeLines';
import {
  areaText,
  CORRECTION_STATE_MAP,
  GATE_WORDS,
  orderPath,
  TERMS_PATH,
  termsChangePath,
} from './orders-presentation';
import './orders-pages.css';

const K = WORDS.terms;

/** The views are the server's `state` filter, and the page filters nothing itself. The first is the one a visit starts at: what waits for a decision. */
const VIEWS: readonly [WorkView, ...WorkView[]] = [
  { id: 'REQUESTED', open: undefined, ...K.views.REQUESTED },
  { id: 'APPROVED', open: undefined, ...K.views.APPROVED },
  { id: 'REJECTED', open: undefined, ...K.views.REJECTED },
  { id: 'all', open: undefined, ...K.views.all },
];

const isFilter = (value: string | undefined): value is TermsFilter =>
  value !== undefined && (TERMS_VIEWS as readonly string[]).includes(value);

const refusalWords = (problem: Problem): string =>
  refusalText(problem.forbidden, 'pricing.correction.create', { of: 'changes of address' });

function useQueue(params: WorkListParams) {
  return useTermsChanges({
    ...(isFilter(params.view) ? { state: params.view } : {}),
    ...(params.pageToken === undefined ? {} : { pageToken: params.pageToken }),
    ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
  });
}

/** What the change does to the price, in the server's own difference: a debit, a credit or nothing. */
export const differenceText = (deltaMinor: number): string =>
  deltaMinor === 0
    ? K.none
    : deltaMinor > 0
      ? K.more(formatMinor(deltaMinor, 'GHS'))
      : K.less(formatMinor(-deltaMinor, 'GHS'));

const placeOf = (side: TermsSideView): string =>
  K.place(side.zone_name, areaText(side.service_area), side.address);

function Amounts({ allocation }: { readonly allocation: AllocationView }) {
  return (
    <>
      {K.amounts(
        formatMinor(allocation.sender_minor, 'GHS'),
        formatMinor(allocation.recipient_minor, 'GHS'),
      )}
    </>
  );
}

/**
 * The changes of address of confirmed orders (surfaces/ops-portal.md section 7, `/order-terms-changes`; S1.39g; `listOrderTermsChanges`, `pricing.correction.create`): **the checker's queue of both kinds**, in the
 * server's views (waiting, approved, rejected, all), each row with its order, who asked and when, where the order would go and what the price would do. A row opens the change beside the list, **where a senior
 * officer decides it**: the price that was fixed never changes, a different price is added beside it and the sender is told. A change is found again after a reload or on another device.
 */
export function TermsChangesPage() {
  const me = useSignedInSession();
  if (me === undefined) return null;
  const mayDecide = me.holds('pricing.correction.approve');
  const columns: readonly DataColumn<TermsChangeView>[] = [
    {
      id: 'order',
      header: K.columns.order,
      rowHeader: true,
      cell: (item) => <RowTitle title={item.order_code} name={item.requested_by_name ?? ''} />,
    },
    {
      id: 'asked',
      header: K.columns.asked,
      kind: 'date',
      priority: 2,
      cell: (item) => (
        <CellLines
          first={<NoWrap>{formatInstant(item.created_at) ?? ''}</NoWrap>}
          second={item.requested_by_name ?? ''}
        />
      ),
    },
    {
      id: 'goesTo',
      header: K.columns.goesTo,
      cell: (item) => <CellLines first={placeOf(item.proposed)} second={K.kinds[item.kind]} />,
    },
    {
      id: 'price',
      header: K.columns.price,
      kind: 'count',
      priority: 2,
      cell: (item) => differenceText(item.price_delta_minor),
    },
    {
      id: 'standing',
      header: K.columns.standing,
      kind: 'badge',
      cell: (item) => <StatusBadge status={item.state} map={CORRECTION_STATE_MAP} />,
    },
  ];
  return (
    <HubFloor>
      <WorkList<TermsChangeView>
        name="order-terms-changes"
        operation="listOrderTermsChanges"
        title={K.title}
        description={K.description}
        viewsLabel={K.viewsLabel}
        views={VIEWS}
        noun={K.noun}
        tableLabel={K.tableLabel}
        hubFilter={false}
        refusal={refusalWords}
        useList={useQueue}
        rowId={(item) => item.id}
        table={{
          columns,
          density: 'touch',
          openLabel: (item) => `${K.acts.openFull}: ${item.order_code}`,
          card: (item) => (
            <CardFacts
              facts={[
                { label: K.columns.goesTo, value: placeOf(item.proposed) },
                { label: K.columns.price, value: differenceText(item.price_delta_minor) },
                {
                  label: K.columns.standing,
                  value: <StatusBadge status={item.state} map={CORRECTION_STATE_MAP} />,
                },
              ]}
            />
          ),
          cardTitle: (item) => item.order_code,
        }}
        panel={(
          item: TermsChangeView,
          tools: PanelTools,
        ): { code: string; status: ReactNode; fullPage: { to: string }; body: ReactNode } => ({
          code: item.order_code,
          status: <StatusBadge status={item.state} map={CORRECTION_STATE_MAP} />,
          fullPage: { to: termsChangePath(item.id) },
          body: (
            <TermsChangeDetail
              key={item.id}
              changeId={item.id}
              mayDecide={mayDecide}
              onDecided={(_done, decision) => {
                tools.acted(<p>{K.decide.done[decision]}</p>);
              }}
              onReloadList={tools.reload}
            />
          ),
        })}
      />
    </HubFloor>
  );
}

/**
 * Who is told, and what became of it (Run K): before a decision, what an approval will write; after one, the state of each notice as the API reports it (waiting, sent, delivered, held with its reason, failed). A
 * notice that is held or fails never undoes the decision, and the page says so only by showing it. No number, text or code is ever drawn.
 */
function NoticesTold({ change }: { readonly change: TermsChangeView }) {
  if (change.state === 'REJECTED') return <>{K.noNotice}</>;
  if (change.state === 'REQUESTED') {
    return <>{change.notice_required ? K.noticeWill : K.noNotice}</>;
  }
  if (!change.notice_required) return <>{K.noNotice}</>;
  if (change.notices.length === 0) return <>{K.told.none}</>;
  return <NoticeLines notices={change.notices} />;
}

/** One change of address, as a page of its own (`/order-terms-changes/{id}`): the same detail the queue opens beside the list, for the link an officer follows from the order or opens on another device. */
export function TermsChangePage() {
  const { id = '' } = useParams();
  const me = useSignedInSession();
  const [decided, setDecided] = useState<
    { readonly text: string; readonly round: number } | undefined
  >(undefined);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (decided !== undefined) notice.current?.focus();
  }, [decided]);
  if (me === undefined) return null;
  if (!UUID.test(id)) {
    return (
      <>
        <title>{`${K.notFound} · Melarc Ops Portal`}</title>
        <PageHeading>{K.notFound}</PageHeading>
        <p>{copyFor({ operation: 'getOrderTermsChange', code: 'NOT_FOUND' }) ?? K.notFound}</p>
      </>
    );
  }
  return (
    <HubFloor>
      <title>{`${K.title} · Melarc Ops Portal`}</title>
      <PageHeader
        title={K.title}
        description={K.description}
        breadcrumb={[{ label: K.title, to: TERMS_PATH }]}
      />
      {decided === undefined ? null : (
        <div className="orders-notice" ref={notice} tabIndex={-1}>
          <Alert variant="success">
            <p>{decided.text}</p>
          </Alert>
        </div>
      )}
      <TermsChangeDetail
        key={decided?.round ?? 0}
        changeId={id}
        mayDecide={me.holds('pricing.correction.approve')}
        onDecided={(_done, decision) => {
          setDecided((current) => ({
            text: K.decide.done[decision],
            round: (current?.round ?? 0) + 1,
          }));
        }}
      />
    </HubFloor>
  );
}

interface DecisionCommand {
  readonly decision: 'APPROVE' | 'REJECT';
  readonly note?: string;
}

/**
 * One change of address, read with its version (`getOrderTermsChange`, `pricing.correction.create`), so that a checker opens it from the queue, after a reload or on another device and sees **where the order goes now
 * and where it would go, the price now and after, the difference, how it is paid, who is told, who asked and why**, all as the server gave them. A checker (`pricing.correction.approve`, and the key of repricing
 * for a change of price: the server says when it is not so) approves **the terms on the page, as read** or rejects, on the version read and under a key. The page works nothing out.
 */
export function TermsChangeDetail({
  changeId,
  mayDecide,
  onDecided,
  onReloadList,
}: {
  readonly changeId: string;
  readonly mayDecide: boolean;
  readonly onDecided: (done: TermsChangeWithVersion, decision: 'APPROVE' | 'REJECT') => void;
  readonly onReloadList?: () => unknown;
}) {
  const query = useTermsChange(changeId);
  return (
    <ReadState<TermsChangeRecordView>
      query={query}
      isEmpty={() => false}
      empty={null}
      loadingLabel={K.loading}
      skeleton={<Skeleton lines={4} />}
      permission="pricing.correction.create"
      operation="getOrderTermsChange"
    >
      {(record) => (
        <Body
          record={record}
          mayDecide={mayDecide}
          onDecided={onDecided}
          reload={async () => {
            const read = await query.refetch();
            void onReloadList?.();
            return read;
          }}
        />
      )}
    </ReadState>
  );
}

function Body({
  record,
  mayDecide,
  onDecided,
  reload,
}: {
  readonly record: TermsChangeRecordView;
  readonly mayDecide: boolean;
  readonly onDecided: (done: TermsChangeWithVersion, decision: 'APPROVE' | 'REJECT') => void;
  readonly reload: () => Promise<unknown>;
}) {
  const client = useApiClient();
  const change = record.change;
  const [deciding, setDeciding] = useState<'APPROVE' | 'REJECT' | undefined>(undefined);
  const [note, setNote] = useState('');
  const waiting = change.state === 'REQUESTED';
  return (
    <>
      <DescriptionList
        items={[
          {
            label: K.facts.order,
            value: <Link to={orderPath(change.order_id)}>{change.order_code}</Link>,
          },
          {
            label: K.facts.kind,
            value: `${K.kinds[change.kind]}. ${change.new_committed_date === null ? K.kindHelp[change.kind] : K.dayHelp}`,
          },
          { label: K.facts.goesNow, value: placeOf(change.previous) },
          { label: K.facts.goesAfter, value: placeOf(change.proposed) },
          ...(change.new_committed_date === null
            ? []
            : [{ label: K.facts.newDay, value: serviceDateText(change.new_committed_date) }]),
          { label: K.facts.priceNow, value: <Cedis money={change.previous.price} /> },
          { label: K.facts.priceAfter, value: <Cedis money={change.proposed.price} /> },
          { label: K.facts.difference, value: differenceText(change.price_delta_minor) },
          {
            label: K.facts.payNow,
            value: <Amounts allocation={change.previous.payer_allocation} />,
          },
          {
            label: K.facts.payAfter,
            value: <Amounts allocation={change.proposed.payer_allocation} />,
          },
          { label: K.facts.afterState, value: GATE_WORDS[change.proposed.commercial_state] },
          { label: K.facts.notice, value: <NoticesTold change={change} /> },
          { label: K.facts.requestedBy, value: change.requested_by_name ?? K.state.REQUESTED },
          { label: K.facts.requestedAt, value: formatInstant(change.created_at) ?? '' },
          { label: K.facts.note, value: change.note },
          {
            label: K.columns.standing,
            value: <StatusBadge status={change.state} map={CORRECTION_STATE_MAP} />,
          },
          ...(change.state === 'REQUESTED' || change.decided_at === null
            ? []
            : [
                ...(change.approved_by_name === null
                  ? []
                  : [{ label: K.facts.decidedBy, value: change.approved_by_name }]),
                { label: K.facts.decidedAt, value: formatInstant(change.decided_at) ?? '' },
              ]),
          ...(change.decision_note === null
            ? []
            : [{ label: K.facts.decisionNote, value: change.decision_note }]),
          ...(change.resulting_allocation === null
            ? []
            : [
                {
                  label: K.facts.result,
                  value: <Amounts allocation={change.resulting_allocation} />,
                },
              ]),
        ]}
      />
      {waiting && !mayDecide ? <p className="orders-note">{K.mayNotDecide}</p> : null}
      {waiting && mayDecide ? (
        <div className="orders-saved__acts orders-saved__acts--after">
          <Button
            type="button"
            size="lg"
            onClick={() => {
              setDeciding('APPROVE');
            }}
          >
            {K.acts.approve}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            onClick={() => {
              setDeciding('REJECT');
            }}
          >
            {K.acts.reject}
          </Button>
        </div>
      ) : null}
      {deciding === undefined ? null : (
        <ActDialog<DecisionCommand, TermsChangeWithVersion>
          open
          title={deciding === 'APPROVE' ? K.decide.approveTitle : K.decide.rejectTitle}
          consequence={
            <p>
              {deciding === 'APPROVE'
                ? `${K.decide.approveBody[change.kind]} ${K.decide.reviewed}`
                : K.decide.rejectBody}
            </p>
          }
          confirmLabel={deciding === 'APPROVE' ? K.decide.approveYes : K.decide.rejectYes}
          confirmVariant="primary"
          cancelLabel={K.decide.cancel}
          size="lg"
          operation="decideOrderTermsChange"
          retryable
          build={() => ({
            decision: deciding,
            ...(note.trim() === '' ? {} : { note: note.trim() }),
          })}
          send={(command, key) =>
            decideOrderTermsChange(
              client,
              change.id,
              command.decision,
              change.reviewed_terms,
              command.note,
              record.etag,
              key,
            )
          }
          onDone={(done) => {
            setDeciding(undefined);
            onDecided(done, deciding);
          }}
          onCancel={() => {
            setDeciding(undefined);
          }}
          onReload={() => {
            setDeciding(undefined);
            return reload();
          }}
        >
          <Field label={K.decide.noteLabel} help={K.decide.noteHelp}>
            <Textarea
              name="note"
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </Field>
        </ActDialog>
      )}
    </>
  );
}
