import { useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Field } from '../../../components/ui/field/Field';
import { Input } from '../../../components/ui/input/Input';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import {
  EMPTY_ORDER_FORM,
  looksLikeGhanaNumber,
  payerProposalOf,
  problemsWith,
  valuesOf,
  type OrderField,
  type OrderFormValues,
  type PayerChoice,
} from '../../../platform/hub-orders/order-form-model';
import {
  addressOfferOf,
  correctOrderRecipient,
  readDestinationZones,
  reverseOrderArrival,
  requestOrderTermsChange,
  requestPayerCorrection,
  type CorrectionWithVersion,
  type TermsChangeWithVersion,
  type AddressOffer,
  type PayerChoiceBody,
  type RecipientCorrectionBody,
  type SavedOrderView,
} from '../../../platform/hub-orders/orders-commands';
import {
  PAYER_INTENTS,
  SPLIT_BASES,
  type OrderView,
  type ReversalView,
  type SplitBasis,
  type ZoneCandidateView,
} from '../../../platform/hub-orders/orders-shape';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { refusedFields } from './order-refusal-fields';
import './orders-pages.css';

const isBasis = (value: string): value is SplitBasis =>
  (SPLIT_BASES as readonly string[]).includes(value);

interface ReverseCommand {
  readonly note: string;
}

/**
 * A senior officer takes back a mistaken arrival (`reverseOrderArrival`, `hub.osd.adjudicate`): **corrected, never erased**. The order keeps its price and its trail and is taken back; the parcel goes back to the
 * missing list; the vendor goes back in review. **A reason in words is required** and is kept with the act, which is sent on the version of the order the page read and under a key, so that a lost answer is never a
 * second reversal and an order that changed since is told and never overwritten. The API refuses it once anything has been paid for, reserved or sent out, and says which.
 */
export function ReverseArrivalDialog({
  order,
  version,
  onCancel,
  onDone,
  onReload,
  onStale,
}: {
  readonly order: OrderView;
  /** The order's `ETag`, exactly as the read gave it. */
  readonly version: string;
  readonly onCancel: () => void;
  readonly onDone: (done: ReversalView) => void;
  readonly onReload: () => unknown;
  /** A refusal said the order is not as it was read: the page says so, once, and offers to read it again. */
  readonly onStale?: () => void;
}) {
  const client = useApiClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <ActDialog<ReverseCommand, ReversalView>
      open
      title={WORDS.reverse.title}
      consequence={<p>{WORDS.reverse.description(order.code)}</p>}
      confirmLabel={WORDS.reverse.confirm}
      confirmVariant="primary"
      cancelLabel={WORDS.reverse.cancel}
      size="lg"
      operation="reverseOrderArrival"
      retryable
      build={() => {
        const said = reason.trim();
        if (said === '') {
          setError(WORDS.reverse.reasonRequired);
          return undefined;
        }
        return { note: said };
      }}
      send={(command, key) => reverseOrderArrival(client, order.id, command.note, version, key)}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.kind === 'conflict' && problem.rule === 'stale') onStale?.();
        if (problem.code === 'REASON_REQUIRED') setError(WORDS.reverse.reasonRequired);
      }}
    >
      <Field
        label={WORDS.reverse.reasonLabel}
        help={WORDS.reverse.reasonHelp}
        required
        {...(error === undefined ? {} : { error })}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
    </ActDialog>
  );
}

interface CorrectionCommand {
  readonly proposed: PayerChoiceBody;
  readonly note: string;
}

type PayerValues = Pick<OrderFormValues, 'splitBasis' | 'splitAmount' | 'splitPercentage'> & {
  readonly payer: PayerChoice | null;
};

const PAYER_VALUES: PayerValues = {
  payer: null,
  splitBasis: null,
  splitAmount: '',
  splitPercentage: '',
};

/**
 * A request to change **who pays** for an order whose price is fixed (`requestPayerCorrection`, `pricing.correction.create`): the price never changes, a senior officer decides how it is shared, and the officer
 * proposes an intent (never a portion) with a reason. The act is sent on the version of the order the page read and under a key. One request is open for an order at a time, and the API says so.
 */
