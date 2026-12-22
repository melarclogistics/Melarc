import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  contactsList,
  fullCard,
  reasonsAnswer,
  record,
} from '../../../test-support/confirmation-fixture';
import { installFakeApi, json, type FakeApi } from '../../../test-support/fake-api';
import { renderApp } from '../../../test-support/render-app';
import {
  blockerFixture,
  CODE,
  ORDER,
  RELEASED,
  runApi,
  runFixture,
  RUN_ID,
  STOP,
  stopFixture,
} from '../../../test-support/run-fixture';
import { etag } from '../../../test-support/staff-api';

/**
 * One parcel across the three screens of the day (SLICE-002, Batch 9, the cross-screen check): **a run is blocked on TM-255's call; the officer follows the blocker to the call, records it, comes
 * back by the link the call page offers, and the run reads again**: the blocker is gone, the version is the new one, and the approval is sent on it. Nothing here is a second source of truth: the run page
 * never says a parcel is called, the call page never says a run is approved, and each reads the server again where the officer arrives.
 */
const RUN_PATH = `/delivery-runs/${RUN_ID}`;
const RUN_READ = `GET ${RUN_PATH}`;
const CODE_B = CODE.b;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OFFICER = [
  'dispatch.read',
  'dispatch.recipient_confirmation.work',
  'dispatch.run.create',
  'dispatch.run.assign',
  'dispatch.run.dispatch',
  'settings.reason.read',
];
/** The call is still owed: the rider has to make it before the load can be approved. */
const CALL_OWED = blockerFixture({
  rule: 'rider_call_owed',
  stop_id: STOP.b,
  order_id: ORDER.b,
  carry_paths: [],
  next_action: 'CALL_RECIPIENT',
});

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );

describe('a parcel from the run to its call and back', () => {
  it('follows the blocker to the call, records it, and approves the run on the version it reads again', async () => {
    let recorded = false;
    const theRun = () =>
      runFixture({
        released_for_confirmation_at: RELEASED,
        stops: [
          stopFixture('a', { confirmation_state: 'CONFIRMED' }),
          stopFixture('b', { confirmation_state: recorded ? 'CONFIRMED' : 'AWAITING_ATTEMPT' }),
        ],
        blockers: recorded ? [] : [CALL_OWED],
      });
    api = installFakeApi(
      runApi(OFFICER, () => json(200, theRun(), etag(recorded ? 'v2' : 'v1')), {
        [`GET /orders/${ORDER.b}/confirmation`]: () =>
          json(
            200,
            record({
              order_id: ORDER.b,
              card: fullCard({ order_id: ORDER.b, order_code: CODE_B }),
              state: recorded ? 'CONFIRMED' : 'AWAITING_ATTEMPT',
              confirmation_attempts: [],
            }),
          ),
        [`GET /orders/${ORDER.b}/contacts`]: () => contactsList(),
        'GET /reason-definitions': reasonsAnswer,
        [`POST /orders/${ORDER.b}/confirmation/attempts`]: () => {
          recorded = true;
          return json(
            201,
            record({
              order_id: ORDER.b,
              card: fullCard({ order_id: ORDER.b, order_code: CODE_B }),
              state: 'CONFIRMED',
            }),
          );
        },
        [`POST ${RUN_PATH}/approve-load`]: () =>
          json(200, { ...theRun(), approval: null }, etag('v3')),
      }),
    );
    const { user, router } = renderApp(RUN_PATH);

    // The run is blocked on the call, and the approval cannot be asked.
    expect(await screen.findByRole('button', { name: 'Approve the load' })).toBeDisabled();
    await user.click(await screen.findByRole('link', { name: `Call the recipient: ${CODE_B}` }));

    // The call is the record's, with the way back to the run it came from.
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/pre-dispatch-confirmation/${ORDER.b}`);
    });
    expect(router.state.location.search).toBe(`?run=${RUN_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: CODE_B })).toBeVisible();
    await user.click(await screen.findByRole('radio', { name: 'Confirmed' }));
    await user.click(screen.getByRole('button', { name: 'Record the call' }));
    await waitFor(() => {
      expect(sent(`POST /orders/${ORDER.b}/confirmation/attempts`)).toHaveLength(1);
    });
    expect(
      sent(`POST /orders/${ORDER.b}/confirmation/attempts`)[0]?.headers.get('Idempotency-Key') ??
        '',
    ).toMatch(KEY);
    expect(await screen.findByText(/The call is recorded/)).toBeVisible();

    // Back to the run: it is read again, the blocker is gone and the approval is on the new version.
    const reads = sent(RUN_READ).length;
    await user.click(screen.getByRole('link', { name: 'Back to the delivery run' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(RUN_PATH);
    });
    await waitFor(() => {
      expect(sent(RUN_READ).length).toBeGreaterThan(reads);
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    expect(screen.queryByRole('link', { name: `Call the recipient: ${CODE_B}` })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
    await waitFor(() => {
      expect(sent(`POST ${RUN_PATH}/approve-load`)).toHaveLength(1);
    });
    expect(sent(`POST ${RUN_PATH}/approve-load`)[0]?.headers.get('If-Match')).toBe('"v2"');
    expect(sent(`POST ${RUN_PATH}/approve-load`)[0]?.headers.get('Idempotency-Key') ?? '').toMatch(
      KEY,
    );
    // No screen of the three offers to start the run.
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
  });
});
