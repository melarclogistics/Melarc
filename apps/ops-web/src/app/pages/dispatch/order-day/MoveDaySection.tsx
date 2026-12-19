import { useEffect, useRef, useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { DatePicker } from '../../../../components/ui/date-picker/DatePicker';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../../components/ui/field/Field';
import { focusFirstInvalid } from '../../../../components/ui/form/use-submission';
import { Link } from '../../../../components/ui/link/Link';
import { Panel } from '../../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../../components/ui/radio/RadioGroup';
import { Select } from '../../../../components/ui/select/Select';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  reviseDeliveryCommitment,
  type CommitmentRevisionBody,
} from '../../../../platform/dispatch/commitment-commands';
import type { CommitmentView, RevisedView } from '../../../../platform/dispatch/commitment-shape';
import type { TermsChangeWithVersion } from '../../../../platform/hub-orders/orders-commands';
import { cannotText } from '../../../../platform/problem/capability-words';
import {
  actOfRule,
  COMMITMENT_WORDS,
  fieldOfRule,
  isKnownRule,
  isStaleRule,
  linkOfRule,
} from '../../../../platform/problem/commitment-copy';
import type { Problem } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { todayText } from '../../../../platform/time/format-time';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import { serviceDateText } from '../../pickup/pickup-presentation';
import { sentenceOf } from '../dispatch-presentation';
import {
  ASKING_PARTIES,
  buildRevision,
  changeParty,
  EMPTY_MOVE_FORM,
  REASONS_OF_PARTY,
  type MoveErrors,
  type MoveForm,
} from './commitment-form-model';
import './commitment-pages.css';
import { PARTY_OPTION_WORDS, REASON_OPTION_WORDS } from './commitment-presentation';
import { PriceRequested, PriceReview } from './MoveDayPriceReview';
import { identityQuestion, type OrderIdentity } from './order-identity';

/** The one request: what the officer chose, and **the version of the history as it was read** (the `If-Match`), held together so that a retry is the same act under the same key. */
interface RevisionCommand {
  readonly body: CommitmentRevisionBody;
  readonly version: string;
}

/** The recipient's own reason says, beside the choice, what the surface says of it: a day moved at the recipient's request is not a Melarc miss. */
const NOT_A_MISS = 'A day moved at the recipient’s request is not a Melarc miss.';

/**
 * What an officer may do next about a refusal, beside its words: **the page it leads to where the session may open it** (the held parcels for a hold or a window; never a link to a page the session cannot
 * open), **the act of this page it leads to where the session may take it** (a price is asked for as a change of price, which a senior officer decides: the session that may not ask is told what its account cannot
 * do, and never left at a dead end), and **a rule this page has no words for, told in sentence case and never hidden**.
 */
function NextAct({
  problem,
  onAskPrice,
}: {
  readonly problem: Problem;
  readonly onAskPrice: () => void;
}) {
  const me = useSignedInSession();
  const link = linkOfRule(problem.rule);
  // The request for a day that changes the price is behind the order's items and repricing, and reads the order it is made on under the price's key: all three are asked of the session here, and the server asks again.
  const mayAsk =
    me?.holds('hub.intake.itemize') === true &&
    me.holds('pricing.reprice.request') &&
    me.holds('pricing.read');
  return (
    <>
      {problem.rule === undefined || isKnownRule(problem.rule) ? null : (
        <p>{`The rule behind it: ${sentenceOf(problem.rule)}.`}</p>
      )}
      {actOfRule(problem.rule) === 'ask-price-change' ? (
        mayAsk ? (
          <p>
            <Button type="button" variant="secondary" onClick={onAskPrice}>
              {COMMITMENT_WORDS.priceReview.act}
            </Button>
          </p>
        ) : (
          <p>
            {cannotText(
              'pricing.reprice.request',
              'ask for an order to be moved to a day that changes its price',
            )}
          </p>
        )
      ) : null}
      {link === 'held-parcels' && me?.holds('dispatch.read') === true ? (
        <p>
          <Link to="/held-parcels">Open the held parcels</Link>
        </p>
      ) : null}
    </>
  );
}

/**
 * The question before the day is moved (SLICE-002, E5, R8): **what moving the day does, in plain words**, and a review of what will be sent. It is over `ActDialog`, so that the act is one confirmed
 * command: **one request under the version of the history read and a key, held as it was sent**, a lost answer sent again unchanged under the same key, a stale version told and read again, and a refusal
 * told in the table's words with its next act. Nothing here works out a day, a window, a price or a state.
 */
