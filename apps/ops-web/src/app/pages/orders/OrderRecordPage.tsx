import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';

import { PageHeading } from '../../../components/PageHeading';
import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { HubFloor } from '../../../components/ui/hub-floor/HubFloor';
import { Link } from '../../../components/ui/link/Link';
import {
  FreshnessLine,
  PageHeader,
  type Freshness,
} from '../../../components/ui/page-header/PageHeader';
import { Panel } from '../../../components/ui/panel/Panel';
import { drawnData, ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { RecordPage } from '../../../components/ui/templates/RecordPage';
import type { TimelineEntry } from '../../../components/ui/timeline/Timeline';
import { destinationOf, phoneAsWritten } from '../../../platform/hub-orders/order-form-model';
import type { OrderView } from '../../../platform/hub-orders/orders-shape';
import { formatMinor } from '../../../components/ui/money/money-value';
import {
  useOrder,
  useOlderTermsAdjustments,
  useOrderHistory,
  type OrderRecordView,
} from '../../../platform/hub-orders/use-orders-queries';
import { useIntakeRecord } from '../../../platform/hub-receiving/use-intake-record';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { copyFor, problemOf } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import {
  deliveryCommitmentPath,
  deliveryLocationChangePath,
} from '../dispatch/order-day/order-day-paths';
import { serviceDateText } from '../pickup/pickup-presentation';
import { UUID } from '../staff/WithProfile';
import { Cedis } from './Cedis';
import { vendorFactsOf } from './vendor-facts';
import { ParcelPhotoOpener } from './ParcelPhotoOpener';
import {
  CorrectRecipientDialog,
  PayerCorrectionDialog,
  SendToAddressDialog,
  ReverseArrivalDialog,
} from './OrderActDialogs';
import {
  amendPath,
  commercialText,
  componentText,
  areaText,
  correctionPath,
  ORDER_STANDING_MAP,
  ordersPath,
  termsChangePath,
  TO_MAKE_CRUMB,
  type OrderStanding,
} from './orders-presentation';
import './orders-pages.css';

const R = WORDS.record;

/**
 * Where an order stands: taken back, or what its price is. **An order made early for a parcel that is missing is not one that waits for it** (D-D6): it is told as the order of a parcel that is missing, and, once the vendor's
 * missing parcels were written off, as the order of a parcel that was not received (D-S7-4). The write-off is the vendor's (`writtenOff`), known only where the page read it.
 */
const standingOf = (order: OrderView, writtenOff = false): OrderStanding =>
  order.commercial_state === 'REVERSED'
    ? 'REVERSED'
    : order.intake_parcel_state === 'MISSING'
      ? writtenOff
        ? 'PARCEL_NOT_RECEIVED'
        : 'PARCEL_MISSING'
      : order.price_status;

/** The code of the order the change page just saved, handed over in the history state: text of the shape of a code and nothing else, because a history state is the browser's and never trusted. */
function amendedCodeOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('amended' in state)) return undefined;
  const code = (state as { readonly amended: unknown }).amended;
  return typeof code === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(code) ? code : undefined;
}

/** The code of the order whose price was fixed while the change page was open, handed over in the history state: text of the shape of a code and nothing else. */
function frozenCodeOf(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('frozenWhileEditing' in state))
    return undefined;
  const code = (state as { readonly frozenWhileEditing: unknown }).frozenWhileEditing;
  return typeof code === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(code) ? code : undefined;
}

/** The members an amendment changed, in the floor's words, each once: never their values, which hold a person's details. */
function changedText(changed: readonly string[]): string {
  const words = [...new Set(changed.map((member) => R.changedMembers[member] ?? R.unknownMember))];
  const last = words.at(-1);
  if (last === undefined) return R.unknownMember;
  return words.length === 1 ? last : `${words.slice(0, -1).join(', ')} and ${last}`;
}

