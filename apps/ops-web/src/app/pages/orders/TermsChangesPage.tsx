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
import { Input } from '../../../components/ui/input/Input';
import { Link } from '../../../components/ui/link/Link';
import { formatMinor } from '../../../components/ui/money/money-value';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { Panel } from '../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { maskPhoneNumbers } from '../../../platform/dispatch/mask-numbers';
import {
  decideOrderTermsChange,
  recordOrderTermsAgreement,
  type TermsChangeWithVersion,
} from '../../../platform/hub-orders/orders-commands';
import {
  AGREEMENT_CHANNELS,
  CONSENT_CHANNELS,
  shareMovesOf,
  TERMS_VIEWS,
  type AgreementChannel,
  type AllocationView,
  type ConsentChannel,
  type ShareMove,
  type TermsChangeView,
  type TermsFilter,
  type TermsSideView,
  type VendorConsentBody,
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

/**
 * What a decision is, everything that makes the request what it is, **held with the command** so that a retry after an outcome that is not known sends this request again, byte for byte: the digest of the terms
 * that were read and the version of the change they were read at travel with it, and so does the consent, which belongs to exactly those terms and goes in the request that names them.
 */
interface DecisionCommand {
  readonly decision: 'APPROVE' | 'REJECT';
  readonly note?: string;
  readonly reviewedTerms: string;
  readonly version: string;
  readonly consent?: VendorConsentBody;
}

// ---- What a rise needs: the sender's consent, entered by the checker for the terms on the page (the review of Batch 11, finding D; AC-SLICE-002-46) ----------------------------------------------------------

/** What the officer entered for the sender's consent: how it was given and who gave it. Nothing is chosen for the officer and nothing is filled in. */
interface ConsentEntry {
  readonly channel: ConsentChannel | '';
  readonly givenBy: string;
}
const NO_ENTRY: ConsentEntry = { channel: '', givenBy: '' };
const hasContent = (entry: ConsentEntry): boolean =>
  entry.channel !== '' || entry.givenBy.trim() !== '';

interface ConsentErrors {
  readonly channel?: string;
  readonly who?: string;
}

/**
 * The entry and **the terms it was entered for**: the version of the change that was read and the digest of its terms. A consent belongs to those terms and to no others, so an entry whose terms are not the
 * ones on the page is not an entry any more (`boundTo`): the page that was read again shows nothing of it and sends nothing of it.
 */
interface Typed {
  readonly forTerms: string;
  readonly entry: ConsentEntry;
  /** The API said the consent is needed (`vendor_consent_required`): it is asked for from then on, whatever the figures say, until the terms change. */
  readonly asked: boolean;
  /** What was entered was for terms that are not the ones on the page, or the API said they moved: it is gone, and the officer is told so until they enter it again. */
  readonly cleared: boolean;
}

const termsKey = (record: TermsChangeRecordView): string =>
  `${record.etag}|${record.change.reviewed_terms}`;
const freshFor = (forTerms: string, cleared = false): Typed => ({
  forTerms,
  entry: NO_ENTRY,
  asked: false,
  cleared,
});
/** The entry as it stands for these terms: when it was entered for others, it is gone (and the officer is told so if there was something in it). */
const boundTo = (typed: Typed, forTerms: string): Typed =>
  typed.forTerms === forTerms
    ? typed
    : freshFor(forTerms, typed.cleared || hasContent(typed.entry));

/** The rules with which the API says the terms the checker holds are not the terms in force: what was entered for them is cleared, and the officer enters it again for the terms that are on the page. */
const MOVED_RULES: ReadonlySet<string> = new Set([
  'stale',
  'already_decided',
  'terms_changed',
  'terms_not_reviewed',
  'configuration_moved',
]);

/** What is wrong with an entry that is to be sent, or nothing: both parts are asked for, and the name is a name (a telephone number typed into it is refused, as the rest of the free text of these screens is read). */
function problemsOf(entry: ConsentEntry): ConsentErrors | undefined {
  const who = entry.givenBy.trim();
  const found: ConsentErrors = {
    ...(entry.channel === '' ? { channel: K.consent.channelRequired } : {}),
    ...(who === ''
      ? { who: K.consent.whoRequired }
      : maskPhoneNumbers(who) === who
        ? {}
        : { who: K.consent.whoNumber }),
  };
  return found.channel === undefined && found.who === undefined ? undefined : found;
}

/** How a payer's own share goes, in the two figures the API gave and the direction they compare in; and, before a decision, whether that payer is told. Nothing is worked out. */
function shareText(
  change: TermsChangeView,
  payer: 'sender' | 'recipient',
  move: ShareMove,
): string {
  const before = formatMinor(change.previous.payer_allocation[`${payer}_minor`], 'GHS');
  const after = formatMinor(change.proposed.payer_allocation[`${payer}_minor`], 'GHS');
  const said =
    move === 'rises'
      ? K.shares.rises(before, after)
      : move === 'falls'
        ? K.shares.falls(before, after)
        : K.shares.stays(after);
  if (change.state !== 'REQUESTED') return said;
  return `${said} ${move === 'stays' ? K.shares.notTold : K.shares.willBeTold}`;
}

/** What an approval needs before a share goes up, said beside a change that waits: from the two figures the API gave. */
/** The ways to the order and to the call: the order shows the promises and their history, and the call, offered to a session that reads the calls, shows what the recipient agreed. */
function WhereToLook({ change }: { readonly change: TermsChangeView }) {
  const me = useSignedInSession();
  return (
    <>
      <p>
        {K.notShown.order} <Link to={orderPath(change.order_id)}>{K.notShown.openOrder}</Link>.
      </p>
      {me?.holds('dispatch.read') === true ? (
        <p>
          {K.notShown.call}{' '}
          <Link to={`/pre-dispatch-confirmation/${change.order_id}`}>{K.notShown.openCall}</Link>.
        </p>
      ) : null}
    </>
  );
}

/**
 * **What the decision rests on, beside the change** (Batch 14, item 06): the first promise, the last day a new day can be agreed, the draft that holds the parcel and what the approval would find of the
 * recipient's agreement now, as the API told them for the change that waits (`decision_facts`). Nothing is worked out here and nothing is fetched for each row: they come with the one read of the change,
 * which is read again (and the facts with it) whenever a decision is refused as stale. Where the API gave none the page says so, **never guesses them**, and offers to read the change again.
 */
function DecisionFacts({
  change,
  reload,
}: {
  readonly change: TermsChangeView;
  readonly reload: () => Promise<unknown>;
}) {
  const facts = change.decision_facts;
  if (facts === null) {
    return (
      <Alert variant="danger">
        <p>{K.notShown.lead}</p>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void reload();
          }}
        >
          {K.notShown.readAgain}
        </Button>
        <WhereToLook change={change} />
      </Alert>
    );
  }
  const W = K.decisionFacts;
  const agreement = facts.recipient_agreement;
  const amount =
    agreement.amount_due_minor === undefined
      ? undefined
      : formatMinor(agreement.amount_due_minor, 'GHS');
  const day =
    agreement.service_date === undefined ? undefined : serviceDateText(agreement.service_date);
  const agreementText = ((): string => {
    switch (agreement.state) {
      case 'GIVEN':
        return W.agreementIs.GIVEN(
          W.by[agreement.agreed_by ?? 'RECIPIENT'],
          amount ?? W.notRecorded,
          day,
        );
      case 'SPOKEN_BY_RECEIVER':
        return W.agreementIs.SPOKEN_BY_RECEIVER(amount, day ?? W.notRecorded);
      default:
        return W.agreementIs[agreement.state];
    }
  })();
  return (
    <Panel title={W.title} headingLevel={3}>
      <DescriptionList
        items={[
          {
            label: W.firstPromise,
            value:
              facts.original_promise === null
                ? W.notRecorded
                : serviceDateText(facts.original_promise),
          },
          {
            label: W.lastNewDay,
            value:
              facts.last_new_day === null
                ? facts.last_new_day_unknown === undefined
                  ? W.lastNewDayNotTold
                  : W.lastNewDayUnknown[facts.last_new_day_unknown]
                : serviceDateText(facts.last_new_day),
          },
          {
            label: W.draft,
            value:
              facts.draft === null
                ? W.noDraft
                : W.draftIs(
                    facts.draft.code,
                    serviceDateText(facts.draft.service_date),
                    facts.draft.state.toLowerCase().replaceAll('_', ' '),
                  ),
          },
          { label: W.agreement, value: agreementText },
          ...(agreement.recorded === undefined
            ? []
            : [
                {
                  label: W.recordedLabel,
                  value: W.recordedAs(
                    W.recordedHow[agreement.recorded.channel],
                    agreement.recorded.recorded_by_name ?? W.recordedByUnknown,
                    formatInstant(agreement.recorded.recorded_at) ?? '',
                  ),
                },
              ]),
          { label: W.next, value: W.nextStep[agreement.state] },
        ]}
      />
      <WhereToLook change={change} />
    </Panel>
  );
}

