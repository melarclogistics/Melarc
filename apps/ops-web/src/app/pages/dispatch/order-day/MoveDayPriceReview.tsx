import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../../components/ui/field/Field';
import { Link } from '../../../../components/ui/link/Link';
import { formatMinor } from '../../../../components/ui/money/money-value';
import { MoneyAmount } from '../../../../components/ui/money/MoneyAmount';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import type { CommitmentView } from '../../../../platform/dispatch/commitment-shape';
import {
  requestOrderDayChange,
  type OrderDayRequest,
  type TermsChangeWithVersion,
} from '../../../../platform/hub-orders/orders-commands';
import { shareMovesOf, type TermsChangeView } from '../../../../platform/hub-orders/orders-shape';
import { useOrder } from '../../../../platform/hub-orders/use-orders-queries';
import {
  COMMITMENT_WORDS,
  DAY_PRICE_REQUEST,
  isKnownDayPriceRule,
  isStaleDayPriceRule,
} from '../../../../platform/problem/commitment-copy';
import { ORDERS_WORDS } from '../../../../platform/problem/orders-copy';
import { problemOf, type Problem } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import { termsChangePath } from '../../orders/orders-presentation';
import { serviceDateText } from '../../pickup/pickup-presentation';
import { sentenceOf } from '../dispatch-presentation';
import { buildRevision, type MoveForm } from './commitment-form-model';
import './commitment-pages.css';
import { PARTY_OPTION_WORDS, REASON_OPTION_WORDS } from './commitment-presentation';
import { identityQuestion, type OrderIdentity } from './order-identity';

/**
 * Asking for a day that changes the price (SLICE-002, E5, R8, B10-02). A day that adds or removes the corridor's off-day fee is never moved by a revision of the promise (`price_would_change`): it is asked for as a
 * **change of terms** of the order, the existing request with its maker and its checker, and a senior officer decides it. The review keeps what the officer chose (the day, who asked and the reason that is theirs),
 * **names the order from the order's own read**, asks for **a note**, and sends the one request **on the order's own version** (the `ETag` of `getOrder`, read when the review opened: never the list of promises'), under
 * one key held with the command, so that a lost answer is sent again as it was. **The portal works out no price and offers no consent**: the prices, who pays and what the checker needs are the server's, and
 * they come back in the answer. A refusal changes nothing, is told for the day (`DAY_PRICE_REQUEST`) and a stale order is read again at once with the note kept.
 */
const WORDS = COMMITMENT_WORDS.priceReview;

interface PriceCommand {
  readonly day: OrderDayRequest;
  readonly note: string;
  /** The order's version as the review read it: held with the command, so that a retry is the same request. */
  readonly version: string;
}

/** The day, who asked and the reason that is theirs, from the form the officer completed: all three, or nothing. */
function dayOf(form: MoveForm): OrderDayRequest | undefined {
  const built = buildRevision(form);
  if (!('body' in built)) return undefined;
  const { committed_date: day, change_reason_code: reason, requested_by_party: party } = built.body;
  return reason === undefined
    ? undefined
    : { committed_date: day, change_reason_code: reason, requested_by_party: party };
}

/** What a refusal adds to its words: a rule this table has no words for, told in sentence case and never hidden. */
function RuleBehind({ problem }: { readonly problem: Problem }) {
  if (problem.rule === undefined || isKnownDayPriceRule(problem.rule)) return null;
  return <p>{`The rule behind it: ${sentenceOf(problem.rule)}.`}</p>;
}

/**
 * The question before a change of price is asked for: what asking does, in plain words, the facts that will be sent, and the note. It is over `ActDialog`, so that the act is one confirmed command.
 */
