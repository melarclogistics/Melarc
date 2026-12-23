import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, OperationFailure, unexpectedResponse } from '../api/api-response';
import { instantOf, isRecord, lineOf, uuidOf } from '../staff/staff-shape';
import {
  parseCandidates,
  parseZoneList,
  parseClosed,
  parseClosure,
  parseReopened,
  parseCorrection,
  parseTermsChange,
  type AgreementChannel,
  type TermsChangeView,
  parseReversal,
  parseTerms,
  type ClosureView,
  type CorrectionView,
  type ReversalView,
  type TermsView,
  type VendorConsentBody,
  type ZoneCandidateView,
} from './orders-shape';

/**
 * The acts of the order screens (S1.40), each sending one request with the headers the contract declares for the operation and no other, and answering with what the API answered, judged
 * (`orders-shape.ts`): a success status with a body that is not what the act answers with is an answer that is not the API's (`unexpected-response`), which a confirmed command reads as an outcome that is
 * not known, because the act may have been done.
 *
 * **Two refusals are not failures of the screen but the answer it was built to meet, so they come back as results and not as errors.** A save whose terms are not the terms the officer reviewed
 * (`STATE_CONFLICT`, rule `terms_changed`) answers with the terms as they are now (`details.current_terms`, judged as a preview is), for the officer to read and confirm again; a close whose assessment is not
 * what the senior read (`assessment_changed`, `details.current_assessment`) answers with the assessment as it is. **A refusal for an address that matches more than one zone** (`destination_zone_ambiguous`)
 * names the zones it matched (`details.candidates`), for the officer to choose one and say why. Nothing else of a refusal's details is read.
 */

type Schemas = components['schemas'];
export type OrderPreviewBody = Schemas['OrderItemizePreview'];
export type OrderSaveBody = Schemas['OrderItemize'];
export type AmendPreviewBody = Schemas['OrderAmendPreview'];
export type AmendSaveBody = Schemas['OrderAmend'];
export type PayerChoiceBody = Schemas['PayerAllocationInput'];
export type RecipientCorrectionBody = Schemas['OrderRecipientCorrection'];

/** What a save of an order answers: the order as the API says it stands now (its identity and where it stands: the page reads the record again). */
export interface SavedOrderView {
  readonly id: string;
  readonly code: string;
  readonly intake_parcel_id: string | null;
  readonly commercial_state: string | null;
  readonly price_status: 'EARLY_QUOTE' | 'FROZEN' | null;
}

function parseSavedOrder(body: unknown): SavedOrderView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  if (id === undefined || typeof body.code !== 'string' || body.code === '') return undefined;
  const parcel =
    body.intake_parcel_id === undefined || body.intake_parcel_id === null
      ? null
      : uuidOf(body.intake_parcel_id);
  if (parcel === undefined) return undefined;
  const state = typeof body.commercial_state === 'string' ? body.commercial_state : null;
  const status =
    body.price_status === 'EARLY_QUOTE' || body.price_status === 'FROZEN'
      ? body.price_status
      : null;
  return {
    id,
    code: body.code,
    intake_parcel_id: parcel,
    commercial_state: state,
    price_status: status,
  };
}

/** What a refusal carries in `details`, read as data: nothing of it is believed until a shape has judged it. */
function detailsOf(error: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(error) || !isRecord(error.details)) return {};
  return error.details;
}

/** Whether a refusal names this rule, as a validation does (`details.violations`) or as a conflict does (`details.rule`). */
const namesRule = (failure: OperationFailure, rule: string): boolean =>
  failure.rule === rule || failure.violations.some((violation) => violation.rule === rule);

// ---- Previews ----------------------------------------------------------------------------------------------------------------------------------

/** What a preview answers: the terms, or, for an address that matches more than one zone, the zones to choose from. */
export type PreviewOutcome =
  | { readonly kind: 'terms'; readonly terms: TermsView }
  | { readonly kind: 'zone-choice'; readonly candidates: readonly ZoneCandidateView[] }
  /** The address matches no zone of the hub: the officer chooses the zone it is in, from the hub's own (`readDestinationZones`), and says why (D-S7-5). The refusal is kept, to be told as it always was where the zones cannot be offered. */
  | { readonly kind: 'zone-unresolved'; readonly refusal: OperationFailure };

