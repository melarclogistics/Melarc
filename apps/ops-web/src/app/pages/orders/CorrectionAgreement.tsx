import { useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button/Button';
import { Field } from '../../../components/ui/field/Field';
import { Input } from '../../../components/ui/input/Input';
import { formatMinor } from '../../../components/ui/money/money-value';
import { Panel } from '../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { useApiClient } from '../../../platform/api/api-client';
import { maskPhoneNumbers } from '../../../platform/dispatch/mask-numbers';
import {
  recordPayerCorrectionAgreement,
  type CorrectionWithVersion,
} from '../../../platform/hub-orders/orders-commands';
import {
  AGREEMENT_CHANNELS,
  CONSENT_CHANNELS,
  type AgreementChannel,
  type ConsentChannel,
  type CorrectionView,
  type EvidenceView,
} from '../../../platform/hub-orders/orders-shape';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import { ActDialog } from '../manifests/ManifestActDialogs';

const A = WORDS.corrections.agreed;
const E = WORDS.corrections.evidence;
/** How a payer's agreement is recorded is the repricing's words, for the same act (`recordOrderTermsAgreement`): they are one thing told in one voice. */
const R = WORDS.terms.record;
const C = WORDS.terms.consent;

// ---- What the payers agreed, as the API told it -----------------------------------------------------------------------------------------------------

/** What the recipient's agreement is, in the API's own word and the amounts it gave; nothing is worked out here. */
export function AgreedLines({ correction }: { readonly correction: CorrectionView }) {
  const facts = correction.decision_facts;
  if (facts === undefined) return null;
  const recipient = facts.recipient_agreement;
  const after = correction.proposed_allocation?.recipient_minor;
  const amount = formatMinor(recipient.amount_due_minor ?? after ?? 0, 'GHS');
  return (
    <>
      <p>
        {recipient.state === 'GIVEN'
          ? A.recipient.GIVEN(amount)
          : recipient.state === 'NOT_NEEDED'
            ? A.recipient.NOT_NEEDED
            : A.recipient[recipient.state](formatMinor(after ?? 0, 'GHS'))}
      </p>
      {recipient.recorded === undefined ? null : (
        <p>
          {recipient.recorded.recorded_by_name === null
            ? A.recipient.recordedByUnknown(
                R.how[recipient.recorded.channel],
                formatInstant(recipient.recorded.recorded_at) ?? '',
              )
            : A.recipient.recordedBy(
                R.how[recipient.recorded.channel],
                recipient.recorded.recorded_by_name,
                formatInstant(recipient.recorded.recorded_at) ?? '',
              )}
        </p>
      )}
      <p>{A.vendor[facts.vendor_consent]}</p>
    </>
  );
}

/** What an approval rested on, as it stood at the decision: told only for a decision that kept it, and says so for a decision that did not. */
export function EvidenceLines({
  evidence,
  decided,
}: {
  readonly evidence: EvidenceView | undefined;
  readonly decided: boolean;
}): ReactNode {
  if (!decided) return null;
  if (evidence === undefined) return <p>{E.before}</p>;
  const { recipient_agreement: recipient, vendor_consent: vendor } = evidence;
  if (recipient === null && vendor === null) return <p>{E.nothing}</p>;
  return (
    <>
      {recipient === null ? null : (
        <p>
          {E.recipient(
            formatMinor(recipient.amount_due_minor, 'GHS'),
            [
              recipient.source === 'CALL' ? E.call : '',
              recipient.channel === undefined ? '' : R.how[recipient.channel],
              recipient.recorded_by_name === null ? '' : E.recordedBy(recipient.recorded_by_name),
              recipient.recorded_at === null ? '' : (formatInstant(recipient.recorded_at) ?? ''),
            ]
              .filter((part) => part !== '')
              .join(', '),
          )}
        </p>
      )}
      {vendor === null ? null : (
        <p>
          {E.vendor(vendor.given_by, C.channels[vendor.channel])}
          {vendor.recorded_by_name === null ? '' : ` ${E.by(vendor.recorded_by_name)}`}
        </p>
      )}
    </>
  );
}

// ---- The recipient's agreement, recorded by the officer who received it ----------------------------------------------------------------------------

/** What recording is, held with the command so that a retry after an outcome that is not known is this request again, byte for byte. */
interface RecordCommand {
  readonly channel: AgreementChannel;
  readonly amountMinor: number;
  readonly version: string;
}

/**
 * **The recipient's agreement to a correction that makes the recipient pay more, recorded by the officer who received it** (contract 5.209.0; `recordPayerCorrectionAgreement`, the key that asks for a correction),
 * beside a correction that waits and raises the recipient's own share while no agreement stands for it (the API's own word: `GIVEN` stands, `NOT_NEEDED` needs none). How it was received is asked of the officer
 * with nothing chosen for them, and is sent as it was; the amount is the one the API worked out for the recipient. It is financial consent and nothing else: no call is made and the delivery is not confirmed. The
 * officer who records it does not decide the correction (the API refuses it); nothing here works a figure out.
 */
export function RecordCorrectionAgreement({
  correction,
  version,
  reload,
  onRecorded,
}: {
  readonly correction: CorrectionView;
  readonly version: string;
  readonly reload: () => Promise<unknown>;
  readonly onRecorded: () => void;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const [channel, setChannel] = useState<AgreementChannel | ''>('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const facts = correction.decision_facts;
  if (
    me?.holds('pricing.correction.create') !== true ||
    correction.state !== 'REQUESTED' ||
    correction.proposed_allocation === null ||
    facts === undefined ||
    facts.recipient_agreement.state === 'GIVEN' ||
    facts.recipient_agreement.state === 'NOT_NEEDED'
  ) {
    return null;
  }
  const amount = correction.proposed_allocation.recipient_minor;
  return (
    <Panel title={R.title} headingLevel={3}>
      <p>
        {R.lead(
          formatMinor(correction.previous_allocation.recipient_minor, 'GHS'),
          formatMinor(amount, 'GHS'),
        )}
      </p>
      <RadioGroup
        legend={R.channelLegend}
        name="correction-agreement-channel"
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
        <ActDialog<RecordCommand, CorrectionWithVersion>
          open
          title={R.confirmTitle}
          consequence={<p>{R.confirmBody(formatMinor(amount, 'GHS'), R.how[channel])}</p>}
          confirmLabel={R.confirmYes}
          confirmVariant="primary"
          cancelLabel={R.cancel}
          size="lg"
          operation="recordPayerCorrectionAgreement"
          retryable
          build={() => ({ channel, amountMinor: amount, version })}
          send={(command, idempotencyKey) =>
            recordPayerCorrectionAgreement(
              client,
              correction.id,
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

// ---- The Vendor's consent, entered by the officer who decides --------------------------------------------------------------------------------------

/** What the officer entered for the sender's consent: how it was given and who gave it. Nothing is chosen for the officer and nothing is filled in. */
export interface ConsentEntry {
  readonly channel: ConsentChannel | '';
  readonly givenBy: string;
}
export const NO_CONSENT: ConsentEntry = { channel: '', givenBy: '' };

export interface ConsentErrors {
  readonly channel?: string;
  readonly who?: string;
}

/** What is wrong with an entry that is to be sent, or nothing: both parts are asked for, and the name is a name (a telephone number typed into it is refused, as the rest of the free text of these screens is). */
export function consentProblemsOf(entry: ConsentEntry): ConsentErrors | undefined {
  const who = entry.givenBy.trim();
  const found: ConsentErrors = {
    ...(entry.channel === '' ? { channel: C.channelRequired } : {}),
    ...(who === ''
      ? { who: C.whoRequired }
      : maskPhoneNumbers(who) === who
        ? {}
        : { who: C.whoNumber }),
  };
  return found.channel === undefined && found.who === undefined ? undefined : found;
}

/** The sender's consent, entered with the approval where the sender's own share goes up: how it was given and who gave it. */
export function ConsentFields({
  before,
  after,
  entry,
  errors,
  onChange,
}: {
  readonly before: number;
  readonly after: number;
  readonly entry: ConsentEntry;
  readonly errors: ConsentErrors;
  readonly onChange: (entry: ConsentEntry) => void;
}) {
  return (
    <div className="orders-review__block">
      <h3 className="orders-review__heading">{C.title}</h3>
      <p>{C.lead(formatMinor(before, 'GHS'), formatMinor(after, 'GHS'))}</p>
      <RadioGroup
        legend={C.channelLegend}
        name="correction-consent-channel"
        required
        size="lg"
        help={C.channelHelp}
        options={CONSENT_CHANNELS.map((channel) => ({
          value: channel,
          label: C.channels[channel],
        }))}
        value={entry.channel === '' ? null : entry.channel}
        onChange={(value) => {
          const channel = CONSENT_CHANNELS.find((each) => each === value);
          if (channel !== undefined) onChange({ ...entry, channel });
        }}
        {...(errors.channel === undefined ? {} : { error: errors.channel })}
      />
      <Field
        label={C.whoLabel}
        help={C.whoHelp}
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
