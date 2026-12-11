import { pesewasFromCedis } from '../../components/ui/money/money-value';
import { ORDERS_WORDS } from '../problem/orders-copy';
import type {
  AmendPreviewBody,
  AmendSaveBody,
  OrderPreviewBody,
  OrderSaveBody,
  PayerChoiceBody,
} from './orders-commands';
import type {
  Lane,
  CommercialMode,
  OrderLocationView,
  OrderView,
  PayerChoiceView,
  PayerIntent,
  SizeClass,
  SplitBasis,
} from './orders-shape';

/**
 * What the form of an order holds, as typed, and what is sent from it (S1.40). **The form sends no price, no total, no surcharge and no zone of its own**: the price is the server's, worked out when the officer
 * checks it, and a zone is sent only as the officer's choice among the ones the server named for an address it could not place. The one amount an officer types is the carrier's charge, an observation with
 * the photo of its waybill behind it (and, for a split, what the sender pays, which the server turns into portions of a price it has not shown yet).
 *
 * The checks here are the cheap ones the server makes first, in the floor's words, so that an officer is told where to look before anything is sent; the server judges every request all the same, and a refusal it
 * gives is told on the field it names. Nothing here decides a business rule.
 */
export type Destination = 'DOORSTEP' | 'STATION_DROP' | 'CARRIER';
export const DESTINATIONS: readonly Destination[] = ['DOORSTEP', 'STATION_DROP', 'CARRIER'];

/** Who pays for this order: as the pickup request says, or its own arrangement. */
export type PayerChoice = 'AS_BOOKED' | PayerIntent;

export interface OrderFormValues {
  readonly name: string;
  readonly phone: string;
  readonly address: string;
  readonly landmark: string;
  /** Nothing is chosen for the officer: a size is a judgement. */
  readonly sizeClass: SizeClass | null;
  readonly destination: Destination | null;
  readonly carrierCost: string;
  readonly waybillEvidenceId: string | null;
  readonly declaredValue: string;
  /** The officer's own flag. What the declared value makes of it is the server's. */
  readonly highValue: boolean;
  readonly evidenceIds: readonly string[];
  readonly serialized: boolean;
  readonly serial: string;
  readonly requestedDate: string | null;
  readonly payer: PayerChoice;
  readonly splitBasis: SplitBasis | null;
  readonly splitAmount: string;
  readonly splitPercentage: string;
  /** The zone the officer chose among the ones the server named, for the address it was chosen for. */
  readonly zoneId: string | null;
  readonly zoneNote: string;
  /** The reason of an amendment. */
  readonly reason: string;
}

export const EMPTY_ORDER_FORM: OrderFormValues = {
  name: '',
  phone: '',
  address: '',
  landmark: '',
  sizeClass: null,
  destination: 'DOORSTEP',
  carrierCost: '',
  waybillEvidenceId: null,
  declaredValue: '',
  highValue: false,
  evidenceIds: [],
  serialized: false,
  serial: '',
  requestedDate: null,
  payer: 'AS_BOOKED',
  splitBasis: null,
  splitAmount: '',
  splitPercentage: '',
  zoneId: null,
  zoneNote: '',
  reason: '',
};

export type OrderField =
  | 'name'
  | 'phone'
  | 'address'
  | 'sizeClass'
  | 'destination'
  | 'carrierCost'
  | 'waybill'
  | 'declaredValue'
  | 'evidence'
  | 'serial'
  | 'requestedDate'
  | 'payer'
  | 'splitBasis'
  | 'splitAmount'
  | 'splitPercentage'
  | 'zone'
  | 'zoneNote'
  | 'reason';

export type OrderFieldErrors = Partial<Record<OrderField, string>>;

const E = ORDERS_WORDS.form.errors;
const PERCENTAGE = /^(?:100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)$/;

/** The words of what is wrong with a field, or nothing. The checks are the cheap ones the server makes first. */
/**
 * Whether a phone number, as typed, looks like a Ghana number: the national form (`024 123 4567`, ten digits from a zero) or the international one (`+233 24 123 4567`, `233…`, `00233…`). **Guidance and nothing more**:
 * the form tells the officer while they type, never refuses for it, and the server judges the number it is given.
 */
export function looksLikeGhanaNumber(text: string): boolean {
  return /^(?:(?:\+|00)?233|0)[2-5]\d{8}$/.test(text.replace(/[\s().-]/g, ''));
}