function previewOutcome(result: Parameters<typeof answerOf>[0], intakeId: string): PreviewOutcome {
  try {
    const answer = answerOf(result);
    const terms = parseTerms(answer.data);
    if (terms?.intake_id.toLowerCase() !== intakeId.toLowerCase()) {
      throw unexpectedResponse(answer.status);
    }
    return { kind: 'terms', terms };
  } catch (error) {
    if (error instanceof OperationFailure && namesRule(error, 'destination_zone_ambiguous')) {
      const candidates = parseCandidates(detailsOf(result.error).candidates);
      if (candidates !== undefined) return { kind: 'zone-choice', candidates };
    }
    if (error instanceof OperationFailure && namesRule(error, 'destination_zone_unresolved')) {
      return { kind: 'zone-unresolved', refusal: error };
    }
    throw error;
  }
}

/**
 * `previewOrder` (`hub.intake.itemize`): **what confirming an order would give**, calculated by the server and written nowhere (no key and no version are sent: nothing changes). The answer is the terms the officer
 * reviews and the `terms_token` the save is given back; it judges the body as the save does, so every refusal an officer would meet is met here first.
 */
export async function previewOrder(
  client: ApiClient,
  intakeId: string,
  body: OrderPreviewBody,
): Promise<PreviewOutcome> {
  const result = await client.POST('/hub-intakes/{id}/orders/preview', {
    params: { path: { id: intakeId } },
    body,
  });
  return previewOutcome(result, intakeId);
}

// ---- The hub's zones -----------------------------------------------------------------------------------------------------------------------------

/**
 * `listDestinationZones` (`hub.intake.itemize`, hub-scoped): the hub's own active zones, by identifier and name, **for an address that matches none** (D-S7-5): the officer chooses the one it is in and says why
 * (`destination_zone_authorization`). A read: no key, no version and no body. The server still judges the choice. A list that is not the list is an answer that is not the API's.
 */
export async function readDestinationZones(
  client: ApiClient,
  intakeId: string,
): Promise<readonly ZoneCandidateView[]> {
  const answer = answerOf(
    await client.GET('/hub-intakes/{id}/destination-zones', { params: { path: { id: intakeId } } }),
  );
  const zones = parseZoneList(answer.data);
  if (zones === undefined) throw unexpectedResponse(answer.status);
  return zones;
}

/** `previewOrderAmendment` (`hub.intake.itemize`): what an amendment would give, beside the quote the order holds. No key, no version and no reason are sent. */
export async function previewOrderAmendment(
  client: ApiClient,
  orderId: string,
  intakeId: string,
  patch: AmendPreviewBody,
): Promise<PreviewOutcome> {
  const result = await client.POST('/orders/{id}/amendment-preview', {
    params: { path: { id: orderId } },
    body: patch,
  });
  return previewOutcome(result, intakeId);
}

// ---- Saves -------------------------------------------------------------------------------------------------------------------------------------

/** What a save answers: the order, or the terms as they are now when they are not the terms the officer reviewed. */
export type SaveOutcome =
  | { readonly kind: 'saved'; readonly order: SavedOrderView; readonly version: string | undefined }
  | { readonly kind: 'terms-changed'; readonly current: TermsView }
  /** The address now matches more than one zone (the hub's aliases moved since the check): the zones the server named, for the officer to choose one and say why. */
  | { readonly kind: 'zone-choice'; readonly candidates: readonly ZoneCandidateView[] }
  /** The address now matches no zone (the hub's aliases moved since the check): the officer chooses one of the hub's, and says why. */
  | { readonly kind: 'zone-unresolved'; readonly refusal: OperationFailure };

