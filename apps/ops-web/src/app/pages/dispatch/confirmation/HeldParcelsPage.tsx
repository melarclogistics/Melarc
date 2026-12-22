import { useState } from 'react';
import { Link } from 'react-router';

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
import { DatePicker } from '../../../../components/ui/date-picker/DatePicker';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../../components/ui/field/Field';
import { Select } from '../../../../components/ui/select/Select';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  decideHoldExtension,
  recordHoldFollowUp,
} from '../../../../platform/dispatch/confirmation-commands';
import {
  FOLLOW_UP_PURPOSES,
  HELD_CATEGORIES,
  type ExtensionGrantedView,
  type HeldCategory,
  type HeldParcelView,
} from '../../../../platform/dispatch/confirmation-shape';
import { useHeldWorkPage } from '../../../../platform/dispatch/use-confirmation-queries';
import type { WorkListParams } from '../../../../platform/pickup-work/use-pickup-work-queries';
import { refusalText } from '../../../../platform/problem/capability-words';
import type { Problem } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { formatInstant } from '../../../../platform/time/format-time';
import { hubNameOf } from '../../staff/staff-presentation';
import { WorkList, type PanelTools } from '../../pickup-work/WorkList';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import {
  CUSTODY_WORDS,
  extensionChange,
  extensionWhy,
  ARRANGEMENT_WHY,
  HELD_CATEGORY_MAP,
  INSTRUCTION_KIND_WORDS,
  INSTRUCTION_SOURCE_WORDS,
  ISSUE_WORDS,
  latestCallText,
  nextStepText,
  REVIEW_REASON_WORDS,
} from '../dispatch-presentation';
import '../dispatch-pages.css';

const refusalWords = (problem: Problem): string =>
  refusalText(problem.forbidden, 'dispatch.read', { doing: 'see held parcels' });

const FOLLOW_UP_WORDS: Readonly<Record<(typeof FOLLOW_UP_PURPOSES)[number], string>> = {
  FOLLOW_UP: 'A follow-up on a day',
  DISPATCH_REVIEW: 'Flag for the dispatch review',
};

/** What a held parcel is waiting for that no screen does yet, said as it is: a physical hold is released by the hub's custody, a denied order by an authorised disposition. */
export function limitOf(item: HeldParcelView): string | undefined {
  if (item.category === 'PHYSICAL') {
    return 'This hold can’t be closed here yet. A physical hold is resolved at the hub, and the parcel stays held until it is.';
  }
  if (item.issue === 'ORDER_DENIED') {
    return 'This order was denied. It stays held until an authorised decision is made: it is not closed here yet.';
  }
  if (item.issue === 'FEE_DISPUTED') {
    return 'The fee is disputed. It ends only when a change of who pays leaves nothing to pay; a new call or an extension does not settle it.';
  }
  if (item.category === 'REFUSAL' || item.issue === 'REFUSAL') {
    return 'The recipient refused. It is lifted only by the recipient’s agreement and the sender’s confirmation, recorded on the call; a new call or an extension does not lift it.';
  }
  return undefined;
}

/**
 * What the extension leaves as it is, for a parcel held by a refusal or a disputed fee: it gives more time to wait and nothing else (the owner, 22 December 2026). A parcel that is missing, damaged or under a physical
 * investigation, and an order the recipient denied, is offered no extension at all: that is the server's judgement (`extension_offer.blocked_by`), told by `extensionWhy`, **and the screen has no restriction of its own**.
 */
export function extensionLeaves(item: HeldParcelView): string | undefined {
  if (item.category === 'REFUSAL' || item.issue === 'REFUSAL') {
    return 'It gives more time and does not lift the refusal.';
  }
  if (item.category === 'DISPUTE' || item.issue === 'FEE_DISPUTED') {
    return 'It gives more time and does not settle the disputed fee.';
  }
  return undefined;
}

/**
 * Whether the row offers the one extension: **the server says this reader can grant it now** (`extension_offer.can_grant`: the key, Senior Ops' standing, the hub, the Vendor, a first grant, the hold's days, the hub's
 * numbers and the two holds it is not given to). The screen adds nothing and takes nothing away, so the offer, the grant and the screen cannot differ. A date limit on the parcel is no part of it: it exists only once an
 * extension was granted (Batch 13, A2).
 */
export const offersExtension = (item: HeldParcelView): boolean => item.extension_offer.can_grant;

