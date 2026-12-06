import { ApiError, createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import {
  OTHER_RIDER_ID,
  pendingRider,
  riderApplicationFixture,
  riderDetailFixture,
  riderFixture,
  riderStandingFixture,
  RIDER_HUB_ID,
  RIDER_ID,
  unboundRider,
} from '../../test-support/rider-fixture';
import {
  createRider,
  decideRider,
  offboardRider,
  reactivateRider,
  setRiderAvailability,
  suspendRider,
} from './rider-commands';
import type { RiderGrounds } from './rider-shape';

/**
 * The wire shape of the two acts of rider onboarding (SLICE-009, S9.9), read from the requests the real client puts on the wire: the method, the path, the headers each operation declares
 * and no other, and the body in the contract's names. `createRiderIdentity` takes a key and no version; `approveRiderIdentity` takes the version read (`If-Match`) and no key.
 */
const VERSION = '"v7"';
const KEY = 'key-0001';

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

describe('createRider', () => {
  // Break caught (AC-RIDER-02, AC-RIDER-11): a request with a field the schema refuses, a version, or no key, so that a retry makes a second rider.
  it('posts the name, the phone and the hub under a key and no version, and answers with the rider made', async () => {
    api = installFakeApi({
      'POST /ops/riders': () => json(200, riderDetailFixture(pendingRider(), []), { ETag: '"r1"' }),
    });

    const made = await createRider(
      client(),
      { full_name: 'Kwame Mensah', phone: '+233201234567', primary_hub_id: RIDER_HUB_ID },
      KEY,
    );

    expect(made).toEqual(pendingRider());
    expect(new URL(last().url).pathname).toBe('/api/v1/ops/riders');
    expect(last().method).toBe('POST');
    expect(last().headers.get('Idempotency-Key')).toBe(KEY);
    expect(last().headers.has('If-Match')).toBe(false);
    expect(await bodyOf()).toEqual({
      full_name: 'Kwame Mensah',
      phone: '+233201234567',
      primary_hub_id: RIDER_HUB_ID,
    });
  });

  // Break caught: a creation answered as an active rider, or with no rider, believed as the one made (the creation always lands awaiting approval).
  it.each([
    ['a rider that is not awaiting approval', riderDetailFixture(unboundRider(), [])],
    ['a body that is not a rider', { rider: { id: RIDER_ID }, devices: [] }],
  ])('refuses %s', async (_label, body) => {
    api = installFakeApi({ 'POST /ops/riders': () => json(200, body, { ETag: '"r1"' }) });

    await expect(
      createRider(
        client(),
        { full_name: 'Kwame Mensah', phone: '+233201234567', primary_hub_id: RIDER_HUB_ID },
        KEY,
      ),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('decideRider', () => {
  // Break caught (AC-RIDER-06): an approval sent with a key, without the version read, or with a reason it does not take.
  it('approves under the version read, with no key and nothing but the decision', async () => {
    api = installFakeApi({
      [`POST /ops/riders/${RIDER_ID}/approve`]: () =>
        json(200, riderDetailFixture(unboundRider(), []), { ETag: '"v8"' }),
    });

    const decided = await decideRider(client(), RIDER_ID, VERSION, { approved: true });

    expect(decided.rider.status).toBe('ACTIVE');
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ approved: true });

    await decideRider(client(), RIDER_ID, VERSION, { approved: true, note: 'Seen in person' });
    expect(await bodyOf()).toEqual({ approved: true, note: 'Seen in person' });
  });

  // Break caught (AC-RIDER-07): a rejection sent without its reason, or a blank note sent as one.
  it('rejects with the reason and the note typed, and leaves a blank note out', async () => {
    api = installFakeApi({
      [`POST /ops/riders/${RIDER_ID}/approve`]: () =>
        json(
          200,
          riderDetailFixture(
            unboundRider({ status: 'REJECTED' }),
            [],
            riderApplicationFixture({
              outcome: 'REJECTED',
              decided_at: '2026-12-02T10:00:00Z',
              rejection_reason_code: 'RIDER_DETAILS_INCORRECT',
            }),
          ),
          { ETag: '"v8"' },
        ),
    });

    await decideRider(client(), RIDER_ID, VERSION, {
      approved: false,
      reasonCode: 'RIDER_DETAILS_INCORRECT',
      note: 'The surname is spelt wrong',
    });
    expect(await bodyOf()).toEqual({
      approved: false,
      reason_code: 'RIDER_DETAILS_INCORRECT',
      note: 'The surname is spelt wrong',
    });

    await decideRider(client(), RIDER_ID, VERSION, {
      approved: false,
      reasonCode: 'RIDER_DETAILS_INCORRECT',
      note: '   ',
    });
    expect(await bodyOf()).toEqual({ approved: false, reason_code: 'RIDER_DETAILS_INCORRECT' });
  });

  // Break caught: the answer of another rider, or of a rider still waiting, believed as the decision made.
  it.each([
    [
      'another rider',
      riderDetailFixture(unboundRider({ id: '6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c' }), []),
    ],
    ['a rider still waiting', riderDetailFixture(pendingRider(), [])],
  ])('refuses an answer that is %s', async (_label, body) => {
    api = installFakeApi({
      [`POST /ops/riders/${RIDER_ID}/approve`]: () => json(200, body, { ETag: '"v8"' }),
    });

    await expect(
      decideRider(client(), RIDER_ID, VERSION, { approved: true }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

/**
 * The wire shape of the four acts of a rider's standing (SLICE-009, Milestone B, S9.18), read from the requests the real client puts on the wire: the method, the path, **the version read as
 * `If-Match`, exactly as the read gave it, and no `Idempotency-Key`** (none of the four takes one), and the body in the contract's names. Each answers with the record as it now stands and its
 * version, which is believed only if it is the rider asked for, comes with its version and says the status the act makes.
 */
const answerFor = (rider: ReturnType<typeof riderFixture>, standing = riderStandingFixture()) =>
  json(200, riderDetailFixture(rider, [], undefined, standing), { ETag: '"v8"' });

/** A suspended rider, with the grounds of its suspension: they are set exactly while the rider is suspended. */
const suspendedRider = (grounds: RiderGrounds = 'SAFETY_VIOLATION') =>
  riderDetailFixture(riderFixture({ status: 'SUSPENDED' }), [], undefined, {
    holds_run_in_progress: false,
    suspension_grounds: grounds,
  });

describe('setRiderAvailability', () => {
  const PATH = `POST /ops/riders/${RIDER_ID}/availability`;

  // Break caught (AC-RIDER-15): a request that carries a key, a version of another read, a field the schema refuses or a note that is blank.
  it('posts the status and the note under the version read, and no key', async () => {
    api = installFakeApi({
      [PATH]: () => answerFor(riderFixture({ status: 'TEMPORARILY_UNAVAILABLE' })),
    });

    const record = await setRiderAvailability(client(), RIDER_ID, VERSION, {
      status: 'TEMPORARILY_UNAVAILABLE',
      note: 'On leave until Monday',
    });

    expect(last().method).toBe('POST');
    expect(new URL(last().url).pathname).toBe(`/api/v1/ops/riders/${RIDER_ID}/availability`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({
      status: 'TEMPORARILY_UNAVAILABLE',
      note: 'On leave until Monday',
    });
    // The answer is the record as it now stands, with the version the next act takes: the ETag of the answer, exactly as sent.
    expect(record.rider.status).toBe('TEMPORARILY_UNAVAILABLE');
    expect(record.etag).toBe('"v8"');
  });

  it('leaves out a note that is blank, and sends the status alone', async () => {
    api = installFakeApi({ [PATH]: () => answerFor(riderFixture({ status: 'INACTIVE' })) });

    await setRiderAvailability(client(), RIDER_ID, VERSION, { status: 'INACTIVE' });
    expect(await bodyOf()).toEqual({ status: 'INACTIVE' });

    await setRiderAvailability(client(), RIDER_ID, VERSION, { status: 'INACTIVE', note: '   ' });
    expect(await bodyOf()).toEqual({ status: 'INACTIVE' });
  });

  // Break caught: the answer of another rider, of the status the rider already had, with no version or with no standing, believed as the act done.
  it.each([
    ['another rider', answerFor(riderFixture({ id: OTHER_RIDER_ID, status: 'INACTIVE' }))],
    ['a rider that is not as asked', answerFor(riderFixture({ status: 'ACTIVE' }))],
    [
      'a record with no version',
      json(200, riderDetailFixture(riderFixture({ status: 'INACTIVE' }), [])),
    ],
    [
      'a record with no standing',
      json(200, { rider: riderFixture({ status: 'INACTIVE' }), devices: [] }, { ETag: '"v8"' }),
    ],
  ])('refuses an answer that is %s', async (_label, response) => {
    api = installFakeApi({ [PATH]: () => response.clone() });

    await expect(
      setRiderAvailability(client(), RIDER_ID, VERSION, { status: 'INACTIVE' }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('suspendRider', () => {
  const PATH = `POST /ops/riders/${RIDER_ID}/suspend`;

  // Break caught (AC-RIDER-18): a suspension sent without its grounds or its reason, with a key, or on a version other than the one read.
  it('posts the grounds and the reason under the version read, and no key, and answers with the suspended record', async () => {
    api = installFakeApi({
      [PATH]: () => json(200, suspendedRider('SECURITY_BREACH'), { ETag: '"v8"' }),
    });

    const record = await suspendRider(client(), RIDER_ID, VERSION, {
      grounds: 'SECURITY_BREACH',
      reason: 'Shared a handset',
    });

    expect(last().method).toBe('POST');
    expect(new URL(last().url).pathname).toBe(`/api/v1/ops/riders/${RIDER_ID}/suspend`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ grounds: 'SECURITY_BREACH', reason: 'Shared a handset' });
    expect(record.rider.status).toBe('SUSPENDED');
    expect(record.standing.suspension_grounds).toBe('SECURITY_BREACH');
    expect(record.etag).toBe('"v8"');
  });

  // Break caught (AC-RIDER-19): the run a suspended rider holds dropped from the answer, so that the page says the rider holds none.
  it('carries the fact that the rider holds a run in progress through to the record', async () => {
    api = installFakeApi({
      [PATH]: () =>
        json(
          200,
          riderDetailFixture(riderFixture({ status: 'SUSPENDED' }), [], undefined, {
            holds_run_in_progress: true,
            suspension_grounds: 'SAFETY_VIOLATION',
          }),
          { ETag: '"v8"' },
        ),
    });

    const record = await suspendRider(client(), RIDER_ID, VERSION, {
      grounds: 'SAFETY_VIOLATION',
      reason: 'Rode without a helmet',
    });

    expect(record.standing.holds_run_in_progress).toBe(true);
  });

  // Break caught: a record that says the rider is suspended on other grounds than the ones sent, or not suspended, believed as this act done.
  it.each([
    [
      'other grounds than were sent',
      json(200, suspendedRider('SECURITY_BREACH'), { ETag: '"v8"' }),
    ],
    ['a rider that is not suspended', answerFor(riderFixture({ status: 'ACTIVE' }))],
    [
      'another rider',
      json(
        200,
        {
          ...suspendedRider('SAFETY_VIOLATION'),
          rider: riderFixture({ id: OTHER_RIDER_ID, status: 'SUSPENDED' }),
        },
        { ETag: '"v8"' },
      ),
    ],
  ])('refuses an answer that is %s', async (_label, response) => {
    api = installFakeApi({ [PATH]: () => response.clone() });

    await expect(
      suspendRider(client(), RIDER_ID, VERSION, { grounds: 'SAFETY_VIOLATION', reason: 'Why' }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('reactivateRider', () => {
  const PATH = `POST /ops/riders/${RIDER_ID}/reactivate`;

  // Break caught (AC-RIDER-20): a reactivation sent with grounds, a status or a key, or one that is told as signing the rider in.
  it('posts the reason alone under the version read, and no key, and answers with the active record', async () => {
    api = installFakeApi({ [PATH]: () => answerFor(riderFixture({ status: 'ACTIVE' })) });

    const record = await reactivateRider(client(), RIDER_ID, VERSION, 'Rode without a helmet once');

    expect(new URL(last().url).pathname).toBe(`/api/v1/ops/riders/${RIDER_ID}/reactivate`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ reason: 'Rode without a helmet once' });
    expect(record.rider.status).toBe('ACTIVE');
    expect(record.standing.suspension_grounds).toBeNull();
    expect(record.etag).toBe('"v8"');
  });

  it('refuses an answer that says the rider is still suspended', async () => {
    api = installFakeApi({ [PATH]: () => json(200, suspendedRider(), { ETag: '"v8"' }) });

    await expect(reactivateRider(client(), RIDER_ID, VERSION, 'Why')).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});

describe('offboardRider', () => {
  const PATH = `POST /ops/riders/${RIDER_ID}/offboard`;

  // Break caught (AC-RIDER-21): an offboarding sent with a second approver, a status or a key, or on a version other than the one read.
  it('posts the reason alone under the version read, and no key, and answers with the offboarded record', async () => {
    api = installFakeApi({
      [PATH]: () => answerFor(riderFixture({ status: 'OFFBOARDED', has_active_device: false })),
    });

    const record = await offboardRider(client(), RIDER_ID, VERSION, 'Left the company');

    expect(new URL(last().url).pathname).toBe(`/api/v1/ops/riders/${RIDER_ID}/offboard`);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(last().headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf()).toEqual({ reason: 'Left the company' });
    expect(record.rider.status).toBe('OFFBOARDED');
    expect(record.etag).toBe('"v8"');
  });

  it('refuses an answer that says the rider is not offboarded', async () => {
    api = installFakeApi({ [PATH]: () => json(200, suspendedRider(), { ETag: '"v8"' }) });

    await expect(offboardRider(client(), RIDER_ID, VERSION, 'Why')).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});