export function PriceReview({
  orderId,
  form,
  inForce,
  onDone,
  onCancel,
}: {
  readonly orderId: string;
  /** What the officer chose for the day that the revision refused: the day, who asked and why. */
  readonly form: MoveForm;
  /** The promise in force as the page reads it now: what the day is before the change. */
  readonly inForce: CommitmentView;
  readonly onDone: (asked: TermsChangeWithVersion) => void;
  readonly onCancel: () => void;
}) {
  const client = useApiClient();
  // The order is read when the review opens (a read that is stale is renewed on mount) and the request goes on the version of that read.
  const order = useOrder(orderId);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const day = dayOf(form);
  const ready = order.data !== undefined && !order.isFetching && !order.isError;
  const identity: OrderIdentity =
    order.data !== undefined
      ? { kind: 'code', code: order.data.order.code }
      : order.isError
        ? { kind: 'unread' }
        : { kind: 'reading' };
  return (
    <ActDialog<PriceCommand, TermsChangeWithVersion>
      open
      title={WORDS.title}
      consequence={
        <>
          <p>{identityQuestion(identity)}</p>
          {WORDS.consequence.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </>
      }
      confirmLabel={WORDS.confirm}
      cancelLabel={WORDS.cancel}
      size="lg"
      operation={DAY_PRICE_REQUEST}
      retryable
      // The command is built at the moment of the confirmation: the day the officer chose, the note, and the order's version of the read that is in hand now. Nothing is sent without the three.
      build={() => {
        const said = note.trim();
        if (said === '') {
          setError(WORDS.noteRequired);
          return undefined;
        }
        if (day === undefined || !ready) return undefined;
        return { day, note: said, version: order.data.etag };
      }}
      send={(command, key) =>
        requestOrderDayChange(client, orderId, command.day, command.note, command.version, key)
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={() => order.refetch()}
      onRefused={(problem) => {
        if (problem.code === 'REASON_REQUIRED') setError(WORDS.noteRequired);
        if (problem.violations?.some((violation) => violation.pointer === '/note') === true) {
          setError(WORDS.noteRefused);
        }
        // The order changed under the officer's hand: it is read again at once, so that the next confirmation goes on the version it holds now, and the note is kept.
        if (isStaleDayPriceRule(problem.rule)) void order.refetch();
      }}
      aside={(problem) => <RuleBehind problem={problem} />}
    >
      <DescriptionList
        items={[
          { label: WORDS.facts.now, value: serviceDateText(inForce.committed_date) },
          {
            label: WORDS.facts.newDay,
            value: day === undefined ? undefined : serviceDateText(day.committed_date),
          },
          {
            label: WORDS.facts.askedBy,
            value: form.party === '' ? undefined : PARTY_OPTION_WORDS[form.party],
          },
          {
            label: WORDS.facts.why,
            value: form.reason === '' ? undefined : REASON_OPTION_WORDS[form.reason],
          },
        ]}
      />
      {order.isError ? (
        <>
          <Alert variant="danger" announce>
            <p>{WORDS.orderRefused}</p>
            <p>{problemOf(order.error, { operation: 'getOrder' }).message}</p>
          </Alert>
          <p>
            <Button
              type="button"
              variant="secondary"
              loading={order.isFetching}
              onClick={() => {
                void order.refetch();
              }}
            >
              {WORDS.readOrderAgain}
            </Button>
          </p>
        </>
      ) : ready ? null : (
        <p role="status" className="commitment-note">
          {WORDS.readingOrder}
        </p>
      )}
      <Field
        label={WORDS.noteLabel}
        required
        help={WORDS.noteHelp}
        {...(error === undefined ? {} : { error })}
      >
        <Textarea
          name="note"
          rows={3}
          maxLength={1000}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
    </ActDialog>
  );
}

const K = ORDERS_WORDS.terms;

/** What the answer says the price does, in the server's own difference: more, less or none. */
const differenceOf = (deltaMinor: number): string =>
  deltaMinor === 0
    ? K.none
    : deltaMinor > 0
      ? K.more(formatMinor(deltaMinor, 'GHS'))
      : K.less(formatMinor(-deltaMinor, 'GHS'));

/**
 * What a request that was made tells (SLICE-002, B10-02): **the day it would move the order to, the price now and after, the difference, who pays and whether anybody is told**, each as the answer gave it (the
 * page works out nothing), and where a senior officer finds it. **It moves nothing**: the order keeps its day and its price until a decision, and the history above is as it was. The checker's page is a link
 * for a session that may open it, and the words of where it is found for one that may not. **What the senior officer will need is told from the two figures of the answer** (the review of Batch 11, finding D): the
 * sender's consent where the sender's own share goes up, and the recipient's own agreement, which is a record of a call, where theirs does; neither is given here, and nothing more is said than the figures say.
 */
export function PriceRequested({ change }: { readonly change: TermsChangeView }) {
  const me = useSignedInSession();
  const ASKED = WORDS.asked;
  const mayOpen = me?.holds('pricing.correction.create') === true;
  const moves = shareMovesOf(change);
  return (
    <Alert variant="success" announce>
      <p className="commitment-note">{ASKED.lead}</p>
      <DescriptionList
        items={[
          {
            label: ASKED.facts.newDay,
            value:
              change.new_committed_date === null
                ? undefined
                : serviceDateText(change.new_committed_date),
          },
          {
            label: ASKED.facts.priceNow,
            value: (
              <MoneyAmount
                amountMinor={change.previous.price.amount_minor}
                currency={change.previous.price.currency}
              />
            ),
          },
          {
            label: ASKED.facts.priceAfter,
            value: (
              <MoneyAmount
                amountMinor={change.proposed.price.amount_minor}
                currency={change.proposed.price.currency}
              />
            ),
          },
          { label: ASKED.facts.difference, value: differenceOf(change.price_delta_minor) },
          {
            label: ASKED.facts.payAfter,
            value: K.amounts(
              formatMinor(change.proposed.payer_allocation.sender_minor, 'GHS'),
              formatMinor(change.proposed.payer_allocation.recipient_minor, 'GHS'),
            ),
          },
          { label: ASKED.facts.told, value: change.notice_required ? K.noticeWill : K.noNotice },
        ]}
      />
      {/* What the senior officer who decides will need, from the two figures the answer carries (the review of Batch 11, finding D): the sender's consent where the sender's own share goes up, and the recipient's own recorded agreement where theirs does. Neither is given or recorded here. */}
      {moves.sender === 'rises' ? <p className="commitment-note">{K.needs.sender}</p> : null}
      {moves.recipient === 'rises' ? <p className="commitment-note">{K.needs.recipient}</p> : null}
      <p className="commitment-note">
        {mayOpen ? <Link to={termsChangePath(change.id)}>{ASKED.open}</Link> : ASKED.findIt}
      </p>
    </Alert>
  );
}
