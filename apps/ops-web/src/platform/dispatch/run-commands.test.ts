import { ApiError, createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { errorResponse, installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import {
  approvalFixture,
  CODE,
  DAY,
  editAnswerOf,
  openReportFixture,
  ORDER,
  readinessFixture,
  RIDER_ID,
  RUN_ID,
  runFixture,
  STOP,
} from '../../test-support/run-fixture';
import { changedPositionsOf } from './planning-shape';
import {
  addDeliveryStops,
  approveDeliveryRunLoad,
  assignDeliveryRider,
  cancelDeliveryRun,
  clearMotorcycleForService,
  LoadRefusal,
  recallDeliveryRunLoad,
  recordDeliveryRunLoadReceipt,
  recordRiderReadiness,
  releaseDeliveryRunForConfirmation,
  removeDeliveryStops,
  reopenDeliveryRun,
  reportMotorcycleIssue,
  resolveLoadDiscrepancy,
  setDeliveryStopOrder,
  StopsAddFailure,
  transferDeliveryStops,
  withdrawDeliveryRunApproval,
} from './run-commands';

/**
 * The wire shape of the acts of the run's page (SLICE-002, E3 R12 and E4 R13), read from the requests the real client puts on the wire: the method, the path, the headers each operation declares **and no
 * other**, and the body in the contract's names. `test/dispatch-run-contract.test.ts` holds the table of headers to the contract itself; this holds the code to the table.
 */
const VERSION = '"v7"';
const KEY = 'key-0001';
const OTHER_RUN = '00000000-0000-4000-8000-0000000000bb';

let api: FakeApi;
const client = () => createBrowserApiClient();

beforeEach(() => {
  document.cookie = 'melarc_csrf=csrf-token; path=/';
});
afterEach(() => {
  api.restore();
  document.cookie = 'melarc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

const answer =
  (overrides: Record<string, unknown> = {}) =>
  () =>
    json(200, runFixture(overrides), { ETag: '"v8"' });
const last = () => {
  const request = api.requests.at(-1);
  if (request === undefined) throw new Error('nothing was sent');
  return request;
};
const bodyOf = async (): Promise<unknown> => last().clone().json();
const headers = () => ({
  key: last().headers.get('Idempotency-Key'),
  match: last().headers.get('If-Match'),
});

describe('what the answer of an act says of what blocks the approval', () => {
  const answerOf = (body: Record<string, unknown>) => () => json(200, body, { ETag: '"v8"' });

  // Break caught: the answer of an act that edits the run (the run without the checks, as the API gives it) read as a run with nothing in the way, so that a page that drew it offered the approval on a read that had never been made.
  it('is a run whose checks are unknown for each act that edits the run, and a run whose checks are told for the approval and the withdrawal', async () => {
    const smaller = answerOf(editAnswerOf(runFixture({ blockers: [], review_token: 'token-9' })));
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/release`]: smaller,
      [`POST /delivery-runs/${RUN_ID}/add-stops`]: smaller,
      [`POST /delivery-runs/${RUN_ID}/approve-load`]: answerOf(
        runFixture({ blockers: [], review_token: 'token-9' }),
      ),
    });
    const released = await releaseDeliveryRunForConfirmation(client(), RUN_ID, VERSION, KEY);
    expect(released.run.blockers).toBeNull();
    expect(released.run.review_token).toBeNull();
    const added = await addDeliveryStops(client(), RUN_ID, VERSION, { order_ids: [ORDER.c] }, KEY);
    expect(added.run.blockers).toBeNull();
    const approved = await approveDeliveryRunLoad(
      client(),
      RUN_ID,
      VERSION,
      { review_token: 'token-9', replaces: null },
      KEY,
    );
    expect(approved.run.blockers).toEqual([]);
    expect(approved.run.review_token).toBe('token-9');
  });
});

describe('the acts of planning a draft', () => {
  it('orders the stops under the run’s version and a key, and answers the run with its new version', async () => {
    api = installFakeApi({ [`PUT /delivery-runs/${RUN_ID}/stops`]: answer() });
    const record = await setDeliveryStopOrder(client(), RUN_ID, VERSION, [STOP.b, STOP.a], KEY);
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({ ordered_stop_ids: [STOP.b, STOP.a] });
    expect(record.etag).toBe('"v8"');
  });

  it('adds, takes off, moves and cancels under the run’s version and a key; a move names the other run’s version', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/add-stops`]: answer(),
      [`POST /delivery-runs/${RUN_ID}/remove-stop`]: answer(),
      [`POST /delivery-runs/${RUN_ID}/transfer-stops`]: answer(),
      [`POST /delivery-runs/${RUN_ID}/cancel`]: answer({ state: 'CANCELLED' }),
    });
    await addDeliveryStops(
      client(),
      RUN_ID,
      VERSION,
      { order_ids: [ORDER.c], priority_reason: 'Older' },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({ order_ids: [ORDER.c], priority_reason: 'Older' });

    await removeDeliveryStops(
      client(),
      RUN_ID,
      VERSION,
      { stop_ids: [STOP.a, STOP.b], reason_code: 'WRONG_ROUND', note: 'Gate shut' },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({
      stop_ids: [STOP.a, STOP.b],
      reason_code: 'WRONG_ROUND',
      note: 'Gate shut',
    });

    await transferDeliveryStops(
      client(),
      RUN_ID,
      VERSION,
      { stop_ids: [STOP.a], target_run_id: OTHER_RUN, target_etag: '"other-3"' },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({
      stop_ids: [STOP.a],
      target_run_id: OTHER_RUN,
      target_etag: '"other-3"',
    });

    await cancelDeliveryRun(
      client(),
      RUN_ID,
      VERSION,
      { reason_code: 'NO_RIDER', accounted_for: [{ order_id: ORDER.a, reference: 'COUNT-1' }] },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({
      reason_code: 'NO_RIDER',
      accounted_for: [{ order_id: ORDER.a, reference: 'COUNT-1' }],
    });
  });

  it('reopens with a note and tells the parcels that could not come back', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/reopen`]: () =>
        json(
          200,
          { ...runFixture(), not_restored: [{ order_id: ORDER.b, rules: ['parcel_held'] }] },
          { ETag: '"v9"' },
        ),
    });
    const reopened = await reopenDeliveryRun(client(), RUN_ID, VERSION, 'The shop asked', KEY);
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({ note: 'The shop asked' });
    expect(reopened.notRestored).toEqual([{ order_id: ORDER.b, rules: ['parcel_held'] }]);
  });

  it('assigns a rider under the run’s version and NO key, and releases under both', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/assign-rider`]: answer(),
      [`POST /delivery-runs/${RUN_ID}/release`]: answer({
        released_for_confirmation_at: '2026-12-19T07:00:00.000Z',
      }),
    });
    await assignDeliveryRider(client(), RUN_ID, VERSION, RIDER_ID);
    expect(headers()).toEqual({ key: null, match: VERSION });
    expect(await bodyOf()).toEqual({ rider_id: RIDER_ID });

    const released = await releaseDeliveryRunForConfirmation(client(), RUN_ID, VERSION, KEY);
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(released.run.released_for_confirmation_at).not.toBeNull();
  });

  it('refuses an answer that is another run, or has no version, as one that is not the API’s', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/release`]: () =>
        json(200, runFixture({ id: OTHER_RUN }), { ETag: '"v8"' }),
    });
    await expect(
      releaseDeliveryRunForConfirmation(client(), RUN_ID, VERSION, KEY),
    ).rejects.toBeInstanceOf(ApiError);
    api.restore();
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/release`]: () => json(200, runFixture()),
    });
    await expect(
      releaseDeliveryRunForConfirmation(client(), RUN_ID, VERSION, KEY),
    ).rejects.toMatchObject({ kind: 'unexpected-response' });
  });
});