function FollowUpDialog({
  item,
  onDone,
  onCancel,
  onReload,
}: {
  readonly item: HeldParcelView;
  readonly onDone: () => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [purpose, setPurpose] = useState<(typeof FOLLOW_UP_PURPOSES)[number] | ''>('');
  const [day, setDay] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ purpose?: string; note?: string }>({});
  return (
    <ActDialog<
      {
        readonly purpose: (typeof FOLLOW_UP_PURPOSES)[number];
        readonly note: string;
        readonly day: string | null;
      },
      void
    >
      open
      title={`Record a follow-up for ${item.order_code}?`}
      consequence={
        <p>It is kept with the parcel and read by the next officer. It does not change the hold.</p>
      }
      confirmLabel="Record the follow-up"
      operation="recordHoldFollowUp"
      retryable
      build={() => {
        const next: typeof errors = {};
        if (purpose === '') next.purpose = 'Choose what this is.';
        if (note.trim() === '') next.note = 'Write the note.';
        setErrors(next);
        if (purpose === '' || note.trim() === '') return undefined;
        return { purpose, note: note.trim(), day };
      }}
      send={(command, key) =>
        recordHoldFollowUp(
          client,
          item.order_id,
          {
            purpose: command.purpose,
            note: command.note,
            ...(command.day === null ? {} : { follow_up_date: command.day }),
          },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      <Field
        label="What it is"
        required
        {...(errors.purpose === undefined ? {} : { error: errors.purpose })}
      >
        <Select
          name="purpose"
          value={purpose}
          onChange={(event) => {
            setPurpose(event.target.value as typeof purpose);
          }}
        >
          <option value="">Choose</option>
          {FOLLOW_UP_PURPOSES.map((each) => (
            <option key={each} value={each}>
              {FOLLOW_UP_WORDS[each]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="The day to follow up" help="Leave it empty for a flag with no day.">
        <DatePicker value={day} onChange={setDay} />
      </Field>
      <Field
        label="Note"
        required
        help="Leave out email addresses and telephone numbers."
        {...(errors.note === undefined ? {} : { error: errors.note })}
      >
        <Textarea
          name="note"
          rows={3}
          maxLength={1000}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
      </Field>
    </ActDialog>
  );
}

function ExtensionDialog({
  item,
  onDone,
  onCancel,
  onReload,
}: {
  readonly item: HeldParcelView;
  readonly onDone: (granted: ExtensionGrantedView) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [reason, setReason] = useState('');
  const [agreement, setAgreement] = useState('');
  const [errors, setErrors] = useState<{ reason?: string; agreement?: string }>({});
  return (
    <ActDialog<{ readonly reason: string; readonly agreement: string }, ExtensionGrantedView>
      open
      title={`Grant the one extension to ${item.order_code}?`}
      consequence={
        <p>
          A parcel has one extension, and the sender must agree. It does not lift a refusal or
          settle a dispute. {extensionChange(item)}
        </p>
      }
      confirmLabel="Grant the extension"
      operation="decideHoldExtension"
      retryable
      build={() => {
        const next: typeof errors = {};
        if (reason.trim() === '') next.reason = 'Write why.';
        if (agreement.trim() === '') next.agreement = 'Write what the sender agreed.';
        setErrors(next);
        if (Object.keys(next).length > 0) return undefined;
        return { reason: reason.trim(), agreement: agreement.trim() };
      }}
      send={(command, key) =>
        decideHoldExtension(
          client,
          item.order_id,
          { reason: command.reason, vendor_agreement: command.agreement },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      <Field
        label="Why more time"
        required
        {...(errors.reason === undefined ? {} : { error: errors.reason })}
      >
        <Textarea
          name="reason"
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </Field>
      <Field
        label="What the sender agreed"
        required
        {...(errors.agreement === undefined ? {} : { error: errors.agreement })}
      >
        <Textarea
          name="agreement"
          rows={2}
          maxLength={500}
          value={agreement}
          onChange={(event) => {
            setAgreement(event.target.value);
          }}
        />
      </Field>
    </ActDialog>
  );
}

/**
 * The one extension, told on the panel: where it is on offer, what it would change; where it is not, why (the server's reason) and, where the parcel's facts allow it, what it would change if it were granted. A running
 * extension is told by "Extended until" and has no line here. **The words follow the server's offer and decide nothing**: a refusal or a disputed fee that can have it is told that it lifts nothing of that, and a parcel the server
 * does not offer it for is told why (a physical hold and an order denied among them).
 */
export function extensionLine(item: HeldParcelView): string | undefined {
  if (item.extension_expires_on !== null) return undefined;
  const change = extensionChange(item);
  if (item.extension_offer.can_grant) {
    const parts: readonly (string | undefined)[] = [
      'You can grant it once, with the sender’s agreement.',
      extensionLeaves(item),
      change,
    ];
    return parts.filter((part): part is string => part !== undefined && part !== '').join(' ');
  }
  const why = extensionWhy(item);
  return change === undefined ? why : `${why ?? ''} ${change}`.trim();
}

/** The held parcel in the panel beside the list: what holds it, since when, what is next, and the acts that are the officer's. */
export function HeldPanel({
  item,
  tools,
  escalationView,
}: {
  readonly item: HeldParcelView;
  readonly tools: PanelTools;
  readonly escalationView: boolean;
}) {
  const me = useSignedInSession();
  const [asking, setAsking] = useState<'follow-up' | 'extension' | null>(null);
  const canWork = me?.holds('dispatch.recipient_confirmation.work') ?? false;
  const limit = limitOf(item);
  const facts = [
    { label: 'Held under', value: <StatusBadge status={item.category} map={HELD_CATEGORY_MAP} /> },
    ...(item.issue === null
      ? []
      : [{ label: 'The issue', value: ISSUE_WORDS[item.issue] ?? item.issue }]),
    ...(item.category === 'ARRANGEMENT'
      ? [{ label: 'Why it is held', value: `${ARRANGEMENT_WHY}.` }]
      : []),
    ...(item.last_reason === null
      ? []
      : [{ label: 'Latest call', value: latestCallText(item.last_reason) }]),
    ...(item.senior_review === null
      ? []
      : [
          {
            label: 'Why it is for a senior decision',
            value: `${REVIEW_REASON_WORDS[item.senior_review.reason_code]}, since ${formatInstant(item.senior_review.opened_at) ?? item.senior_review.opened_at}`,
          },
        ]),
    {
      label: 'Held since',
      value:
        item.held_since === null
          ? 'Not known'
          : (formatInstant(item.held_since) ?? item.held_since),
    },
    {
      label: 'Age',
      value:
        item.age_days === null
          ? 'Not known'
          : `${String(item.age_days)} days, ${String(item.failed_days)} failed`,
    },
    { label: 'Where it is', value: CUSTODY_WORDS[item.custody] ?? item.custody },
    { label: 'Next', value: nextStepText(item.next_step) },
    ...(item.review_on === null ? [] : [{ label: 'Review on', value: item.review_on }]),
    ...(item.extension_expires_on === null
      ? []
      : [{ label: 'Extended until', value: item.extension_expires_on }]),
    ...(extensionLine(item) === undefined
      ? []
      : [{ label: 'The one extension', value: extensionLine(item) }]),
    ...(item.follow_up === null
      ? []
      : [
          {
            label: 'Follow-up',
            value: `${FOLLOW_UP_WORDS[item.follow_up.purpose]}${item.follow_up.follow_up_date === null ? '' : `, ${item.follow_up.follow_up_date}`}: ${item.follow_up.note}`,
          },
        ]),
    ...(item.instruction === null
      ? []
      : [
          {
            label: 'The sender’s latest word',
            value: `${INSTRUCTION_KIND_WORDS[item.instruction.type] ?? item.instruction.type}, by ${INSTRUCTION_SOURCE_WORDS[item.instruction.source] ?? item.instruction.source}`,
          },
        ]),
  ];
  return (
    <div>
      {limit === undefined ? null : <Alert variant="danger">{limit}</Alert>}
      {escalationView &&
      item.issue === 'FEE_DISPUTED' &&
      item.confirmation_state === 'CONFIRMED' ? (
        <p>
          The recipient has confirmed, but the fee is still disputed. Day 14 starts a review and
          nothing more: it is a different case from a parcel nobody could reach.
        </p>
      ) : null}
      <DescriptionList items={facts} />
      <div className="dispatch-actions">
        <Link to={`/pre-dispatch-confirmation/${item.order_id}`}>Open the call</Link>
        {canWork ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setAsking('follow-up');
            }}
          >
            Record a follow-up
          </Button>
        ) : null}
        {canWork && offersExtension(item) ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setAsking('extension');
            }}
          >
            Grant the one extension
          </Button>
        ) : null}
      </div>
      {asking === 'follow-up' ? (
        <FollowUpDialog
          item={item}
          onCancel={() => {
            setAsking(null);
          }}
          onReload={tools.reload}
          onDone={() => {
            setAsking(null);
            tools.acted('The follow-up is recorded.');
          }}
        />
      ) : null}
      {asking === 'extension' ? (
        <ExtensionDialog
          item={item}
          onCancel={() => {
            setAsking(null);
          }}
          onReload={tools.reload}
          onDone={(granted) => {
            setAsking(null);
            tools.acted(
              `The extension is granted. The hold now goes before a senior officer on ${granted.expires_on}.`,
            );
          }}
        />
      ) : null}
    </div>
  );
}

/** The list hook the work list asks for: the held parcels, as its page type, narrowed to a heading by its one extra choice (or fixed to one). */
export function useHeldWorkList(params: WorkListParams, fixed?: HeldCategory) {
  const category = fixed ?? HELD_CATEGORIES.find((each) => each === params.choice);
  return useHeldWorkPage({
    ...(category === undefined ? {} : { category }),
    ...(params.hubId === undefined ? {} : { hubId: params.hubId }),
    ...(params.pageToken === undefined ? {} : { pageToken: params.pageToken }),
    enabled: params.enabled,
  });
}

const useAllHeld = (params: WorkListParams) => useHeldWorkList(params);

export function HeldCard({ item }: { readonly item: HeldParcelView }) {
  return (
    <CardFacts
      head={<StatusBadge status={item.category} map={HELD_CATEGORY_MAP} />}
      lead={item.recipient_name}
      facts={[
        { label: 'Next', value: nextStepText(item.next_step) },
        {
          label: 'Held',
          value: item.age_days === null ? 'Not known' : `${String(item.age_days)} days`,
        },
        { label: 'Where', value: CUSTODY_WORDS[item.custody] ?? item.custody },
      ]}
    />
  );
}

export function heldColumns(
  hubs: readonly { readonly id: string; readonly display_name: string }[],
): readonly DataColumn<HeldParcelView>[] {
  return [
    {
      id: 'parcel',
      header: 'Parcel / recipient',
      rowHeader: true,
      cell: (item) => <RowTitle code={item.order_code} name={item.recipient_name} />,
    },
    {
      id: 'heading',
      header: 'Held under',
      kind: 'prose',
      cell: (item) => (
        <CellLines
          first={<StatusBadge status={item.category} map={HELD_CATEGORY_MAP} />}
          second={item.issue === null ? undefined : (ISSUE_WORDS[item.issue] ?? item.issue)}
        />
      ),
    },
    {
      id: 'age',
      header: 'Held',
      kind: 'count',
      priority: 2,
      cell: (item) => (
        <NoWrap>{item.age_days === null ? '—' : `${String(item.age_days)} days`}</NoWrap>
      ),
    },
    {
      id: 'next',
      header: 'Next',
      kind: 'prose',
      cell: (item) => (
        <CellLines
          first={nextStepText(item.next_step)}
          second={
            item.senior_review === null
              ? item.review_on === null
                ? undefined
                : `Review on ${item.review_on}`
              : REVIEW_REASON_WORDS[item.senior_review.reason_code]
          }
        />
      ),
    },
    {
      id: 'where',
      header: 'Where',
      priority: 3,
      cell: (item) => CUSTODY_WORDS[item.custody] ?? item.custody,
    },
    {
      id: 'hub',
      header: 'Hub',
      priority: 3,
      cell: (item) => hubNameOf(item.hub_id, hubs),
    },
  ];
}

/**
 * Held parcels (`/held-parcels`; SLICE-002, E2, R3): every parcel under a hold, each under one heading, with since when, its age, its custody, what is next and who owns the call. **A held parcel is shown
 * held, never merely absent.** What a hold waits for that no screen does yet is said on its row: a physical hold's release belongs to the hub's custody and a denied order's disposition to an authorised
 * decision, so neither has a button here; a fee dispute ends only when a change of who pays leaves nothing to pay; a refusal is lifted by both words on the call. **Neither an extension nor a fresh call
 * clears a standing refusal or an unresolved dispute**, and the page never offers one as if it did.
 */
export function HeldParcelsPage() {
  const me = useSignedInSession();
  if (me === undefined) return null;
  const hubs = me.session.authorized_hubs;
  return (
    <WorkList<HeldParcelView>
      name="held-parcels"
      operation="listHeldParcels"
      title="Held parcels"
      description="Every parcel held for a reason at your hubs, under one heading each, with what is next and who owns the call."
      viewsLabel="Views of the held parcels"
      views={[{ id: 'all', label: 'All', open: undefined, none: 'No parcel is held right now.' }]}
      noun={{ plural: 'held parcels', one: 'held parcel', other: 'held parcels' }}
      tableLabel="Held parcels"
      refusal={refusalWords}
      choice={{
        param: 'heading',
        label: 'Heading',
        allLabel: 'Every heading',
        options: HELD_CATEGORIES.map((each) => ({
          id: each,
          label: HELD_CATEGORY_MAP[each].label,
        })),
      }}
      useList={useAllHeld}
      rowId={(item) => item.order_id}
      table={{
        columns: heldColumns(hubs),
        density: 'two-line',
        openLabel: (item) => `Open ${item.order_code}, ${item.recipient_name}`,
        card: (item) => <HeldCard item={item} />,
        cardTitle: (item) => <OperationalCode>{item.order_code}</OperationalCode>,
      }}
      panel={(item, tools) => ({
        code: item.order_code,
        status: <StatusBadge status={item.category} map={HELD_CATEGORY_MAP} />,
        fullPage: { to: `/pre-dispatch-confirmation/${item.order_id}` },
        body: <HeldPanel key={item.order_id} item={item} tools={tools} escalationView={false} />,
      })}
    />
  );
}
