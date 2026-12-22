import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import { renderApp } from '../../../../test-support/render-app';
import {
  APPROVAL_ID,
  approvalOf,
  discrepancyFixture,
  editAnswerOf,
  fixtureId,
  OFFICER_ID,
  ORDER,
  receiptFixture,
  recallFixture,
  RELEASED,
  runApi,
  runFixture,
  RUN_ID,
  STOP,
  stopFixture,
  VISIT_OF_TWO,
} from '../../../../test-support/run-fixture';
import { etag, refusal } from '../../../../test-support/staff-api';

/**
 * The load after its approval, on `/delivery-runs/{id}` (SLICE-002, E4 R13; X100, X104, X105, X106): the receipt that stands (and the one an officer records on the rider's own word), the reports made against
 * the load and the recall of a received load. **Every act is behind the key of the dispatch, which no bundle holds**: a reader keeps every read and is offered none, and **no session is ever offered a start**:
 * the rider starts the run on their own device. The page shows what the server read and sends only what the officer wrote.
 */
const PATH = `/delivery-runs/${RUN_ID}`;
const RECEIPT = `POST ${PATH}/record-receipt`;
const RECALL = `POST ${PATH}/recall-load`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const APPROVER = [
  'dispatch.read',
  'dispatch.run.create',
  'dispatch.run.sequence',
  'dispatch.run.assign',
  'dispatch.readiness.record',
  'dispatch.run.dispatch',
  'settings.reason.read',
];
const PLANNER = APPROVER.filter((key) => key !== 'dispatch.run.dispatch');
const RECEIVED_AT = '2026-12-19T08:30:00.000Z';
const VISIT = { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 };

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

const answer = (body: unknown, version = 'v1'): Response => json(200, body, etag(version));

function open(
  read: Handler,
  keys: readonly string[] = APPROVER,
  handlers: Record<string, Handler> = {},
) {
  api = installFakeApi(runApi(keys, read, handlers));
  return renderApp(PATH);
}

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );

/** A draft with a live approval of two parcels (TM-261 and TM-262, one visit): the load the rider is to acknowledge. */
const approvedDraft = (overrides: Record<string, unknown> = {}) =>
  runFixture({
    released_for_confirmation_at: RELEASED,
    parcel_count: 2,
    visit_count: 1,
    possible_collection_minor: 7000,
    stops: [stopFixture('c', VISIT), stopFixture('d', VISIT)],
    approval: approvalOf(['c', 'd']),
    ...overrides,
  });

/** The same load once the rider has it: the run is received and not started, the approval consumed, one receipt standing with its expectations of cash. */
const received = (overrides: Record<string, unknown> = {}) =>
  approvedDraft({
    state: 'DISPATCHED',
    dispatched_at: RECEIVED_AT,
    approval: approvalOf(['c', 'd'], {
      state: 'RECEIVED',
      ended_at: RECEIVED_AT,
      ended_cause: 'RECEIVED',
    }),
    receipt: receiptFixture({
      parcel_count: 2,
      expectations: [
        { order_id: ORDER.c, expected_minor: 3500, conditional: false, state: 'EXPECTED' },
        { order_id: ORDER.d, expected_minor: 3500, conditional: true, state: 'EXPECTED' },
      ],
    }),
    ...overrides,
  });

/** The load with a recall open: TM-261 verified back by the hub, TM-262 still the rider's to account for. */
const partial = (overrides: Record<string, unknown> = {}) =>
  received({
    recall: recallFixture({
      parcels: [
        {
          order_id: ORDER.c,
          outcome: 'VERIFIED',
          reference: 'VER-261',
          recorded_at: '2026-12-19T09:10:00.000Z',
        },
        { order_id: ORDER.d, outcome: 'PENDING', reference: null, recorded_at: null },
      ],
    }),
    ...overrides,
  });