describe('the readiness and the motorcycle', () => {
  it('records a check-in under a key and no version, and reports a motorcycle the same way', async () => {
    api = installFakeApi({
      [`PUT /riders/${RIDER_ID}/readiness`]: () => json(200, readinessFixture()),
      'POST /motorcycle-reports': () => json(201, { ...openReportFixture(), etag: undefined }),
    });
    const verdict = await recordRiderReadiness(
      client(),
      RIDER_ID,
      { service_date: DAY, status: 'CHECKED_IN', motorcycle_serviceable: true },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: null });
    expect(await bodyOf()).toEqual({
      service_date: DAY,
      status: 'CHECKED_IN',
      motorcycle_serviceable: true,
    });
    expect(verdict.ready).toBe(true);

    await reportMotorcycleIssue(
      client(),
      { motorcycle_registration: 'GR-1234-20', reference: 'WO-77', description: 'Loose lever' },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: null });
  });

  it('clears a motorcycle on the version of its own report, with no key', async () => {
    const report = openReportFixture();
    api = installFakeApi({
      [`POST /motorcycle-reports/${String(report.id)}/clear`]: () =>
        json(200, {
          ...report,
          etag: undefined,
          cleared_at: '2026-12-19T09:00:00.000Z',
          clear_reason: 'Checked',
        }),
    });
    await clearMotorcycleForService(client(), String(report.id), '"report-1"', 'Checked');
    expect(headers()).toEqual({ key: null, match: '"report-1"' });
    expect(await bodyOf()).toEqual({ reason: 'Checked' });
  });
});