/** What happened to the order, oldest first: each change with who made it and why, and the reversal of its arrival. */
function historyOf(
  order: OrderView,
  more: readonly OrderView['amendments'][number][] = [],
  hidden = false,
): readonly TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...[...order.amendments, ...more].map((amendment) => ({
      key: amendment.id,
      // The correction of a confirmed order's recipient says which parts of it were corrected; an amendment before the price froze says which members of the order changed.
      title:
        amendment.kind === 'RECIPIENT_CORRECTION'
          ? R.history.corrected(changedText(amendment.changed))
          : R.history.amended(changedText(amendment.changed)),
      details: (
        <>
          {formatInstant(amendment.amended_at) ?? ''}
          <br />
          {R.history.note(amendment.note)}
        </>
      ),
    })),
    ...(order.reversal === null
      ? []
      : [
          {
            key: order.reversal.id,
            title: R.history.reversed,
            details: (
              <>
                {formatInstant(order.reversal.reversed_at) ?? ''}
                <br />
                {R.history.note(order.reversal.note)}
              </>
            ),
          },
        ]),
  ];
  const last = entries.at(-1);
  // While records are still not shown, the last one drawn is not the latest: nothing is marked as the present (Run H, item 6).
  return last === undefined || hidden
    ? entries
    : [...entries.slice(0, -1), { ...last, current: true }];
}

/**
 * The approved changes of where the order goes (`terms_in_force.adjustments`, then `listOrderTermsAdjustments`; Run K): newest first, each with what it did to the price, and the rest of them when the officer asks, a page at
 * a time. The order opens with its current address and price at once; this list adds to it and never holds it back, and it has no limit of its own.
 */