function MoveQuestion({
  orderId,
  identity,
  form,
  inForce,
  version,
  onDone,
  onCancel,
  onReload,
  onRefused,
  onAskPrice,
}: {
  readonly orderId: string;
  /** Which order the question is about, from the order's own read: it is the question's first line (B10-08). */
  readonly identity: OrderIdentity;
  readonly form: MoveForm;
  /** The promise in force as the page reads it now: what the day is before this move. */
  readonly inForce: CommitmentView;
  readonly version: string;
  readonly onDone: (revised: RevisedView) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
  readonly onRefused: (problem: Problem) => void;
  /** The day would change the price and the officer chooses to ask for the change of price: the question is closed and the review opens, with what was chosen. */
  readonly onAskPrice: () => void;
}) {
  const client = useApiClient();
  const built = buildRevision(form);
  return (
    <ActDialog<RevisionCommand, RevisedView>
      open
      title="Move the promised day?"
      consequence={
        <>
          <p>{identityQuestion(identity)}</p>
          <p>
            The order is promised for the new day. The promise it has now stays in the history,
            unchanged.
          </p>
          <p>
            A live approval of this parcel’s load ends, and the rider’s own confirmation call is
            needed again for the new day.
          </p>
        </>
      }
      confirmLabel="Move the day"
      operation="reviseDeliveryCommitment"
      retryable
      // The command is built at the moment of the confirmation, from the form that cannot change behind the question and from the version the page has then: once the history is read again (at once
      // for a version that moved, or on the officer's word), the next confirmation goes under the new version, and the command that is sent is held as it was built.
      build={() => ('body' in built ? { body: built.body, version } : undefined)}
      send={(command, key) =>
        reviseDeliveryCommitment(client, orderId, command.version, command.body, key)
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={onRefused}
      aside={(problem) => <NextAct problem={problem} onAskPrice={onAskPrice} />}
    >
      <DescriptionList
        items={[
          { label: 'Promised now', value: serviceDateText(inForce.committed_date) },
          {
            label: 'New day',
            value: 'body' in built ? serviceDateText(built.body.committed_date) : undefined,
          },
          {
            label: 'Asked by',
            value: form.party === '' ? undefined : PARTY_OPTION_WORDS[form.party],
          },
          {
            label: 'Why',
            value: form.reason === '' ? undefined : REASON_OPTION_WORDS[form.reason],
          },
        ]}
      />
    </ActDialog>
  );
}

/** What a move that was done tells: the day it is promised for now, the day before and the first, and whether the call that confirmed the old day was reset. */
function Moved({ revised }: { readonly revised: RevisedView }) {
  return (
    <Alert variant="success" announce>
      <p className="commitment-note">{`The order is now promised for ${serviceDateText(revised.commitment.committed_date)}.`}</p>
      <p className="commitment-note">{`Before this it was promised for ${serviceDateText(revised.previous_committed_date)}, and first for ${serviceDateText(revised.original_committed_date)}.`}</p>
      <p className="commitment-note">
        {revised.confirmation_reset
          ? 'The parcel needs a call for the new day.'
          : 'No confirmation was reset.'}
      </p>
    </Alert>
  );
}

/**
 * Moving the day of an order on a request (SLICE-002, E5, R8; `reviseDeliveryCommitment`): **a form of a day, who asked and why**, offered only to a session that holds the key, **and only while a promise is in
 * force**. Nothing is chosen for the officer; the reasons offered are those of the party that asked (the contract's own rule), the system's reason is never offered, and **no time of day is asked**. The form is
 * checked here only for what is missing; whether the day is served, in the window, at the same price, held, on a draft or past dispatch is the server's, and a refusal says which, with what to do next. The
 * officer's choices are kept while the history is read again and when the question is cancelled, and are cleared when the move is done.
 */
export function MoveDaySection({
  orderId,
  identity,
  version,
  inForce,
  canRevise,
  onMoved,
  onReplaced,
  onReload,
}: {
  readonly orderId: string;
  /** Which order this is, from the order's own read: each question says it. */
  readonly identity: OrderIdentity;
  /** The version of the history as it was read: the `If-Match` of the move. */
  readonly version: string;
  /** The promise in force. */
  readonly inForce: CommitmentView;
  /** The session holds the key to move a day: without it the section is a reading only, and no request is ever made. */
  readonly canRevise: boolean;
  /** The day was moved: the page reads again what the move made out of date. */
  readonly onMoved: () => void;
  /**
   * The move was done, and the answer to its retry is that a later move has replaced it (B10-04): **the page tells that, reads the history and says what the order is promised for only from that read**. The section
   * says nothing of a current day and offers nothing more from here: it is not drawn until the history is read.
   */
  readonly onReplaced: (recorded: RevisedView) => void;
  readonly onReload: () => unknown;
}) {
  const [form, setForm] = useState<MoveForm>(EMPTY_MOVE_FORM);
  const [errors, setErrors] = useState<MoveErrors>({});
  const [asking, setAsking] = useState(false);
  const [moved, setMoved] = useState<RevisedView | undefined>(undefined);
  /** The review of a change of price is open (B10-02): the day the revision refused, asked for as a change of terms. */
  const [pricing, setPricing] = useState(false);
  /** A change of price that was asked for, as the API answered it: nothing is moved by it, and a senior officer decides it. */
  const [asked, setAsked] = useState<TermsChangeWithVersion | undefined>(undefined);
  /** The words of a refusal that is about the day, kept on its field until the day is changed. */
  const [dayRefused, setDayRefused] = useState<string | undefined>(undefined);
  const [attempts, setAttempts] = useState(0);
  const formElement = useRef<HTMLFormElement>(null);

  // The first field that is wrong takes the focus, once its error is on the screen.
  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(formElement.current);
  }, [attempts]);

  if (!canRevise) {
    return (
      <Panel title="Move the day">
        <p>{cannotText('delivery.commitment.revise')} You can read the days promised.</p>
      </Panel>
    );
  }

  function change(patch: Partial<MoveForm>): void {
    setMoved(undefined);
    setAsked(undefined);
    setErrors({});
    if ('day' in patch) setDayRefused(undefined);
    setForm((current) => ({ ...current, ...patch }));
  }

  function review(): void {
    const built = buildRevision(form);
    if ('errors' in built) {
      setErrors(built.errors);
      setAttempts((count) => count + 1);
      return;
    }
    setErrors({});
    setAsking(true);
  }

  const reasons = form.party === '' ? [] : REASONS_OF_PARTY[form.party];
  const dayError = errors.day ?? dayRefused;

  return (
    <Panel title="Move the day">
      <div className="commitment-move">
        {moved === undefined ? null : <Moved revised={moved} />}
        {asked === undefined ? null : <PriceRequested change={asked.change} />}
        <form
          ref={formElement}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            review();
          }}
        >
          <Field
            label="The new day"
            help="A day, not a time: Melarc offers no delivery time."
            required
            {...(dayError === undefined ? {} : { error: dayError })}
          >
            <DatePicker
              value={form.day}
              minValue={todayText()}
              onChange={(day) => {
                change({ day });
              }}
            />
          </Field>
          <RadioGroup
            legend="Who asked for the new day"
            name="party"
            required
            value={form.party === '' ? null : form.party}
            options={ASKING_PARTIES.map((party) => ({
              value: party,
              label: PARTY_OPTION_WORDS[party],
            }))}
            onChange={(value) => {
              const party = ASKING_PARTIES.find((each) => each === value);
              if (party === undefined) return;
              setMoved(undefined);
              setAsked(undefined);
              setErrors({});
              setForm((current) => changeParty(current, party));
            }}
            {...(errors.party === undefined ? {} : { error: errors.party })}
          />
          <Field
            label="Why the day is moved"
            required
            {...(form.reason === 'CUSTOMER_DEFERRED' ? { help: NOT_A_MISS } : {})}
            {...(errors.reason === undefined ? {} : { error: errors.reason })}
          >
            <Select
              name="reason"
              value={form.reason}
              disabled={form.party === ''}
              onChange={(event) => {
                change({ reason: reasons.find((each) => each === event.target.value) ?? '' });
              }}
            >
              <option value="">
                {form.party === '' ? 'Choose who asked first' : 'Choose a reason'}
              </option>
              {reasons.map((reason) => (
                <option key={reason} value={reason}>
                  {REASON_OPTION_WORDS[reason]}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit">Move the day</Button>
        </form>
      </div>
      {asking ? (
        <MoveQuestion
          orderId={orderId}
          identity={identity}
          form={form}
          inForce={inForce}
          version={version}
          onDone={(revised) => {
            setAsking(false);
            setForm(EMPTY_MOVE_FORM);
            setErrors({});
            setDayRefused(undefined);
            if (revised.in_force) {
              setMoved(revised);
              onMoved();
            } else {
              // The first request succeeded and a later move replaced it: the day it made is not the order's day, and the page reads the history before it says which day is.
              onReplaced(revised);
            }
          }}
          onCancel={() => {
            setAsking(false);
          }}
          onReload={onReload}
          onRefused={(problem) => {
            if (fieldOfRule(problem.rule) === 'day') setDayRefused(problem.message);
            // The order changed under the officer's hand: the history is read again at once, so that the question shows the day it holds now, and what was chosen is kept.
            if (isStaleRule(problem.rule)) void onReload();
          }}
          onAskPrice={() => {
            setAsking(false);
            setPricing(true);
          }}
        />
      ) : null}
      {pricing ? (
        <PriceReview
          orderId={orderId}
          form={form}
          inForce={inForce}
          onDone={(answer) => {
            setPricing(false);
            setForm(EMPTY_MOVE_FORM);
            setErrors({});
            setDayRefused(undefined);
            setAsked(answer);
          }}
          onCancel={() => {
            setPricing(false);
          }}
        />
      ) : null}
    </Panel>
  );
}
