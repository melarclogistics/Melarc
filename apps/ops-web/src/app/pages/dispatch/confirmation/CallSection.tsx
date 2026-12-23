import { useEffect, useRef, useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { Checkbox } from '../../../../components/ui/checkbox/Checkbox';
import { ConfirmationDialog } from '../../../../components/ui/confirmation/ConfirmationDialog';
import { DatePicker } from '../../../../components/ui/date-picker/DatePicker';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { Section } from './Section';
import { RadioGroup } from '../../../../components/ui/radio/RadioGroup';
import { CommandOutcomeNotice } from '../../../../components/ui/reason-confirmation/command-outcome';
import { Select } from '../../../../components/ui/select/Select';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import { useConfirmedCommand } from '../../../../platform/api/use-confirmed-command';
import {
  claimRecipientCall,
  recordConfirmationAttempt,
  type ConfirmationAttemptBody,
} from '../../../../platform/dispatch/confirmation-commands';
import type { ConfirmationRecordView } from '../../../../platform/dispatch/confirmation-shape';
import { cannotText } from '../../../../platform/problem/capability-words';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { problemOf } from '../../../../platform/problem/problem-copy';
import type { ReasonChoice } from '../../../../platform/reasons/reason-definitions';
import { todayText } from '../../../../platform/time/format-time';
import {
  buildAttempt,
  CALL_CHOICES,
  callBasisOf,
  cedisText,
  changeCallForm,
  detailsChangedSince,
  draftIsStale,
  EMPTY_CALL_FORM,
  isEmptyCallForm,
  outcomeNamesAReceiver,
  pesewasOf,
  reviewCallEvidence,
  SPEAKER_PROBLEM_WORDS,
  type AmountAnswer,
  type CallBasis,
  type CallChoice,
  type CallErrors,
  type CallField,
  type CallForm,
  type DetailChange,
} from './call-form-model';
import { callerText, CARRY_PATH_WORDS, OUTCOME_WORDS } from '../dispatch-presentation';
import { AgreementFollowUp } from './AgreementFollowUp';
import { callOfferOf } from './record-offers';
import { receiverChoicesOf, speakerProblemOf } from './receiver-choices';
import { ReceiverDayNotice, type ReceiverNames } from './ReceiverDay';

interface AttemptCommand {
  readonly body: ConfirmationAttemptBody;
}

/** The reasons a call that did not get through can give, as the catalogue offers them: read once the officer chooses that outcome, and the picker never holds a list of its own. */
export interface CallReasons {
  readonly status: 'pending' | 'error' | 'success';
  readonly reasons: readonly ReasonChoice[];
  readonly error: unknown;
  readonly refetch: () => void;
}

/**
 * The receivers the recipient named earlier for this parcel, as the form may name one as the speaker (Batch 13, B1): **active designated receivers of this parcel only** (an ended one, another parcel's and a helper are
 * never offered), each by name and never by number; **each shows the last digits of the number the officer is authorised to read (`hint`) whenever there is more than one, and one with no name always does; two that still read alike cannot be chosen** (`receiver-choices.ts`, Batch 14's repairs, D3). Read with
 * the parcel's contacts: where they are not read, the call can still be recorded as the recipient's, and the form says so.
 */
/** A receiver asked for under “Other contacts”: its contact identifier and the turn it was asked in. */
export interface ReceiverSelection {
  readonly id: string;
  readonly turn: number;
}

/** What the call tells the contacts beside it: whether it asks who agreed, and the receiver chosen. */
export interface SpeakerState {
  readonly asks: boolean;
  readonly chosen: string | null;
}

export interface CallReceivers {
  readonly status: 'pending' | 'error' | 'success';
  readonly list: readonly {
    readonly id: string;
    readonly name: string | null;
    /** The last digits of the receiver's number, or nothing: never the number. */
    readonly hint: string | null;
    /** The digits of the number the officer is authorised to read, from which the form draws no more than six of the last, and only where receivers of one name need them (`receiver-choices.ts`). */
    readonly digits?: string | null;
  }[];
  /** Every receiver of the parcel by contact, an ended one too (the call was its own): a call a receiver spoke on is told with its name. */
  readonly names: ReceiverNames;
  readonly refetch: () => void;
}

/**
 * What the officer has typed, and **the details it was typed about**: the version of the record the call began under. **A call is bound when it is started or taken over**, with nothing typed yet
 * (an empty form of a call that began is not the empty form of no call: it goes out of date when the record moves), and, for a call nobody started, at the first thing chosen or typed. A form of no
 * call has no basis, and the next first change takes the version the record has then. The call is sent under the basis and never under a newer version the page has read since.
 */
interface Draft {
  readonly form: CallForm;
  readonly basis: CallBasis | undefined;
}

const EMPTY_DRAFT: Draft = { form: EMPTY_CALL_FORM, basis: undefined };

/** The words of the part of the form that is drafts for the Product Owner: what a draft about earlier details says and offers. */
const CHANGED_TITLE = 'The details changed after you began this call';
const CHANGE_NAMES: Readonly<Record<DetailChange['what'], string>> = {
  number: 'The number',
  place: 'The place',
  landmark: 'The landmark',
  day: 'The promised day',
};
const changeText = (change: DetailChange): string =>
  change.what === 'landmark'
    ? `The landmark was ${change.then === '' ? 'not given' : change.then} and is now ${change.now === '' ? 'not given' : change.now}. The address is the same.`
    : `${CHANGE_NAMES[change.what]} was ${change.then} and is now ${change.now}.`;
const NEW_CALL = 'Start a new call about the details as they are now';
const EARLIER_CALL = 'Record what I typed as a call about the earlier details';
/** What a call whose first answer never came is told when the second says it was kept as history: said before the refusal's own words, and not "you can try again". */
const KEPT_AFTER_LOST_ANSWER = 'The first answer to this call did not arrive.';

const errorOf = (
  errors: CallErrors,
  field: CallField,
): { error: string } | Record<string, never> => {
  const message = errors[field];
  return message === undefined ? {} : { error: message };
};

/** Who agreed to the place: the recipient, or a receiver the recipient named earlier (Batch 13, B1). Someone else who answered agrees to nothing, and the form says what to record instead. */
function SpeakerChoice({
  form,
  receivers,
  change,
  error,
  answerer = false,
}: {
  readonly form: CallForm;
  readonly receivers: CallReceivers;
  readonly change: (patch: Partial<CallForm>) => void;
  /** The choice is of who answered a call that agreed nothing (the independent review of PR #158, finding 3), not of who agreed. */
  readonly answerer?: boolean;
  /** The receiver chosen is no longer one of the parcel's: what is wrong, said where the choice is made. */
  readonly error?: string;
}) {
  if (receivers.status === 'pending') {
    return <p className="dispatch-call__facts">{CALL_WORDS.agreed.receiversLoading}</p>;
  }
  if (receivers.status === 'error') {
    return (
      <Alert
        variant="danger"
        action={
          // What is to be corrected is to read them again: the focus of a call that cannot be sent for this comes here.
          <Button
            type="button"
            variant="secondary"
            onClick={receivers.refetch}
            {...(error === undefined ? {} : { 'data-correction': 'true' })}
          >
            {CALL_WORDS.agreed.tryAgain}
          </Button>
        }
      >
        <p>{CALL_WORDS.agreed.receiversFailed}</p>
        {error === undefined ? null : <p>{error}</p>}
      </Alert>
    );
  }
  // Nobody to choose: unless a receiver was chosen and is gone, which is told and can be undone by choosing the recipient again.
  if (receivers.list.length === 0 && form.speakerId === null) {
    return answerer ? null : (
      <p className="dispatch-call__facts">{CALL_WORDS.agreed.someoneElse}</p>
    );
  }
  const choices = receiverChoicesOf(receivers.list);
  return (
    <>
      <RadioGroup
        legend={answerer ? CALL_WORDS.agreed.answererLegend : CALL_WORDS.agreed.speakerLegend}
        name="speaker"
        value={form.speakerId ?? 'RECIPIENT'}
        onChange={(value) => {
          change({ speakerId: value === 'RECIPIENT' ? null : value });
        }}
        options={[
          { value: 'RECIPIENT', label: CALL_WORDS.agreed.recipient },
          // A receiver that reads like another cannot be chosen by a label that chooses nobody: it is chosen under “Other contacts”, beside its number (the independent review of PR #158, finding 2).
          ...choices.map((each) =>
            each.unresolved
              ? {
                  value: each.id,
                  label: each.label,
                  help: CALL_WORDS.agreed.receiverChooseInContacts,
                  disabled: true,
                }
              : { value: each.id, label: each.label },
          ),
        ]}
        {...(choices.some((each) => each.unresolved)
          ? { help: CALL_WORDS.agreed.receiversCheck }
          : answerer
            ? { help: CALL_WORDS.agreed.answererHelp }
            : {})}
        {...(error === undefined ? {} : { error })}
      />
      {answerer ? null : <p className="dispatch-call__facts">{CALL_WORDS.agreed.someoneElse}</p>}
    </>
  );
}

/**
 * What was agreed on the call besides the place: who agreed to the place, a receiver the recipient named (a name and a number: the parcel's designated receiver, never the recipient's own number), the amount they
 * agreed to pay, and, where a place was given, whether the route of the day can reach it. Filled in only for what was agreed: **an address alone is a request, never an agreement**, and **a quote is not a consent**: an
 * amount is sent only with the recipient's yes (Batch 13, B2). **A receiver the recipient named agrees to the place and to nothing else**, so while one is chosen the fields for naming another receiver and for an
 * amount are not drawn (what was typed in them is kept, held, for the recipient's own agreement).
 */
function AgreedFields({
  form,
  errors,
  withRoute,
  withSpeaker,
  withDay,
  receivers,
  change,
  onReview,
}: {
  readonly form: CallForm;
  readonly errors: CallErrors;
  /** The route can be told reached only where a place was given. */
  readonly withRoute: boolean;
  /** Who agreed is asked wherever a place or a day was asked for (Batch 14, item 02), not only where a place was typed. */
  readonly withSpeaker: boolean;
  /** The call asks for a new day: a receiver who speaks for it is told what a receiver may give (a day the ordinary rule accepts, never an amount). */
  readonly withDay: boolean;
  readonly receivers: CallReceivers;
  readonly change: (patch: Partial<CallForm>) => void;
  /** The officer says the amount and the receiver they entered still apply. */
  readonly onReview: () => void;
}) {
  const routeRemoved = withRoute && form.routeCleared;
  const held = form.amountUnreviewed || form.receiverUnreviewed;
  const receiverSpeaks = withSpeaker && form.speakerId !== null;
  // The receiver chosen is no longer one of the parcel's (ended, or the contacts changed since it was chosen), or now reads like another: said where the choice is made, before anything is sent.
  const speakerProblem = withSpeaker
    ? speakerProblemOf(form.speakerId, receivers.status, receivers.list, form.receiverChecked)
    : undefined;
  // (A receiver that reads like another is chosen where its number is read, under “Other contacts”: `selection`, the independent review of PR #158, finding 2.)
  // Judged as the receivers read now, at every drawing and never kept: a problem that reading them again has mended goes with it.
  // The choice itself is faulty where the receiver is gone or the read failed; a receiver that is not yet checked is told at the check, which is where it is mended.
  const speakerError =
    speakerProblem === undefined || speakerProblem === 'unchecked'
      ? undefined
      : SPEAKER_PROBLEM_WORDS[speakerProblem];
  const figure = pesewasOf(form.amountTold);
  return (
    <>
      {routeRemoved || held ? (
        // What the officer entered was about the place, the day and the answer as they were: said plainly, and the one thing to do about what is held is on it.
        <Alert
          variant="danger"
          title={CALL_WORDS.review.title}
          announce
          {...(held
            ? {
                action: (
                  <Button type="button" variant="secondary" onClick={onReview}>
                    {CALL_WORDS.review.stillApplies}
                  </Button>
                ),
              }
            : {})}
        >
          {routeRemoved ? <p>{CALL_WORDS.review.routeRemoved}</p> : null}
          {form.amountUnreviewed ? <p>{CALL_WORDS.review.amountHeld}</p> : null}
          {form.receiverUnreviewed ? <p>{CALL_WORDS.review.receiverHeld}</p> : null}
        </Alert>
      ) : null}
      {withSpeaker ? (
        <SpeakerChoice
          form={form}
          receivers={receivers}
          change={change}
          {...(speakerError === undefined ? {} : { error: speakerError })}
        />
      ) : null}
      {speakerProblem === 'unchecked' ? (
        <Alert variant="danger" data-correction="true">
          {SPEAKER_PROBLEM_WORDS.unchecked}
        </Alert>
      ) : null}
      {receiverSpeaks ? (
        <p className="dispatch-call__facts">
          {withDay ? CALL_WORDS.agreed.receiverDayHelp : CALL_WORDS.agreed.receiverHelp}
        </p>
      ) : (
        <>
          <Field label="A receiver named on the call: name" {...errorOf(errors, 'receiverName')}>
            <Input
              name="receiver-name"
              value={form.receiverName}
              maxLength={120}
              onChange={(event) => {
                change({ receiverName: event.target.value });
              }}
            />
          </Field>
          <Field label="A receiver named on the call: number" {...errorOf(errors, 'receiverPhone')}>
            <Input
              name="receiver-phone"
              inputMode="tel"
              autoComplete="off"
              value={form.receiverPhone}
              maxLength={32}
              onChange={(event) => {
                change({ receiverPhone: event.target.value });
              }}
            />
          </Field>
          <Field
            label="The amount the recipient was told, in cedis"
            {...errorOf(errors, 'amountTold')}
          >
            <Input
              name="amount-told"
              inputMode="decimal"
              value={form.amountTold}
              maxLength={10}
              onChange={(event) => {
                change({ amountTold: event.target.value });
              }}
            />
          </Field>
          {figure !== undefined && !form.amountUnreviewed ? (
            <RadioGroup
              legend={CALL_WORDS.agreed.amountLegend(cedisText(figure))}
              name="amount-answer"
              required
              value={form.amountAnswer}
              onChange={(value) => {
                change({ amountAnswer: value as AmountAnswer });
              }}
              options={[
                { value: 'AGREED', label: CALL_WORDS.agreed.amountYes },
                { value: 'NOT_AGREED', label: CALL_WORDS.agreed.amountNo },
              ]}
              {...errorOf(errors, 'amountAnswer')}
            />
          ) : null}
        </>
      )}
      {withRoute ? (
        <Checkbox
          name="route-workable"
          label="The place they agreed can be reached on the day’s route"
          checked={form.routeWorkable}
          onChange={(event) => {
            change({ routeWorkable: event.target.checked });
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The call of the record (SLICE-002, E2; R2): who is calling, the delivery day's own requirement, and the form that records the call. **Four outcomes and a call that agreed nothing, none first.** A call
 * names the version of the facts it began about (`contact_version`): **a draft is bound to it when the call is started or taken over** (even with nothing typed yet), and at its first change for a call
 * nobody started, and is sent under it whatever the page reads afterwards, so that an answer about one number is never sent as an answer about another. When the record has moved to another version under a
 * draft, the form says what changed, **keeps what was typed** and offers two acts and no other way to send it (one, when nothing was typed): a new call about the details as they are (nothing typed is carried
 * over), or the draft recorded as a call about the earlier details (the server keeps it as history and refuses it, and the draft is then cleared). The call is sent once under one key, and a lost answer is
 * sent again under the same key and unchanged, and never made twice. A change of place the recipient settled goes in the one call with its agreement, and whether the agreement settles it is the server's;
 * **what the recipient settled is about the place, the day and the answer it was said for**, so a change of any of them takes the route tick away and holds the amount and the receiver as typed until
 * the officer has looked at them (`changeCallForm`). **Nothing here offers a delivery time:** what is recorded is the day, the place or the receiver that was agreed, and a parcel for which no
 * arrangement works stays held (the choice *No arrangement agreed*), which is neither a refusal nor a missed call.
 */
export function CallSection({
  record,
  canWork,
  reasons,
  receivers,
  selection = null,
  onSpeaker,
  onRecorded,
  onReload,
}: {
  readonly record: ConfirmationRecordView;
  /** The session holds the key of the calls: without it the section is a reading only. */
  readonly canWork: boolean;
  readonly reasons: CallReasons;
  /** The receivers the recipient named earlier, who may be named as the one who agreed to a place. */
  readonly receivers: CallReceivers;
  /**
   * **A receiver chosen under “Other contacts”** (the independent review of PR #158, finding 2): the contact's own identifier, asked by the action beside its number, and the turn it was asked (so that asking for the
   * same receiver again is asked again). Never a position in a list and never a label, which two receivers may share.
   */
  readonly selection?: ReceiverSelection | null;
  /** What this section tells the contacts beside it: whether the call, as the officer says it went, asks who agreed, and the receiver chosen. */
  readonly onSpeaker?: (state: SpeakerState) => void;
  readonly onRecorded: (record: ConfirmationRecordView) => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  // A call the officer already holds when the page opens (begun on another page) is a call that began: it is bound to the details this page opened on.
  const [draft, setDraft] = useState<Draft>(() =>
    record.current_caller?.mine === true
      ? { form: EMPTY_CALL_FORM, basis: callBasisOf(record) }
      : EMPTY_DRAFT,
  );
  const { form, basis } = draft;
  const [errors, setErrors] = useState<CallErrors>({});
  const [done, setDone] = useState(false);
  const [claiming, setClaiming] = useState<'idle' | 'sending' | 'failed'>('idle');
  const [claimWords, setClaimWords] = useState<string | undefined>(undefined);
  /** The question of a takeover is open, and **the details the officer saw when they asked to take the call over**: what the call is about once it is taken, whatever the page reads meanwhile. */
  const [takingOver, setTakingOver] = useState<CallBasis | undefined>(undefined);
  const [freshCalls, setFreshCalls] = useState(0);
  /** How many times the call was pressed and could not be sent for what is wrong on the form: the focus goes to the first thing to correct each time. */
  const [pressedWithErrors, setPressedWithErrors] = useState(0);
  const formElement = useRef<HTMLFormElement>(null);

  /** The draft is spent: the server has it as a call kept as history, so there is nothing left to send. */
  function consumeDraft(): void {
    setDraft(EMPTY_DRAFT);
    setErrors({});
  }

  const command = useConfirmedCommand<AttemptCommand, ConfirmationRecordView>({
    send: (sent, key) => recordConfirmationAttempt(client, record.order_id, sent.body, key),
    onDone: (next) => {
      setDraft(EMPTY_DRAFT);
      setErrors({});
      setDone(true);
      onRecorded(next);
    },
    onRefused: (problem) => {
      // The server kept the call as history, because the details had changed under it: it is recorded and counts for nothing, so there is nothing left to send. Any other refusal leaves the draft as it is.
      if (problem.rule === 'contact_superseded') consumeDraft();
    },
    onReload,
    retryable: true,
    operation: 'recordConfirmationAttempt',
  });

  /**
   * The same answer to the **retry of a lost answer** is told in the phase of an outcome still in doubt, where no refusal is told as it arrives (`onRefused`): the command stays unresolved, because a
   * later refusal never says what became of the first attempt. The server has answered about this very call all the same, so the draft is spent whatever the phase, and what is left is to look at the
   * record. The state is adjusted while rendering, as `ShellChrome` does for a failure that arrives, so that no frame draws the spent draft beside its answer.
   */
  const supersededKept = command.problem?.rule === 'contact_superseded';
  const [supersededTold, setSupersededTold] = useState(false);
  if (supersededKept !== supersededTold) {
    setSupersededTold(supersededKept);
    if (supersededKept) consumeDraft();
  }

  // What the officer typed stays while the record is read again; the explanation of a recorded call goes once they start another.
  useEffect(() => {
    if (command.phase === 'refused')
      formElement.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [command.phase]);
  // A call pressed with something wrong on the form is not sent, and the focus goes to the first thing to correct, never to the button that was pressed or to nothing that is drawn.
  useEffect(() => {
    if (pressedWithErrors > 0) {
      formElement.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-correction="true"]')
        ?.focus();
    }
  }, [pressedWithErrors]);
  // A new call begun from the warning has no button left to hold the focus: it goes to the first thing to answer.
  useEffect(() => {
    if (freshCalls > 0) {
      formElement.current?.querySelector<HTMLElement>('input[type="radio"]')?.focus();
    }
  }, [freshCalls]);

  /** What the section offers this session: a reading only, the words of a refusal, or the call (`record-offers.ts`: the one place it is decided). */
  const offer = callOfferOf(record, canWork);
  const caller = record.current_caller;
  const holdsIt = caller?.mine === true;
  const heldByAnother = caller !== null && !caller.mine;
  const day = record.delivery_day;
  const outcome = form.outcome;
  const needsReasons = outcome === 'unreachable';
  /** The record has moved to another version since the draft began: what was typed is about details that are no longer the parcel's. */
  const stale = draftIsStale(basis, record);
  /** Something was chosen or typed: a call that began with nothing in it has nothing to record as a call about the earlier details. */
  const typed = !isEmptyCallForm(form);
  const changes = basis !== undefined && stale ? detailsChangedSince(basis, record) : [];
  /** The two acts of the warning: not while a call is on its way or its answer is in doubt, and not before a conflict has been read again. */
  const canChoose = stale && !command.locked && command.phase !== 'conflict';
  /** The server has just said the record is not as the page read it: no call is begun on the page as it is until it is read again. */
  const mustReadFirst = command.phase === 'conflict' && basis === undefined;
  /** The place the recipient gave has an address, so that the route can be told reached. */
  const hasPlace = form.addressText.trim() !== '';

  function change(patch: Partial<CallForm>): void {
    setDone(false);
    setErrors({});
    setDraft((current) => {
      const next = changeCallForm(current.form, patch);
      // A call nobody started is bound at its first change to the details of the record as it reads now; a call that began, or has changed, keeps the binding it has.
      return { form: next, basis: current.basis ?? callBasisOf(record) };
    });
  }

  /** The call, as the officer says it went, asks who agreed to a place or a day, and the form is open: where a receiver can be chosen. */
  const asksWho = (offer === 'open' || offer === 'follow-up') && outcomeNamesAReceiver(outcome);
  const chosenSpeaker = asksWho ? form.speakerId : null;
  // Who answered a call that agreed nothing: a receiver that is no longer one of the parcel's, not read or now alike another is told where the choice is made, and nothing is sent until it is chosen again.
  const answererProblem =
    outcome === 'no_arrangement'
      ? speakerProblemOf(form.speakerId, receivers.status, receivers.list, form.receiverChecked)
      : undefined;
  const answererError =
    answererProblem === undefined ? undefined : SPEAKER_PROBLEM_WORDS[answererProblem];
  // The contacts beside this section are told whether a receiver may be chosen there, and which is.
  useEffect(() => {
    onSpeaker?.({ asks: asksWho, chosen: chosenSpeaker });
  }, [asksWho, chosenSpeaker, onSpeaker]);
  // A receiver chosen under “Other contacts” is the contact asked for, by its identifier: the officer read its number beside the action, which is the check. Each asking is taken once, as the state is adjusted while
  // rendering (the pattern `ShellChrome` uses): the asking moves, and the form answers it in the turn that draws it, so that no frame draws the earlier choice beside it.
  const [takenTurn, setTakenTurn] = useState(0);
  if (selection !== null && selection.turn !== takenTurn) {
    setTakenTurn(selection.turn);
    if (asksWho) change({ speakerId: selection.id, receiverChecked: selection.id });
  }

  /** The officer says what they entered for the amount and the receiver still applies to the place, the day and the answer as they are now. */
  function reviewEvidence(): void {
    setErrors({});
    setDraft((current) => ({ ...current, form: reviewCallEvidence(current.form) }));
  }

  /**
   * **The call began** (it was started, or taken over): it is about **the details the officer saw when they pressed the act that started it** (`seen`, taken in that press), never the ones the record
   * reads when the answer arrives, which a read made meanwhile may have changed: the officer decided to call about the first, and an answer about one number is never recorded as one about another. It is
   * bound to them before anything is typed, and when the record now reads otherwise the page says what changed and offers a new call about the details as they are now (`draftIsStale`). A call with
   * something typed in it is already bound and is left as it is, and a call that nobody started binds at its first change instead.
   */
  function begin(seen: CallBasis): void {
    setDraft((current) =>
      isEmptyCallForm(current.form) ? { form: EMPTY_CALL_FORM, basis: seen } : current,
    );
  }

  /** The draft as it stands, under the version it began about: **the one place a call is built**, so that nothing sends a draft under another. */
  function send(): void {
    // Revalidated against the receivers as they are read now: a receiver ended or removed since it was chosen speaks for nothing, and nothing is sent until the officer chooses again (the server refuses it as well). Only a call that asks who agreed is held to it: a receiver let go with the answer is no choice at all.
    const speakerProblem = outcomeNamesAReceiver(form.outcome)
      ? speakerProblemOf(form.speakerId, receivers.status, receivers.list, form.receiverChecked)
      : undefined;
    if (speakerProblem !== undefined) {
      // It is told where the choice is made, from the receivers as they read now (`AgreedFields`), and the focus goes there.
      setErrors({});
      setPressedWithErrors((count) => count + 1);
      return;
    }
    const built = buildAttempt(form, basis?.version ?? record.contact_version, reasons.reasons);
    if ('errors' in built) {
      setErrors(built.errors);
      setPressedWithErrors((count) => count + 1);
      return;
    }
    setErrors({});
    void command.submit({ body: built.body });
  }

  function startNewCall(): void {
    // A new call is a call that began, about the details as they are now.
    setDraft({ form: EMPTY_CALL_FORM, basis: callBasisOf(record) });
    setErrors({});
    setDone(false);
    command.dismiss();
    setFreshCalls((count) => count + 1);
  }

  async function claim(): Promise<void> {
    // The details on the page as the officer presses: taken before anything is awaited. A claim that fails binds nothing, and a start pressed again is a new act with its own details.
    const seen = callBasisOf(record);
    setClaiming('sending');
    setClaimWords(undefined);
    try {
      await claimRecipientCall(client, record.order_id, false);
      setClaiming('idle');
      begin(seen);
      await onReload();
    } catch (error) {
      setClaiming('failed');
      setClaimWords(problemOf(error, { operation: 'claimRecipientCall' }).message);
    }
  }

  const recordedAlert = done ? (
    <Alert variant="success">
      The call is recorded. The parcel reads as the server now has it.
    </Alert>
  ) : null;

  return (
    <Section title="The call">
      <div className="dispatch-call">
        <p className="dispatch-call__facts">
          {day === null
            ? 'This parcel is not on a run with a delivery-day call.'
            : day.call_required
              ? 'The rider still has to call on the delivery day.'
              : day.confirmed_by_rider
                ? 'The rider confirmed the parcel on the delivery day.'
                : 'The rider’s call is not required.'}
        </p>
        {day === null || (day.carry_paths.length === 0 && day.carry_holds.length === 0) ? null : (
          <p className="dispatch-call__facts">
            {day.carry_paths.length > 0
              ? `A carry is offered: ${day.carry_paths.map((path) => CARRY_PATH_WORDS[path] ?? path).join('; ')}. `
              : ''}
            {day.carry_holds.length > 0 ? `Held for: ${day.carry_holds.join(', ')}.` : ''}
          </p>
        )}
        {caller === null ? (
          <p className="dispatch-call__caller">Nobody is calling this recipient now.</p>
        ) : (
          <p className="dispatch-call__caller">{callerText(caller)}.</p>
        )}
        {record.state === 'REFUSED' ? (
          <Alert variant="danger">
            Refused: it needs the recipient’s agreement and the sender’s confirmation before it can
            be called again.
          </Alert>
        ) : null}

        {offer === 'read-only' ? (
          <p>{cannotText('dispatch.recipient_confirmation.work')} You can read this record.</p>
        ) : offer === 'refused' ? null : offer === 'agreement-follow-up' &&
          record.agreement_follow_up !== null ? (
          // A held parcel with a change that waits for the recipient's agreement: the one call the server takes, and nothing else of the form.
          <>
            {recordedAlert}
            <ReceiverDayNotice record={record} names={receivers.names} />
            <p>{CALL_WORDS.held.awaitsOffice}</p>
            <AgreementFollowUp
              record={record}
              followUp={record.agreement_follow_up}
              onRecorded={(next) => {
                setDone(true);
                onRecorded(next);
              }}
              onReload={onReload}
            />
          </>
        ) : offer === 'awaits-office' ? (
          // A held parcel that waits for the office: the call that was just recorded is told, and the words say why no form is drawn.
          <>
            {recordedAlert}
            <ReceiverDayNotice record={record} names={receivers.names} />
            <p>{CALL_WORDS.held.awaitsOffice}</p>
          </>
        ) : (
          <>
            <div className="dispatch-call__claim">
              {holdsIt ? null : (
                <Button
                  type="button"
                  variant="secondary"
                  loading={claiming === 'sending'}
                  onClick={() => {
                    // Asking to take the call over is the officer's act: the details they are looking at now are the ones the call will be about.
                    if (heldByAnother) setTakingOver(callBasisOf(record));
                    else void claim();
                  }}
                >
                  {heldByAnother ? 'Take the call over' : 'Start the call'}
                </Button>
              )}
              {claimWords === undefined ? null : <Alert variant="danger">{claimWords}</Alert>}
            </div>
            {recordedAlert}
            {stale ? (
              <Alert
                variant="danger"
                title={CHANGED_TITLE}
                announce
                {...(canChoose
                  ? {
                      action: (
                        <div className="dispatch-call__recovery">
                          <Button type="button" onClick={startNewCall}>
                            {NEW_CALL}
                          </Button>
                          {typed ? (
                            <Button type="button" variant="secondary" onClick={send}>
                              {EARLIER_CALL}
                            </Button>
                          ) : null}
                        </div>
                      ),
                    }
                  : {})}
              >
                <p>
                  {typed
                    ? 'What you typed is about the earlier details, not the ones on the record now.'
                    : CALL_WORDS.begun.about}
                </p>
                {changes.length === 0 ? (
                  <p>Another detail of the parcel changed.</p>
                ) : (
                  <ul>
                    {changes.map((each) => (
                      <li key={each.what}>{changeText(each)}</li>
                    ))}
                  </ul>
                )}
                {canChoose ? (
                  <p>
                    {typed
                      ? 'A new call clears what you typed. Recorded as a call about the earlier details, it is kept as history and counts for nothing.'
                      : CALL_WORDS.begun.newCall}
                  </p>
                ) : null}
              </Alert>
            ) : null}
            {offer === 'follow-up' ? (
              <p className="dispatch-call__facts">{CALL_WORDS.held.followUp}</p>
            ) : null}
            <form
              ref={formElement}
              noValidate
              aria-busy={command.phase === 'sending' ? true : undefined}
              onSubmit={(event) => {
                event.preventDefault();
                // A draft about earlier details is sent only by the second act of its warning, never by the form.
                if (command.locked || stale) return;
                send();
              }}
            >
              <RadioGroup
                legend="How did the call go?"
                name="outcome"
                required
                value={form.outcome}
                disabled={command.locked || mustReadFirst}
                onChange={(value) => {
                  change({ outcome: value as CallChoice });
                }}
                options={CALL_CHOICES.map((each) =>
                  each === 'no_arrangement'
                    ? {
                        value: each,
                        label: CALL_WORDS.noArrangement.label,
                        help: CALL_WORDS.noArrangement.help,
                      }
                    : { value: each, label: OUTCOME_WORDS[each] },
                )}
                {...errorOf(errors, 'outcome')}
              />

              {needsReasons ? (
                <>
                  {reasons.status === 'error' ? (
                    <Alert
                      variant="danger"
                      action={
                        <Button type="button" variant="secondary" onClick={reasons.refetch}>
                          Try again
                        </Button>
                      }
                    >
                      {
                        problemOf(reasons.error, {
                          operation: 'listReasonDefinitions',
                          context: 'call',
                        }).message
                      }
                    </Alert>
                  ) : (
                    <Field
                      label="Why it did not get through"
                      required
                      {...errorOf(errors, 'reason')}
                    >
                      <Select
                        name="reason"
                        value={form.reason}
                        disabled={command.locked || reasons.status === 'pending'}
                        onChange={(event) => {
                          change({ reason: event.target.value });
                        }}
                      >
                        <option value="">
                          {reasons.status === 'pending'
                            ? 'Loading the reasons…'
                            : 'Choose a reason'}
                        </option>
                        {reasons.reasons.map((reason) => (
                          <option key={reason.code} value={reason.code}>
                            {reason.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                </>
              ) : null}

              {outcome === 'reschedule' ? (
                <Field
                  label="The day they asked for"
                  help="A day, not a time: Melarc offers no delivery time."
                  required
                  {...errorOf(errors, 'requestedDate')}
                >
                  <DatePicker
                    value={form.requestedDate}
                    minValue={todayText()}
                    isDisabled={command.locked}
                    onChange={(value) => {
                      change({ requestedDate: value });
                    }}
                  />
                </Field>
              ) : null}

              {outcome === 'address_correction' || outcome === 'reschedule' ? (
                <>
                  <Field
                    label={
                      outcome === 'reschedule'
                        ? 'The new place, if they gave one'
                        : 'The address they gave'
                    }
                    required={outcome === 'address_correction'}
                    {...errorOf(errors, 'address')}
                  >
                    <Input
                      name="address"
                      value={form.addressText}
                      maxLength={300}
                      disabled={command.locked}
                      onChange={(event) => {
                        change({ addressText: event.target.value });
                      }}
                    />
                  </Field>
                  <Field label="A landmark">
                    <Input
                      name="landmark"
                      value={form.landmark}
                      maxLength={200}
                      disabled={command.locked}
                      onChange={(event) => {
                        change({ landmark: event.target.value });
                      }}
                    />
                  </Field>
                  <fieldset className="dispatch-call__agreed" disabled={command.locked}>
                    <legend>What was agreed, if anything more</legend>
                    <p className="dispatch-call__facts">
                      Fill in only what the recipient agreed on this call. An address on its own is
                      a request and changes nothing yet.
                    </p>
                    <AgreedFields
                      form={form}
                      errors={errors}
                      withRoute={outcome === 'address_correction' || hasPlace}
                      withSpeaker
                      withDay={outcome === 'reschedule'}
                      receivers={receivers}
                      change={change}
                      onReview={reviewEvidence}
                    />
                  </fieldset>
                </>
              ) : null}

              {outcome === 'confirmed' ? (
                <fieldset className="dispatch-call__agreed" disabled={command.locked}>
                  <legend>What was agreed, if more than yes</legend>
                  <p className="dispatch-call__facts">
                    If the recipient gave a different place, choose “
                    {OUTCOME_WORDS.address_correction}” instead: a confirmed call does not change
                    the place.
                  </p>
                  <Field
                    label="Where it may be left, or who receives it"
                    help="For example: the shop at the corner, or the office reception."
                  >
                    <Input
                      name="place"
                      value={form.refinedPlace}
                      maxLength={300}
                      onChange={(event) => {
                        change({ refinedPlace: event.target.value });
                      }}
                    />
                  </Field>
                  <AgreedFields
                    form={form}
                    errors={errors}
                    withRoute={false}
                    withSpeaker={false}
                    withDay={false}
                    receivers={receivers}
                    change={change}
                    onReview={reviewEvidence}
                  />
                </fieldset>
              ) : null}

              {outcome === 'no_arrangement' ? (
                <fieldset className="dispatch-call__agreed" disabled={command.locked}>
                  <SpeakerChoice
                    form={form}
                    receivers={receivers}
                    change={change}
                    answerer
                    {...(answererError === undefined ? {} : { error: answererError })}
                  />
                </fieldset>
              ) : null}

              {outcome === null ? null : (
                <Field
                  label={needsReasons ? 'Note (some reasons need one)' : 'Note'}
                  help="Leave out email addresses and telephone numbers."
                  required={outcome === 'no_arrangement'}
                  {...errorOf(errors, 'note')}
                >
                  <Textarea
                    name="note"
                    rows={3}
                    maxLength={1000}
                    value={form.note}
                    disabled={command.locked}
                    onChange={(event) => {
                      change({ note: event.target.value });
                    }}
                  />
                </Field>
              )}

              <CommandOutcomeNotice
                command={command}
                unknownText={supersededKept ? KEPT_AFTER_LOST_ANSWER : undefined}
              />
              {command.phase === 'unknown' ? (
                <div className="dispatch-call__recovery">
                  <Button
                    type="button"
                    variant="secondary"
                    data-recovery
                    onClick={command.checkRecord}
                  >
                    Check the record
                  </Button>
                  {/* A call kept as history is answered: sending it again would only ask for it to be kept twice. */}
                  {command.canRetry && !supersededKept ? (
                    <Button
                      type="button"
                      onClick={() => {
                        void command.retry();
                      }}
                    >
                      Try again
                    </Button>
                  ) : null}
                </div>
              ) : command.phase === 'conflict' ? (
                <div className="dispatch-call__recovery">
                  <Button type="button" data-recovery onClick={command.checkRecord}>
                    Read the record again
                  </Button>
                </div>
              ) : stale && command.phase !== 'sending' ? null : (
                <Button
                  type="submit"
                  loading={command.phase === 'sending'}
                  disabled={outcome === null || (needsReasons && reasons.status !== 'success')}
                >
                  Record the call
                </Button>
              )}
            </form>
          </>
        )}
      </div>
      {takingOver === undefined ? null : (
        <ConfirmationDialog<void>
          open
          title="Take this call over?"
          consequence={
            <p>
              {caller === null
                ? 'Someone else is calling this recipient.'
                : `${callerText(caller)}. Taking the call over does not replace the rider’s call on the delivery day: it only tells them you are calling.`}
            </p>
          }
          confirmLabel="Take the call over"
          operation="claimRecipientCall"
          retryable
          send={async () => {
            await claimRecipientCall(client, record.order_id, true);
          }}
          onDone={() => {
            // The details of the press that asked, kept with the question while it is open: a retry of a lost answer repeats the same act, and a read that landed behind the question is a later read.
            setTakingOver(undefined);
            begin(takingOver);
            void onReload();
          }}
          onCancel={() => {
            setTakingOver(undefined);
          }}
          onReload={onReload}
        />
      )}
    </Section>
  );
}