function saveOutcome(result: Parameters<typeof answerOf>[0]): SaveOutcome {
  try {
    const answer = answerOf(result);
    const order = parseSavedOrder(answer.data);
    if (order === undefined) throw unexpectedResponse(answer.status);
    return { kind: 'saved', order, version: answer.etag };
  } catch (error) {
    if (error instanceof OperationFailure && namesRule(error, 'terms_changed')) {
      const current = parseTerms(detailsOf(result.error).current_terms);
      // A refusal that says the terms changed and does not give them is a refusal the officer can only read again from the start: the page words it as a conflict.
      if (current !== undefined) return { kind: 'terms-changed', current };
    }
    if (error instanceof OperationFailure && namesRule(error, 'destination_zone_ambiguous')) {
      const candidates = parseCandidates(detailsOf(result.error).candidates);
      if (candidates !== undefined) return { kind: 'zone-choice', candidates };
    }
    if (error instanceof OperationFailure && namesRule(error, 'destination_zone_unresolved')) {
      return { kind: 'zone-unresolved', refusal: error };
    }
    throw error;
  }
}

/**
 * `itemizeOrder` (`hub.intake.itemize`): makes the order, on the terms the officer reviewed (`reviewed_terms`, the preview's `terms_token`), under an `Idempotency-Key` and the vendor's `If-Match` (the version
 * of the read, exactly as sent). A retry under the same key makes nothing twice. When the terms are not the ones reviewed the answer is those terms, and nothing was made.
 */
export async function itemizeOrder(
  client: ApiClient,
  intakeId: string,
  body: OrderSaveBody,
  version: string,
  idempotencyKey: string,
): Promise<SaveOutcome> {
  const result = await client.POST('/hub-intakes/{id}/orders', {
    params: {
      path: { id: intakeId },
      header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
    },
    body,
  });
  return saveOutcome(result);
}

/** `amendOrder` (`hub.intake.itemize`): corrects an order that is not yet confirmed, on the version of the order that was read (`If-Match`, the `ETag` of `getOrder`), with a reason and the amendment's reviewed terms. */
export async function amendOrder(
  client: ApiClient,
  orderId: string,
  patch: AmendSaveBody,
  version: string,
  idempotencyKey: string,
): Promise<SaveOutcome> {
  const result = await client.PATCH('/orders/{id}', {
    params: {
      path: { id: orderId },
      header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
    },
    body: patch,
  });
  return saveOutcome(result);
}

// ---- The recipient of a confirmed order ---------------------------------------------------------------------------------------------------------

/**
 * `correctOrderRecipient` (`hub.intake.itemize`, D-S7-1): corrects the name, the phone or the address of a confirmed order, with a reason in words, on the version of the order that was read (`If-Match`) and
 * under an `Idempotency-Key`. Only the members that change are sent. The price, the zone and the promise never move: an address that would move the zone or the price is refused (`STATE_CONFLICT`, rule
 * `address_changes_zone`) and nothing changes. The answer is the order as it stands now; the page reads the record again.
 */
export async function correctOrderRecipient(
  client: ApiClient,
  orderId: string,
  body: RecipientCorrectionBody,
  version: string,
  idempotencyKey: string,
): Promise<SavedOrderView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/recipient-correction', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body,
    }),
  );
  const order = parseSavedOrder(answer.data);
  if (order?.id.toLowerCase() !== orderId.toLowerCase()) throw unexpectedResponse(answer.status);
  return order;
}

// ---- A parcel the officer is waiting on ---------------------------------------------------------------------------------------------------------

/** The mark as it stands after the act (`ParcelWaitingForVendor`): whether the parcel is waiting, since when and with what note. */
export interface ParcelWaitView {
  readonly parcel_id: string;
  readonly waiting: boolean;
  readonly since: string | null;
  readonly note: string | null;
}

function parseParcelWait(body: unknown): ParcelWaitView | undefined {
  if (!isRecord(body)) return undefined;
  const parcel = uuidOf(body.parcel_id);
  const since = body.since === null ? null : instantOf(body.since);
  const note = body.note === null ? null : lineOf(body.note);
  if (
    parcel === undefined ||
    typeof body.waiting !== 'boolean' ||
    since === undefined ||
    note === undefined
  ) {
    return undefined;
  }
  // A mark has its moment and an end of one has none, as the contract says.
  if (body.waiting === (since === null)) return undefined;
  return { parcel_id: parcel, waiting: body.waiting, since, note };
}

