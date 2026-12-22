import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { Section } from './Section';
import { ReadState, type ReadQuery } from '../../../../components/ui/read-state/ReadState';
import { Select } from '../../../../components/ui/select/Select';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  correctOrderRecipient,
  recordContactInstruction,
  type ContactInstructionBody,
} from '../../../../platform/dispatch/confirmation-commands';
import {
  INSTRUCTION_KINDS,
  type ContactExceptionView,
  type SenderInstructionView,
} from '../../../../platform/dispatch/confirmation-shape';
import { useOrderToCorrect } from '../../../../platform/dispatch/use-confirmation-queries';
import { cannotText } from '../../../../platform/problem/capability-words';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { formatInstant } from '../../../../platform/time/format-time';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import {
  channelText,
  INSTRUCTION_KIND_WORDS,
  INSTRUCTION_SOURCE_WORDS,
  NOTICE_NEXT_ACTION_WORDS,
  NOTICE_OUTCOME_WORDS,
  PORTAL_ACCESS_WORDS,
} from '../dispatch-presentation';

const SOURCES = ['WHATSAPP', 'TELEPHONE', 'SMS_REPLY'] as const;

/** A corrected number the sender gave and nobody has applied: the one step that needs the order's version and its own key. The number is held in memory for this step and nowhere else. */
interface PendingNumber {
  readonly instructionId: string;
  readonly number: string;
  readonly name: string | null;
}