/**
 * A phone number as the officer writes it, **for display only**: the API gives a Ghana number whole and international (`+233241234567`), and an officer reads and writes `024 123 4567`. A number that is not a Ghana number
 * (or not a whole one) is shown exactly as it was given: a display never makes a number up. Nothing here decides what is sent; the server judges the number it is given.
 */
export function phoneAsWritten(text: string): string {
  const digits = text.replace(/[\s().-]/g, '');
  const national =
    /^(?:(?:\+|00)?233)([2-5]\d{8})$/.exec(digits)?.[1] ?? /^0([2-5]\d{8})$/.exec(digits)?.[1];
  if (national === undefined) return text;
  return `0${national.slice(0, 2)} ${national.slice(2, 5)} ${national.slice(5)}`;
}

export function problemsWith(
  values: OrderFormValues,
  options: { readonly amendment?: boolean; readonly zoneNeeded?: boolean } = {},
): OrderFieldErrors {
  const found: Partial<Record<OrderField, string>> = {};
  if (values.name.trim() === '') found.name = E.name;
  if (values.phone.trim() === '') found.phone = E.phone;
  if (values.address.trim() === '') found.address = E.address;
  if (values.sizeClass === null) found.sizeClass = E.size;
  if (values.destination === null) found.destination = E.destination;
  if (values.destination === 'CARRIER') {
    if (pesewasFromCedis(values.carrierCost) === undefined) found.carrierCost = E.carrierCost;
    if (values.waybillEvidenceId === null) found.waybill = E.waybill;
  }
  if (values.declaredValue.trim() !== '' && pesewasFromCedis(values.declaredValue) === undefined) {
    found.declaredValue = E.declaredValue;
  }
  if (values.highValue && values.evidenceIds.length === 0) found.evidence = E.evidence;
  if (values.serialized && values.serial.trim() === '') found.serial = E.serial;
  if (values.payer === 'SPLIT') {
    if (values.splitBasis === null) found.splitBasis = E.splitBasis;
    else if (
      values.splitBasis === 'FIXED_AMOUNT' &&
      pesewasFromCedis(values.splitAmount) === undefined
    ) {
      found.splitAmount = E.splitAmount;
    } else if (
      values.splitBasis === 'PERCENTAGE' &&
      !PERCENTAGE.test(values.splitPercentage.trim())
    ) {
      found.splitPercentage = E.splitPercentage;
    }
  }
  if (options.zoneNeeded === true) {
    if (values.zoneId === null) found.zone = E.zone;
    else if (values.zoneNote.trim() === '') found.zoneNote = E.zoneNote;
  }
  if (options.amendment === true && values.reason.trim() === '') found.reason = E.reason;
  return found;
}

// ---- What is sent -------------------------------------------------------------------------------------------------------------------------------

interface LaneOf {
  readonly lane: Lane;
  readonly commercial_mode?: CommercialMode;
}

function laneOf(destination: Destination): LaneOf {
  switch (destination) {
    case 'DOORSTEP':
      return { lane: 'DOORSTEP' };
    case 'STATION_DROP':
      return { lane: 'THIRD_PARTY_HANDOFF', commercial_mode: 'STATION_DROP' };
    case 'CARRIER':
      return {
        lane: 'THIRD_PARTY_HANDOFF',
        commercial_mode: 'MELARC_COVERED_THIRD_PARTY_DELIVERY',
      };
  }
}

function payerBodyOf(values: OrderFormValues): PayerChoiceBody | undefined {
  if (values.payer === 'AS_BOOKED') return undefined;
  if (values.payer !== 'SPLIT') return { payer_intent: values.payer };
  if (values.splitBasis === 'FIXED_AMOUNT') {
    const amount = pesewasFromCedis(values.splitAmount);
    return amount === undefined
      ? undefined
      : {
          payer_intent: 'SPLIT',
          split_basis: 'FIXED_AMOUNT',
          split_sender_amount: { amount_minor: amount, currency: 'GHS' },
        };
  }
  if (values.splitBasis === 'PERCENTAGE') {
    return {
      payer_intent: 'SPLIT',
      split_basis: 'PERCENTAGE',
      split_sender_percentage: Number(values.splitPercentage.trim()),
    };
  }
  return undefined;
}

function recipientOf(values: OrderFormValues): OrderPreviewBody['recipient'] {
  return {
    name: values.name.trim(),
    phone: values.phone.trim(),
    location: {
      address: values.address.trim(),
      ...(values.landmark.trim() === '' ? {} : { landmark: values.landmark.trim() }),
    },
  };
}