/**
 * `setParcelWaitingForVendor` (`hub.intake.itemize`, D-S7-12): marks a parcel as waiting for the vendor's details, with an optional note of one short line, or takes the mark off. It states the parcel's desired
 * state, so it is idempotent by nature and **takes no `Idempotency-Key`**, and it takes the vendor's version as `If-Match` (which it does not move). The note is sent only with a mark and only when there is one. The
 * answer is the mark as it now stands: it must be this parcel and the state that was asked.
 */
export async function setParcelWaiting(
  client: ApiClient,
  parcelId: string,
  waiting: boolean,
  note: string | undefined,
  version: string,
): Promise<ParcelWaitView> {
  const answer = answerOf(
    await client.PUT('/intake-parcels/{parcel_id}/waiting-for-vendor', {
      params: { path: { parcel_id: parcelId }, header: { 'If-Match': version } },
      body: waiting && note !== undefined ? { waiting, note } : { waiting },
    }),
  );
  const mark = parseParcelWait(answer.data);
  if (mark?.parcel_id.toLowerCase() !== parcelId.toLowerCase() || mark.waiting !== waiting) {
    throw unexpectedResponse(answer.status);
  }
  return mark;
}

// ---- A mistaken arrival ------------------------------------------------------------------------------------------------------------------------

/** `reverseOrderArrival` (`hub.osd.adjudicate`): a senior takes back a mistaken arrival, with a reason, while nothing has been paid for, reserved or dispatched. */
export async function reverseOrderArrival(
  client: ApiClient,
  orderId: string,
  note: string,
  version: string,
  idempotencyKey: string,
): Promise<ReversalView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/arrival-reversal', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: { note },
    }),
  );
  const reversal = parseReversal(answer.data);
  if (reversal?.order_id.toLowerCase() !== orderId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return reversal;
}

// ---- The close ----------------------------------------------------------------------------------------------------------------------------------

/** What a close answers: the vendor, closed; or, for the approved exception, the assessment as it is when it is not the one the senior read. */
export type CloseOutcome =
  | { readonly kind: 'closed' }
  | { readonly kind: 'assessment-changed'; readonly current: ClosureView };

export interface CloseRequest {
  /** The `assessment_token` of the closure the officer read. Required with the exception, optional (and judged when given) for a close that has parity. */
  readonly reviewedAssessment: string;
  /** The reason in words: present only for the approved exception. */
  readonly exceptionNote?: string;
}

/**
 * `closeHubIntake` (`hub.intake.close`; the exception under `hub.intake.close_exception` besides): closes a vendor whose orders are made, under an `Idempotency-Key` and the vendor's `If-Match`. **A close with
 * parity carries the assessment the officer read** (judged when given), and the approved exception carries the reason **and** the assessment it is written for: when that is not what a close would find now, the answer
 * is the assessment as it is and nothing was closed, and the senior reads it and writes the reason again.
 */
export async function closeIntake(
  client: ApiClient,
  intakeId: string,
  request: CloseRequest,
  version: string,
  idempotencyKey: string,
): Promise<CloseOutcome> {
  const body: Schemas['IntakeClose'] =
    request.exceptionNote === undefined
      ? { reviewed_assessment: request.reviewedAssessment }
      : {
          reviewed_assessment: request.reviewedAssessment,
          parity_exception: { note: request.exceptionNote },
        };
  const result = await client.POST('/hub-intakes/{id}/close', {
    params: {
      path: { id: intakeId },
      header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
    },
    body,
  });
  try {
    const answer = answerOf(result);
    const closed = parseClosed(answer.data);
    if (closed?.id.toLowerCase() !== intakeId.toLowerCase())
      throw unexpectedResponse(answer.status);
    return { kind: 'closed' };
  } catch (error) {
    if (error instanceof OperationFailure && namesRule(error, 'assessment_changed')) {
      const current = parseClosure(detailsOf(result.error).current_assessment);
      if (current?.intake_id.toLowerCase() === intakeId.toLowerCase()) {
        return { kind: 'assessment-changed', current };
      }
    }
    throw error;
  }
}