export function PayerCorrectionDialog({
  order,
  version,
  onCancel,
  onDone,
  onReload,
  onStale,
}: {
  readonly order: OrderView;
  readonly version: string;
  readonly onCancel: () => void;
  readonly onDone: (done: CorrectionWithVersion) => void;
  readonly onReload: () => unknown;
  /** A refusal said the order is not as it was read: the page says so, once, and offers to read it again. */
  readonly onStale?: () => void;
}) {
  const client = useApiClient();
  const [payer, setPayer] = useState<PayerValues>(PAYER_VALUES);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{
    payer?: string;
    splitBasis?: string;
    splitAmount?: string;
    splitPercentage?: string;
    reason?: string;
  }>({});
  const options = PAYER_INTENTS.map((value) => ({ value, label: WORDS.form.payers[value].label }));
  return (
    <ActDialog<CorrectionCommand, CorrectionWithVersion>
      open
      title={WORDS.correct.title}
      consequence={<p>{WORDS.correct.description(order.code)}</p>}
      confirmLabel={WORDS.correct.confirm}
      confirmVariant="primary"
      cancelLabel={WORDS.correct.cancel}
      size="lg"
      operation="requestPayerCorrection"
      retryable
      build={() => {
        const said = reason.trim();
        const found: typeof errors = {};
        if (payer.payer === null || payer.payer === 'AS_BOOKED')
          found.payer = WORDS.form.errors.payer;
        else {
          const problems = problemsWith({ ...EMPTY_ORDER_FORM, ...payer, payer: payer.payer });
          if (problems.splitBasis !== undefined) found.splitBasis = problems.splitBasis;
          if (problems.splitAmount !== undefined) found.splitAmount = problems.splitAmount;
          if (problems.splitPercentage !== undefined)
            found.splitPercentage = problems.splitPercentage;
        }
        if (said === '') found.reason = WORDS.correct.reasonRequired;
        setErrors(found);
        if (Object.keys(found).length > 0 || payer.payer === null) return undefined;
        const proposed = payerProposalOf({ ...payer, payer: payer.payer });
        return proposed === undefined ? undefined : { proposed, note: said };
      }}
      send={(command, key) =>
        requestPayerCorrection(client, order.id, command.proposed, command.note, version, key)
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.kind === 'conflict' && problem.rule === 'stale') onStale?.();
        if (problem.code === 'REASON_REQUIRED') setErrors({ reason: WORDS.correct.reasonRequired });
      }}
    >
      <RadioGroup
        legend={WORDS.correct.payerLabel}
        name="payer"
        required
        size="lg"
        options={options}
        value={payer.payer}
        {...(errors.payer === undefined ? {} : { error: errors.payer })}
        onChange={(value) => {
          const next = PAYER_INTENTS.find((each) => each === value);
          if (next === undefined) return;
          setPayer({ payer: next, splitBasis: null, splitAmount: '', splitPercentage: '' });
          setErrors((current) => ({ ...current, payer: undefined }));
        }}
      />
      {payer.payer === 'SPLIT' ? (
        <>
          <RadioGroup
            legend={WORDS.form.fields.splitBasis}
            name="splitBasis"
            required
            size="lg"
            options={SPLIT_BASES.map((value) => ({ value, label: WORDS.form.splitBases[value] }))}
            value={payer.splitBasis}
            {...(errors.splitBasis === undefined ? {} : { error: errors.splitBasis })}
            onChange={(value) => {
              setPayer((current) => ({
                ...current,
                splitBasis: isBasis(value) ? value : null,
                splitAmount: '',
                splitPercentage: '',
              }));
              setErrors((current) => ({ ...current, splitBasis: undefined }));
            }}
          />
          {payer.splitBasis === 'FIXED_AMOUNT' ? (
            <Field
              label={WORDS.form.fields.splitAmount}
              required
              {...(errors.splitAmount === undefined ? {} : { error: errors.splitAmount })}
            >
              <Input
                name="splitAmount"
                inputMode="decimal"
                autoComplete="off"
                value={payer.splitAmount}
                onChange={(event) => {
                  setPayer((current) => ({ ...current, splitAmount: event.target.value }));
                  setErrors((current) => ({ ...current, splitAmount: undefined }));
                }}
              />
            </Field>
          ) : null}
          {payer.splitBasis === 'PERCENTAGE' ? (
            <Field
              label={WORDS.form.fields.splitPercentage}
              required
              {...(errors.splitPercentage === undefined ? {} : { error: errors.splitPercentage })}
            >
              <Input
                name="splitPercentage"
                inputMode="decimal"
                autoComplete="off"
                value={payer.splitPercentage}
                onChange={(event) => {
                  setPayer((current) => ({ ...current, splitPercentage: event.target.value }));
                  setErrors((current) => ({ ...current, splitPercentage: undefined }));
                }}
              />
            </Field>
          ) : null}
        </>
      ) : null}
      <Field
        label={WORDS.correct.reasonLabel}
        help={WORDS.correct.reasonHelp}
        required
        {...(errors.reason === undefined ? {} : { error: errors.reason })}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setErrors((current) => ({ ...current, reason: undefined }));
          }}
        />
      </Field>
    </ActDialog>
  );
}