function ApplyDialog({
  orderId,
  pending,
  onDone,
  onCancel,
  onReload,
}: {
  readonly orderId: string;
  readonly pending: PendingNumber;
  readonly onDone: () => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const order = useOrderToCorrect(orderId, true);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const version = order.data?.etag;
  return (
    <ActDialog<{ readonly note: string; readonly version: string }, void>
      open
      title="Apply the corrected number?"
      consequence={
        <>
          <p>
            The order’s recipient number becomes the one the sender gave.{' '}
            <strong>The recipient is then called again on the new number</strong>: what was
            confirmed on the old number no longer counts, and the new number is not trusted until a
            call reaches it. The old number and this answer stay in the history.
          </p>
          {order.isError ? (
            <Alert variant="danger">
              {problemOf(order.error, { operation: 'getOrder', context: 'correction' }).message}
            </Alert>
          ) : order.isPending ? (
            <p>Reading the order…</p>
          ) : null}
        </>
      }
      confirmLabel="Apply the number"
      operation="correctOrderRecipient"
      retryable
      build={() => {
        const said = note.trim();
        if (said === '') {
          setError('Write why the number is changed.');
          return undefined;
        }
        if (version === undefined) {
          setError('The order has not been read yet. Wait, or try again.');
          return undefined;
        }
        return { note: said, version };
      }}
      send={(command, key) =>
        correctOrderRecipient(
          client,
          orderId,
          command.version,
          {
            note: command.note,
            instruction_id: pending.instructionId,
            recipient: {
              phone: pending.number,
              ...(pending.name === null ? {} : { name: pending.name }),
            },
          },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={() => {
        void order.refetch();
        return onReload();
      }}
    >
      <p>
        Number the sender gave: <strong>{pending.number}</strong>
      </p>
      <Field label="Why the number is changed" required {...(error === undefined ? {} : { error })}>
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

/**
 * What the sender has said and what became of the notices to them (SLICE-002, E2; R2 with R6 folded in): **the sender's answer by WhatsApp, a call or a text is recorded here, reviewed, and applied only by the
 * officer who may change the order.** Each notice says what it did on each channel, never that a message arrived when it was only accepted, and what the officer does next; **there is no resend**, because
 * no operation sends a notice again. Reading it needs one key, recording the answer another and applying a corrected number two more (the order's price read, for its version, and the right to change
 * an order's recipient): a session that holds only some of them is offered only what it may do, and nothing is widened.
 */
export function SenderSection({
  orderId,
  exception,
  canRead,
  canWork,
  canApply,
  onChanged,
}: {
  readonly orderId: string;
  readonly exception: ReadQuery<ContactExceptionView>;
  /** The key that reads the exception (`delivery.read`): without it the section says so and still offers the answer. */
  readonly canRead: boolean;
  readonly canWork: boolean;
  /** The two keys that apply a number: the price read and the order's change. */
  readonly canApply: boolean;
  readonly onChanged: () => unknown;
}) {
  const client = useApiClient();
  const [recording, setRecording] = useState(false);
  const [applying, setApplying] = useState<PendingNumber | null>(null);
  const [recorded, setRecorded] = useState<PendingNumber | null>(null);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [source, setSource] = useState<(typeof SOURCES)[number] | ''>('');
  const [kind, setKind] = useState<(typeof INSTRUCTION_KINDS)[number] | ''>('');
  const [from, setFrom] = useState('');
  const [number, setNumber] = useState('');
  const [contactName, setContactName] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{
    source?: string;
    kind?: string;
    from?: string;
    number?: string;
  }>({});
  const carriesNumber =
    kind === 'CORRECTED_NUMBER' || kind === 'ALTERNATIVE_CONTACT' || kind === 'DIRECTIONS_HELPER';

  const applyButton = (pending: PendingNumber) =>
    canApply ? (
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setApplying(pending);
        }}
      >
        Review and apply the number
      </Button>
    ) : (
      <p>{cannotText('hub.intake.itemize', 'apply a corrected number to an order')}</p>
    );

  return (
    <Section
      title="The sender"
      {...(canWork
        ? {
            action: (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setRecording(true);
                }}
              >
                Record the sender’s answer
              </Button>
            ),
          }
        : {})}
    >
      {said === undefined ? null : <Alert variant="success">{said}</Alert>}
      {recorded === null ? null : (
        <div className="dispatch-pending">
          <p>The sender gave a corrected number. It changes nothing until it is applied.</p>
          {applyButton(recorded)}
        </div>
      )}
      {!canRead ? (
        <p>{cannotText('delivery.read')} You can still record what the sender says.</p>
      ) : (
        <ReadState<ContactExceptionView>
          query={exception}
          operation="getOrderContactException"
          permission="delivery.read"
          capability="see the calls to recipients"
          loadingLabel="Loading what the sender was told…"
          isEmpty={(view) =>
            view.instructions.length === 0 && view.notices.length === 0 && view.hold === null
          }
          empty={
            <p>The sender has not been told anything about this parcel, and has said nothing.</p>
          }
        >
          {(view) => (
            <>
              {view.notices.map((notice) => (
                <div key={notice.id} className="dispatch-notice">
                  <h3>{notice.title}</h3>
                  <ul>
                    {notice.deliveries.map((delivery) => (
                      <li key={delivery.channel}>
                        {channelText(delivery.channel)}:{' '}
                        {NOTICE_OUTCOME_WORDS[delivery.outcome] ?? delivery.outcome}
                      </li>
                    ))}
                  </ul>
                  <p>{NOTICE_NEXT_ACTION_WORDS[notice.next_action]}</p>
                  <p>{PORTAL_ACCESS_WORDS[notice.portal_access]}</p>
                  {notice.current ? null : <p>A later notice replaced this one.</p>}
                </div>
              ))}
              {view.instructions.length === 0 ? null : (
                <>
                  <h3>What the sender said</h3>
                  <ul>
                    {view.instructions.map((instruction: SenderInstructionView) => (
                      <li key={instruction.id}>
                        {INSTRUCTION_KIND_WORDS[instruction.kind]}, by{' '}
                        {INSTRUCTION_SOURCE_WORDS[instruction.source]}
                        {instruction.from_name === null
                          ? ''
                          : `, from ${instruction.from_name}`},{' '}
                        {formatInstant(instruction.recorded_at) ?? instruction.recorded_at}
                        {instruction.applied_at === null
                          ? ' (not applied)'
                          : `, applied ${formatInstant(instruction.applied_at) ?? instruction.applied_at}`}
                        {canWork &&
                        instruction.kind === 'CORRECTED_NUMBER' &&
                        instruction.applied_at === null &&
                        instruction.contact_number !== null
                          ? applyButton({
                              instructionId: instruction.id,
                              number: instruction.contact_number,
                              name: instruction.contact_name,
                            })
                          : null}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </ReadState>
      )}
      {recording ? (
        <ActDialog<ContactInstructionBody, string>
          open
          title="Record what the sender said?"
          consequence={
            <p>
              It is kept with how it was given and who gave it. It changes nothing until an officer
              applies it.
            </p>
          }
          confirmLabel="Record the answer"
          operation="recordContactInstruction"
          retryable
          build={() => {
            const next: typeof errors = {};
            if (source === '') next.source = 'Choose how the sender answered.';
            if (kind === '') next.kind = 'Choose what the sender said.';
            if (from.trim() === '') next.from = 'Enter who gave the answer.';
            if (carriesNumber && kind === 'CORRECTED_NUMBER' && number.trim() === '')
              next.number = 'Enter the number the sender gave.';
            setErrors(next);
            if (source === '' || kind === '' || Object.keys(next).length > 0) return undefined;
            return {
              source,
              kind,
              from_name: from.trim(),
              ...(carriesNumber && number.trim() !== '' ? { contact_number: number.trim() } : {}),
              ...(carriesNumber && contactName.trim() !== ''
                ? { contact_name: contactName.trim() }
                : {}),
              ...(note.trim() === '' ? {} : { note: note.trim() }),
            };
          }}
          send={(command, key) => recordContactInstruction(client, orderId, command, key)}
          onDone={(instructionId) => {
            setRecording(false);
            setSaid('The sender’s answer is recorded.');
            if (kind === 'CORRECTED_NUMBER' && number.trim() !== '') {
              setRecorded({
                instructionId,
                number: number.trim(),
                name: contactName.trim() === '' ? null : contactName.trim(),
              });
            }
            setSource('');
            setKind('');
            setFrom('');
            setNumber('');
            setContactName('');
            setNote('');
            void onChanged();
          }}
          onCancel={() => {
            setRecording(false);
          }}
          onReload={onChanged}
        >
          <Field
            label="How they answered"
            required
            {...(errors.source === undefined ? {} : { error: errors.source })}
          >
            <Select
              name="source"
              value={source}
              onChange={(event) => {
                setSource(event.target.value as typeof source);
              }}
            >
              <option value="">Choose</option>
              {SOURCES.map((each) => (
                <option key={each} value={each}>
                  {INSTRUCTION_SOURCE_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="What they said"
            required
            {...(errors.kind === undefined ? {} : { error: errors.kind })}
          >
            <Select
              name="kind"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as typeof kind);
              }}
            >
              <option value="">Choose</option>
              {INSTRUCTION_KINDS.map((each) => (
                <option key={each} value={each}>
                  {INSTRUCTION_KIND_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Who gave the answer"
            required
            {...(errors.from === undefined ? {} : { error: errors.from })}
          >
            <Input
              name="from"
              value={from}
              maxLength={120}
              onChange={(event) => {
                setFrom(event.target.value);
              }}
            />
          </Field>
          {carriesNumber ? (
            <>
              <Field
                label="The number they gave"
                {...(errors.number === undefined ? {} : { error: errors.number })}
              >
                <Input
                  name="number"
                  inputMode="tel"
                  autoComplete="off"
                  value={number}
                  maxLength={32}
                  onChange={(event) => {
                    setNumber(event.target.value);
                  }}
                />
              </Field>
              <Field label="The name they gave">
                <Input
                  name="contact-name"
                  value={contactName}
                  maxLength={120}
                  onChange={(event) => {
                    setContactName(event.target.value);
                  }}
                />
              </Field>
            </>
          ) : null}
          <Field label="Note" help="Leave out email addresses and telephone numbers.">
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
      ) : null}
      {applying === null ? null : (
        <ApplyDialog
          orderId={orderId}
          pending={applying}
          onCancel={() => {
            setApplying(null);
          }}
          onReload={onChanged}
          onDone={() => {
            setApplying(null);
            setRecorded(null);
            setSaid('The corrected number is applied. The recipient will be called again on it.');
            void onChanged();
          }}
        />
      )}
    </Section>
  );
}