function TermsAdjustments({
  inForce,
  older,
}: {
  readonly inForce: NonNullable<OrderView['terms_in_force']>;
  readonly older: ReturnType<typeof useOlderTermsAdjustments>;
}) {
  const K = WORDS.terms.onOrder;
  const readLater = older.data?.pages.flatMap((page) => page.items) ?? [];
  const shown = [...inForce.adjustments].reverse().concat(readLater);
  const hidden = inForce.changes - shown.length;
  const nextLeft =
    older.data === undefined ? inForce.adjustments_next_page_token !== null : older.hasNextPage;
  const differenceOf = (deltaMinor: number): string =>
    deltaMinor === 0
      ? WORDS.terms.none
      : deltaMinor > 0
        ? WORDS.terms.more(formatMinor(deltaMinor, 'GHS'))
        : WORDS.terms.less(formatMinor(-deltaMinor, 'GHS'));
  return (
    <section className="orders-adjustments" aria-label={K.changesTitle}>
      <h2 className="orders-adjustments__title">{K.changesTitle}</h2>
      <ul className="orders-told">
        {shown.map((change) => (
          <li key={change.id}>
            {K.changeLine(
              formatInstant(change.decided_at) ?? '',
              K.adjustment(change.kind, differenceOf(change.price_delta_minor)),
            )}
          </li>
        ))}
      </ul>
      {hidden > 0 && nextLeft ? (
        <div className="orders-history-more">
          <p className="orders-note">{K.more(hidden)}</p>
          {older.isError ? (
            <p className="orders-note" role="alert">
              {K.moreFailed}
            </p>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            loading={older.isFetching}
            onClick={() => {
              void older.fetchNextPage();
            }}
          >
            {older.isError ? K.moreAgain : K.showMore}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** The price, told as what it is: a price calculated and kept until the order is confirmed, or the price fixed. The estimate of the booking is a third thing and is said to be elsewhere. */
function PriceBlock({
  order,
  standing,
}: {
  readonly order: OrderView;
  readonly standing: OrderStanding;
}) {
  const frozen = order.price_status === 'FROZEN';
  // A parcel that was finally not received owes nothing (Run H, item 8): the page leads with that, and the price the order was calculated at is an **earlier estimate**, with nothing said of a price to be fixed or
  // of who would have paid.
  const notReceived = standing === 'PARCEL_NOT_RECEIVED';
  const total =
    order.locked_price ??
    (order.calculated_total_minor === null
      ? undefined
      : ({ amount_minor: order.calculated_total_minor, currency: 'GHS' } as const));
  return (
    <>
      {notReceived ? (
        <p className="orders-note orders-note--lead">{R.price.notReceivedLead}</p>
      ) : null}
      {total === undefined ? (
        notReceived ? null : (
          <p>{R.price.none}</p>
        )
      ) : (
        <DescriptionList
          items={[
            {
              label: notReceived
                ? R.price.earlierEstimate
                : frozen
                  ? R.price.frozen
                  : R.price.earlyQuote,
              value: <Cedis money={total} />,
            },
          ]}
        />
      )}
      {notReceived ? null : (
        <p className="orders-note">
          {frozen
            ? R.price.frozenHelp
            : standing === 'PARCEL_MISSING'
              ? R.price.missingHelp
              : R.price.earlyHelp}
        </p>
      )}
      {order.components.length === 0 ? null : (
        <DescriptionList
          heading={WORDS.review.components}
          items={order.components.map((component) => ({
            label: componentText(component),
            value: <Cedis money={component.amount} />,
          }))}
        />
      )}
      {notReceived ? null : <p className="orders-note">{R.price.estimateNote}</p>}
    </>
  );
}

function PayerBlock({ order }: { readonly order: OrderView }) {
  return (
    <DescriptionList
      items={[
        ...(order.payer_allocation === null
          ? [{ label: R.sections.payer, value: R.payer.notYet }]
          : [
              {
                label: R.payer.sender,
                value: (
                  <Cedis
                    money={{ amount_minor: order.payer_allocation.sender_minor, currency: 'GHS' }}
                  />
                ),
              },
              {
                label: R.payer.recipient,
                value: (
                  <Cedis
                    money={{
                      amount_minor: order.payer_allocation.recipient_minor,
                      currency: 'GHS',
                    }}
                  />
                ),
              },
            ]),
        {
          label: '',
          value:
            order.payer_override === null
              ? R.payer.asBooked
              : `${R.payer.override}: ${WORDS.form.payers[order.payer_override.payer_intent].label}`,
        },
      ]}
    />
  );
}

function Holds({ order }: { readonly order: OrderView }) {
  const recipient = order.recipient;
  return (
    <DescriptionList
      items={[
        ...(recipient === null
          ? []
          : [
              { label: R.facts.recipient, value: recipient.name },
              { label: R.facts.phone, value: phoneAsWritten(recipient.phone) },
              { label: R.facts.address, value: recipient.location.address },
              ...(recipient.location.landmark === undefined
                ? []
                : [{ label: R.facts.landmark, value: recipient.location.landmark }]),
            ]),
        { label: R.facts.size, value: WORDS.form.sizes[order.size_class] },
        { label: R.facts.destination, value: R.destinations[destinationOf(order)] },
        ...(order.destination.zone_name === null
          ? []
          : [{ label: R.facts.zone, value: order.destination.zone_name }]),
        ...(order.declared_value_minor === null
          ? []
          : [
              {
                label: R.facts.declared,
                value: (
                  <Cedis money={{ amount_minor: order.declared_value_minor, currency: 'GHS' }} />
                ),
              },
            ]),
        {
          label: R.facts.highValue,
          value: order.is_high_value
            ? order.is_high_value_manual === true
              ? R.manualHighValue
              : R.byDeclaration
            : R.no,
        },
        ...(order.serial_imei === null
          ? []
          : [{ label: R.facts.serial, value: order.serial_imei }]),
        ...(order.requested_delivery_date === null
          ? []
          : [{ label: R.facts.requested, value: serviceDateText(order.requested_delivery_date) }]),
        ...(order.derived_delivery_date === null
          ? []
          : [{ label: R.facts.committed, value: serviceDateText(order.derived_delivery_date) }]),
        ...(order.carrier_cost === null
          ? []
          : [{ label: R.facts.carrier, value: <Cedis money={order.carrier_cost} /> }]),
      ]}
    />
  );
}

function RecordBody({
  record,
  query,
}: {
  readonly record: OrderRecordView;
  readonly query: UseQueryResult<OrderRecordView>;
}) {
  const me = useSignedInSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [dialog, setDialog] = useState<'reverse' | 'correct' | 'recipient' | 'address' | undefined>(
    undefined,
  );
  // The page says the order changed only when a refusal said it (an act answered `stale`): every other time the officer is looking at what was just read.
  const [stale, setStale] = useState(false);
  // The change page hands the order over with the word that it was changed: said once, here, where the officer lands.
  const [notice, setNotice] = useState<ReactNode>(() => {
    const amended = amendedCodeOf(location.state);
    if (amended !== undefined) return <p>{WORDS.form.doneAmend(amended)}</p>;
    const froze = frozenCodeOf(location.state);
    return froze === undefined ? undefined : <p>{WORDS.form.frozenWhileEditing(froze)}</p>;
  });
  const box = useRef<HTMLDivElement>(null);
  // The price this page last drew, to say once when a read shows it was fixed while the officer looked (Run H, item 8: from awaiting its parcel to fixed terms). Not said for a page that opens on a fixed price.
  const drawnPrice = useRef(record.order.price_status);
  const [confirmedMeanwhile, setConfirmedMeanwhile] = useState(false);
  useEffect(() => {
    const now = record.order.price_status;
    if (drawnPrice.current === 'EARLY_QUOTE' && now === 'FROZEN') setConfirmedMeanwhile(true);
    drawnPrice.current = now;
  }, [record.order.price_status]);
  // Whether the vendor's missing parcels were written off is the vendor's to say (D-S7-4), and is read for the order of a parcel that is missing alone. A vendor that cannot be read leaves the order told as missing.
  const parcelMissing =
    record.order.intake_parcel_state === 'MISSING' &&
    record.order.commercial_state !== 'REVERSED' &&
    record.order.pickup_intake_id !== null;
  const vendor = useIntakeRecord(record.order.pickup_intake_id ?? '', parcelMissing);
  const writtenOff = vendor.data !== undefined && vendorFactsOf(vendor.data).writtenOff;
  // The history is a page of it with the order, and the rest when the officer asks (`useOrderHistory`): the order reads the same however long it is.
  const more = useOrderHistory(record.order.id, record.order.amendments_next_page_token);
  // The changes of where the order goes: the latest come with the order, the older ones when the officer asks, newest first, whatever their number.
  const olderChanges = useOlderTermsAdjustments(
    record.order.id,
    record.order.terms_in_force?.adjustments_next_page_token ?? null,
  );
  useEffect(() => {
    if (notice !== undefined) box.current?.focus();
  }, [notice]);
  useEffect(() => {
    // A reload or a return to this page later must not say it again: the word is taken off the history state once it has been read.
    if (amendedCodeOf(location.state) !== undefined || frozenCodeOf(location.state) !== undefined)
      void navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  if (me === undefined) return null;
  const { order, etag } = record;
  const standing = standingOf(order, writtenOff);
  const reversed = standing === 'REVERSED';
  const frozen = order.price_status === 'FROZEN';
  const parcelGone =
    order.intake_parcel_state === 'MISSING' || order.intake_parcel_state === 'VOID';
  const mayAmend = me.holds('hub.intake.itemize') && !frozen && !reversed && !parcelGone;
  const mayReverse =
    me.holds('hub.osd.adjudicate') && frozen && !reversed && order.intake_parcel_id !== null;
  const mayCorrect = me.holds('pricing.correction.create') && frozen && !reversed;
  // A name or a phone written down wrongly is corrected after the price is fixed, with a reason (D-S7-1): by the officers who make and change orders, and decided by the server (an order paid for or sent out is refused).
  const mayCorrectRecipient = me.holds('hub.intake.itemize') && frozen && !reversed;
  // An address that moves where the order goes or what it costs is asked for, and a senior officer decides (S1.39g): the officers who make orders ask, and the server says which kind it is.
  const maySendToAddress =
    me.holds('hub.intake.itemize') && frozen && !reversed && order.lane === 'DOORSTEP';
  // A taken-back order says so in its header: its payment line would say it a second time.
  const commercial =
    reversed || standing === 'PARCEL_NOT_RECEIVED'
      ? undefined
      : commercialText(order.commercial_state);
  // Where the order goes now and what it costs now, when a change of address was approved (5.123.0): the address and the price it was made with stay in the history beside them.
  const inForce = order.terms_in_force;
  const sideFacts = [
    ...(inForce === null || inForce.changes === 0
      ? []
      : [
          {
            label: WORDS.terms.onOrder.goes,
            value:
              inForce.zone_name === null || inForce.service_area === null
                ? (inForce.address ?? '')
                : inForce.address === null
                  ? `${inForce.zone_name}, ${areaText(inForce.service_area)}`
                  : WORDS.terms.place(
                      inForce.zone_name,
                      areaText(inForce.service_area),
                      inForce.address,
                    ),
          },
          { label: WORDS.terms.onOrder.price, value: <Cedis money={inForce.price} /> },
          { label: '', value: WORDS.terms.onOrder.changes(inForce.changes) },
        ]),
    ...(commercial === undefined ? [] : [{ label: R.facts.payment, value: commercial }]),
    // Where the order goes and the day it is promised for have a screen each (SLICE-002, E5): a link for a session that may read it, never for one that may not.
    ...(me.holds('dispatch.read') && frozen
      ? [
          {
            label: 'A different place',
            value: (
              <Link to={deliveryLocationChangePath(order.id)}>Requests to change the place</Link>
            ),
          },
        ]
      : []),
    ...(me.holds('delivery.read') && frozen
      ? [
          {
            label: 'The day',
            value: (
              <Link to={deliveryCommitmentPath(order.id)}>
                The days promised, and moving the day
              </Link>
            ),
          },
        ]
      : []),
    ...(order.pickup_intake_id === null
      ? []
      : [
          {
            label: R.facts.vendor,
            value: <Link to={ordersPath(order.pickup_intake_id)}>{R.acts.openVendor}</Link>,
          },
        ]),
  ];

  const primary: ReactNode = mayAmend ? (
    <ButtonLink to={amendPath(order.id)}>{R.acts.amend}</ButtonLink>
  ) : mayCorrect ? (
    <Button
      type="button"
      onClick={() => {
        setDialog('correct');
      }}
    >
      {R.acts.correct}
    </Button>
  ) : undefined;
  const secondary: ReactNode =
    mayReverse || mayCorrectRecipient || maySendToAddress || (mayAmend && mayCorrect) ? (
      <>
        {maySendToAddress ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDialog('address');
            }}
          >
            {WORDS.terms.acts.request}
          </Button>
        ) : null}
        {mayCorrectRecipient ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDialog('recipient');
            }}
          >
            {R.acts.correctRecipient}
          </Button>
        ) : null}
        {mayReverse ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDialog('reverse');
            }}
          >
            {R.acts.reverse}
          </Button>
        ) : null}
      </>
    ) : undefined;
  const note =
    frozen && !reversed && !mayReverse && order.intake_parcel_id !== null
      ? R.notes.seniorReverses
      : undefined;
  const moreRecords = more.data?.pages.flatMap((page) => page.items) ?? [];
  const hiddenCount = order.amendments_total - order.amendments.length - moreRecords.length;
  const history = historyOf(order, moreRecords, hiddenCount > 0);
  // How current the page is, and the way to read it again: the time moves only when a read **succeeds** (`dataUpdatedAt`), a failed one says so and keeps the page, and the press is the officer's own read, never held.
  const updatedAt =
    query.dataUpdatedAt > 0
      ? formatInstant(new Date(query.dataUpdatedAt).toISOString())
      : undefined;
  const freshness: Freshness = {
    // A read that failed again is told once, by the page's kept line (`ReadState`), with its own *Try again*: this line keeps to the time of the last read that succeeded and the way to read again.
    state: query.isFetching ? 'refreshing' : 'idle',
    ...(updatedAt === undefined ? {} : { updatedAt }),
    // The time of a read that found the order as it was is when it was *checked*, not when the order changed (the review of 27 November 2026).
    timeLabel: 'Last checked',
    onRefresh: () => {
      void query.refetch();
    },
  };
  // The parcel's photo is drawn where the order carries one and the officer may read it (a vendor counted without photos has none).
  const photoId = me.holds('hub.read')
    ? (order.intake_parcel_photo_evidence_id ?? undefined)
    : undefined;

  return (
    <>
      <div className="orders-freshness">
        <FreshnessLine freshness={freshness} />
        {confirmedMeanwhile ? (
          <p className="orders-note" role="status">
            {R.price.confirmedWhileLooking}
          </p>
        ) : null}
      </div>
      <RecordPage
        breadcrumb={[
          TO_MAKE_CRUMB,
          ...(order.pickup_intake_id === null
            ? []
            : [{ label: WORDS.form.breadcrumbOrders, to: ordersPath(order.pickup_intake_id) }]),
        ]}
        header={{
          code: order.code,
          status: <StatusBadge status={standing} map={ORDER_STANDING_MAP} />,
          sentence: R.sentence[standing],
        }}
        acts={{
          ...(primary === undefined ? {} : { primary }),
          ...(secondary === undefined ? {} : { secondary }),
          ...(note === undefined ? {} : { note }),
        }}
        conflict={
          stale
            ? {
                message: R.stale,
                onReload: () => {
                  setStale(false);
                  void query.refetch();
                },
              }
            : undefined
        }
        notice={
          notice === undefined ? undefined : (
            <div className="orders-notice" ref={box} tabIndex={-1}>
              <Alert variant="success">{notice}</Alert>
            </div>
          )
        }
        main={
          <>
            <Panel title={R.sections.holds} headingLevel={2} region>
              <Holds order={order} />
            </Panel>
            <Panel title={R.sections.price} headingLevel={2} region>
              <PriceBlock order={order} standing={standing} />
            </Panel>
            {standing === 'PARCEL_NOT_RECEIVED' ? null : (
              <Panel title={R.sections.payer} headingLevel={2} region>
                <PayerBlock order={order} />
              </Panel>
            )}
          </>
        }
        {...(sideFacts.length === 0 && photoId === undefined
          ? {}
          : {
              side: (
                <>
                  {photoId === undefined ? null : (
                    <Panel title={R.sections.photo} headingLevel={2}>
                      <ParcelPhotoOpener evidenceId={photoId} />
                    </Panel>
                  )}
                  {sideFacts.length === 0 ? null : (
                    <Panel title={WORDS.common.receiving} headingLevel={2}>
                      <DescriptionList items={sideFacts} />
                    </Panel>
                  )}
                </>
              ),
            })}
        {...(history.length === 0
          ? {}
          : { activity: { title: R.sections.history, entries: history } })}
      />
      {inForce !== null && inForce.changes > 0 ? (
        <TermsAdjustments inForce={inForce} older={olderChanges} />
      ) : null}
      {hiddenCount > 0 ? (
        <div className="orders-history-more">
          <p className="orders-note">{R.history.more(hiddenCount)}</p>
          {more.isError ? (
            <p className="orders-note" role="alert">
              {R.history.moreFailed}
            </p>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            loading={more.isFetching}
            onClick={() => {
              void more.fetchNextPage();
            }}
          >
            {more.isError ? R.history.moreAgain : R.history.showMore}
          </Button>
        </div>
      ) : null}
      {dialog === 'reverse' ? (
        <ReverseArrivalDialog
          order={order}
          version={etag}
          onCancel={() => {
            setDialog(undefined);
          }}
          onDone={(done) => {
            setDialog(undefined);
            setNotice(<p>{R.reverseDone(done.received_after)}</p>);
            void query.refetch();
          }}
          onReload={() => {
            setDialog(undefined);
            setStale(false);
            return query.refetch();
          }}
          onStale={() => {
            setStale(true);
          }}
        />
      ) : null}
      {dialog === 'recipient' ? (
        <CorrectRecipientDialog
          order={order}
          version={etag}
          onCancel={() => {
            setDialog(undefined);
          }}
          onDone={(done) => {
            setDialog(undefined);
            setNotice(<p>{WORDS.recipient.done(done.code)}</p>);
            void query.refetch();
          }}
          onReload={() => {
            setDialog(undefined);
            setStale(false);
            return query.refetch();
          }}
          onStale={() => {
            setStale(true);
          }}
        />
      ) : null}
      {dialog === 'address' ? (
        <SendToAddressDialog
          order={order}
          version={etag}
          onCancel={() => {
            setDialog(undefined);
          }}
          onDone={(done) => {
            setDialog(undefined);
            setNotice(
              <p>
                {WORDS.terms.request.done[done.change.kind]}{' '}
                <Link to={termsChangePath(done.change.id)}>{WORDS.terms.request.followUp}</Link>
              </p>,
            );
            void query.refetch();
          }}
          onReload={() => {
            setDialog(undefined);
            setStale(false);
            return query.refetch();
          }}
          onStale={() => {
            setStale(true);
          }}
        />
      ) : null}
      {dialog === 'correct' ? (
        <PayerCorrectionDialog
          order={order}
          version={etag}
          onCancel={() => {
            setDialog(undefined);
          }}
          onDone={(done) => {
            setDialog(undefined);
            setNotice(
              <p>
                {R.correctionDone}{' '}
                <Link to={correctionPath(done.correction.id)}>{R.acts.openCorrection}</Link>
              </p>,
            );
            void query.refetch();
          }}
          onReload={() => {
            setDialog(undefined);
            setStale(false);
            return query.refetch();
          }}
          onStale={() => {
            setStale(true);
          }}
        />
      ) : null}
    </>
  );
}

function OrderNotFound() {
  return (
    <>
      <title>{`${WORDS.common.notFoundOrder} · Melarc Ops Portal`}</title>
      <PageHeading>{WORDS.common.notFoundOrder}</PageHeading>
      <p>{copyFor({ operation: 'getOrder', code: 'NOT_FOUND' }) ?? WORDS.common.notFoundOrder}</p>
    </>
  );
}

function Reading({ id }: { readonly id: string }) {
  const query = useOrder(id);
  if (query.status === 'error') {
    const problem = problemOf(query.error, { operation: 'getOrder' });
    if (problem.kind === 'not-found') return <OrderNotFound />;
  }
  // A page that is kept after a read that failed again is a page that is drawn (`ReadState`): its own heading is there, and this one is not.
  const read = drawnData(query, { operation: 'getOrder' });
  return (
    <>
      <title>{`${read === undefined ? 'Order' : R.documentTitle(read.order.code)} · Melarc Ops Portal`}</title>
      <HubFloor>
        {read === undefined ? <PageHeader title="Order" /> : null}
        <ReadState<OrderRecordView>
          query={query}
          isEmpty={() => false}
          empty={null}
          loadingLabel={R.loading}
          skeleton={<Skeleton lines={4} />}
          permission="pricing.read"
          operation="getOrder"
        >
          {(record) => <RecordBody record={record} query={query} />}
        </ReadState>
      </HubFloor>
    </>
  );
}

/**
 * An order (surfaces/ops-portal.md section 7, `/orders/{id}`; S1.40; `getOrder`, `pricing.read`): the record of one order, **read as one snapshot with its history and its version**. It says what the order holds, the
 * price **told as what it is** (a price calculated and kept until the order is confirmed, or the price fixed: the estimate shown at booking is a third thing and is said to be elsewhere), who pays, and what
 * happened to it, each change with who made it and why and **never the values, which hold a person's details**. Acts are offered by key and by what the record says and decide nothing: *Change this order* while
 * its price is not fixed, *Change who pays* once it is (a request a senior officer decides, the price never touching) and *Take back the arrival* for a senior officer, while nothing has been paid for or sent out.
 */
export function OrderRecordPage() {
  const { id = '' } = useParams();
  if (!UUID.test(id)) return <OrderNotFound />;
  return <Reading key={id} id={id} />;
}