describe('the receipt of the load', () => {
  // Break caught: a receipt told as the officer's when the rider acknowledged it, a cash entry made from the page, or an invitation to start the run (X100: only the rider starts).
  it('shows the receipt that stands first, who recorded it and the cash the server expects, and offers no start', async () => {
    open(() => answer(received()));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Receipt of the load' }),
    ).toBeVisible();
    expect(screen.getByText('Received')).toBeVisible();
    expect(screen.getByText('Acknowledged by the rider on their own handset.')).toBeVisible();
    expect(
      screen.getByText(
        'The load is received and awaits the rider’s start. Only the rider starts the run, on their own device: there is no start here.',
      ),
    ).toBeVisible();
    // What the server expects at the doors, parcel by parcel, and never cash taken.
    const expected = within(
      screen.getByRole('list', { name: 'Cash the receipt expects' }),
    ).getAllByRole('listitem');
    expect(expected[0]).toHaveTextContent('TM-261 GH₵35.00: Expected at the door');
    expect(expected[1]).toHaveTextContent(
      'TM-262 GH₵35.00, only if the recipient pays in cash: Expected at the door',
    );
    expect(
      screen.getByText(
        'What the server expects at the doors, parcel by parcel. Nothing has been collected, and no cash entry is made from this page.',
      ),
    ).toBeVisible();
    // A receipt stands: no second one is offered, and nothing starts the run.
    expect(screen.queryByRole('button', { name: 'Record the receipt for the rider' })).toBeNull();
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /start/i })).toBeNull();
  });

  // Break caught: a receipt an officer recorded drawn as the rider's own, which hides who vouched for the load and why.
  it('tells a receipt an officer recorded on the rider’s word: who, how it reached them and why', async () => {
    open(() =>
      answer(
        received({
          receipt: receiptFixture({
            method: 'OPS_ASSISTED',
            recorded_by_type: 'STAFF',
            recorded_by: OFFICER_ID,
            recorded_by_display: 'Ama Officer',
            confirmation_method: 'PHONE_CALL',
            assisted_reason: 'CONNECTIVITY_LOSS',
            parcel_count: 2,
          }),
        }),
      ),
    );
    expect(
      await screen.findByText(
        'Recorded by Ama Officer on the rider’s word, on a call with the rider, because the rider’s connection was lost.',
      ),
    ).toBeVisible();
    expect(screen.queryByText('Acknowledged by the rider on their own handset.')).toBeNull();
  });

  // Break caught: a receipt recorded on a word the officer did not hear (any relayed word), on a load they did not see, or without the approval and the review token it is for.
  it('records the receipt for the rider only on three explicit confirmations, for the exact load, under the approval, the review token and a key', async () => {
    const assisted = received({
      receipt: receiptFixture({
        method: 'OPS_ASSISTED',
        recorded_by_type: 'STAFF',
        recorded_by: OFFICER_ID,
        recorded_by_display: 'Ama Officer',
        confirmation_method: 'PHONE_CALL',
        assisted_reason: 'CONNECTIVITY_LOSS',
        parcel_count: 2,
      }),
    });
    const { user } = open(() => answer(approvedDraft()), APPROVER, {
      [RECEIPT]: () => answer(assisted, 'v2'),
    });

    expect(
      await screen.findByText(
        'The rider has not acknowledged the load. The hub keeps the parcels until they do.',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Record the receipt for the rider' }));
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the receipt for the rider?',
    });
    expect(within(question).getByText(/only the rider starts it\./)).toBeVisible();
    // The exact load is listed: the officer confirms these parcels and no others.
    expect(within(question).getByText('The exact load: 2 parcels.')).toBeVisible();
    expect(
      within(within(question).getByRole('list', { name: 'The parcels of the approved load' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['TM-261', 'TM-262']);

    // Three things are asked for, one at a time, and nothing is sent until all are given.
    const confirm = () => within(question).getByRole('button', { name: 'Record the receipt' });
    await user.click(confirm());
    expect(within(question).getByText('Say how the rider’s word reached you.')).toBeVisible();
    await user.click(
      within(question).getByRole('radio', { name: 'The rider told me themselves on a call' }),
    );
    await user.click(confirm());
    expect(
      within(question).getByText(
        'Say why the rider could not acknowledge the load on their own handset.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('radio', { name: 'Their connection was lost' }));
    await user.click(confirm());
    expect(
      within(question).getByText('Record the receipt only on the rider’s own direct word.'),
    ).toBeVisible();
    expect(sent(RECEIPT)).toHaveLength(0);

    await user.click(
      within(question).getByRole('checkbox', {
        name: 'The rider told me directly that these exact parcels are in their hands',
      }),
    );
    await user.click(confirm());
    expect(
      await screen.findByText(
        'The receipt is recorded. The rider starts the run on their own device.',
      ),
    ).toBeVisible();
    const post = sent(RECEIPT)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({
      approval_id: APPROVAL_ID,
      review_token: 'token-1',
      confirmation_method: 'PHONE_CALL',
      reason: 'CONNECTIVITY_LOSS',
    });
    // The receipt that was recorded is now the one that stands, told as the officer's; the run awaits the rider's start.
    expect(
      screen.getByText(
        'Recorded by Ama Officer on the rider’s word, on a call with the rider, because the rider’s connection was lost.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
  });

  // Break caught: the first refusal told without its checks, or a receipt asked a second time when the rider's own had already stood (the duplicate and the obsolete receipt, X100 and X106).
  it('tells a refused receipt with its checks, and when the run is read again shows the receipt that stands and asks for no second one', async () => {
    let standing = false;
    let attempts = 0;
    const { user } = open(
      () => (standing ? answer(received(), 'v2') : answer(approvedDraft(), 'v1')),
      APPROVER,
      {
        [RECEIPT]: () => {
          attempts += 1;
          if (attempts === 1) {
            return refusal(422, 'DISPATCH_NOT_CLEARED', {
              violations: [
                {
                  in: 'run',
                  pointer: '/stops/0',
                  rule: 'held_for_ops',
                  code: 'DISPATCH_NOT_CLEARED',
                  stop_id: STOP.c,
                  order_id: ORDER.c,
                },
              ],
            });
          }
          // The rider acknowledged the load on their own handset meanwhile.
          standing = true;
          return refusal(409, 'STATE_CONFLICT');
        },
      },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Record the receipt for the rider' }),
    );
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the receipt for the rider?',
    });
    await user.click(within(question).getByRole('radio', { name: 'The rider told me in person' }));
    await user.click(
      within(question).getByRole('radio', { name: 'They had a temporary technical problem' }),
    );
    await user.click(
      within(question).getByRole('checkbox', {
        name: 'The rider told me directly that these exact parcels are in their hands',
      }),
    );
    await user.click(within(question).getByRole('button', { name: 'Record the receipt' }));

    // Every check that failed is told, each with its parcel; nothing was recorded.
    expect(
      await within(question).findByText(
        'The receipt was not recorded: what was approved no longer holds. Every check that failed is listed below.',
      ),
    ).toBeVisible();
    expect(
      within(within(question).getByRole('list', { name: 'Checks that failed' })).getByRole(
        'listitem',
      ),
    ).toHaveTextContent('TM-261: The call left something for the office to resolve.');

    // Asked again, the server says the run is not as it was read, and the record is read again.
    await user.click(within(question).getByRole('button', { name: 'Record the receipt' }));
    expect(
      await within(question).findByText(
        'The run is not as you read it. Read it again: a receipt may stand already.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // The receipt that stands is the rider's own; no second one is offered and nothing was sent again.
    expect(
      await screen.findByText('Acknowledged by the rider on their own handset.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record the receipt for the rider' })).toBeNull();
    expect(sent(RECEIPT)).toHaveLength(2);
  });
});

describe('the reports made against the load', () => {
  const first = [
    discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c, note: 'Not in the bag' }),
    discrepancyFixture({
      id: fixtureId(601),
      kind: 'DAMAGED',
      order_id: ORDER.d,
      note: 'The box is crushed',
      evidence_ids: [fixtureId(901), fixtureId(902)],
    }),
  ];
  const later = [
    discrepancyFixture({
      id: fixtureId(602),
      kind: 'OTHER',
      order_id: null,
      note: 'The seal was broken',
    }),
    discrepancyFixture({
      id: fixtureId(603),
      kind: 'UNEXPECTED',
      order_id: null,
      parcel_reference: 'TM-999',
      state: 'RESOLVED',
      resolution: 'RETURN_VERIFIED',
      resolved_at: '2026-12-19T08:50:00.000Z',
      resolution_note: 'Back at the hub',
    }),
  ];

  // Break caught: the later pages of the reports never reached (50 is the most a read gives), the open ones lost among the closed, or the evidence drawn as a picture the page cannot show.
  it('lists the open reports first with the server’s count, reads a later page by its token, and tells the evidence as a count', async () => {
    const { user } = open((request) =>
      new URL(request.url).searchParams.get('discrepancies_page_token') === 'page-2'
        ? answer(
            received({
              discrepancies: later,
              discrepancies_open_count: 3,
              discrepancies_next_page_token: null,
            }),
          )
        : answer(
            received({
              discrepancies: first,
              discrepancies_open_count: 3,
              discrepancies_next_page_token: 'page-2',
            }),
          ),
    );
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Reports against the load: 3 open' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'An open report blocks the rider’s start, even for a receipt recorded by the office.',
      ),
    ).toBeVisible();
    const page = within(
      screen.getByRole('list', { name: 'Reports against the load' }),
    ).getAllByRole('listitem');
    expect(page).toHaveLength(2);
    expect(page[0]).toHaveTextContent('Missing: TM-261');
    expect(page[0]).toHaveTextContent('Not in the bag');
    expect(page[1]).toHaveTextContent('Damaged: TM-262');
    expect(page[1]).toHaveTextContent('2 photographs are kept with it.');

    await user.click(screen.getByRole('button', { name: 'Show more reports' }));
    const more = within(
      await screen.findByRole('list', { name: 'Later reports against the load' }),
    ).getAllByRole('listitem');
    expect(more).toHaveLength(2);
    expect(more[0]).toHaveTextContent('Another fault');
    expect(more[0]).toHaveTextContent('The seal was broken');
    expect(more[1]).toHaveTextContent('Not expected: TM-999');
    expect(more[1]).toHaveTextContent('Its return was verified');
    expect(more[1]).toHaveTextContent('Back at the hub');
    // The later page was asked for by the token the first gave, and by nothing else.
    const asked = api.requests.filter((request) =>
      new URL(request.url).searchParams.has('discrepancies_page_token'),
    );
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]?.url ?? '').searchParams.get('discrepancies_page_token')).toBe(
      'page-2',
    );
  });

  // Break caught: a report before the receipt closed with an outcome that only fits after it, a closing sent without the incident it needs, or one that carries a version the operation does not take.
  it('closes a missing parcel before the receipt by holding it with its incident, under a key and no version', async () => {
    const report = discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c });
    const { user } = open(
      () =>
        answer(
          approvedDraft({
            approval: approvalOf(['c', 'd'], {
              state: 'WITHDRAWN',
              ended_at: '2026-12-19T08:20:00.000Z',
              ended_cause: 'LOAD_DISCREPANCY',
            }),
            discrepancies: [report],
            discrepancies_open_count: 1,
          }),
        ),
      APPROVER,
      {
        [`POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`]: () =>
          answer(approvedDraft({ discrepancies: [], discrepancies_open_count: 0 }), 'v2'),
      },
    );
    expect(
      await screen.findByText(
        'An open report ends the approval of the load and keeps it from being approved.',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close the report: Missing (TM-261)' }));
    const question = await screen.findByRole('alertdialog', { name: 'Close this report?' });
    expect(within(question).getByText('Take it off the load and hold it at the hub')).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(
      await within(question).findByText('Fill in what the resolution needs, marked below.'),
    ).toBeVisible();
    expect(sent(`POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`)).toHaveLength(0);

    await user.type(
      within(question).getByRole('textbox', { name: /Incident reference/ }),
      'INC-77',
    );
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(await screen.findByText('The report is closed.')).toBeVisible();
    const post = sent(`POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`)[0];
    expect(post?.headers.get('If-Match')).toBeNull();
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-77',
    });
  });

  // Break caught: a report after the receipt closed by taking the parcel off a load the rider holds, or a missing parcel closed without the reference of the check that found it.
  it('closes a report after the receipt only by a verified outcome in words, with the reference of the check for a missing parcel', async () => {
    const report = discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c });
    const { user } = open(
      () => answer(received({ discrepancies: [report], discrepancies_open_count: 1 })),
      APPROVER,
      {
        [`POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`]: () =>
          answer(received(), 'v2'),
      },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Close the report: Missing (TM-261)' }),
    );
    const question = await screen.findByRole('alertdialog', { name: 'Close this report?' });
    expect(within(question).getByText('Verified: the outcome in words')).toBeVisible();
    expect(within(question).queryByText(/Take it off the load/)).toBeNull();
    await user.type(
      within(question).getByRole('textbox', { name: /In words/ }),
      'Found in the bag',
    );
    // The reference of the check is asked for before anything is sent.
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(
      await within(question).findByText('Fill in what the resolution needs, marked below.'),
    ).toBeVisible();
    await user.type(
      within(question).getByRole('textbox', { name: /Reference of the check/ }),
      'CHK-9',
    );
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    await screen.findByText('The report is closed.');
    expect(
      await sent(`POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`)[0]
        ?.clone()
        .json(),
    ).toEqual({ resolution: 'VERIFIED', reference: 'CHK-9', note: 'Found in the bag' });
  });

  // Break caught: a parcel nobody expected identified by a code the page cannot resolve, sent as if it were an order's identifier; or the identification of an order that is the run's own accepted.
  it('identifies a parcel nobody expected only by an order’s identifier, and tells a refusal of one that is the run’s own', async () => {
    const report = discrepancyFixture({
      kind: 'UNEXPECTED',
      order_id: null,
      parcel_reference: 'TM-999',
      pending_action: null,
    });
    const route = `POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`;
    const { user } = open(
      () => answer(approvedDraft({ discrepancies: [report], discrepancies_open_count: 1 })),
      APPROVER,
      {
        [route]: () => refusal(400, 'VALIDATION_FAILED', { rule: 'identified_is_in_the_load' }),
      },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Close the report: Not expected (TM-999)' }),
    );
    const question = await screen.findByRole('alertdialog', { name: 'Close this report?' });
    await user.click(
      within(question).getByRole('radio', {
        name: 'Identified: it goes back to its own assignment',
      }),
    );
    // A code a person says aloud is not an identifier: the page does not send it.
    await user.type(
      await within(question).findByRole('textbox', { name: /Identifier of the order/ }),
      'TM-999',
    );
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(
      await within(question).findByText(
        'The identifier of an order looks like 8-4-4-4-12 letters and digits.',
      ),
    ).toBeVisible();
    expect(sent(route)).toHaveLength(0);

    await user.clear(within(question).getByRole('textbox', { name: /Identifier of the order/ }));
    await user.type(
      within(question).getByRole('textbox', { name: /Identifier of the order/ }),
      ORDER.c,
    );
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(
      await within(question).findByText(
        'That order is one of this run’s own parcels, so it is not the parcel that was not expected.',
      ),
    ).toBeVisible();
    expect(await sent(route)[0]?.clone().json()).toEqual({
      resolution: 'IDENTIFIED_RETURNED',
      identified_order_id: ORDER.c,
    });
  });
});

