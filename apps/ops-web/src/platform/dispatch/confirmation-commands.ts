import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { uuidOf } from '../staff/staff-shape';
import {
  parseClaim,
  parseContact,
  parseExtensionGranted,
  parseMorningNotice,
  parseOrderVersion,
  parseRecord,
  type ClaimView,
  type ConfirmationRecordView,
  type ExtensionGrantedView,
  type MorningNoticeView,
  type OrderContactView,
  type OrderVersionView,
} from './confirmation-shape';

/**
 * The acts of the recipient-confirmation screens (SLICE-002, E2). Each sends one request and answers with what the API answered, judged (`confirmation-shape.ts`): a success status with a body that is not
 * the record asked about is an answer that is not the API's (`unexpected-response`), which a confirmed command reads as an outcome that is not known, because the act may have been done.
 *
 * **The headers are the contract's, operation by operation, and no other.** An `Idempotency-Key` goes with `recordConfirmationAttempt`, `sendPreDeliverySms`, `addOrderContact`,
 * `recordContactInstruction`, `recordHoldFollowUp`, `decideHoldExtension`, `reinstateRefusedConfirmation`, `escalateRecipientConfirmation` and `correctOrderRecipient`; `claimRecipientCall`,
 * `confirmOrderContact` and `endOrderContact` take none (a claim is idempotent by its nature), and **only `correctOrderRecipient` takes a version (`If-Match`, the order's `ETag` from `getOrder`)**. No
 * act sends a state, a count, a price or a number it worked out: the server decides, and the number a correction carries is the one the sender gave, sent as the officer typed it.
 */
export type ConfirmationAttemptBody = components['schemas']['ConfirmationAttempt'];
export type ContactInstructionBody = components['schemas']['ContactInstruction'];
export type OrderContactBody = components['schemas']['OrderContactCreate'];
export type HoldFollowUpBody = components['schemas']['HoldFollowUpRequest'];
export type HoldExtensionBody = components['schemas']['HoldExtensionRequest'];
export type ReinstatementBody = components['schemas']['ReinstatementRecord'];
export type EscalationBody = components['schemas']['RecipientConfirmationEscalation'];
export type RecipientCorrectionBody = components['schemas']['OrderRecipientCorrection'];

/** The claim of a parcel's call; `takeover` is told only when the officer meant to take it from whoever holds it. */
export async function claimRecipientCall(
  client: ApiClient,
  orderId: string,
  takeover: boolean,
): Promise<ClaimView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/confirmation/claim', {
      params: { path: { id: orderId } },
      body: takeover ? { takeover: true } : {},
    }),
  );
  const claim = parseClaim(answer.data);
  if (!claim?.order_ids.includes(orderId)) throw unexpectedResponse(answer.status);
  return claim;
}

/** `recordConfirmationAttempt`: one call, about the version of the facts it names. The answer is the record as it stands after it. */
export async function recordConfirmationAttempt(
  client: ApiClient,
  orderId: string,
  body: ConfirmationAttemptBody,
  idempotencyKey: string,
): Promise<ConfirmationRecordView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/confirmation/attempts', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const record = parseRecord(answer.data);
  if (record?.order_id !== orderId) throw unexpectedResponse(answer.status);
  return record;
}

/** `sendPreDeliverySms`: the morning text sent early. The answer says where the notice stands, never that the message arrived. */
export async function sendPreDeliverySms(
  client: ApiClient,
  orderId: string,
  idempotencyKey: string,
): Promise<MorningNoticeView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/pre-delivery-sms', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
    }),
  );
  const notice = parseMorningNotice(answer.data);
  if (notice === undefined || notice === null) throw unexpectedResponse(answer.status);
  return notice;
}

export async function addOrderContact(
  client: ApiClient,
  orderId: string,
  body: OrderContactBody,
  idempotencyKey: string,
): Promise<OrderContactView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/contacts', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const created: unknown = (answer.data as { contact?: unknown } | undefined)?.contact;
  const contact = parseContact(created);
  if (contact === undefined) throw unexpectedResponse(answer.status);
  return contact;
}

async function contactAct(
  client: ApiClient,
  act: 'confirm' | 'end',
  orderId: string,
  contactId: string,
): Promise<OrderContactView> {
  const params = { path: { id: orderId, contact_id: contactId } };
  const answer = answerOf(
    act === 'confirm'
      ? await client.POST('/orders/{id}/contacts/{contact_id}/confirm', { params })
      : await client.POST('/orders/{id}/contacts/{contact_id}/end', { params }),
  );
  const contact = parseContact(answer.data);
  if (contact?.id !== contactId) throw unexpectedResponse(answer.status);
  return contact;
}

