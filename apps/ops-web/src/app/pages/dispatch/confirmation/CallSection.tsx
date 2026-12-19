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
import {
  ATTEMPT_OUTCOMES,
  type AttemptOutcome,
  type ConfirmationRecordView,
} from '../../../../platform/dispatch/confirmation-shape';
import { cannotText } from '../../../../platform/problem/capability-words';
import { problemOf } from '../../../../platform/problem/problem-copy';
import type { ReasonChoice } from '../../../../platform/reasons/reason-definitions';
import { todayText } from '../../../../platform/time/format-time';
import { buildAttempt, EMPTY_CALL_FORM, type CallErrors, type CallForm } from './call-form-model';
import { callerText, CARRY_PATH_WORDS, OUTCOME_WORDS } from '../dispatch-presentation';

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
 * The call of the record (SLICE-002, E2; R2): who is calling, the delivery day's own requirement, and the form that records the call. **Four outcomes, none first.** A call names the version of the facts it
 * was about (`contact_version`, as this page read it): a call about facts that have since changed is kept by the server as history and refused, and the form keeps what was typed so that the officer reads the
 * record again, looks at the new details and calls again. The call is sent once under one key, and a lost answer is sent again under the same key and never made twice. **Nothing here offers a delivery
 * time:** what is recorded is the day, the place or the receiver that was agreed, and a parcel for which no arrangement works stays held, which is neither a refusal nor a missed call.
 */
export function CallSection({
  record,
  canWork,
  reasons,
  onRecorded,
  onReload,
}: {
  readonly record: ConfirmationRecordView;
  /** The session holds the key of the calls: without it the section is a reading only. */
  readonly canWork: boolean;
  readonly reasons: CallReasons;
  readonly onRecorded: (record: ConfirmationRecordView) => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [form, setForm] = useState<CallForm>(EMPTY_CALL_FORM);
  const [errors, setErrors] = useState<CallErrors>({});
  const [done, setDone] = useState(false);
  const [claiming, setClaiming] = useState<'idle' | 'sending' | 'failed'>('idle');
  const [claimWords, setClaimWords] = useState<string | undefined>(undefined);
  const [takingOver, setTakingOver] = useState(false);
  const formElement = useRef<HTMLFormElement>(null);

  const command = useConfirmedCommand<AttemptCommand, ConfirmationRecordView>({
    send: (sent, key) => recordConfirmationAttempt(client, record.order_id, sent.body, key),
    onDone: (next) => {
      setForm(EMPTY_CALL_FORM);
      setErrors({});
      setDone(true);
      onRecorded(next);
    },
    onReload,
    retryable: true,
    operation: 'recordConfirmationAttempt',
  });

  // What the officer typed stays while the record is read again; the explanation of a recorded call goes once they start another.
  useEffect(() => {
    if (command.phase === 'refused')
      formElement.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [command.phase]);

  const caller = record.current_caller;
  const holdsIt = caller?.mine === true;
  const heldByAnother = caller !== null && !caller.mine;
  const day = record.delivery_day;
  const outcome = form.outcome;
  const needsReasons = outcome === 'unreachable';

  function change(patch: Partial<CallForm>): void {
    setDone(false);
    setForm((current) => ({ ...current, ...patch }));
    setErrors({});
  }

  function submit(): void {
    const built = buildAttempt(form, record.contact_version, reasons.reasons);
    if ('errors' in built) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    void command.submit({ body: built.body });
  }

  async function claim(): Promise<void> {
    setClaiming('sending');
    setClaimWords(undefined);
    try {
      await claimRecipientCall(client, record.order_id, false);
      setClaiming('idle');
      await onReload();
    } catch (error) {
      setClaiming('failed');
      setClaimWords(problemOf(error, { operation: 'claimRecipientCall' }).message);
    }
  }

  const error = (field: keyof CallErrors): { error: string } | Record<string, never> =>
    errors[field] === undefined ? {} : { error: errors[field] };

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

        {!canWork ? (
          <p>{cannotText('dispatch.recipient_confirmation.work')} You can read this record.</p>
        ) : record.state === 'REFUSED' ? null : (
          <>
            <div className="dispatch-call__claim">
              {holdsIt ? null : (
                <Button
                  type="button"
                  variant="secondary"
                  loading={claiming === 'sending'}
                  onClick={() => {
                    if (heldByAnother) setTakingOver(true);
                    else void claim();
                  }}
                >
                  {heldByAnother ? 'Take the call over' : 'Start the call'}
                </Button>
              )}
              {claimWords === undefined ? null : <Alert variant="danger">{claimWords}</Alert>}
            </div>
            {done ? (
              <Alert variant="success">
                The call is recorded. The parcel reads as the server now has it.
              </Alert>
            ) : null}
            <form
              ref={formElement}
              noValidate
              aria-busy={command.phase === 'sending' ? true : undefined}
              onSubmit={(event) => {
                event.preventDefault();
                if (command.locked) return;
                submit();
              }}
            >
              <RadioGroup
                legend="How did the call go?"
                name="outcome"
                required
                value={form.outcome}
                disabled={command.locked}
                onChange={(value) => {
                  change({ outcome: value as AttemptOutcome });
                }}
                options={ATTEMPT_OUTCOMES.map((each) => ({
                  value: each,
                  label: OUTCOME_WORDS[each],
                }))}
                {...error('outcome')}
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
                    <Field label="Why it did not get through" required {...error('reason')}>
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
                  {...error('requestedDate')}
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
                    {...error('address')}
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
                </>
              ) : null}

              {outcome === 'confirmed' ? (
                <fieldset className="dispatch-call__agreed" disabled={command.locked}>
                  <legend>What was agreed, if more than yes</legend>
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
                  <Field label="A receiver named on the call: name" {...error('receiverName')}>
                    <Input
                      name="receiver-name"
                      value={form.receiverName}
                      maxLength={120}
                      onChange={(event) => {
                        change({ receiverName: event.target.value });
                      }}
                    />
                  </Field>
                  <Field label="A receiver named on the call: number" {...error('receiverPhone')}>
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
                    {...error('amountTold')}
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
                  <Checkbox
                    name="route-workable"
                    label="The place they agreed can be reached on the day’s route"
                    checked={form.routeWorkable}
                    onChange={(event) => {
                      change({ routeWorkable: event.target.checked });
                    }}
                  />
                </fieldset>
              ) : null}

              {outcome === null ? null : (
                <Field
                  label={needsReasons ? 'Note (some reasons need one)' : 'Note'}
                  help="Leave out email addresses and telephone numbers."
                  {...error('note')}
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

              <CommandOutcomeNotice command={command} />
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
                  {command.canRetry ? (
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
              ) : (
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
      {takingOver ? (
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
            setTakingOver(false);
            void onReload();
          }}
          onCancel={() => {
            setTakingOver(false);
          }}
          onReload={onReload}
        />
      ) : null}
    </Section>
  );
}