describe('a report closed by someone else meanwhile', () => {
  // Break caught: a report closed twice, told as done, or the question left open over a report that is no longer open.
  it('is told as closed already, and the question closes on the read', async () => {
    let closed = false;
    const report = discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c });
    const route = `POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`;
    const { user } = open(
      () =>
        closed
          ? answer(
              received({
                discrepancies: [
                  {
                    ...report,
                    state: 'RESOLVED',
                    resolution: 'VERIFIED',
                    resolved_at: '2026-12-19T08:55:00.000Z',
                    resolution_note: 'Found in the bag',
                  },
                ],
                discrepancies_open_count: 0,
              }),
              'v2',
            )
          : answer(received({ discrepancies: [report], discrepancies_open_count: 1 }), 'v1'),
      APPROVER,
      {
        [route]: () => {
          closed = true;
          return refusal(409, 'STATE_CONFLICT');
        },
      },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Close the report: Missing (TM-261)' }),
    );
    const question = await screen.findByRole('alertdialog', { name: 'Close this report?' });
    await user.type(
      within(question).getByRole('textbox', { name: /In words/ }),
      'Found in the bag',
    );
    await user.type(
      within(question).getByRole('textbox', { name: /Reference of the check/ }),
      'CHK-9',
    );
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(
      await within(question).findByText(
        'This report was closed already, or the run changed. Read the run again.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // As the run reads now: closed, with the words of whoever closed it, and nothing left to close.
    expect(await screen.findByText(/Verified while the load stands received/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Close the report/ })).toBeNull();
    expect(sent(route)).toHaveLength(1);
  });
});