/** `confirmOrderContact`: the contact is the recipient's for the delivery day. No key: asking twice says the same. */
export const confirmOrderContact = (client: ApiClient, orderId: string, contactId: string) =>
  contactAct(client, 'confirm', orderId, contactId);

/** `endOrderContact`: the contact is no longer one. No key: asking twice says the same. */
export const endOrderContact = (client: ApiClient, orderId: string, contactId: string) =>
  contactAct(client, 'end', orderId, contactId);

/** `recordContactInstruction`: what the sender said by WhatsApp, telephone or text, kept with its channel, who gave it and the officer. It changes nothing until it is applied. */
export async function recordContactInstruction(
  client: ApiClient,
  orderId: string,
  body: ContactInstructionBody,
  idempotencyKey: string,
): Promise<string> {
  const answer = answerOf(
    await client.POST('/orders/{id}/contact-instructions', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const id = uuidOf((answer.data as { instruction_id?: unknown } | undefined)?.instruction_id);
  if (id === undefined) throw unexpectedResponse(answer.status);
  return id;
}

/** What `getOrder` gave for a correction: the order's identity and **the `ETag` the correction takes as `If-Match`**. */
export interface OrderToCorrect {
  readonly order: OrderVersionView;
  readonly etag: string;
}

export async function readOrderToCorrect(
  client: ApiClient,
  orderId: string,
): Promise<OrderToCorrect> {
  const answer = answerOf(await client.GET('/orders/{id}', { params: { path: { id: orderId } } }));
  const order = parseOrderVersion(answer.data);
  if (order?.id !== orderId || answer.etag === undefined) throw unexpectedResponse(answer.status);
  return { order, etag: answer.etag };
}

/** `correctOrderRecipient`: the number (and name) the sender gave, applied to the order on the version read, under a key. The sender's answer must have been recorded first. */
export async function correctOrderRecipient(
  client: ApiClient,
  orderId: string,
  version: string,
  body: RecipientCorrectionBody,
  idempotencyKey: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/orders/{id}/recipient-correction', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body,
    }),
  );
  if (parseOrderVersion(answer.data)?.id !== orderId) throw unexpectedResponse(answer.status);
}

export async function escalateRecipientConfirmation(
  client: ApiClient,
  orderId: string,
  body: EscalationBody,
  idempotencyKey: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/orders/{id}/confirmation/escalate', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  if (uuidOf((answer.data as { order_id?: unknown } | undefined)?.order_id) !== orderId) {
    throw unexpectedResponse(answer.status);
  }
}

/** One word of the two that lift a refusal. The answer says whether both are now recorded. */
export async function reinstateRefusedConfirmation(
  client: ApiClient,
  orderId: string,
  body: ReinstatementBody,
  idempotencyKey: string,
): Promise<{ readonly reinstated: boolean }> {
  const answer = answerOf(
    await client.POST('/orders/{id}/confirmation/reinstate', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const data = answer.data as { order_id?: unknown; reinstated?: unknown } | undefined;
  if (uuidOf(data?.order_id) !== orderId || typeof data?.reinstated !== 'boolean') {
    throw unexpectedResponse(answer.status);
  }
  return { reinstated: data.reinstated };
}

/** `recordHoldFollowUp`: a follow-up date and a note, or a flag for the dispatch review. A write: the work key, not the read. */
export async function recordHoldFollowUp(
  client: ApiClient,
  orderId: string,
  body: HoldFollowUpBody,
  idempotencyKey: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/orders/{id}/hold-follow-up', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  if (uuidOf((answer.data as { order_id?: unknown } | undefined)?.order_id) !== orderId) {
    throw unexpectedResponse(answer.status);
  }
}

/** `decideHoldExtension`: the one extension a hold may have, with the reason and the sender's agreement. The server says whether this parcel may have it, and what it changed is what it answers. */
export async function decideHoldExtension(
  client: ApiClient,
  orderId: string,
  body: HoldExtensionBody,
  idempotencyKey: string,
): Promise<ExtensionGrantedView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/hold-extension', {
      params: { path: { id: orderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const granted = parseExtensionGranted(answer.data);
  if (granted?.order_id !== orderId) throw unexpectedResponse(answer.status);
  return granted;
}
