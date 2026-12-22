import { createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ORDER_A, record } from '../../test-support/confirmation-fixture';
import { installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import {
  addOrderContact,
  claimRecipientCall,
  confirmOrderContact,
  correctOrderRecipient,
  decideHoldExtension,
  endOrderContact,
  escalateRecipientConfirmation,
  readOrderToCorrect,
  recordConfirmationAttempt,
  recordContactInstruction,
  recordHoldFollowUp,
  reinstateRefusedConfirmation,
  sendPreDeliverySms,
} from './confirmation-commands';

/**
 * The wire shape of the acts of the confirmation screens (SLICE-002, E2), read from the requests the real client puts on the wire: the method, the path, **the headers each operation declares and no
 * other** and the body in the contract's names. An `Idempotency-Key` goes with the nine acts that declare one; a claim, the confirming and the ending of a contact take none; **only the correction of
 * the recipient takes a version**, the `ETag` of `getOrder`.
 */
const KEY = 'key-0001';
const VERSION = '"v7"';
const CONTACT = 'c1c2c3c4-d1d2-4e1e-8f1f-a1a2a3a4a5a6';

let api: FakeApi;
const client = () => createBrowserApiClient();
beforeEach(() => {
  document.cookie = 'melarc_csrf=csrf-token; path=/';
});
afterEach(() => {
  api.restore();
  document.cookie = 'melarc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

const last = () => {
  const request = api.requests.at(-1);
  if (request === undefined) throw new Error('nothing was sent');
  return request;
};
const bodyOf = async (): Promise<unknown> => last().clone().json();
const route = (verb: string, path: string, handler: () => Response) => {
  api = installFakeApi({ [`${verb} ${path}`]: handler });
};

describe('the acts that take a key and no version', () => {
  it('recordConfirmationAttempt posts the call about the version it read, under a key', async () => {
    route('POST', `/orders/${ORDER_A}/confirmation/attempts`, () => json(201, record()));
    await recordConfirmationAttempt(
      client(),
      ORDER_A,
      {
        contact_version: '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80',
        outcome: 'unreachable',
        reason_code: 'NO_ANSWER',
      },
      KEY,
    );
    expect(last().headers.get('Idempotency-Key')).toBe(KEY);
    expect(last().headers.get('If-Match')).toBeNull();
    expect(await bodyOf()).toEqual({
      contact_version: '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80',
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
    });
  });

  it('refuses a record that is not the parcel’s', async () => {
    route('POST', `/orders/${ORDER_A}/confirmation/attempts`, () =>
      json(201, record({ order_id: '9a9a9a9a-9a9a-4a9a-8a9a-9a9a9a9a9a9a' })),
    );
    await expect(
      recordConfirmationAttempt(
        client(),
        ORDER_A,
        { contact_version: '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80', outcome: 'confirmed' },
        KEY,
      ),
    ).rejects.toThrow();
  });

  it.each([
    [
      'sendPreDeliverySms',
      'POST',
      `/orders/${ORDER_A}/pre-delivery-sms`,
      () => json(200, { service_date: '2026-12-19', state: 'QUEUED', may_send_now: false }),
      () => sendPreDeliverySms(client(), ORDER_A, KEY),
    ],
    [
      'addOrderContact',
      'POST',
      `/orders/${ORDER_A}/contacts`,
      () =>
        json(201, {
          created: true,
          reconfirmed_only: false,
          contact: {
            id: CONTACT,
            purpose: 'ALTERNATIVE_LINE',
            name: null,
            phone: '+233244000111',
            source: 'OPS',
            recorded_by_type: 'STAFF',
            recorded_at: '2026-12-19T08:00:00.000Z',
            state: 'ACTIVE',
            ended_at: null,
            reconfirmed_for_date: false,
          },
        }),
      () =>
        addOrderContact(
          client(),
          ORDER_A,
          { purpose: 'ALTERNATIVE_LINE', source: 'OPS', phone: '+233244000111' },
          KEY,
        ),
    ],
    [
      'recordContactInstruction',
      'POST',
      `/orders/${ORDER_A}/contact-instructions`,
      () => json(201, { instruction_id: CONTACT }),
      () =>
        recordContactInstruction(
          client(),
          ORDER_A,
          { source: 'WHATSAPP', kind: 'NOTE', from_name: 'Kofi' },
          KEY,
        ),
    ],
    [
      'escalateRecipientConfirmation',
      'POST',
      `/orders/${ORDER_A}/confirmation/escalate`,
      () => json(200, { order_id: ORDER_A, state: 'ESCALATED', reason_code: 'RECIPIENT_NO_DATE' }),
      () =>
        escalateRecipientConfirmation(
          client(),
          ORDER_A,
          { reason_code: 'RECIPIENT_NO_DATE', note: 'No day' },
          KEY,
        ),
    ],
    [
      'reinstateRefusedConfirmation',
      'POST',
      `/orders/${ORDER_A}/confirmation/reinstate`,
      () =>
        json(200, {
          order_id: ORDER_A,
          reinstated: false,
          recipient_recorded: true,
          vendor_recorded: false,
        }),
      () =>
        reinstateRefusedConfirmation(
          client(),
          ORDER_A,
          { party: 'RECIPIENT', note: 'Wants it' },
          KEY,
        ),
    ],
    [
      'recordHoldFollowUp',
      'POST',
      `/orders/${ORDER_A}/hold-follow-up`,
      () =>
        json(201, { id: CONTACT, order_id: ORDER_A, purpose: 'FOLLOW_UP', follow_up_date: null }),
      () => recordHoldFollowUp(client(), ORDER_A, { purpose: 'FOLLOW_UP', note: 'Later' }, KEY),
    ],
    [
      'decideHoldExtension',
      'POST',
      `/orders/${ORDER_A}/hold-extension`,
      () =>
        json(201, {
          order_id: ORDER_A,
          expires_on: '2026-12-29',
          original_deadline: '2026-12-22',
          late_approval: false,
          delivery_date_limit: null,
        }),
      () =>
        decideHoldExtension(
          client(),
          ORDER_A,
          { reason: 'Travelling', vendor_agreement: 'Agreed' },
          KEY,
        ),
    ],
  ])('%s sends its key and no version', async (_name, verb, path, handler, act) => {
    route(verb, path, handler);
    await act();
    expect(last().headers.get('Idempotency-Key')).toBe(KEY);
    expect(last().headers.get('If-Match')).toBeNull();
    expect(new URL(last().url).pathname).toBe(`/api/v1${path}`);
  });
});

describe('the acts that take neither', () => {
  it('claims a call, a takeover only when it is meant, with no key', async () => {
    route('POST', `/orders/${ORDER_A}/confirmation/claim`, () =>
      json(200, {
        order_ids: [ORDER_A],
        actor_type: 'OPS',
        claimed_at: '2026-12-19T08:40:00.000Z',
        expires_at: '2026-12-19T08:50:00.000Z',
        takeover: false,
      }),
    );
    await claimRecipientCall(client(), ORDER_A, false);
    expect(last().headers.get('Idempotency-Key')).toBeNull();
    expect(await bodyOf()).toEqual({});
    await claimRecipientCall(client(), ORDER_A, true);
    expect(await bodyOf()).toEqual({ takeover: true });
  });

  it('confirms and ends a contact with no key and no version', async () => {
    const contact = {
      id: CONTACT,
      purpose: 'ALTERNATIVE_LINE',
      name: null,
      phone: '+233244000111',
      source: 'OPS',
      recorded_by_type: 'STAFF',
      recorded_at: '2026-12-19T08:00:00.000Z',
      state: 'ACTIVE',
      ended_at: null,
      reconfirmed_for_date: true,
    };
    api = installFakeApi({
      [`POST /orders/${ORDER_A}/contacts/${CONTACT}/confirm`]: () => json(200, contact),
      [`POST /orders/${ORDER_A}/contacts/${CONTACT}/end`]: () =>
        json(200, { ...contact, state: 'ENDED' }),
    });
    await confirmOrderContact(client(), ORDER_A, CONTACT);
    expect(last().headers.get('Idempotency-Key')).toBeNull();
    await endOrderContact(client(), ORDER_A, CONTACT);
    expect(last().headers.get('Idempotency-Key')).toBeNull();
    expect(last().headers.get('If-Match')).toBeNull();
  });
});

describe('the correction of the recipient', () => {
  it('reads the order’s version and sends it as If-Match with a key and the instruction it applies', async () => {
    api = installFakeApi({
      [`GET /orders/${ORDER_A}`]: () =>
        json(
          200,
          {
            id: ORDER_A,
            code: 'ACC-OR-7KQ2MZ',
            recipient: { name: 'Ama Mensah', phone: '+233240123567' },
          },
          { ETag: VERSION },
        ),
      [`POST /orders/${ORDER_A}/recipient-correction`]: () =>
        json(200, { id: ORDER_A, code: 'ACC-OR-7KQ2MZ' }),
    });
    const read = await readOrderToCorrect(client(), ORDER_A);
    expect(read.etag).toBe(VERSION);
    await correctOrderRecipient(
      client(),
      ORDER_A,
      read.etag,
      {
        note: 'Corrected by the sender',
        instruction_id: CONTACT,
        recipient: { phone: '+233244555666' },
      },
      KEY,
    );
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.get('Idempotency-Key')).toBe(KEY);
    expect(await bodyOf()).toEqual({
      note: 'Corrected by the sender',
      instruction_id: CONTACT,
      recipient: { phone: '+233244555666' },
    });
  });

  it('refuses an order read with no version, for there is nothing to send as If-Match', async () => {
    api = installFakeApi({
      [`GET /orders/${ORDER_A}`]: () => json(200, { id: ORDER_A, code: 'ACC-OR-7KQ2MZ' }),
    });
    await expect(readOrderToCorrect(client(), ORDER_A)).rejects.toThrow();
  });
});