describe('the recall of a received load', () => {
  // Break caught: a recall that restores a parcel nobody verified, a reference the officer did not give, a key sent on an act that takes none, or the parcel not found shown as handled (X104).
  it('records only the parcel the hub verified, with its reference, and keeps the other the rider’s to account for', async () => {
    const { user } = open(() => answer(received()), APPROVER, {
      [RECALL]: () => answer(partial(), 'v2'),
    });
    expect(
      await screen.findByText(
        'No recall is open. Until the rider starts, the load can be recalled: the hub then verifies each parcel back.',
      ),
    ).toBeVisible();
    const load = within(screen.getByRole('list', { name: 'Parcels of the received load' }));
    expect(load.getAllByText('Not verified back yet')).toHaveLength(2);
    expect(load.getAllByText(/The rider is accountable for it\./)).toHaveLength(2);

    await user.click(
      screen.getByRole('checkbox', { name: 'TM-261 was physically verified back at the hub' }),
    );
    // The reference of the verification is asked for before anything is sent.
    await user.click(screen.getByRole('button', { name: 'Open the recall' }));
    expect(
      await screen.findByText('Give the reference or the incident of each parcel you chose.'),
    ).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.type(
      screen.getByRole('textbox', { name: /Reference of the verification of TM-261/ }),
      'VER-261',
    );
    await user.click(screen.getByRole('button', { name: 'Open the recall' }));
    const question = await screen.findByRole('alertdialog', { name: 'Recall this load?' });
    expect(
      within(question).getByText(/The load is frozen: no start, no edit and no new receipt\./),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Recall the load' }));

    expect(
      await screen.findByText(
        'The recall is recorded. Parcels not yet verified back stay the rider’s to account for.',
      ),
    ).toBeVisible();
    const post = sent(RECALL)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    // The recall takes no key: nothing is sent that the operation does not declare.
    expect(post?.headers.get('Idempotency-Key')).toBeNull();
    expect(await post?.clone().json()).toEqual({
      verified: [{ order_id: ORDER.c, reference: 'VER-261' }],
      held: [],
    });

    // One parcel is back with its reference; the other is still the rider's, and is the only one offered for the next record.
    expect(
      screen.getByText(
        'A recall is open: the load is frozen, and the rider stays accountable for every parcel the hub has not verified back.',
      ),
    ).toBeVisible();
    const after = within(
      screen.getByRole('list', { name: 'Parcels of the received load' }),
    ).getAllByRole('listitem');
    expect(after[0]).toHaveTextContent('TM-261');
    expect(after[0]).toHaveTextContent('Verified back at the hub');
    expect(after[0]).toHaveTextContent(
      'Verified back, reference VER-261. It returns to the state it held before the receipt.',
    );
    expect(after[1]).toHaveTextContent('TM-262');
    expect(after[1]).toHaveTextContent('Not verified back yet');
    expect(after[1]).toHaveTextContent('The rider is accountable for it.');
    expect(
      screen.queryByRole('checkbox', { name: 'TM-261 was physically verified back at the hub' }),
    ).toBeNull();
    expect(
      screen.getByRole('checkbox', { name: 'TM-262 was physically verified back at the hub' }),
    ).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Record what the hub has verified' })).toBeVisible();
    // The load stays received and unstarted, and nothing here starts it.
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
  });

  // Break caught: a parcel that cannot be found held without its incident, the gap not recorded for a senior decision, or the completed recall not told as the run being a draft again (X105).
  it('holds a parcel that cannot be found with its incident, records the gap, and tells the completed recall and the run a draft again', async () => {
    const completed = approvedDraft({
      approval: approvalOf(['c', 'd'], {
        state: 'SUPERSEDED',
        ended_at: '2026-12-19T09:30:00.000Z',
        ended_cause: 'REPLACED',
      }),
      stops: [
        stopFixture('c', VISIT),
        stopFixture('d', { ...VISIT, state: 'SKIPPED', skip_reason_code: 'NOT_RECOVERED' }),
      ],
      receipt: receiptFixture({
        state: 'RECALLED',
        parcel_count: 2,
        recalled_at: '2026-12-19T09:30:00.000Z',
      }),
      recall: recallFixture({
        state: 'COMPLETED',
        escalated_at: '2026-12-19T09:30:00.000Z',
        completed_at: '2026-12-19T09:30:00.000Z',
        parcels: [
          {
            order_id: ORDER.c,
            outcome: 'VERIFIED',
            reference: 'VER-261',
            recorded_at: '2026-12-19T09:10:00.000Z',
          },
          {
            order_id: ORDER.d,
            outcome: 'HELD',
            reference: 'INC-262',
            recorded_at: '2026-12-19T09:30:00.000Z',
          },
        ],
      }),
    });
    const { user } = open(() => answer(partial()), APPROVER, {
      [RECALL]: () => answer(completed, 'v2'),
    });
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'TM-262 cannot be found: hold it as not recovered',
      }),
    );
    await user.type(screen.getByRole('textbox', { name: /Incident for TM-262/ }), 'INC-262');
    await user.click(
      screen.getByRole('checkbox', { name: 'Record the gap for a senior decision' }),
    );
    await user.click(screen.getByRole('button', { name: 'Record what the hub has verified' }));
    const question = await screen.findByRole('alertdialog', { name: 'Record the recall so far?' });
    await user.click(within(question).getByRole('button', { name: 'Record it' }));

    expect(
      await screen.findByText('The recall is complete: the run is a draft again.'),
    ).toBeVisible();
    // Only the parcel still waiting is sent: the one the hub verified before is not sent again.
    expect(await sent(RECALL)[0]?.clone().json()).toEqual({
      verified: [],
      held: [{ order_id: ORDER.d, incident_reference: 'INC-262' }],
      escalate: true,
    });
    expect(sent(RECALL)[0]?.headers.get('If-Match')).toBe('"v1"');
    expect(
      screen.getByText('The recall is complete. The gap was recorded for a senior decision.'),
    ).toBeVisible();
    const parcels = within(
      screen.getByRole('list', { name: 'Parcels of the received load' }),
    ).getAllByRole('listitem');
    expect(parcels[1]).toHaveTextContent('Held as not recovered');
    expect(parcels[1]).toHaveTextContent(
      'The hub holds the claim, incident INC-262. It stays outside planning.',
    );
    expect(
      screen.getByText(
        'Parcels taken off stay in the list, marked: Not recovered: the hub holds it.',
      ),
    ).toBeVisible();
  });

  // Break caught: a recall refused because another officer recorded a parcel first, told as a fault to try again; the question left open over the record that changed; or the parcel that officer verified sent again with the rest.
  it('tells a recall refused because another officer recorded a parcel first, closes the question on the read, and sends only what is still waiting', async () => {
    let other = false;
    let attempts = 0;
    const { user } = open(
      () =>
        other
          ? answer(
              partial({
                recall: recallFixture({
                  parcels: [
                    {
                      order_id: ORDER.c,
                      outcome: 'VERIFIED',
                      reference: 'VER-OTHER',
                      recorded_at: '2026-12-19T09:05:00.000Z',
                    },
                    { order_id: ORDER.d, outcome: 'PENDING', reference: null, recorded_at: null },
                  ],
                }),
              }),
              'v2',
            )
          : answer(received(), 'v1'),
      APPROVER,
      {
        [RECALL]: () => {
          attempts += 1;
          if (attempts === 1) {
            other = true;
            return refusal(409, 'STATE_CONFLICT');
          }
          return answer(partial(), 'v3');
        },
      },
    );
    for (const code of ['TM-261', 'TM-262']) {
      await user.click(
        await screen.findByRole('checkbox', {
          name: `${code} was physically verified back at the hub`,
        }),
      );
      await user.type(
        screen.getByRole('textbox', {
          name: new RegExp(`Reference of the verification of ${code}`),
        }),
        `VER-${code.slice(-3)}`,
      );
    }
    await user.click(screen.getByRole('button', { name: 'Open the recall' }));
    const first = await screen.findByRole('alertdialog', { name: 'Recall this load?' });
    await user.click(within(first).getByRole('button', { name: 'Recall the load' }));
    expect(
      await within(first).findByText(
        'The run changed after you read it: it may have started, or another officer may have recorded a parcel. Read the run again.',
      ),
    ).toBeVisible();
    // The recall takes no key, so it cannot be sent again as it was: the record is what the officer is offered.
    expect(within(first).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.click(within(first).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    // The record as it is now: the other officer's parcel is back and no longer offered; what this officer wrote for the other parcel is kept.
    await waitFor(() => {
      expect(
        screen.queryByRole('checkbox', { name: 'TM-261 was physically verified back at the hub' }),
      ).toBeNull();
    });
    expect(
      screen.getByRole('checkbox', { name: 'TM-262 was physically verified back at the hub' }),
    ).toBeChecked();
    expect(
      screen.getByRole('textbox', { name: /Reference of the verification of TM-262/ }),
    ).toHaveValue('VER-262');
    await user.click(screen.getByRole('button', { name: 'Record what the hub has verified' }));
    const second = await screen.findByRole('alertdialog', { name: 'Record the recall so far?' });
    await user.click(within(second).getByRole('button', { name: 'Record it' }));
    await screen.findByText(
      'The recall is recorded. Parcels not yet verified back stay the rider’s to account for.',
    );

    // What was sent the first time was what the officer wrote; what is sent now is the parcel still waiting, on the version just read.
    expect(sent(RECALL)).toHaveLength(2);
    expect(await sent(RECALL)[0]?.clone().json()).toEqual({
      verified: [
        { order_id: ORDER.c, reference: 'VER-261' },
        { order_id: ORDER.d, reference: 'VER-262' },
      ],
      held: [],
    });
    expect(await sent(RECALL)[1]?.clone().json()).toEqual({
      verified: [{ order_id: ORDER.d, reference: 'VER-262' }],
      held: [],
    });
    expect(sent(RECALL)[1]?.headers.get('If-Match')).toBe('"v2"');
  });

  // Break caught (X108, the start races a recall): a recall refused because the rider started, told as a fault to try again, or the question left open over a run that has gone out.
  it('tells a recall that lost the race to the rider’s start, and shows the run as it is: started, with no recall offered', async () => {
    let started = false;
    const { user } = open(
      () =>
        started
          ? answer(received({ state: 'IN_PROGRESS', started_at: '2026-12-19T09:00:00.000Z' }), 'v2')
          : answer(received(), 'v1'),
      APPROVER,
      {
        [RECALL]: () => {
          started = true;
          return refusal(409, 'STATE_CONFLICT', { rule: 'not_dispatched' });
        },
      },
    );
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'TM-261 was physically verified back at the hub',
      }),
    );
    await user.type(
      screen.getByRole('textbox', { name: /Reference of the verification of TM-261/ }),
      'VER-261',
    );
    await user.click(screen.getByRole('button', { name: 'Open the recall' }));
    const question = await screen.findByRole('alertdialog', { name: 'Recall this load?' });
    await user.click(within(question).getByRole('button', { name: 'Recall the load' }));
    expect(
      await within(question).findByText(
        'The load has not been received, or the run has started. A recall is possible before the start only.',
      ),
    ).toBeVisible();
    // The recall takes no key, so it cannot be sent again: the record is what the officer is offered.
    expect(within(question).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(
      await screen.findByText(
        'The rider has started the run. A recall is possible before the start only: what happens after the departure is not part of this page.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open the recall' })).toBeNull();
    expect(sent(RECALL)).toHaveLength(1);
  });

  // Break caught: a hold refused for want of authority told as done, or the parcel dropped from the list of those the rider is accountable for.
  it('tells a hold that needs more authority, and leaves the parcel the rider’s to account for', async () => {
    const { user } = open(() => answer(partial()), APPROVER, {
      [RECALL]: () => refusal(403, 'INSUFFICIENT_AUTHORITY'),
    });
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'TM-262 cannot be found: hold it as not recovered',
      }),
    );
    await user.type(screen.getByRole('textbox', { name: /Incident for TM-262/ }), 'INC-262');
    await user.click(screen.getByRole('button', { name: 'Record what the hub has verified' }));
    const question = await screen.findByRole('alertdialog', { name: 'Record the recall so far?' });
    await user.click(within(question).getByRole('button', { name: 'Record it' }));
    expect(
      await within(question).findByText(
        'Holding a parcel as not recovered needs more authority than your account has.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    const parcels = within(
      screen.getByRole('list', { name: 'Parcels of the received load' }),
    ).getAllByRole('listitem');
    expect(parcels[1]).toHaveTextContent('Not verified back yet');
    expect(sent(RECALL)).toHaveLength(1);
  });

  // Break caught: a recall offered after the rider has started the run, which the server refuses and which is not this page's to arrange.
  it('says the recall is possible before the start only, once the rider has started', async () => {
    open(() =>
      answer(
        received({
          state: 'IN_PROGRESS',
          started_at: '2026-12-19T09:00:00.000Z',
          approval: approvalOf(['c', 'd'], { state: 'RECEIVED' }),
        }),
      ),
    );
    expect(
      await screen.findByText(
        'The rider has started the run. A recall is possible before the start only: what happens after the departure is not part of this page.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open the recall' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /physically verified/ })).toBeNull();
  });
});