interface RecipientCommand {
  readonly body: RecipientCorrectionBody;
}

type RecipientValues = Pick<OrderFormValues, 'name' | 'phone' | 'address' | 'landmark'>;
type RecipientErrors = Partial<
  Record<Extract<OrderField, 'name' | 'phone' | 'address'> | 'reason' | 'nothing', string>
>;

const recipientOf = (values: OrderFormValues): RecipientValues => ({
  name: values.name,
  phone: values.phone,
  address: values.address,
  landmark: values.landmark,
});

/**
 * The recipient of a confirmed order is corrected (`correctOrderRecipient`, `hub.intake.itemize`; the Product Owner's decision D-S7-1 of 23 November 2026): a name or a phone written down wrongly, or an address that
 * is only mistyped, with a reason in words. The price, the zone and the delivery date never move, and the old details are kept in the order's history. **Only what was changed is sent**, on the version of the order
 * the page read and under a key; an address that would move the zone or the price is refused by the server and the dialog says so in words (that change is a request a checker decides, which is not built yet).
 */
export function CorrectRecipientDialog({
  order,
  version,
  onCancel,
  onDone,
  onReload,
  onStale,
}: {
  readonly order: OrderView;
  /** The order's `ETag`, exactly as the read gave it. */
  readonly version: string;
  readonly onCancel: () => void;
  readonly onDone: (done: SavedOrderView) => void;
  readonly onReload: () => unknown;
  /** A refusal said the order is not as it was read: the page says so, once, and offers to read it again. */
  readonly onStale?: () => void;
}) {
  const client = useApiClient();
  const [initial] = useState<RecipientValues>(() => recipientOf(valuesOf(order)));
  const [values, setValues] = useState<RecipientValues>(initial);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<RecipientErrors>({});
  const R = WORDS.recipient;
  const E = WORDS.form.errors;
  const F = WORDS.form.fields;
  const change = (
    patch: Partial<RecipientValues>,
    field: keyof RecipientErrors | undefined,
  ): void => {
    setValues((current) => ({ ...current, ...patch }));
    setErrors((current) => ({
      ...current,
      nothing: undefined,
      ...(field === undefined ? {} : { [field]: undefined }),
    }));
  };
  return (
    <ActDialog<RecipientCommand, SavedOrderView>
      open
      title={R.title}
      consequence={<p>{R.description(order.code)}</p>}
      confirmLabel={R.confirm}
      confirmVariant="primary"
      cancelLabel={R.cancel}
      size="lg"
      operation="correctOrderRecipient"
      retryable
      build={() => {
        const name = values.name.trim();
        const phone = values.phone.trim();
        const address = values.address.trim();
        const landmark = values.landmark.trim();
        const said = reason.trim();
        const found: RecipientErrors = {};
        if (name === '') found.name = E.name;
        if (phone === '') found.phone = E.phone;
        if (address === '') found.address = E.address;
        if (said === '') found.reason = R.reasonRequired;
        const recipient: RecipientCorrectionBody['recipient'] = {
          ...(name === initial.name.trim() ? {} : { name }),
          ...(phone === initial.phone.trim() ? {} : { phone }),
          ...(address === initial.address.trim() && landmark === initial.landmark.trim()
            ? {}
            : { location: { address, ...(landmark === '' ? {} : { landmark }) } }),
        };
        if (Object.keys(found).length === 0 && Object.keys(recipient).length === 0) {
          found.nothing = R.nothingChanged;
        }
        setErrors(found);
        return Object.keys(found).length > 0 ? undefined : { body: { note: said, recipient } };
      }}
      send={(command, key) => correctOrderRecipient(client, order.id, command.body, version, key)}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.kind === 'conflict' && problem.rule === 'stale') onStale?.();
        if (problem.code === 'REASON_REQUIRED') {
          setErrors({ reason: R.reasonRequired });
          return;
        }
        // What the server refused is marked where the officer can change it: the name, the phone and the address on their own fields, as the form marks them, and the reason in words of its own.
        const refused = refusedFields(problem);
        const found: RecipientErrors = {};
        if (refused.name !== undefined) found.name = refused.name;
        if (refused.phone !== undefined) found.phone = refused.phone;
        if (refused.address !== undefined) found.address = refused.address;
        const onNote = (problem.violations ?? []).filter(
          (violation) => violation.pointer === '/note',
        );
        if (onNote.length > 0) {
          found.reason = onNote.some((violation) => violation.rule === 'phone_number')
            ? R.numberInReason
            : onNote.some((violation) => violation.rule === 'required')
              ? R.reasonRequired
              : R.reasonRefused;
        }
        if (Object.keys(found).length > 0) setErrors(found);
      }}
    >
      {errors.nothing === undefined ? null : (
        <Alert variant="danger" announce>
          <p>{errors.nothing}</p>
        </Alert>
      )}
      <Field label={F.name} required {...(errors.name === undefined ? {} : { error: errors.name })}>
        <Input
          name="name"
          autoComplete="off"
          value={values.name}
          onChange={(event) => {
            change({ name: event.target.value }, 'name');
          }}
        />
      </Field>
      <Field
        label={F.phone}
        required
        help={
          values.phone.trim() !== '' && !looksLikeGhanaNumber(values.phone)
            ? F.phoneLook
            : F.phoneHelp
        }
        {...(errors.phone === undefined ? {} : { error: errors.phone })}
      >
        <Input
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={values.phone}
          onChange={(event) => {
            change({ phone: event.target.value }, 'phone');
          }}
        />
      </Field>
      <Field
        label={F.address}
        help={R.addressHelp}
        required
        {...(errors.address === undefined ? {} : { error: errors.address })}
      >
        <Input
          name="address"
          autoComplete="off"
          value={values.address}
          onChange={(event) => {
            change({ address: event.target.value }, 'address');
          }}
        />
      </Field>
      <Field label={F.landmark}>
        <Input
          name="landmark"
          autoComplete="off"
          value={values.landmark}
          onChange={(event) => {
            change({ landmark: event.target.value }, undefined);
          }}
        />
      </Field>
      <Field
        label={R.reasonLabel}
        help={R.reasonHelp}
        required
        {...(errors.reason === undefined ? {} : { error: errors.reason })}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setErrors((current) => ({ ...current, reason: undefined, nothing: undefined }));
          }}
        />
      </Field>
    </ActDialog>
  );
}

