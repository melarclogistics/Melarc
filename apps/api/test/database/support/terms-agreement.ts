import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { API, OPS, type Actor } from './staff-routes.js';

/**
 * What a rise of a payer's share needs, for the cases that ask a change of terms and approve it to see what follows (the owner's decision 1 of 22 December 2026, contract 5.208.0): **each payer whose own share
 * rises agrees to it, whatever the change is behind**. The Vendor's consent is named with the decision (its channel and who gave it); the recipient's agreement is recorded beforehand, as it was received, by the
 * officer who asked. A change that raises neither share needs neither, and these helpers add nothing to it. The cases of `consent-declined-request` and `terms-agreement` ask for each by itself, on purpose.
 */
interface Allocation {
  readonly sender_minor: number;
  readonly recipient_minor: number;
}

/** The members of a change of terms (`OrderTermsChange`) these helpers read: the two portions it moves between. */
export interface MovesShares {
  readonly id: string;
  readonly kind?: string;
  readonly previous: { readonly payer_allocation: Allocation };
  readonly proposed: { readonly payer_allocation: Allocation };
}

export const senderShareRises = (change: MovesShares): boolean =>
  change.proposed.payer_allocation.sender_minor > change.previous.payer_allocation.sender_minor;
export const recipientShareRises = (change: MovesShares): boolean =>
  change.proposed.payer_allocation.recipient_minor >
  change.previous.payer_allocation.recipient_minor;

/** The Vendor's consent, as the decision names it. */
export const VENDOR_CONSENT = { channel: 'PHONE', given_by: 'The shop owner' } as const;

/** The members a decision adds where the Vendor's own share rises: its consent, and nothing otherwise. */
export const consentOf = (change: MovesShares): { vendor_consent?: typeof VENDOR_CONSENT } =>
  senderShareRises(change) ? { vendor_consent: VENDOR_CONSENT } : {};

/**
 * The officer who asked records what the recipient agreed to pay, as they received it, when the change raises the recipient's share (and does nothing when it does not): the answer of the record, or `undefined`
 * for a change that needs none. The record is made on the `ETag` of the change as the recorder reads it.
 */
export async function recordsAgreementIfNeeded(
  actor: Pick<Actor, 'client'>,
  change: MovesShares,
  channel: 'PHONE_CALL' | 'WHATSAPP' = 'PHONE_CALL',
): Promise<TestResponse | undefined> {
  if (!recipientShareRises(change)) return undefined;
  const shown = await actor.client.get(`${API}/order-terms-changes/${change.id}`);
  // A retry of the request that made the change finds the agreement already recorded: it is recorded once.
  const standing = (
    shown.json() as { decision_facts?: { recipient_agreement?: { state?: string } } }
  ).decision_facts?.recipient_agreement?.state;
  if (standing === 'GIVEN') return undefined;
  const recorded = await actor.client.post(
    `${API}/order-terms-changes/${change.id}/recipient-agreement`,
    {
      channel,
      recipient_amount: {
        amount_minor: change.proposed.payer_allocation.recipient_minor,
        currency: 'GHS',
      },
    },
    {
      origin: OPS,
      headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(recorded.status, recorded.text).toBe(201);
  return recorded;
}

/**
 * What a rise of a payer's share needs of a **payer correction** (the review of PR #158, finding 1, contract 5.209.0): the same rule by the other route. A case that corrects who pays only to arrange a parcel
 * names the Vendor's consent with the approval (a consent nobody needed is not kept as if it were evidence) and, where the correction raises the recipient's share, has the officer who asked record the agreement
 * first. The cases of `payer-correction-agreement` ask for each by itself, on purpose.
 */
export const APPROVE_CORRECTION = { decision: 'APPROVE', vendor_consent: VENDOR_CONSENT } as const;

/**
 * The officer who asked records what the recipient agreed to pay, as they received it, when the correction would raise the recipient's share (and does nothing when it does not): the answer of the record, or
 * `undefined` for a correction that needs none. The record is made on the `ETag` of the correction as the recorder reads it, so the decision is then asked on the `ETag` as it stands afterwards.
 */
export async function recordsCorrectionAgreementIfNeeded(
  actor: Pick<Actor, 'client'>,
  correctionId: string,
  channel: 'PHONE_CALL' | 'WHATSAPP' = 'PHONE_CALL',
): Promise<TestResponse | undefined> {
  const shown = await actor.client.get(`${API}/payer-corrections/${correctionId}`);
  expect(shown.status, shown.text).toBe(200);
  const correction = shown.json() as {
    state: string;
    previous_allocation: Allocation;
    proposed_allocation: Allocation;
    decision_facts?: { recipient_agreement?: { state?: string } };
  };
  // A correction that is decided takes no record, and one that raises nothing the recipient pays asks for none.
  if (correction.state !== 'REQUESTED') return undefined;
  if (
    correction.proposed_allocation.recipient_minor <= correction.previous_allocation.recipient_minor
  ) {
    return undefined;
  }
  if (correction.decision_facts?.recipient_agreement?.state === 'GIVEN') return undefined;
  const recorded = await actor.client.post(
    `${API}/payer-corrections/${correctionId}/recipient-agreement`,
    {
      channel,
      recipient_amount: {
        amount_minor: correction.proposed_allocation.recipient_minor,
        currency: 'GHS',
      },
    },
    {
      origin: OPS,
      headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(recorded.status, recorded.text).toBe(201);
  return recorded;
}