/**
 * `reopenHubIntake` (`hub.intake.reopen`): a senior officer reopens a closed vendor, with a reason, on the vendor's `If-Match` and under an `Idempotency-Key`. The vendor goes back to being
 * itemized and the close it undoes is kept; the API answers the intake as it now stands.
 */
export async function reopenIntake(
  client: ApiClient,
  intakeId: string,
  reason: string,
  version: string,
  idempotencyKey: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/hub-intakes/{id}/reopen', {
      params: {
        path: { id: intakeId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: { reason },
    }),
  );
  const reopened = parseReopened(answer.data);
  if (reopened?.id.toLowerCase() !== intakeId.toLowerCase())
    throw unexpectedResponse(answer.status);
}

// ---- Who pays after the freeze -------------------------------------------------------------------------------------------------------------------

export interface CorrectionWithVersion {
  readonly correction: CorrectionView;
  readonly version: string;
}

function correctionOf(answer: {
  readonly data: unknown;
  readonly status: number;
  readonly etag: string | undefined;
}): CorrectionWithVersion {
  const correction = parseCorrection(answer.data);
  if (correction === undefined || answer.etag === undefined)
    throw unexpectedResponse(answer.status);
  return { correction, version: answer.etag };
}

/** `requestPayerCorrection` (`pricing.correction.create`): asks to change how the locked price of a frozen order is shared, with a reason, on the order's version. The intent is proposed, never a portion. */
export async function requestPayerCorrection(
  client: ApiClient,
  orderId: string,
  proposed: PayerChoiceBody,
  note: string,
  version: string,
  idempotencyKey: string,
): Promise<CorrectionWithVersion> {
  const answer = answerOf(
    await client.POST('/orders/{id}/payer-correction', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: { proposed, note },
    }),
  );
  const made = correctionOf(answer);
  if (made.correction.order_id.toLowerCase() !== orderId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return made;
}