describe('the acts of the load, none of which starts the run', () => {
  it('approves on the version, the review token and a key, with the carry the officer chose', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/approve-load`]: answer({ approval: approvalFixture() }),
    });
    await approveDeliveryRunLoad(
      client(),
      RUN_ID,
      VERSION,
      {
        review_token: 'token-1',
        replaces: null,
        kept: [{ stop_id: STOP.a, reason: 'Reached by the office' }],
      },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({
      review_token: 'token-1',
      replaces: null,
      kept: [{ stop_id: STOP.a, reason: 'Reached by the office' }],
    });
  });

  it('tells a refused approval whole: every check, each with its parcel, and the code of the first', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/approve-load`]: () =>
        json(422, {
          code: 'DISPATCH_NOT_CLEARED',
          message: 'Diagnostic text that must never reach a screen.',
          request_id: 'req-9',
          details: {
            violations: [
              {
                in: 'path',
                pointer: '/id',
                rule: 'held_for_ops',
                code: 'DISPATCH_NOT_CLEARED',
                stop_id: STOP.b,
                order_id: ORDER.b,
              },
              {
                in: 'path',
                pointer: '/id',
                rule: 'unreached',
                code: 'DISPATCH_NOT_CLEARED',
                stop_id: STOP.a,
                order_id: ORDER.a,
                carry_paths: ['NOBODY_REACHED'],
              },
            ],
          },
        }),
    });
    const refused = await approveDeliveryRunLoad(
      client(),
      RUN_ID,
      VERSION,
      { review_token: 'token-1' },
      KEY,
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LoadRefusal);
    const failure = refused as LoadRefusal;
    expect(failure.code).toBe('DISPATCH_NOT_CLEARED');
    expect(failure.checks.map((check) => [check.rule, check.stop_id])).toEqual([
      ['held_for_ops', STOP.b],
      ['unreached', STOP.a],
    ]);
    expect(failure.checks[1]?.carry_paths).toEqual(['NOBODY_REACHED']);
    expect(failure.message).not.toContain('Diagnostic');
  });

  it('withdraws under the version and a key, and records a receipt for the rider the same way', async () => {
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/withdraw-approval`]: answer(),
      [`POST /delivery-runs/${RUN_ID}/record-receipt`]: answer({ state: 'DISPATCHED' }),
    });
    await withdrawDeliveryRunApproval(client(), RUN_ID, VERSION, 'A parcel was held', KEY);
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({ reason: 'A parcel was held' });

    await recordDeliveryRunLoadReceipt(
      client(),
      RUN_ID,
      VERSION,
      {
        approval_id: approvalFixture().id as string,
        review_token: 'token-1',
        confirmation_method: 'PHONE_CALL',
        reason: 'CONNECTIVITY_LOSS',
      },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toMatchObject({
      confirmation_method: 'PHONE_CALL',
      reason: 'CONNECTIVITY_LOSS',
    });
  });

  it('closes a report under a key and NO version, and recalls under the version and NO key', async () => {
    const report = '00000000-0000-4000-8000-000000000600';
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/load-discrepancies/${report}/resolve`]: answer(),
      [`POST /delivery-runs/${RUN_ID}/recall-load`]: answer({ state: 'DISPATCHED' }),
    });
    await resolveLoadDiscrepancy(
      client(),
      RUN_ID,
      report,
      { resolution: 'REMOVED_AND_HELD', incident_reference: 'INC-1' },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: null });
    expect(await bodyOf()).toEqual({ resolution: 'REMOVED_AND_HELD', incident_reference: 'INC-1' });

    await recallDeliveryRunLoad(client(), RUN_ID, VERSION, {
      verified: [{ order_id: ORDER.a, reference: 'VER-1' }],
      held: [],
      escalate: true,
    });
    expect(headers()).toEqual({ key: null, match: VERSION });
    expect(await bodyOf()).toEqual({
      verified: [{ order_id: ORDER.a, reference: 'VER-1' }],
      held: [],
      escalate: true,
    });
  });

  it('never sends a request to the start of a run', async () => {
    api = installFakeApi({ [`POST /delivery-runs/${RUN_ID}/release`]: answer() });
    await releaseDeliveryRunForConfirmation(client(), RUN_ID, VERSION, KEY);
    expect(api.requests.map((request) => new URL(request.url).pathname)).not.toContain(
      `/api/v1/delivery-runs/${RUN_ID}/dispatch`,
    );
    expect(CODE.a).toBe('TM-257');
  });
});