/**
 * The body of a preview (and, with the token, of the save): only what the officer gave, in the form the contract takes. A member the officer did not fill in is left out, and none of them is a price, a
 * total or a zone the server worked out. Call it only for values that passed {@link problemsWith}.
 */
export function previewBodyOf(values: OrderFormValues, parcelId: string | null): OrderPreviewBody {
  const destination = values.destination ?? 'DOORSTEP';
  const lane = laneOf(destination);
  const declared =
    values.declaredValue.trim() === '' ? undefined : pesewasFromCedis(values.declaredValue);
  const payer = payerBodyOf(values);
  const carrier = destination === 'CARRIER' ? pesewasFromCedis(values.carrierCost) : undefined;
  return {
    ...(parcelId === null ? {} : { parcel_id: parcelId }),
    recipient: recipientOf(values),
    ...(values.sizeClass === null ? {} : { size_class: values.sizeClass }),
    lane: lane.lane,
    ...(lane.commercial_mode === undefined ? {} : { commercial_mode: lane.commercial_mode }),
    ...(carrier === undefined
      ? {}
      : { carrier_cost: { amount_minor: carrier, currency: 'GHS' as const } }),
    ...(values.waybillEvidenceId === null || destination !== 'CARRIER'
      ? {}
      : { carrier_waybill_evidence_id: values.waybillEvidenceId }),
    ...(declared === undefined ? {} : { declared_value_minor: declared }),
    is_high_value: values.highValue,
    ...(values.evidenceIds.length === 0 ? {} : { evidence_ids: [...values.evidenceIds] }),
    is_serialized_goods: values.serialized,
    ...(values.serialized ? { serial_imei: values.serial.trim() } : {}),
    ...(values.requestedDate === null ? {} : { requested_delivery_date: values.requestedDate }),
    ...(payer === undefined ? {} : { payer_override: payer }),
    ...(values.zoneId === null
      ? {}
      : {
          destination_zone_authorization: { zone_id: values.zoneId, note: values.zoneNote.trim() },
        }),
  };
}

/**
 * The body of the save: the same facts, with the digest of the terms the officer reviewed and, **only when the officer confirmed it**, the confirmation that the off-day premium the terms carry was agreed
 * (D-CL8): the member is never sent as `false`, and never for terms that carry no premium to confirm (the flow asks for it only when the server said the save must carry it).
 */
export function saveBodyOf(
  values: OrderFormValues,
  parcelId: string | null,
  token: string,
  offDayPremiumConfirmed = false,
): OrderSaveBody {
  return {
    ...previewBodyOf(values, parcelId),
    reviewed_terms: token,
    ...(offDayPremiumConfirmed ? { off_day_premium_confirmed: true } : {}),
  };
}

// ---- Changing an order --------------------------------------------------------------------------------------------------------------------------

/** The cedis of an amount of pesewas as text (`3500` is `35.00`), on the digits and never by arithmetic on a float. */
export function cedisText(amountMinor: number): string {
  const digits = String(Math.abs(amountMinor)).padStart(3, '0');
  return `${digits.slice(0, -2).replace(/^0+(?=\d)/, '')}.${digits.slice(-2)}`;
}

function payerValuesOf(
  choice: PayerChoiceView | null,
): Pick<OrderFormValues, 'payer' | 'splitBasis' | 'splitAmount' | 'splitPercentage'> {
  if (choice === null) {
    return { payer: 'AS_BOOKED', splitBasis: null, splitAmount: '', splitPercentage: '' };
  }
  return {
    payer: choice.payer_intent,
    splitBasis: choice.split_basis,
    splitAmount:
      choice.split_sender_amount === null ? '' : cedisText(choice.split_sender_amount.amount_minor),
    splitPercentage:
      choice.split_sender_percentage === null ? '' : String(choice.split_sender_percentage),
  };
}

/** Where an order goes, as the form says it (the lane and the mode the API keeps, told as the officer chose them). */
export function destinationOf(order: OrderView): Destination {
  if (order.lane === 'DOORSTEP') return 'DOORSTEP';
  return order.commercial_mode === 'MELARC_COVERED_THIRD_PARTY_DELIVERY'
    ? 'CARRIER'
    : 'STATION_DROP';
}

