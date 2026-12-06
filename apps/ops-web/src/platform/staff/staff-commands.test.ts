import { ApiError, createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import {
  BUNDLE_ID,
  bundleChangeFixture,
  CHANGE_ID,
  decidedChangeFixture,
  HUB_ID,
  OTHER_STAFF_ID,
  PRIVILEGED_BUNDLE_ID,
  STAFF_ID,
  staffIdentityFixture,
} from '../../test-support/staff-fixture';
import {
  decideBundleChange,
  offboardStaffIdentity,
  proposeBundleChange,
  reactivateStaffIdentity,
  suspendStaffIdentity,
} from './staff-commands';

/**
 * The wire shape of the three acts of a person's standing (SLICE-009, Milestone C, S9.24), read from the requests the real client puts on the wire: the method, the path, **the version read as
 * `If-Match`, exactly as the read gave it, and no `Idempotency-Key`** (none of the three takes one), and the body in the contract's names. Each answers with the record as it now stands and its
 * version, which is believed only if it is the person asked for, comes with its version and says the status the act makes.
 */
const VERSION = '"v7"';
const OTHER_ID = '99999999-2222-4333-8444-555555555555';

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

const answerFor = (status: Parameters<typeof staffIdentityFixture>[0]) =>
  json(200, staffIdentityFixture(status), { ETag: '"v8"' });

describe('suspendStaffIdentity', () => {
  const PATH = `POST /staff-identities/${STAFF_ID}/suspend`;

  // Break caught: a suspension sent without its grounds or its reason, with a key, or on a version other than the one read.
  it('posts the grounds and the reason under the version read, and no key, and answers with the suspended record', async () => {
    api = installFakeApi({ [PATH]: () => answerFor({ status: 'SUSPENDED' }) });

    const record = await suspendStaffIdentity(client(), STAFF_ID, VERSION, {
      grounds: 'SECURITY_BREACH',
      reason: 'Shared a password',
    });

    expect(last().method).toBe('POST');
    expect(new URL(last().url).pathname).toBe(`/api/v1/staff-identities/${STAFF_ID}/suspend`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ grounds: 'SECURITY_BREACH', reason: 'Shared a password' });
    // The answer is the record as it now stands, with the version the next act takes: the ETag of the answer, exactly as sent. It carries no grounds: the audit holds them.
    expect(record.identity.status).toBe('SUSPENDED');
    expect(record.etag).toBe('"v8"');
    expect(Object.keys(record.identity)).not.toContain('suspension_grounds');
  });

  // Break caught: an answer that is not this act's (another person, the status the person already had, no version) believed as the act done.
  it.each([
    ['a person that is not suspended', answerFor({ status: 'ACTIVE' })],
    ['another person', answerFor({ status: 'SUSPENDED', id: OTHER_ID })],
    ['a record with no version', json(200, staffIdentityFixture({ status: 'SUSPENDED' }))],
    ['a body that is not a person', json(200, { id: STAFF_ID }, { ETag: '"v8"' })],
  ])('refuses an answer that is %s', async (_label, response) => {
    api = installFakeApi({ [PATH]: () => response.clone() });

    await expect(
      suspendStaffIdentity(client(), STAFF_ID, VERSION, {
        grounds: 'SAFETY_VIOLATION',
        reason: 'Why',
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  // An identifier with letters, so that its capitals are not itself (the fixture's own is all digits).
  it('believes an answer for the person asked for whatever the case of the identifier', async () => {
    const upper = OTHER_STAFF_ID.toUpperCase();
    expect(upper).not.toBe(OTHER_STAFF_ID);
    api = installFakeApi({
      [`POST /staff-identities/${upper}/suspend`]: () =>
        answerFor({ status: 'SUSPENDED', id: OTHER_STAFF_ID }),
    });

    const record = await suspendStaffIdentity(client(), upper, VERSION, {
      grounds: 'SAFETY_VIOLATION',
      reason: 'Why',
    });

    expect(record.identity.id).toBe(OTHER_STAFF_ID);
  });
});

describe('reactivateStaffIdentity', () => {
  const PATH = `POST /staff-identities/${STAFF_ID}/reactivate`;

  // Break caught: a reactivation sent with grounds, a status or a key, or one that is told as signing the person in.
  it('posts the reason alone under the version read, and no key, and answers with the active record', async () => {
    api = installFakeApi({ [PATH]: () => answerFor({ status: 'ACTIVE' }) });

    const record = await reactivateStaffIdentity(client(), STAFF_ID, VERSION, 'Retrained');

    expect(new URL(last().url).pathname).toBe(`/api/v1/staff-identities/${STAFF_ID}/reactivate`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ reason: 'Retrained' });
    expect(record.identity.status).toBe('ACTIVE');
    expect(record.etag).toBe('"v8"');
  });

  it('refuses an answer that says the person is still suspended', async () => {
    api = installFakeApi({ [PATH]: () => answerFor({ status: 'SUSPENDED' }) });

    await expect(
      reactivateStaffIdentity(client(), STAFF_ID, VERSION, 'Why'),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('offboardStaffIdentity', () => {
  const PATH = `POST /staff-identities/${STAFF_ID}/offboard`;

  // Break caught: an offboarding sent with a second approver, a status or a key, or on a version other than the one read.
  it('posts the reason alone under the version read, and no key, and answers with the offboarded record', async () => {
    api = installFakeApi({ [PATH]: () => answerFor({ status: 'OFFBOARDED' }) });

    const record = await offboardStaffIdentity(client(), STAFF_ID, VERSION, 'Left the company');

    expect(new URL(last().url).pathname).toBe(`/api/v1/staff-identities/${STAFF_ID}/offboard`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ reason: 'Left the company' });
    expect(record.identity.status).toBe('OFFBOARDED');
    expect(record.etag).toBe('"v8"');
    expect(record.identity.primary_hub_id).toBe(HUB_ID);
  });

  it('refuses an answer that says the person is not offboarded', async () => {
    api = installFakeApi({ [PATH]: () => answerFor({ status: 'SUSPENDED' }) });

    await expect(offboardStaffIdentity(client(), STAFF_ID, VERSION, 'Why')).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});

/**
 * The two acts of a change of role (SLICE-009, Milestone D, S9.29), read from the wire as the real client puts them there: **the version read as `If-Match` and no `Idempotency-Key`**, a proposal that
 * names the bundle proposed and **no bundle it changes from**, and a decision that names **the proposal and no bundle at all**. Each answer is the change, believed only if it is the act's.
 */
describe('proposeBundleChange', () => {
  const PATH = `POST /staff-identities/${STAFF_ID}/bundle`;

  // Break caught: a proposal sent with an origin bundle (which would apply a stale proposal silently), with a key, or on a version other than the one read.
  it('posts the bundle proposed, the reason and the note under the version read, and no key and no origin', async () => {
    api = installFakeApi({ [PATH]: () => json(200, bundleChangeFixture()) });

    const change = await proposeBundleChange(client(), STAFF_ID, VERSION, {
      to_role_bundle_id: PRIVILEGED_BUNDLE_ID,
      reason_code: 'ROLE_CHANGE',
      note: 'Promoted after the review',
    });

    expect(last().method).toBe('POST');
    expect(new URL(last().url).pathname).toBe(`/api/v1/staff-identities/${STAFF_ID}/bundle`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({
      to_role_bundle_id: PRIVILEGED_BUNDLE_ID,
      reason_code: 'ROLE_CHANGE',
      note: 'Promoted after the review',
    });
    expect(change.state).toBe('PROPOSED');
    expect(change.id).toBe(CHANGE_ID);
  });

  it('sends no note when there is none', async () => {
    api = installFakeApi({ [PATH]: () => json(200, bundleChangeFixture()) });

    await proposeBundleChange(client(), STAFF_ID, VERSION, {
      to_role_bundle_id: PRIVILEGED_BUNDLE_ID,
      reason_code: 'ROLE_CHANGE',
    });

    expect(await bodyOf()).toEqual({
      to_role_bundle_id: PRIVILEGED_BUNDLE_ID,
      reason_code: 'ROLE_CHANGE',
    });
  });

  // Break caught: an answer that is not this act's believed as the change proposed.
  it.each([
    ['a change that is already decided', decidedChangeFixture()],
    ['a change to another bundle', bundleChangeFixture({ to_role_bundle_id: BUNDLE_ID })],
    ['a change of another person', bundleChangeFixture({ staff_identity_id: OTHER_STAFF_ID })],
    ['a body that is not a change', { id: CHANGE_ID }],
  ])('refuses an answer that is %s', async (_label, body) => {
    api = installFakeApi({ [PATH]: () => json(200, body) });

    await expect(
      proposeBundleChange(client(), STAFF_ID, VERSION, {
        to_role_bundle_id: PRIVILEGED_BUNDLE_ID,
        reason_code: 'ROLE_CHANGE',
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('decideBundleChange', () => {
  const PATH = `POST /staff-identities/${STAFF_ID}/bundle/approve`;

  // Break caught (D-09-09 (e)): a decision that names a bundle (an approver who could alter what they approve), names no proposal, sends a key, or is sent on another version than the one read.
  it.each([
    [true, 'APPROVED'],
    [false, 'REJECTED'],
  ] as const)(
    'posts the proposal named and the decision (approved: %s) under the version read, with no bundle and no key',
    async (approved, state) => {
      api = installFakeApi({ [PATH]: () => json(200, decidedChangeFixture({ state })) });

      const change = await decideBundleChange(client(), STAFF_ID, VERSION, {
        bundle_change_id: CHANGE_ID,
        approved,
      });

      expect(new URL(last().url).pathname).toBe(
        `/api/v1/staff-identities/${STAFF_ID}/bundle/approve`,
      );
      expect(last().headers.get('If-Match')).toBe(VERSION);
      expect(last().headers.has('Idempotency-Key')).toBe(false);
      const body = (await bodyOf()) as Record<string, unknown>;
      expect(body).toEqual({ bundle_change_id: CHANGE_ID, approved });
      expect(Object.keys(body).filter((field) => /bundle_id|role/.test(field))).toEqual([]);
      expect(change.state).toBe(state);
    },
  );

  it('sends the note when there is one', async () => {
    api = installFakeApi({ [PATH]: () => json(200, decidedChangeFixture()) });

    await decideBundleChange(client(), STAFF_ID, VERSION, {
      bundle_change_id: CHANGE_ID,
      approved: true,
      note: 'Checked with the hub lead',
    });

    expect(await bodyOf()).toEqual({
      bundle_change_id: CHANGE_ID,
      approved: true,
      note: 'Checked with the hub lead',
    });
  });

  // Break caught: an answer for another proposal, or in the state the decision does not make, believed as the decision done.
  it.each([
    ['still awaiting a decision', true, bundleChangeFixture()],
    ['refused when it was approved', true, decidedChangeFixture({ state: 'REJECTED' })],
    ['approved when it was refused', false, decidedChangeFixture()],
    [
      'another proposal',
      true,
      decidedChangeFixture({ id: 'e1000000-0000-4000-8000-000000000009' }),
    ],
  ] as const)('refuses an answer that is %s', async (_label, approved, body) => {
    api = installFakeApi({ [PATH]: () => json(200, body) });

    await expect(
      decideBundleChange(client(), STAFF_ID, VERSION, { bundle_change_id: CHANGE_ID, approved }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