/** `approvePayerCorrection` (`pricing.correction.approve`): a checker approves or rejects a correction, on the version of the correction that was read. An approval re-runs the commercial gate from the new portions. */
export async function decidePayerCorrection(
  client: ApiClient,
  correctionId: string,
  decision: 'APPROVE' | 'REJECT',
  note: string | undefined,
  version: string,
  idempotencyKey: string,
  consent?: VendorConsentBody,
): Promise<CorrectionWithVersion> {
  const answer = answerOf(
    await client.POST('/payer-corrections/{id}/decision', {
      params: {
        path: { id: correctionId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: {
        decision,
        ...(note === undefined ? {} : { note }),
        // The Vendor's consent is the officer's own entry, carried only by an approval (contract 5.209.0): never made up, never defaulted, never sent with a rejection.
        ...(decision === 'APPROVE' && consent !== undefined
          ? { vendor_consent: { channel: consent.channel, given_by: consent.given_by } }
          : {}),
      },
    }),
  );
  const decided = correctionOf(answer);
  if (decided.correction.id.toLowerCase() !== correctionId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return decided;
}

/**
 * `recordPayerCorrectionAgreement` (contract 5.209.0, the independent review of PR #158, finding 1): an officer who **received** the recipient's agreement to a correction that makes the recipient pay more records it, **as it
 * was received** (by phone call or on WhatsApp, never the one told as the other), with **the amount the API worked out for the recipient** (the officer states it, and the API refuses another), on the version of the correction
 * that was read and under a key. It records financial consent and nothing else: no call is made and the delivery is not confirmed. Nothing here is chosen for the officer, and the answer is judged to be this correction's.
 */
export async function recordPayerCorrectionAgreement(
  client: ApiClient,
  correctionId: string,
  channel: AgreementChannel,
  amountMinor: number,
  version: string,
  idempotencyKey: string,
): Promise<CorrectionWithVersion> {
  const answer = answerOf(
    await client.POST('/payer-corrections/{id}/recipient-agreement', {
      params: {
        path: { id: correctionId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: { channel, recipient_amount: { amount_minor: amountMinor, currency: 'GHS' } },
    }),
  );
  const recorded = correctionOf(answer);
  if (recorded.correction.id.toLowerCase() !== correctionId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return recorded;
}

// ---- The address of a confirmed order that moves its route or its price (S1.39g) ----------------------------------------------------------------

export interface TermsChangeWithVersion {
  readonly change: TermsChangeView;
  readonly version: string;
}

function termsChangeOf(answer: {
  readonly data: unknown;
  readonly status: number;
  readonly etag: string | undefined;
}): TermsChangeWithVersion {
  const change = parseTermsChange(answer.data);
  if (change === undefined || answer.etag === undefined) throw unexpectedResponse(answer.status);
  return { change, version: answer.etag };
}

/**
 * What a refused change of address offers the officer instead (D-CL63): where the server cannot place the new address (`zone_unresolved`) the zones of the hub are offered, and where it places it in
 * two (`zone_ambiguous`) the zones it matched (`details.candidates`), for the officer to choose one and say why, as when itemizing. **Nothing else of a refusal's details is read.**
 */
export type AddressOffer =
  | { readonly why: 'ambiguous'; readonly zones: readonly ZoneCandidateView[] }
  | { readonly why: 'unresolved' };

const offers = new WeakMap<OperationFailure, AddressOffer>();

function keepOffer(error: unknown, result: Parameters<typeof answerOf>[0]): void {
  if (!(error instanceof OperationFailure)) return;
  if (namesRule(error, 'zone_ambiguous')) {
    const zones = parseCandidates(detailsOf(result.error).candidates);
    // An ambiguous refusal that does not name its zones is offered as an address no zone matches: the zones of the hub.
    offers.set(error, zones === undefined ? { why: 'unresolved' } : { why: 'ambiguous', zones });
  } else if (namesRule(error, 'zone_unresolved')) {
    offers.set(error, { why: 'unresolved' });
  }
}

/** What the refusal of `requestOrderTermsChange` offers the officer to choose, if it is the refusal of an address no zone matches or that two do. */
export const addressOfferOf = (error: unknown): AddressOffer | undefined =>
  error instanceof OperationFailure ? offers.get(error) : undefined;

/**
 * `requestOrderTermsChange` (`hub.intake.itemize`, and the key of repricing where the server finds the address crosses a service area): asks to send a confirmed order to another address, with a reason, on the
 * order's version and under a key. **The portal sends the address and the reason and nothing else** (and, where the server could not place the address, the zone the officer chose and why, D-CL63): the kind, the route and the price are the server's, and the answer says them in actual amounts.
 */
export async function requestOrderTermsChange(
  client: ApiClient,
  orderId: string,
  location: { readonly address: string; readonly landmark?: string },
  note: string,
  version: string,
  idempotencyKey: string,
  zone?: { readonly zone_id: string; readonly note: string },
): Promise<TermsChangeWithVersion> {
  const result = await client.POST('/orders/{id}/terms-change', {
    params: {
      path: { id: orderId },
      header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
    },
    body: {
      location,
      note,
      ...(zone === undefined ? {} : { destination_zone_authorization: zone }),
    },
  });
  let answer: ReturnType<typeof answerOf>;
  try {
    answer = answerOf(result);
  } catch (error) {
    keepOffer(error, result);
    throw error;
  }
  const made = termsChangeOf(answer);
  if (made.change.order_id.toLowerCase() !== orderId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return made;
}

/** The day a change of terms asks for, who asked for it and the reason that belongs to them (the contract's `OrderTermsChangeRequest`): all three, and never with a place. */
export type OrderDayRequest = Required<
  Pick<
    Schemas['OrderTermsChangeRequest'],
    'committed_date' | 'change_reason_code' | 'requested_by_party'
  >
>;

/**
 * `requestOrderTermsChange` for **a day** (SLICE-002, B10-02; `hub.intake.itemize`, and the key of repricing: a day that changes the price is a repricing, and the server says so): asks to promise a confirmed
 * order for another day when that adds or removes the corridor's off-day fee, **which a revision of the promise never does** (`price_would_change`). The same operation, endpoint and answer as the request for
 * another address, with the body the contract gives it: **the day, the party that asked, the reason that is theirs and a note, and never a place** (the two are one change at a time, `one_change_at_a_time`),
 * on **the order's own version** (the `ETag` of `getOrder`, never the list of promises') and under a key. The server classifies the change, works out the price for the day and who pays it, and a checker decides:
 * nothing here works out a price, a day or a state. The answer is judged to be this order's and **for the day that was asked**, so that a request for something else is an answer that is not the API's.
 */
export async function requestOrderDayChange(
  client: ApiClient,
  orderId: string,
  day: OrderDayRequest,
  note: string,
  version: string,
  idempotencyKey: string,
): Promise<TermsChangeWithVersion> {
  const answer = answerOf(
    await client.POST('/orders/{id}/terms-change', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: {
        committed_date: day.committed_date,
        change_reason_code: day.change_reason_code,
        requested_by_party: day.requested_by_party,
        note,
      },
    }),
  );
  const made = termsChangeOf(answer);
  if (
    made.change.order_id.toLowerCase() !== orderId.toLowerCase() ||
    made.change.new_committed_date !== day.committed_date
  ) {
    throw unexpectedResponse(answer.status);
  }
  return made;
}

/**
 * `recordOrderTermsAgreement` (contract 5.208.0, the owner's decisions 1 and 7 of 22 December 2026): an officer who **received** the recipient's agreement to a dearer change records it, **as it was received** (by
 * phone call or on WhatsApp, never the one told as the other), with **the amount the API proposed for the recipient** (the officer states it, and the API refuses another), on the version of the change that was read and
 * under a key. It records financial consent and nothing else: no call is made and the delivery is not confirmed. Nothing here is chosen for the officer, and the answer is judged to be this change's.
 */
export async function recordOrderTermsAgreement(
  client: ApiClient,
  changeId: string,
  channel: AgreementChannel,
  amountMinor: number,
  version: string,
  idempotencyKey: string,
): Promise<TermsChangeWithVersion> {
  const answer = answerOf(
    await client.POST('/order-terms-changes/{id}/recipient-agreement', {
      params: {
        path: { id: changeId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: { channel, recipient_amount: { amount_minor: amountMinor, currency: 'GHS' } },
    }),
  );
  const recorded = termsChangeOf(answer);
  if (recorded.change.id.toLowerCase() !== changeId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return recorded;
}

/**
 * `decideOrderTermsChange`: a checker approves (naming the terms they read) or rejects, on the version of the change that was read and under a key.
 *
 * **The sender's consent** (the review of Batch 11, finding D; `vendor_consent`) is carried **only by an approval and only when the officer gave one**: how it was given and who gave it, as the contract names them
 * and nothing else. It is the officer's own entry, so this act never makes one up, never defaults one and never sends one with a rejection (the API records a consent only with an approval, and a page that
 * sent one with a rejection would say it had recorded something it had not). A consent belongs to the terms it was given for: it travels in the same request as the digest of those terms (`reviewedTerms`), and the
 * caller builds the request once (so that a retry after an outcome that is not known is this request again, byte for byte, under the same key and the same version).
 */
export async function decideOrderTermsChange(
  client: ApiClient,
  changeId: string,
  decision: 'APPROVE' | 'REJECT',
  reviewedTerms: string,
  note: string | undefined,
  version: string,
  idempotencyKey: string,
  consent?: VendorConsentBody,
): Promise<TermsChangeWithVersion> {
  const answer = answerOf(
    await client.POST('/order-terms-changes/{id}/decision', {
      params: {
        path: { id: changeId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body: {
        decision,
        ...(decision === 'APPROVE' ? { reviewed_terms: reviewedTerms } : {}),
        ...(note === undefined ? {} : { note }),
        ...(decision === 'APPROVE' && consent !== undefined
          ? { vendor_consent: { channel: consent.channel, given_by: consent.given_by } }
          : {}),
      },
    }),
  );
  const decided = termsChangeOf(answer);
  if (decided.change.id.toLowerCase() !== changeId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return decided;
}