interface AddressCommand {
  readonly address: string;
  readonly landmark: string;
  readonly reason: string;
  /** The zone the officer chose, and why, where the server could not place the address (D-CL63). */
  readonly zone?: { readonly zoneId: string; readonly note: string };
}

type AddressErrors = Partial<Record<'address' | 'reason' | 'zone' | 'zoneNote', string>>;

/** The zones offered for an address the server could not place, and why they are offered. */
interface ZoneOffer {
  readonly why: AddressOffer['why'];
  readonly zones: readonly ZoneCandidateView[];
}

/**
 * A confirmed order is sent to another address that moves its route or its price (`requestOrderTermsChange`, S1.39g; `hub.intake.itemize`, and the key of repricing where the server finds the address crosses a
 * service area): **the officer writes the address and the reason and nothing else**, on the version of the order that was read and under a key. The server says which kind of change it is and what it would cost; a
 * senior officer decides; the price that was fixed never changes. The answer is the request, which the page offers to open. **Where the server cannot place the address, or places it in two zones, the
 * officer is offered the zones and chooses one, and says why** (D-CL63, as when itemizing), and asks again; the server judges the choice.
 */
export function SendToAddressDialog({
  order,
  version,
  onCancel,
  onDone,
  onReload,
  onStale,
}: {
  readonly order: OrderView;
  /** The order's `ETag`, exactly as the read gave it. */
  readonly version: string;
  readonly onCancel: () => void;
  readonly onDone: (done: TermsChangeWithVersion) => void;
  readonly onReload: () => unknown;
  /** A refusal said the order is not as it was read: the page says so, once, and offers to read it again. */
  readonly onStale?: () => void;
}) {
  const client = useApiClient();
  const T = WORDS.terms.request;
  const [address, setAddress] = useState('');
  const [landmark, setLandmark] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<AddressErrors>({});
  const [offer, setOffer] = useState<ZoneOffer | undefined>(undefined);
  const [zoneId, setZoneId] = useState<string | null>(null);
  const [zoneNote, setZoneNote] = useState('');
  const F = WORDS.form.fields;
  /** The address is another address: the zones that were offered for the one before are not offered for this one, and what was chosen for it goes. */
  const forgetOffer = () => {
    setOffer(undefined);
    setZoneId(null);
    setZoneNote('');
  };
  /** The zones for the officer to choose from: the ones the address matched, or the hub's own for an address that matches none (read once; where they cannot be read the refusal is told as it always was). */
  const offerZones = async (wanted: AddressOffer): Promise<void> => {
    if (wanted.why === 'ambiguous') {
      setOffer({ why: 'ambiguous', zones: wanted.zones });
      return;
    }
    if (order.pickup_intake_id === null) return;
    try {
      const zones = await readDestinationZones(client, order.pickup_intake_id);
      if (zones.length > 0) setOffer({ why: 'unresolved', zones });
    } catch {
      // The zones cannot be offered: the refusal stands as it was, on the address.
    }
  };
  return (
    <ActDialog<AddressCommand, TermsChangeWithVersion>
      open
      title={T.title}
      consequence={<p>{T.description(order.code)}</p>}
      confirmLabel={T.confirm}
      confirmVariant="primary"
      cancelLabel={T.cancel}
      size="lg"
      operation="requestOrderTermsChange"
      retryable
      build={() => {
        const found: AddressErrors = {};
        if (address.trim() === '') found.address = T.addressRequired;
        if (reason.trim() === '') found.reason = T.reasonRequired;
        if (offer !== undefined) {
          if (zoneId === null) found.zone = WORDS.form.errors.zone;
          if (zoneNote.trim() === '') found.zoneNote = WORDS.form.errors.zoneNote;
        }
        setErrors(found);
        return Object.keys(found).length > 0
          ? undefined
          : {
              address: address.trim(),
              landmark: landmark.trim(),
              reason: reason.trim(),
              ...(offer === undefined || zoneId === null
                ? {}
                : { zone: { zoneId, note: zoneNote.trim() } }),
            };
      }}
      send={async (command, key) => {
        try {
          return await requestOrderTermsChange(
            client,
            order.id,
            {
              address: command.address,
              ...(command.landmark === '' ? {} : { landmark: command.landmark }),
            },
            command.reason,
            version,
            key,
            command.zone === undefined
              ? undefined
              : { zone_id: command.zone.zoneId, note: command.zone.note },
          );
        } catch (error) {
          // An address the server could not place: the zones are offered beside the refusal, and the officer asks again with the one chosen.
          const wanted = addressOfferOf(error);
          if (wanted !== undefined && offer === undefined) await offerZones(wanted);
          throw error;
        }
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        if (problem.kind === 'conflict' && problem.rule === 'stale') onStale?.();
        if (problem.code === 'REASON_REQUIRED') {
          setErrors({ reason: T.reasonRequired });
          return;
        }
        const found: AddressErrors = {};
        for (const violation of problem.violations ?? []) {
          if (violation.pointer === '/location/address')
            found.address = WORDS.terms.request.addressRefused;
          if (violation.pointer === '/note') found.reason = WORDS.recipient.reasonRefused;
          // The server places the address itself now (the hub's addresses moved since): the choice is not for it, and the address is asked as it was.
          if (violation.rule === 'zone_resolved') forgetOffer();
          if (violation.pointer === '/destination_zone_authorization/zone_id')
            found.zone = WORDS.form.errors.zone;
        }
        if (Object.keys(found).length > 0) setErrors(found);
      }}
    >
      <Field
        label={T.addressLabel}
        help={T.addressHelp}
        required
        {...(errors.address === undefined ? {} : { error: errors.address })}
      >
        <Input
          name="address"
          autoComplete="off"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setErrors((current) => ({ ...current, address: undefined }));
            forgetOffer();
          }}
        />
      </Field>
      <Field label={T.landmarkLabel}>
        <Input
          name="landmark"
          autoComplete="off"
          value={landmark}
          onChange={(event) => {
            setLandmark(event.target.value);
            forgetOffer();
          }}
        />
      </Field>
      {offer === undefined ? null : (
        <>
          <RadioGroup
            legend={F.zone}
            name="zone"
            required
            size="lg"
            help={offer.why === 'ambiguous' ? F.zoneHelp : F.zoneUnresolvedHelp}
            options={offer.zones.map((zone) => ({ value: zone.zone_id, label: zone.name }))}
            value={zoneId}
            {...(errors.zone === undefined ? {} : { error: errors.zone })}
            onChange={(value) => {
              setZoneId(value);
              setErrors((current) => ({ ...current, zone: undefined }));
            }}
          />
          <Field
            label={F.zoneNote}
            required
            help={F.zoneNoteHelp}
            {...(errors.zoneNote === undefined ? {} : { error: errors.zoneNote })}
          >
            <Input
              name="zoneNote"
              autoComplete="off"
              value={zoneNote}
              onChange={(event) => {
                setZoneNote(event.target.value);
                setErrors((current) => ({ ...current, zoneNote: undefined }));
              }}
            />
          </Field>
        </>
      )}
      <Field
        label={T.reasonLabel}
        help={T.reasonHelp}
        required
        {...(errors.reason === undefined ? {} : { error: errors.reason })}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={1000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setErrors((current) => ({ ...current, reason: undefined }));
          }}
        />
      </Field>
    </ActDialog>
  );
}