/** What an order holds, as the form shows it for a change: the values the officer wrote down, to be corrected. */
export function valuesOf(order: OrderView): OrderFormValues {
  return {
    ...EMPTY_ORDER_FORM,
    name: order.recipient?.name ?? '',
    phone: phoneAsWritten(order.recipient?.phone ?? ''),
    address: order.recipient?.location.address ?? '',
    landmark: order.recipient?.location.landmark ?? '',
    sizeClass: order.size_class,
    destination: destinationOf(order),
    carrierCost: order.carrier_cost === null ? '' : cedisText(order.carrier_cost.amount_minor),
    waybillEvidenceId: order.carrier_waybill_evidence_id,
    declaredValue: order.declared_value_minor === null ? '' : cedisText(order.declared_value_minor),
    highValue: order.is_high_value_manual === true,
    evidenceIds: order.high_value_evidence_ids,
    serialized: order.is_serialized_goods,
    serial: order.serial_imei ?? '',
    requestedDate: order.requested_delivery_date,
    ...payerValuesOf(order.payer_override),
  };
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((entry) => b.includes(entry));

/** The place an order carries beyond its text, as the order holds it: the map link and the coordinates it was given. */
function pinOf(
  location: OrderLocationView | undefined,
): Pick<OrderLocationView, 'map_link' | 'latitude' | 'longitude'> {
  if (location === undefined) return {};
  return {
    ...(location.map_link === undefined ? {} : { map_link: location.map_link }),
    ...(location.latitude === undefined ? {} : { latitude: location.latitude }),
    ...(location.longitude === undefined ? {} : { longitude: location.longitude }),
  };
}

/**
 * The recipient of an amendment, whole as the contract takes it (Run H, item 2): what the officer typed, **with the place the order holds kept when the address did not move**. The map link and the coordinates are
 * the order's own and the form has no field for them, so a change of the name, the phone or the landmark must carry them or the replacement would take them away; an address the officer deliberately changed no
 * longer has a pin that is its own, and the server places the new text itself.
 */
function recipientPatchOf(
  initial: OrderFormValues,
  now: OrderFormValues,
  saved: OrderView['recipient'],
): OrderPreviewBody['recipient'] {
  const whole = recipientOf(now);
  const addressMoved = now.address.trim() !== initial.address.trim();
  if (addressMoved || saved === null) return whole;
  return { ...whole, location: { ...whole.location, ...pinOf(saved.location) } };
}

/**
 * What an amendment changes: **only the members the officer changed**, because a member that is not named is kept (`null` clears one that may be empty). The recipient is replaced whole when any part of it
 * changed, as the contract takes it, **with the order's own place kept** unless the address was changed (`recipientPatchOf`; `saved` is the recipient as the server holds it now). The patch is empty when nothing
 * changed, and the form says so before anything is sent.
 */
export function amendPatchOf(
  initial: OrderFormValues,
  now: OrderFormValues,
  saved: OrderView['recipient'] = null,
): AmendPreviewBody {
  const patch: { -readonly [Key in keyof AmendPreviewBody]: AmendPreviewBody[Key] } = {};
  if (
    now.name !== initial.name ||
    now.phone !== initial.phone ||
    now.address !== initial.address ||
    now.landmark !== initial.landmark
  ) {
    patch.recipient = recipientPatchOf(initial, now, saved);
  }
  if (now.sizeClass !== initial.sizeClass && now.sizeClass !== null)
    patch.size_class = now.sizeClass;
  if (now.destination !== initial.destination && now.destination !== null) {
    const lane = laneOf(now.destination);
    patch.lane = lane.lane;
    patch.commercial_mode = lane.commercial_mode ?? null;
  }
  if (now.carrierCost !== initial.carrierCost) {
    const cost = now.destination === 'CARRIER' ? pesewasFromCedis(now.carrierCost) : undefined;
    patch.carrier_cost = cost === undefined ? null : { amount_minor: cost, currency: 'GHS' };
  }
  if (now.waybillEvidenceId !== initial.waybillEvidenceId) {
    patch.carrier_waybill_evidence_id = now.waybillEvidenceId;
  }
  if (now.highValue !== initial.highValue) patch.is_high_value = now.highValue;
  if (now.declaredValue !== initial.declaredValue) {
    patch.declared_value_minor =
      now.declaredValue.trim() === '' ? null : (pesewasFromCedis(now.declaredValue) ?? null);
  }
  if (now.serialized !== initial.serialized) patch.is_serialized_goods = now.serialized;
  if (now.serial !== initial.serial || now.serialized !== initial.serialized) {
    patch.serial_imei = now.serialized ? now.serial.trim() : null;
  }
  if (now.requestedDate !== initial.requestedDate)
    patch.requested_delivery_date = now.requestedDate;
  if (
    now.payer !== initial.payer ||
    now.splitBasis !== initial.splitBasis ||
    now.splitAmount !== initial.splitAmount ||
    now.splitPercentage !== initial.splitPercentage
  ) {
    patch.payer_override = payerBodyOf(now) ?? null;
  }
  if (now.zoneId !== null) {
    patch.destination_zone_authorization = { zone_id: now.zoneId, note: now.zoneNote.trim() };
  }
  if (!sameSet(now.evidenceIds, initial.evidenceIds)) patch.evidence_ids = [...now.evidenceIds];
  return patch;
}

// ---- A colleague changed the order while the form was open --------------------------------------------------------------------------------------

/** The fields of the form that are the order's own, and so can be changed by someone else while the form is open (the reason and the zone choice are the officer's). */
export const MERGE_FIELDS = [
  'name',
  'phone',
  'address',
  'landmark',
  'sizeClass',
  'destination',
  'carrierCost',
  'waybillEvidenceId',
  'declaredValue',
  'highValue',
  'evidenceIds',
  'serialized',
  'serial',
  'requestedDate',
  'payer',
  'splitBasis',
  'splitAmount',
  'splitPercentage',
] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

/** What a field of the form holds, as text: the two values a conflict puts side by side. */
function textOfField(values: OrderFormValues, field: MergeField): string {
  const value = values[field];
  if (Array.isArray(value)) return value.length === 0 ? '' : String(value.length);
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
}

const sameField = (a: OrderFormValues, b: OrderFormValues, field: MergeField): boolean =>
  field === 'evidenceIds' ? sameSet(a.evidenceIds, b.evidenceIds) : a[field] === b[field];

/** The two values of a field that two officers changed differently: the one the order holds now and the one typed. */
export interface FieldConflict {
  readonly saved: string;
  readonly typed: string;
}
export type FieldConflicts = Partial<Record<MergeField, FieldConflict>>;

/**
 * What the form holds once the order is read again and **a colleague's version is the latest** (Run H, item 2). The officer's changes are the fields that differ from `original`, what the form was opened on or
 * last reconciled with; `saved` is the order as the server holds it now. A field the officer did not touch takes the colleague's change; a field only the officer changed stays as typed; a field both changed to
 * the same thing is settled; **a field both changed differently is a conflict, kept as typed until the officer chooses**. A conflict that stood already stays while the field still differs from the saved value.
 * A zone chosen for an address that the colleague changed is no longer a choice (it was made for another address).
 */
export function mergeLatest(
  original: OrderFormValues,
  typed: OrderFormValues,
  saved: OrderFormValues,
  standing: FieldConflicts = {},
): { readonly values: OrderFormValues; readonly conflicts: FieldConflicts } {
  let values: OrderFormValues = typed;
  const conflicts: FieldConflicts = {};
  let addressTaken = false;
  for (const field of MERGE_FIELDS) {
    const colleagueChanged = !sameField(original, saved, field);
    const officerChanged = !sameField(original, typed, field);
    if (colleagueChanged && !officerChanged) {
      values = { ...values, [field]: saved[field] };
      if (field === 'address' || field === 'landmark') addressTaken = true;
    } else if (
      (colleagueChanged && officerChanged && !sameField(typed, saved, field)) ||
      (standing[field] !== undefined && !sameField(typed, saved, field))
    ) {
      conflicts[field] = { saved: textOfField(saved, field), typed: textOfField(typed, field) };
    }
  }
  if (addressTaken) values = { ...values, zoneId: null, zoneNote: '' };
  return { values, conflicts };
}

/** Whether an amendment would change nothing: the officer is told before anything is sent. */
export const isEmptyPatch = (patch: AmendPreviewBody): boolean => Object.keys(patch).length === 0;

/** The body of the amendment's save: the patch, the reason, the digest of the terms reviewed and, only when the officer confirmed it, the confirmation of an off-day premium the amendment makes new (D-CL8). */
export function amendSaveBodyOf(
  patch: AmendPreviewBody,
  reason: string,
  token: string,
  offDayPremiumConfirmed = false,
): AmendSaveBody {
  return {
    ...patch,
    note: reason.trim(),
    reviewed_terms: token,
    ...(offDayPremiumConfirmed ? { off_day_premium_confirmed: true } : {}),
  };
}

/** What the officer is asked for the proposal of a payer correction: the intent and the numbers that go with it, never a portion of the price. */
export function payerProposalOf(
  values: Pick<OrderFormValues, 'payer' | 'splitBasis' | 'splitAmount' | 'splitPercentage'>,
): PayerChoiceBody | undefined {
  return payerBodyOf({ ...EMPTY_ORDER_FORM, ...values });
}