describe('a session without the key of the dispatch', () => {
  // Break caught: the receipt, the withdrawal or the closing of a report offered on a draft to a planner: each would be refused by the server, and a button that cannot work teaches nothing.
  it('reads the approval of a draft and its reports and is offered none of their acts', async () => {
    const report = discrepancyFixture({ kind: 'DAMAGED', order_id: ORDER.d });
    open(
      () => answer(approvedDraft({ discrepancies: [report], discrepancies_open_count: 1 })),
      PLANNER,
    );
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Receipt of the load' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The rider has not acknowledged the load. The hub keeps the parcels until they do.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/The hub keeps custody of the parcels until the rider acknowledges them\./),
    ).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Reports against the load: 1 open' }),
    ).toBeVisible();
    for (const name of [
      'Record the receipt for the rider',
      'Withdraw the approval',
      'Approve the load',
      /Close the report/,
      /start|dispatch/i,
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    // Nothing was asked of the server but the reads: no act is sent for a session that holds no key of it.
    expect(api.requests.filter((request) => request.method !== 'GET')).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught: the acts of the load offered to a planner because the page could read the run: each would be refused by the server, and a button that cannot work teaches nothing.
  it('reads the receipt, the reports and the recall and is offered no act of them, and no start', async () => {
    const report = discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c });
    open(
      () =>
        answer(
          partial({
            discrepancies: [report],
            discrepancies_open_count: 1,
          }),
        ),
      PLANNER,
    );
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Receipt of the load' }),
    ).toBeVisible();
    expect(screen.getByText('Acknowledged by the rider on their own handset.')).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Reports against the load: 1 open' }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Recall of the load' })).toBeVisible();
    expect(screen.getByText('Verified back at the hub')).toBeVisible();
    for (const name of [
      /Close the report/,
      'Record the receipt for the rider',
      'Open the recall',
      'Record what the hub has verified',
      'Withdraw the approval',
      'Approve the load',
      /start|dispatch/i,
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(
      screen.queryByRole('checkbox', { name: /physically verified|cannot be found/ }),
    ).toBeNull();
    expect(api.requests.filter((request) => request.method !== 'GET')).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

/**
 * **A question about the load is answered about the load it was opened on** (B9-04). A dialog that sends an act about the load keeps the run, the approval, the review token and the version it was opened on,
 * and sends those and the officer's answers as one command: while it is open, if the load as the page reads it is no longer that one (another approval, a token that moved, a day that ended, a receipt that
 * stands, a recall recorded), it cannot be answered, says so, and the officer opens it again, with the rider's word asked for afresh. The server stays the judge: nothing here opens a way round it.
 */
describe('a question about the load that changes while it is open', () => {
  const CHANGED = /The load changed while this question was open/;
  const DIRECT = 'The rider told me directly that these exact parcels are in their hands';
  const NEW_APPROVAL = fixtureId(310);

  /** The question of the receipt, answered in every part but the confirmation. */
  async function askForTheReceipt(user: ReturnType<typeof open>['user']) {
    await user.click(
      await screen.findByRole('button', { name: 'Record the receipt for the rider' }),
    );
    const question = await screen.findByRole('alertdialog', {
      name: 'Record the receipt for the rider?',
    });
    await user.click(
      within(question).getByRole('radio', { name: 'The rider told me themselves on a call' }),
    );
    await user.click(within(question).getByRole('radio', { name: 'Their connection was lost' }));
    await user.click(within(question).getByRole('checkbox', { name: DIRECT }));
    return question;
  }

  const readAgain = (queryClient: ReturnType<typeof open>['queryClient']) =>
    act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['dispatch', 'run'] });
    });

  // Break caught: the choices an officer made about one approval sent against another that replaced it while the question was open (the ids and the token came from the page's current props, the choices from the dialog).
  it('cannot be answered once another approval replaces the one it was opened on, and a new question starts clean and is sent on the new ids', async () => {
    let load = approvedDraft();
    let version = 'v1';
    const { user, queryClient } = open(() => answer(load, version), APPROVER, {
      [RECEIPT]: () => answer(received(), 'v3'),
    });
    const question = await askForTheReceipt(user);

    // Another officer withdrew the approval and approved again: another approval, a new token, a new version.
    load = approvedDraft({
      approval: approvalOf(['c', 'd'], { id: NEW_APPROVAL }),
      review_token: 'token-2',
    });
    version = 'v2';
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).getByRole('button', { name: 'Record the receipt' })).toBeDisabled();
    await user.click(within(question).getByRole('button', { name: 'Record the receipt' }));
    expect(sent(RECEIPT)).toHaveLength(0);

    // The officer closes it and opens it again: the load as it is now, and none of what was said about the other: the word of the rider is asked for afresh.
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Record the receipt for the rider' }));
    const again = await screen.findByRole('alertdialog', {
      name: 'Record the receipt for the rider?',
    });
    expect(within(again).queryByText(CHANGED)).toBeNull();
    expect(within(again).getByRole('checkbox', { name: DIRECT })).not.toBeChecked();
    for (const radio of within(again).getAllByRole('radio')) expect(radio).not.toBeChecked();
    await user.click(within(again).getByRole('radio', { name: 'The rider told me in person' }));
    await user.click(
      within(again).getByRole('radio', { name: 'They had a temporary technical problem' }),
    );
    await user.click(within(again).getByRole('checkbox', { name: DIRECT }));
    await user.click(within(again).getByRole('button', { name: 'Record the receipt' }));

    expect(
      await screen.findByText(
        'The receipt is recorded. The rider starts the run on their own device.',
      ),
    ).toBeVisible();
    expect(sent(RECEIPT)).toHaveLength(1);
    const post = sent(RECEIPT)[0];
    expect(post?.headers.get('If-Match')).toBe('"v2"');
    expect(await post?.clone().json()).toEqual({
      approval_id: NEW_APPROVAL,
      review_token: 'token-2',
      confirmation_method: 'IN_PERSON',
      reason: 'TEMPORARY_TECHNICAL_PROBLEM',
    });
  });

  // Break caught: a receipt recorded for an approval whose day ended while the question was open, and offered again afterwards for one that no longer stands.
  it('cannot be answered once the day of the approval has ended, and the receipt is offered no more', async () => {
    let load = approvedDraft();
    const { user, queryClient } = open(() => answer(load), APPROVER);
    const question = await askForTheReceipt(user);

    load = approvedDraft({ approval: approvalOf(['c', 'd'], { expired: true }) });
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).getByRole('button', { name: 'Record the receipt' })).toBeDisabled();
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // An approval that no longer stands is offered no receipt, no recording and no withdrawal.
    expect(screen.queryByRole('button', { name: 'Record the receipt for the rider' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw the approval' })).toBeNull();
    expect(sent(RECEIPT)).toHaveLength(0);
  });

  // Break caught: a second receipt recorded over the rider's own, which was made while the question was open.
  it('cannot be answered once a receipt stands, and shows the receipt that does', async () => {
    let load = approvedDraft();
    const { user, queryClient } = open(() => answer(load), APPROVER);
    const question = await askForTheReceipt(user);

    load = received();
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).getByRole('button', { name: 'Record the receipt' })).toBeDisabled();
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByText('Acknowledged by the rider on their own handset.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record the receipt for the rider' })).toBeNull();
    expect(sent(RECEIPT)).toHaveLength(0);
  });

  // Break caught: a recall sent for a load that another officer recorded a parcel of since, on the record as it was when the question was opened.
  it('cannot send a recall once another officer recorded a parcel of it', async () => {
    let load = received();
    let version = 'v1';
    const { user, queryClient } = open(() => answer(load, version), APPROVER, {
      [RECALL]: () => answer(partial(), 'v3'),
    });
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'TM-261 was physically verified back at the hub',
      }),
    );
    await user.type(
      screen.getByRole('textbox', { name: /Reference of the verification of TM-261/ }),
      'VER-261',
    );
    await user.click(screen.getByRole('button', { name: 'Open the recall' }));
    const question = await screen.findByRole('alertdialog', { name: 'Recall this load?' });

    load = partial();
    version = 'v2';
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).getByRole('button', { name: 'Recall the load' })).toBeDisabled();
    await user.click(within(question).getByRole('button', { name: 'Recall the load' }));
    expect(sent(RECALL)).toHaveLength(0);
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // Asked again on the record as it is now: only the parcel still waiting, on the version just read.
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'TM-262 was physically verified back at the hub',
      }),
    );
    await user.type(
      screen.getByRole('textbox', { name: /Reference of the verification of TM-262/ }),
      'VER-262',
    );
    await user.click(screen.getByRole('button', { name: 'Record what the hub has verified' }));
    const second = await screen.findByRole('alertdialog', { name: 'Record the recall so far?' });
    await user.click(within(second).getByRole('button', { name: 'Record it' }));
    await screen.findByText(
      'The recall is recorded. Parcels not yet verified back stay the rider’s to account for.',
    );
    expect(sent(RECALL)).toHaveLength(1);
    expect(sent(RECALL)[0]?.headers.get('If-Match')).toBe('"v2"');
    expect(await sent(RECALL)[0]?.clone().json()).toEqual({
      verified: [{ order_id: ORDER.d, reference: 'VER-262' }],
      held: [],
    });
  });

  // Break caught: the closing of a report sent for a run that changed while the question was open (the report may be closed already, or the load may have moved).
  it('cannot close a report once the run changed under the question', async () => {
    const report = discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c });
    const route = `POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`;
    let version = 'v1';
    const { user, queryClient } = open(
      () => answer(received({ discrepancies: [report], discrepancies_open_count: 1 }), version),
      APPROVER,
      { [route]: () => answer(received(), 'v3') },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Close the report: Missing (TM-261)' }),
    );
    const question = await screen.findByRole('alertdialog', { name: 'Close this report?' });
    await user.type(
      within(question).getByRole('textbox', { name: /In words/ }),
      'Found in the bag',
    );
    await user.type(
      within(question).getByRole('textbox', { name: /Reference of the check/ }),
      'CHK-9',
    );

    version = 'v2';
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).getByRole('button', { name: 'Close the report' })).toBeDisabled();
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(sent(route)).toHaveLength(0);
  });

  // Break caught: a retry after an outcome nobody knows that sends what the form says now (the officer touched it) or what the page reads now, under the same key: the server would meet two different acts as one.
  it('is sent again exactly as it was sent, under the same key, when its outcome was not known', async () => {
    let attempts = 0;
    const { user } = open(() => answer(approvedDraft()), APPROVER, {
      [RECEIPT]: () => {
        attempts += 1;
        return attempts === 1 ? refusal(500, 'INTERNAL_ERROR') : answer(received(), 'v2');
      },
    });
    const question = await askForTheReceipt(user);
    await user.click(within(question).getByRole('button', { name: 'Record the receipt' }));
    expect(
      await within(question).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();

    // The form is still in front of the officer: what they change now is not what was sent, and is not what is sent again.
    await user.click(within(question).getByRole('radio', { name: 'The rider told me in person' }));
    await user.click(
      within(question).getByRole('radio', { name: 'They had a temporary technical problem' }),
    );
    await user.click(within(question).getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByText(
        'The receipt is recorded. The rider starts the run on their own device.',
      ),
    ).toBeVisible();
    expect(sent(RECEIPT)).toHaveLength(2);
    const [first, second] = [sent(RECEIPT)[0], sent(RECEIPT)[1]];
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
    expect(await first?.clone().json()).toEqual({
      approval_id: APPROVAL_ID,
      review_token: 'token-1',
      confirmation_method: 'PHONE_CALL',
      reason: 'CONNECTIVITY_LOSS',
    });
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe(first?.headers.get('If-Match'));
  });

  // Break caught: the closing of a report sent again with the words the form holds now (the fields were read when the request was made, not when the officer confirmed), under the key of the first.
  it('closes a report with the words that were sent, when its outcome was not known and the form was touched', async () => {
    const report = discrepancyFixture({ kind: 'MISSING', order_id: ORDER.c });
    const route = `POST ${PATH}/load-discrepancies/${String(report.id)}/resolve`;
    let attempts = 0;
    const { user } = open(
      () => answer(received({ discrepancies: [report], discrepancies_open_count: 1 })),
      APPROVER,
      {
        [route]: () => {
          attempts += 1;
          return attempts === 1 ? refusal(500, 'INTERNAL_ERROR') : answer(received(), 'v2');
        },
      },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Close the report: Missing (TM-261)' }),
    );
    const question = await screen.findByRole('alertdialog', { name: 'Close this report?' });
    await user.type(
      within(question).getByRole('textbox', { name: /In words/ }),
      'Found in the bag',
    );
    await user.type(
      within(question).getByRole('textbox', { name: /Reference of the check/ }),
      'CHK-9',
    );
    await user.click(within(question).getByRole('button', { name: 'Close the report' }));
    expect(
      await within(question).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();

    await user.type(within(question).getByRole('textbox', { name: /In words/ }), ' and then lost');
    await user.click(within(question).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The report is closed.')).toBeVisible();

    expect(sent(route)).toHaveLength(2);
    expect(await sent(route)[1]?.clone().json()).toEqual(await sent(route)[0]?.clone().json());
    expect(await sent(route)[0]?.clone().json()).toEqual({
      resolution: 'VERIFIED',
      reference: 'CHK-9',
      note: 'Found in the bag',
    });
    expect(sent(route)[1]?.headers.get('Idempotency-Key')).toBe(
      sent(route)[0]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught: an act whose outcome is not known sent again for a load that has changed, because the retry button stayed on the dialog of a load that is no longer there.
  it('is not offered to be sent again for a load that changed, only the record is', async () => {
    let load = approvedDraft();
    const { user, queryClient } = open(() => answer(load), APPROVER, {
      [RECEIPT]: () => refusal(500, 'INTERNAL_ERROR'),
    });
    const question = await askForTheReceipt(user);
    await user.click(within(question).getByRole('button', { name: 'Record the receipt' }));
    expect(await within(question).findByRole('button', { name: 'Try again' })).toBeVisible();

    load = received();
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(question).getByRole('button', { name: 'Check the record' })).toBeVisible();
    expect(sent(RECEIPT)).toHaveLength(1);
  });
});

describe('the receipt of a load whose checks have not been read', () => {
  // Break caught: a receipt offered on a token the page holds and on checks nobody has read since the change, because only the token gated it.
  it('is off, says why, and is offered once the checks are read', async () => {
    let read = false;
    const { user } = open(
      () =>
        read
          ? answer(approvedDraft(), 'v2')
          : answer({ ...editAnswerOf(approvedDraft()), review_token: 'token-1' }),
      APPROVER,
    );
    const button = await screen.findByRole('button', { name: 'Record the receipt for the rider' });
    expect(button).toBeDisabled();
    expect(
      screen.getByText('The receipt cannot be recorded until the checks have been read.'),
    ).toBeVisible();
    await user.click(button);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent(RECEIPT)).toHaveLength(0);

    // The checks are read: the receipt is offered, on the version of that read.
    read = true;
    await user.click(await screen.findByRole('button', { name: 'Read the checks' }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Record the receipt for the rider' }),
      ).toBeEnabled();
    });
    expect(
      screen.queryByText('The receipt cannot be recorded until the checks have been read.'),
    ).toBeNull();
  });
});

/**
 * **The words of the receipt and of the reports carry no number a person typed** (B9-07): who recorded a receipt (a display name), what a report says of a parcel, and how it was closed pass the masker as the run is judged.
 */
describe('a number typed into the words of the receipt and the reports', () => {
  const THE_NUMBER = /0\D{0,6}2\D{0,6}4\D{0,6}4\D{0,6}1\D{0,6}2\D{0,6}3\D{0,6}4\D{0,6}5\D{0,6}6/;

  // Break caught: the name of whoever recorded a receipt, a report's note or the words it was closed with drawn with a number typed into them, while the code of the parcel beside them is kept.
  it('is masked in who recorded the receipt and in what a report says and how it was closed, and the code of a parcel is kept', async () => {
    open(() =>
      answer(
        received({
          receipt: receiptFixture({
            method: 'OPS_ASSISTED',
            recorded_by_type: 'STAFF',
            recorded_by: OFFICER_ID,
            recorded_by_display: 'Ama 024/412/3456',
            confirmation_method: 'PHONE_CALL',
            assisted_reason: 'CONNECTIVITY_LOSS',
            parcel_count: 2,
          }),
          discrepancies: [
            discrepancyFixture({ note: 'Told 024    412   3456 at the door' }),
            discrepancyFixture({
              id: fixtureId(601),
              kind: 'UNEXPECTED',
              order_id: null,
              parcel_reference: 'TM-999',
              state: 'RESOLVED',
              resolution: 'RETURN_VERIFIED',
              resolved_at: '2026-12-19T08:50:00.000Z',
              resolution_note: 'Closed 024/412/3456 at the hub',
            }),
          ],
          discrepancies_open_count: 1,
        }),
      ),
    );
    expect(
      await screen.findByText(
        'Recorded by Ama *******456 on the rider’s word, on a call with the rider, because the rider’s connection was lost.',
      ),
    ).toBeVisible();
    const reports = within(screen.getByRole('list', { name: 'Reports against the load' }));
    expect(reports.getAllByRole('listitem')[0]).toHaveTextContent('Told *******456 at the door');
    expect(reports.getAllByRole('listitem')[1]).toHaveTextContent('Not expected: TM-999');
    expect(reports.getAllByRole('listitem')[1]).toHaveTextContent(
      'Its return was verified, 19 Dec, 08:50: Closed *******456 at the hub',
    );
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
  });
});