/** What recording the recipient's agreement is, held with the command so that a retry after an outcome that is not known is this request again, byte for byte: the channel, the amount the API proposed and the version read. */
interface RecordCommand {
  readonly channel: AgreementChannel;
  readonly amountMinor: number;
  readonly version: string;
}

/**
 * **The recipient's agreement, recorded by the officer who received it** (the owner's decisions 1 and 7 of 22 December 2026; contract 5.208.0; `recordOrderTermsAgreement`, the key that asks for a repricing): offered
 * beside a change that waits and raises the recipient's own share, while no agreement stands for it (the API's own word: `GIVEN` stands, `NOT_NEEDED` needs none). **How it was received is asked of the officer with
 * nothing chosen for them**, and is sent as it was (a message on WhatsApp is never a phone call); the amount is the one the API proposed for the recipient, which the officer told the recipient and the API checks.
 * It is financial consent and nothing else: no call is made and the delivery is not confirmed. The officer who records it does not decide the change (the API refuses it); nothing here works a figure out.
 */
function RecordAgreement({
  change,
  version,
  reload,
  onRecorded,
}: {
  readonly change: TermsChangeView;
  readonly version: string;
  readonly reload: () => Promise<unknown>;
  readonly onRecorded: () => void;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const [channel, setChannel] = useState<AgreementChannel | ''>('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const facts = change.decision_facts;
  const moves = shareMovesOf(change);
  if (
    me?.holds('pricing.reprice.request') !== true ||
    change.state !== 'REQUESTED' ||
    change.kind !== 'REPRICE' ||
    moves.recipient !== 'rises' ||
    facts === null ||
    facts.recipient_agreement.state === 'GIVEN' ||
    facts.recipient_agreement.state === 'NOT_NEEDED'
  ) {
    return null;
  }
  const R = K.record;
  const amount = change.proposed.payer_allocation.recipient_minor;
  return (
    <Panel title={R.title} headingLevel={3}>
      <p>
        {R.lead(
          formatMinor(change.previous.payer_allocation.recipient_minor, 'GHS'),
          formatMinor(amount, 'GHS'),
        )}
      </p>
      <RadioGroup
        legend={R.channelLegend}
        name="agreement-channel"
        required
        size="lg"
        help={R.channelHelp}
        options={AGREEMENT_CHANNELS.map((each) => ({ value: each, label: R.channels[each] }))}
        value={channel === '' ? null : channel}
        onChange={(value) => {
          const chosen = AGREEMENT_CHANNELS.find((each) => each === value);
          if (chosen !== undefined) {
            setChannel(chosen);
            setError(undefined);
          }
        }}
        {...(error === undefined ? {} : { error })}
      />
      <Button
        type="button"
        size="lg"
        onClick={() => {
          if (channel === '') {
            setError(R.channelRequired);
            return;
          }
          setConfirming(true);
        }}
      >
        {R.act}
      </Button>
      {confirming && channel !== '' ? (
        <ActDialog<RecordCommand, TermsChangeWithVersion>
          open
          title={R.confirmTitle}
          consequence={<p>{R.confirmBody(formatMinor(amount, 'GHS'), R.how[channel])}</p>}
          confirmLabel={R.confirmYes}
          confirmVariant="primary"
          cancelLabel={R.cancel}
          size="lg"
          operation="recordOrderTermsAgreement"
          retryable
          build={() => ({ channel, amountMinor: amount, version })}
          send={(command, idempotencyKey) =>
            recordOrderTermsAgreement(
              client,
              change.id,
              command.channel,
              command.amountMinor,
              command.version,
              idempotencyKey,
            )
          }
          onDone={() => {
            setConfirming(false);
            setChannel('');
            onRecorded();
          }}
          onCancel={() => {
            setConfirming(false);
          }}
          onReload={() => {
            setConfirming(false);
            return reload();
          }}
        />
      ) : null}
    </Panel>
  );
}

function Needs({ change }: { readonly change: TermsChangeView }) {
  const moves = shareMovesOf(change);
  return (
    <>
      {moves.sender === 'rises' ? <p className="orders-note">{K.needs.sender}</p> : null}
      {/* Where the API told the recipient's agreement, the block beside it says what stands; the general words are for a read that gave none. */}
      {moves.recipient === 'rises' && change.decision_facts === null ? (
        <p className="orders-note">{K.needs.recipient}</p>
      ) : null}
    </>
  );
}

/** The part of a change that decides what an approval is of, as the checker read it: the figures, the day and the place. The earlier terms are shown with the same words as the terms now. */
function termsFacts(change: TermsChangeView) {
  return [
    { label: K.facts.goesAfter, value: placeOf(change.proposed) },
    ...(change.new_committed_date === null
      ? []
      : [{ label: K.facts.newDay, value: serviceDateText(change.new_committed_date) }]),
    { label: K.facts.priceAfter, value: <Cedis money={change.proposed.price} /> },
    { label: K.facts.payAfter, value: <Amounts allocation={change.proposed.payer_allocation} /> },
  ];
}

/** Whether two reads of a change are of other terms: another digest, or other figures, day or place (a change that was only decided meanwhile keeps its terms). */
function termsDiffer(a: TermsChangeView, b: TermsChangeView): boolean {
  const figures = (change: TermsChangeView): string =>
    JSON.stringify([
      change.new_committed_date,
      change.previous.price,
      change.previous.payer_allocation,
      change.proposed.price,
      change.proposed.payer_allocation,
      change.proposed.address,
      change.proposed.landmark,
    ]);
  return a.reviewed_terms !== b.reviewed_terms || figures(a) !== figures(b);
}

/**
 * The entry of the sender's consent, in the approval of a change that raises the sender's own share (and in the one that follows a refusal that says it is needed). **Nothing is chosen and nothing is filled in** for
 * the officer, and the name is a name: it is the officer's own record of something said outside this page, kept with the decision, and it changes nothing by itself.
 */
function ConsentFields({
  change,
  entry,
  errors,
  cleared,
  onChange,
}: {
  readonly change: TermsChangeView;
  readonly entry: ConsentEntry;
  readonly errors: ConsentErrors;
  readonly cleared: boolean;
  readonly onChange: (entry: ConsentEntry) => void;
}) {
  return (
    <div className="orders-review__block">
      <h3 className="orders-review__heading">{K.consent.title}</h3>
      <p>
        {K.consent.lead(
          formatMinor(change.previous.payer_allocation.sender_minor, 'GHS'),
          formatMinor(change.proposed.payer_allocation.sender_minor, 'GHS'),
        )}
      </p>
      {cleared ? <p className="orders-note">{K.consent.cleared}</p> : null}
      <RadioGroup
        legend={K.consent.channelLegend}
        name="consent-channel"
        required
        size="lg"
        help={K.consent.channelHelp}
        options={CONSENT_CHANNELS.map((channel) => ({
          value: channel,
          label: K.consent.channels[channel],
        }))}
        value={entry.channel === '' ? null : entry.channel}
        onChange={(value) => {
          const channel = CONSENT_CHANNELS.find((each) => each === value);
          if (channel !== undefined) onChange({ ...entry, channel });
        }}
        {...(errors.channel === undefined ? {} : { error: errors.channel })}
      />
      <Field
        label={K.consent.whoLabel}
        help={K.consent.whoHelp}
        required
        {...(errors.who === undefined ? {} : { error: errors.who })}
      >
        <Input
          name="given_by"
          autoComplete="off"
          maxLength={120}
          value={entry.givenBy}
          onChange={(event) => {
            onChange({ ...entry, givenBy: event.target.value });
          }}
        />
      </Field>
    </div>
  );
}

/** Where the recipient's own agreement is recorded, for a session that may open it: a link to the order's call, and never to a page the session cannot open. */
function CallLink({
  change,
  problem,
}: {
  readonly change: TermsChangeView;
  readonly problem: Problem;
}) {
  const me = useSignedInSession();
  if (problem.rule !== 'recipient_agreement_required' || me?.holds('dispatch.read') !== true) {
    return null;
  }
  return (
    <p>
      <Link to={`/pre-dispatch-confirmation/${change.order_id}`}>{K.agreement.open}</Link>
    </p>
  );
}

/**
 * One change of address, read with its version (`getOrderTermsChange`, `pricing.correction.create`), so that a checker opens it from the queue, after a reload or on another device and sees **where the order goes now
 * and where it would go, the price now and after, the difference, how it is paid, who is told, who asked and why**, all as the server gave them. A checker (`pricing.correction.approve`, and the key of repricing
 * for a change of price: the server says when it is not so) approves **the terms on the page, as read** or rejects, on the version read and under a key. The page works nothing out.
 *
 * **A price that raises a share** (the review of Batch 11, finding D; AC-SLICE-002-46): each payer's share is told, payer by payer, from the two figures the API gave (which way it goes, and who is told when the change
 * is approved). **Where the sender's own share goes up, the approval asks the checker for the sender's consent**: how it was given and who gave it, nothing chosen and nothing filled in, and the approval is not
 * sent without both; it is sent in the request that names the terms it was entered for (`reviewed_terms`), and what was entered is cleared when the change is read again with other terms or when the API says they moved,
 * so that a consent entered for one set of terms is never sent with another. **The recipient's own agreement is a record of a call**: this page says it is needed, gives no way to record it and links the call where
 * the session may open it. A proposed share is never worded as agreed to or charged before the decision.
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
  const moves = shareMovesOf(change);
  // The agreement the officer has just recorded is said until the page is left; the change is read again and shows it among the facts.
  const [recorded, setRecorded] = useState(false);
  const recordedNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (recorded) recordedNotice.current?.focus();
  }, [recorded]);

  // The consent the officer enters belongs to the terms on the page: the version of the change that was read and the digest of its terms. When the change is read again with other terms, what was entered is not
  // an entry any more (`boundTo`), and nothing of it can be sent with the terms that are there now.
  const key = termsKey(record);
  const [typed, setTyped] = useState<Typed>(() => freshFor(key));
  const entered = boundTo(typed, key);
  const [errors, setErrors] = useState<ConsentErrors>({});
  const enter = (patch: (current: Typed) => Typed): void => {
    setTyped((previous) => patch(boundTo(previous, key)));
  };
  // The consent is asked for where the sender's own share goes up, and, once the API has said it is needed, whatever the figures say.
  const consentAsked = waiting && (moves.sender === 'rises' || entered.asked);

  // The terms were read again and are not the ones that were opened: the earlier ones are kept beside the ones now, so that the checker sees what moved.
  const [seen, setSeen] = useState<TermsChangeRecordView>(record);
  const [earlier, setEarlier] = useState<TermsChangeView | undefined>(undefined);
  if (seen !== record && termsKey(seen) !== key) {
    setEarlier(termsDiffer(seen.change, change) ? seen.change : undefined);
    setSeen(record);
  }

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
          // Payer by payer: the two figures the API gave, which way each moves and, before a decision, who is told (finding D).
          { label: K.shares.sender, value: shareText(change, 'sender', moves.sender) },
          { label: K.shares.recipient, value: shareText(change, 'recipient', moves.recipient) },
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
      {waiting ? <Needs change={change} /> : null}
      {waiting ? <DecisionFacts change={change} reload={reload} /> : null}
      {recorded ? (
        <div className="orders-notice" ref={recordedNotice} tabIndex={-1}>
          <Alert variant="success">
            <p>{K.record.done}</p>
          </Alert>
        </div>
      ) : null}
      {waiting ? (
        <RecordAgreement
          change={change}
          version={record.etag}
          reload={reload}
          onRecorded={() => {
            setRecorded(true);
            void reload();
          }}
        />
      ) : null}
      {earlier === undefined ? null : (
        <Panel title={K.earlier.title} headingLevel={3}>
          <p className="orders-note">{K.earlier.lead}</p>
          <DescriptionList items={termsFacts(earlier)} />
        </Panel>
      )}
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
                ? `${change.new_committed_date === null ? K.decide.approveBody[change.kind] : K.decide.approveBodyDay} ${K.decide.reviewed}`
                : K.decide.rejectBody}
            </p>
          }
          confirmLabel={deciding === 'APPROVE' ? K.decide.approveYes : K.decide.rejectYes}
          confirmVariant="primary"
          cancelLabel={K.decide.cancel}
          size="lg"
          operation="decideOrderTermsChange"
          retryable
          // The request is built once, when the officer confirms, and it is held as built: the digest of the terms on the page, the version they were read at, and (only for an approval that asks for it) the
          // consent the officer entered for these terms. A retry after an outcome that is not known is this request again. An approval that asks for the consent is not sent without both its parts.
          build={() => {
            const asks = deciding === 'APPROVE' && consentAsked;
            if (asks) {
              const found = problemsOf(entered.entry);
              if (found !== undefined) {
                setErrors(found);
                return undefined;
              }
            }
            return {
              decision: deciding,
              ...(note.trim() === '' ? {} : { note: note.trim() }),
              reviewedTerms: change.reviewed_terms,
              version: record.etag,
              ...(asks && entered.entry.channel !== ''
                ? {
                    consent: {
                      channel: entered.entry.channel,
                      given_by: entered.entry.givenBy.trim(),
                    },
                  }
                : {}),
            };
          }}
          send={(command, idempotencyKey) =>
            decideOrderTermsChange(
              client,
              change.id,
              command.decision,
              command.reviewedTerms,
              command.note,
              command.version,
              idempotencyKey,
              command.consent,
            )
          }
          onDone={(done) => {
            setDeciding(undefined);
            setTyped(freshFor(key));
            setErrors({});
            onDecided(done, deciding);
          }}
          onCancel={() => {
            setDeciding(undefined);
            setErrors({});
          }}
          onReload={() => {
            setDeciding(undefined);
            setErrors({});
            return reload();
          }}
          onRefused={(problem) => {
            // The API says the sender's consent is needed: it is asked for from now on. The API says the terms the officer holds are not the terms in force: what was entered for them is cleared, and asked for again.
            if (problem.rule === 'vendor_consent_required') {
              enter((current) => ({ ...current, asked: true }));
            } else if (problem.rule !== undefined && MOVED_RULES.has(problem.rule)) {
              enter((current) =>
                freshFor(current.forTerms, current.cleared || hasContent(current.entry)),
              );
              setErrors({});
            }
          }}
          aside={(problem) => <CallLink change={change} problem={problem} />}
        >
          {deciding === 'APPROVE' && consentAsked ? (
            <ConsentFields
              change={change}
              entry={entered.entry}
              errors={errors}
              cleared={entered.cleared}
              onChange={(entry) => {
                setErrors({});
                enter((current) => ({ ...current, entry, cleared: false }));
              }}
            />
          ) : null}
          {deciding === 'APPROVE' && waiting && moves.recipient === 'rises' ? (
            <p className="orders-note">{K.needs.recipient}</p>
          ) : null}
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