/**
 * What an addition says of what the planner reviewed (`reviewed`, contract 5.192.0; Batch 12, finding F), as the builder's save does: the revision each parcel had when it was chosen, each order of the request
 * once, and a refusal for a parcel that changed (`parcel_changed`) names each such parcel at its place in the list that was sent, which the generic failure keeps only in part (it keeps 32 places).
 */
describe('the reviewed list of an addition', () => {
  // Break caught: the field dropped on the way to the wire, so that the API judged the addition as it did before the revision and a stale choice was added.
  it('goes to the wire with the orders, the reason and the revision of each, under the run’s version and a key', async () => {
    api = installFakeApi({ [`POST /delivery-runs/${RUN_ID}/add-stops`]: answer() });
    await addDeliveryStops(
      client(),
      RUN_ID,
      VERSION,
      {
        order_ids: [ORDER.c, ORDER.d],
        priority_reason: 'Older',
        reviewed: [
          { order_id: ORDER.c, revision: 'rc' },
          { order_id: ORDER.d, revision: 'rd' },
        ],
      },
      KEY,
    );
    expect(headers()).toEqual({ key: KEY, match: VERSION });
    expect(await bodyOf()).toEqual({
      order_ids: [ORDER.c, ORDER.d],
      priority_reason: 'Older',
      reviewed: [
        { order_id: ORDER.c, revision: 'rc' },
        { order_id: ORDER.d, revision: 'rd' },
      ],
    });
  });

  // Break caught: the places of the changed parcels lost to the generic failure (which keeps 32 of them), or read from a rule that is another, so that the dialog unticks a parcel the API did not name.
  it('fails with the place of every parcel the API named as changed, however many there are', async () => {
    const places = Array.from({ length: 40 }, (_, position) => position);
    api = installFakeApi({
      [`POST /delivery-runs/${RUN_ID}/add-stops`]: () =>
        errorResponse(409, 'STATE_CONFLICT', {
          rule: 'parcel_changed',
          violations: places.map((position) => ({
            in: 'body',
            pointer: `/order_ids/${String(position)}`,
            rule: 'parcel_changed',
            code: 'STATE_CONFLICT',
          })),
        }),
    });
    const failure = await addDeliveryStops(
      client(),
      RUN_ID,
      VERSION,
      { order_ids: places.map((position) => `o-${String(position)}`) },
      KEY,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StopsAddFailure);
    expect((failure as StopsAddFailure).code).toBe('STATE_CONFLICT');
    expect((failure as StopsAddFailure).rule).toBe('parcel_changed');
    expect(changedPositionsOf((failure as StopsAddFailure).refusal)).toEqual(places);
  });
});
