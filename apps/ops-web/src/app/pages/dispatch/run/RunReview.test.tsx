import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import { narrowRoom, restoreRoom } from '../../../../test-support/narrow-room';
import { renderApp } from '../../../../test-support/render-app';
import {
  approvalOf,
  approvedParcel,
  blockerFixture,
  CODE,
  editAnswerOf,
  nth,
  ORDER,
  reasonsAnswer,
  roundSixRun01,
  runApi,
  RUN_ID,
  STOP,
  stopFixture,
  VISIT_OF_TWO,
} from '../../../../test-support/run-fixture';
import { etag, refusal } from '../../../../test-support/staff-api';

/**
 * The review of a draft's load on `/delivery-runs/{id}` (SLICE-002, E4 R13; X95 to X99, X103, X106; Round 6 §6.3): every blocker together, the carry the server offers **chosen by the officer, with their own
 * reason, never preselected**, the approval on the version and the `review_token` the officer was shown, a refusal told whole, and an approval that the facts ended. **The server decides**: the page
 * shows its counts, its collection (GH₵85.00 here, and no sum of the cards), its blockers and its refusals, and sends only what the officer chose.
 */
const PATH = `/delivery-runs/${RUN_ID}`;
const READ = `GET ${PATH}`;
const APPROVE = `POST ${PATH}/approve-load`;
const WITHDRAW = `POST ${PATH}/withdraw-approval`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
/** An officer who plans runs and holds the key of the approval, which no bundle holds today: a test gives it to one session so that the page can be seen with it. */
const APPROVER = [
  'dispatch.read',
  'dispatch.run.create',
  'dispatch.run.sequence',
  'dispatch.run.assign',
  'dispatch.readiness.record',
  'dispatch.run.dispatch',
  'settings.reason.read',
];
/** The same officer without the key of the approval: what the bundles give today. */
const PLANNER = APPROVER.filter((key) => key !== 'dispatch.run.dispatch');

/** TM-257: two rider calls unanswered, and the server offers a carry. */
const CARRY_OFFER = blockerFixture({
  rule: 'unreached',
  stop_id: STOP.a,
  order_id: ORDER.a,
  carry_paths: ['NOBODY_REACHED'],
  next_action: 'CHOOSE_CARRY_OR_REMOVE',
});
/** TM-255: the rider still owes the call, and no carry is offered. */
const CALL_OWED = blockerFixture({
  rule: 'rider_call_owed',
  stop_id: STOP.b,
  order_id: ORDER.b,
  carry_paths: [],
  next_action: 'CALL_RECIPIENT',
});
const BLOCKS = 'What keeps the load from being approved';
const CARRY_BOX = 'Carry TM-257 without the rider’s call';
const CARRY_WHY = /Why TM-257 is carried/;
const APPROVED_NOTICE =
  'The load is approved. The hub keeps the parcels until the rider acknowledges them.';

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  restoreRoom();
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

/** What the page states under a label, in each place it states it (the approval and the side of the page both give the counts). */
const factsOf = (label: string): string[] =>
  screen
    .getAllByText(label, { selector: 'dt' })
    .map((term) => term.nextElementSibling?.textContent ?? '');

/** The five parcels of Round 6's first run with TM-257 gone: four parcels across three visits, GH₵50.00 (X99). */
const withoutTheCarriedParcel = (overrides: Record<string, unknown> = {}) =>
  roundSixRun01({
    stops: [
      stopFixture('a', { state: 'SKIPPED', skip_reason_code: 'STOP_REMOVED' }),
      stopFixture('b'),
      stopFixture('c', { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 }),
      stopFixture('d', { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 }),
      stopFixture('e'),
    ],
    parcel_count: 4,
    visit_count: 3,
    possible_collection_minor: 5000,
    blockers: [],
    review_token: 'token-2',
    ...overrides,
  });

describe('what keeps a load from being approved', () => {
  // Break caught: only the first blocker told, a carry offered for a parcel the server offered none for (a hold has no override), or a carry that is ticked already.
  it('tells every blocker together with its parcel, its rule and its next act, offers a carry only where the server did, and ticks nothing', async () => {
    const hold = blockerFixture({
      rule: 'parcel_held',
      stop_id: STOP.c,
      order_id: ORDER.c,
      carry_paths: [],
      next_action: 'REMOVE_STOP',
    });
    open(() => answer(roundSixRun01({ blockers: [CARRY_OFFER, CALL_OWED, hold] })));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Not ready to approve: 3 things need attention',
      }),
    ).toBeVisible();
    const blockers = within(screen.getByRole('list', { name: BLOCKS })).getAllByRole('listitem');
    expect(blockers).toHaveLength(3);
    expect(blockers[0]).toHaveTextContent('TM-257: The recipient could not be reached.');
    expect(blockers[0]).toHaveTextContent(
      'You may carry it with a reason of your own (Nobody could be reached after two attempts), or take it off.',
    );
    expect(blockers[1]).toHaveTextContent('TM-255: The rider still owes this call.');
    expect(
      within(nth(blockers, 1)).getByRole('link', { name: 'Call the recipient: TM-255' }),
    ).toHaveAttribute('href', `/pre-dispatch-confirmation/${ORDER.b}?run=${RUN_ID}`);
    // A hold has no override: the one way past it is to take the parcel off, and no choice to carry it is drawn.
    expect(blockers[2]).toHaveTextContent('TM-261: The parcel is held.');
    expect(blockers[2]).toHaveTextContent('Take the parcel off the run.');
    expect(within(nth(blockers, 2)).queryByRole('checkbox')).toBeNull();
    expect(
      within(nth(blockers, 2)).getByRole('button', { name: 'Take TM-261 off the run' }),
    ).toBeVisible();

    // The carry is on offer for the one parcel the server named a path for, and nothing is chosen.
    const offered = within(
      screen.getByRole('group', { name: 'Parcels you may carry with a reason' }),
    ).getAllByRole('checkbox');
    expect(offered).toHaveLength(1);
    expect(offered[0]).toHaveAccessibleName(CARRY_BOX);
    expect(offered[0]).not.toBeChecked();
    expect(screen.queryByRole('textbox', { name: CARRY_WHY })).toBeNull();

    // Nothing can be approved while something stands that no choice covers.
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(screen.getByText('Not approved yet: 3 things need attention above.')).toBeVisible();
    expect(sent(APPROVE)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
  });

  // Break caught: the approval's key drawn for a planner, so that a choice and a button are offered that the server will refuse; or the blockers hidden from those who may not act on them.
  it('shows a planner the blockers and offers neither a choice to carry nor the approval', async () => {
    open(() => answer(roundSixRun01({ blockers: [CARRY_OFFER, CALL_OWED] })), PLANNER);
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Not ready to approve: 2 things need attention',
      }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('list', { name: BLOCKS })).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(screen.queryByRole('group', { name: 'Parcels you may carry with a reason' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve the load' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw the approval' })).toBeNull();
    // What the planner may do about a blocker is still offered: it is the act of their own key.
    expect(screen.getByRole('button', { name: 'Take TM-257 off the run' })).toBeVisible();
  });

  // Break caught: a phone shown the parcels and not the blockers, or the approval pushed out of the page where the cards are drawn.
  it('keeps every blocker and the approval beside the parcels in a narrow room', async () => {
    narrowRoom();
    open(() => answer(roundSixRun01({ blockers: [CARRY_OFFER, CALL_OWED] })));
    expect(await screen.findByRole('heading', { level: 2, name: CODE.a })).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Parcels of the run' })).toBeNull();
    expect(
      within(screen.getByRole('list', { name: BLOCKS })).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: CARRY_BOX })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
  });
});

describe('the carry and the approval', () => {
  // Break caught: a carry sent without the officer's own reason, one that is chosen for them, or an approval that does not name the facts the officer was shown.
  it('carries a parcel only on the officer’s choice and reason, and sends it under the version, the review token and a key', async () => {
    const approved = roundSixRun01({
      blockers: [],
      review_token: 'token-2',
      approval: approvalOf([], {
        parcels: [
          approvedParcel('a', {
            clearance: 'CARRIED',
            kept_reason: 'Reached by the office twice',
            kept_paths: ['NOBODY_REACHED'],
            evidence_attempt_ids: [],
          }),
          approvedParcel('b'),
          approvedParcel('c'),
          approvedParcel('d'),
          approvedParcel('e'),
        ],
      }),
    });
    const { user } = open(() => answer(roundSixRun01({ blockers: [CARRY_OFFER] })), APPROVER, {
      [APPROVE]: () => answer(approved, 'v2'),
    });

    expect(await screen.findByRole('button', { name: 'Approve the load' })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: CARRY_BOX }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    // The reason is the officer's own, and it is asked for before anything is sent.
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    expect(await screen.findByText('Give your reason for carrying this parcel.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent(APPROVE)).toHaveLength(0);

    await user.type(
      screen.getByRole('textbox', { name: CARRY_WHY }),
      'Reached by the office twice',
    );
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));

    expect(await screen.findByText(APPROVED_NOTICE)).toBeVisible();
    const post = sent(APPROVE)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({
      review_token: 'token-1',
      replaces: null,
      kept: [{ stop_id: STOP.a, reason: 'Reached by the office twice' }],
    });

    // What the approval judged is told parcel by parcel, the carried one marked as carried by the office, with its reason and its path.
    const judged = within(screen.getByRole('list', { name: 'Parcels the approval judged' }));
    expect(judged.getAllByRole('listitem')).toHaveLength(5);
    expect(judged.getAllByRole('listitem')[0]).toHaveTextContent(
      'TM-257: carried by the office. Reached by the office twice (Nobody could be reached after two attempts)',
    );
    expect(judged.getAllByRole('listitem')[1]).toHaveTextContent(
      'TM-255: confirmed by the rider on the day.',
    );
    // The counts and the possible collection are the server's: five parcels across four visits and GH₵85.00, never the sum of five cards of GH₵35.00.
    expect(factsOf('Parcels').every((value) => value === '5')).toBe(true);
    expect(factsOf('Visits').every((value) => value === '4')).toBe(true);
    expect(factsOf('Possible collection').every((value) => value.startsWith('GH₵85.00'))).toBe(
      true,
    );
    expect(screen.queryByText('GH₵175.00')).toBeNull();
    expect(screen.getByRole('button', { name: 'Withdraw the approval' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve the load' })).toBeNull();
    // The approval moves nothing and starts nothing: the rider does.
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });

  // Break caught: the other way out, taking the parcel off, left unfinished: the old collection still drawn, or the approval still blocked, or a carry sent that nobody chose.
  it('takes the parcel off instead, and approves the revised list on the server’s new counts and collection', async () => {
    let taken = false;
    const { user } = open(
      () =>
        taken
          ? answer(withoutTheCarriedParcel(), 'v2')
          : answer(roundSixRun01({ blockers: [CARRY_OFFER] })),
      APPROVER,
      {
        'GET /reason-definitions': () =>
          json(200, reasonsAnswer([{ code: 'WRONG_ROUND', label: 'Wrong round' }])),
        // What the API answers: the run without the checks. The read that follows has them.
        [`POST ${PATH}/remove-stop`]: () => {
          taken = true;
          return answer(editAnswerOf(withoutTheCarriedParcel()), 'v2');
        },
        [APPROVE]: () =>
          answer(withoutTheCarriedParcel({ approval: approvalOf(['b', 'c', 'd', 'e']) }), 'v3'),
      },
    );
    expect((await screen.findAllByText('GH₵85.00')).length).toBeGreaterThan(0);
    expect(factsOf('Parcels').every((value) => value === '5')).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Take TM-257 off the run' }));
    const take = await screen.findByRole('alertdialog', { name: 'Take this parcel off the run?' });
    await user.selectOptions(
      await within(take).findByRole('combobox', { name: /Reason/ }),
      'WRONG_ROUND',
    );
    await user.click(within(take).getByRole('button', { name: 'Take off' }));
    expect(
      await screen.findByText('The parcels are taken off the run and stay in its history.'),
    ).toBeVisible();

    // The server's answer is what is drawn: four parcels across three visits, GH₵50.00.
    await waitFor(() => {
      expect(screen.queryByText('GH₵85.00')).toBeNull();
    });
    expect(factsOf('Parcels').every((value) => value === '4')).toBe(true);
    expect(factsOf('Visits').every((value) => value === '3')).toBe(true);
    expect(factsOf('Possible collection').every((value) => value.startsWith('GH₵50.00'))).toBe(
      true,
    );
    // Nothing stands in the way and nothing is offered to carry: the revised list is approved as it is, on the new token and the new version the read that followed the answer gave.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    expect(sent(READ)).toHaveLength(2);
    expect(screen.queryByRole('heading', { name: /Not ready to approve/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Parcels you may carry with a reason' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Approve this load?' })).getByRole(
        'button',
        { name: 'Approve the load' },
      ),
    );
    expect(await screen.findByText(APPROVED_NOTICE)).toBeVisible();
    const post = sent(APPROVE)[0];
    expect(post?.headers.get('If-Match')).toBe('"v2"');
    expect(await post?.clone().json()).toEqual({ review_token: 'token-2', replaces: null });
  });

  // Break caught: a choice made on facts that have since changed, kept and sent with the new token, so that an officer approves what they were never shown.
  it('clears a choice made on facts that changed, says so, and sends only what the officer chooses again', async () => {
    let token = 'token-1';
    const { user, queryClient } = open(
      () => answer(roundSixRun01({ blockers: [CARRY_OFFER], review_token: token }), 'v1'),
      APPROVER,
      {
        [APPROVE]: () =>
          answer(
            roundSixRun01({ blockers: [], approval: approvalOf(['a', 'b', 'c', 'd', 'e']) }),
            'v2',
          ),
      },
    );
    await user.click(await screen.findByRole('checkbox', { name: CARRY_BOX }));
    await user.type(screen.getByRole('textbox', { name: CARRY_WHY }), 'Reached by the office');

    // Another officer changes something the load is judged on: the server's token moves.
    token = 'token-2';
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['dispatch', 'run'] });
    });
    expect(
      await screen.findByText(
        'The facts changed, so the choices you made were cleared. Look at the run again and choose again.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: CARRY_BOX })).not.toBeChecked();
    expect(screen.queryByRole('textbox', { name: CARRY_WHY })).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(sent(APPROVE)).toHaveLength(0);

    // Chosen again, the carry goes with the new token and the officer's new reason: nothing of the old choice.
    await user.click(screen.getByRole('checkbox', { name: CARRY_BOX }));
    await user.type(
      screen.getByRole('textbox', { name: CARRY_WHY }),
      'Reached by the office again',
    );
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Approve this load?' })).getByRole(
        'button',
        { name: 'Approve the load' },
      ),
    );
    await screen.findByText(APPROVED_NOTICE);
    expect(await sent(APPROVE)[0]?.clone().json()).toEqual({
      review_token: 'token-2',
      replaces: null,
      kept: [{ stop_id: STOP.a, reason: 'Reached by the office again' }],
    });
  });
});

describe('what the officer chose is sent only while the server still offers it', () => {
  // Break caught: a carry the officer chose for a parcel the server has stopped offering, sent all the same: the server refuses a carry that no path allows, and the officer is told of a fault they did not make.
  it('sends a carry only for a parcel the server still offers in the run as it reads now', async () => {
    let offered = true;
    const { user, queryClient } = open(
      () =>
        answer(roundSixRun01({ blockers: offered ? [CARRY_OFFER] : [] }), offered ? 'v1' : 'v2'),
      APPROVER,
      {
        [APPROVE]: () =>
          answer(
            roundSixRun01({ blockers: [], approval: approvalOf(['a', 'b', 'c', 'd', 'e']) }),
            'v3',
          ),
      },
    );
    await user.click(await screen.findByRole('checkbox', { name: CARRY_BOX }));
    await user.type(screen.getByRole('textbox', { name: CARRY_WHY }), 'Reached by the office');

    // The server stops offering the carry, with no move of the token (what it was offered for is no longer in the way).
    offered = false;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['dispatch', 'run'] });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('group', { name: 'Parcels you may carry with a reason' }),
      ).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Approve this load?' })).getByRole(
        'button',
        { name: 'Approve the load' },
      ),
    );
    await screen.findByText(APPROVED_NOTICE);
    expect(await sent(APPROVE)[0]?.clone().json()).toEqual({
      review_token: 'token-1',
      replaces: null,
    });
  });
});

describe('an approval that is refused', () => {
  // Break caught: the first failed check told and the rest lost, the failure's own message drawn, or a check from the earlier attempt told as if it still stood.
  it('is told whole: every check that failed with its parcel, and which of them still stand in the run as it reads now', async () => {
    let reads = 0;
    const now = roundSixRun01({
      review_token: 'token-2',
      blockers: [
        blockerFixture({
          code: 'NO_SERVICEABLE_MOTORCYCLE',
          rule: 'motorcycle_reported',
          stop_id: null,
          order_id: null,
          carry_paths: [],
          next_action: 'CHANGE_MOTORCYCLE_OR_RIDER',
        }),
        CALL_OWED,
      ],
    });
    const { user } = open(
      () => {
        reads += 1;
        return reads === 1 ? answer(roundSixRun01({ blockers: [] }), 'v1') : answer(now, 'v2');
      },
      APPROVER,
      {
        [APPROVE]: () =>
          refusal(422, 'NO_SERVICEABLE_MOTORCYCLE', {
            violations: [
              {
                in: 'run',
                pointer: '/rider',
                rule: 'motorcycle_reported',
                code: 'NO_SERVICEABLE_MOTORCYCLE',
              },
              {
                in: 'run',
                pointer: '/stops/1',
                rule: 'rider_call_owed',
                code: 'DISPATCH_NOT_CLEARED',
                stop_id: STOP.b,
                order_id: ORDER.b,
              },
              {
                in: 'run',
                pointer: '/stops/2',
                rule: 'parcel_held',
                code: 'DISPATCH_NOT_CLEARED',
                stop_id: STOP.c,
                order_id: ORDER.c,
              },
            ],
          }),
      },
    );
    await user.click(await screen.findByRole('button', { name: 'Approve the load' }));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
    expect(
      await within(question).findByText(
        'The load was not approved: the motorcycle cannot be used today. Every check that failed is listed below.',
      ),
    ).toBeVisible();

    const post = sent(APPROVE)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({ review_token: 'token-1', replaces: null });

    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    const panel = await screen.findByRole('region', {
      name: 'The last attempt to approve was refused',
    });
    expect(
      within(panel).getByText(
        'The load was not approved: the motorcycle cannot be used today. Every check that failed is listed below.',
      ),
    ).toBeVisible();
    expect(within(panel).getByText('Reference: req-test-1')).toBeVisible();
    expect(panel).toHaveTextContent('Nothing was approved.');
    const checks = within(
      within(panel).getByRole('list', { name: 'Checks that failed in the last attempt' }),
    ).getAllByRole('listitem');
    expect(checks).toHaveLength(3);
    // The run itself, and the call the rider owes, still stand in the run as it reads now.
    expect(checks[0]).toHaveTextContent('The run: The rider’s motorcycle has a report open.');
    expect(checks[0]).toHaveTextContent('This still stands: it is in the list above.');
    expect(checks[1]).toHaveTextContent('TM-255: The rider still owes this call.');
    expect(checks[1]).toHaveTextContent('This still stands: it is in the list above.');
    // The hold was lifted meanwhile: it failed the attempt and is no longer in the way.
    expect(checks[2]).toHaveTextContent('TM-261: The parcel is held.');
    expect(checks[2]).toHaveTextContent('This no longer stands in the run as it reads now.');

    // The run was read again, and what stands now is told beside it, as two things.
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Not ready to approve: 2 things need attention',
      }),
    ).toBeVisible();
    expect(sent(READ)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(document.body.textContent).not.toContain('The API answered');
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();

    // The officer puts the account away: it is gone, and nothing was approved.
    await user.click(within(panel).getByRole('button', { name: 'Clear this' }));
    expect(
      screen.queryByRole('region', { name: 'The last attempt to approve was refused' }),
    ).toBeNull();
  });

  // Break caught: an approval sent again on facts the officer never looked at, because "Reload the record" left the question open over the changed run.
  it('tells the run is not as it was shown when the facts moved, and closes the question on the read so that the officer looks again', async () => {
    let token = 'token-1';
    const { user } = open(
      () => answer(roundSixRun01({ blockers: [CARRY_OFFER], review_token: token }), 'v1'),
      APPROVER,
      {
        [APPROVE]: () => {
          token = 'token-2';
          return refusal(409, 'STATE_CONFLICT', { rule: 'facts_changed' });
        },
      },
    );
    await user.click(await screen.findByRole('checkbox', { name: CARRY_BOX }));
    await user.type(screen.getByRole('textbox', { name: CARRY_WHY }), 'Reached by the office');
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
    expect(
      await within(question).findByText(
        'What you were shown changed before the approval was asked for. Nothing was approved: read the run again and check each parcel.',
      ),
    ).toBeVisible();

    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(
      await screen.findByText(
        'The facts changed, so the choices you made were cleared. Look at the run again and choose again.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: CARRY_BOX })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    // Nothing was approved, and nothing was sent again.
    expect(sent(APPROVE)).toHaveLength(1);
    expect(sent(READ)).toHaveLength(2);
  });
});

describe('an approval that stands, ends or is withdrawn', () => {
  // Break caught: a withdrawal sent with no reason, without the version, or one that leaves the approval drawn as if it stood.
  it('withdraws a live approval only with a reason, under the version and a key, and tells how it ended', async () => {
    const live = roundSixRun01({
      blockers: [],
      approval: approvalOf(['a', 'b', 'c', 'd', 'e']),
    });
    const { user } = open(() => answer(live), APPROVER, {
      [WITHDRAW]: () =>
        answer(
          roundSixRun01({
            blockers: [],
            review_token: 'token-2',
            approval: approvalOf(['a', 'b', 'c', 'd', 'e'], {
              state: 'WITHDRAWN',
              ended_at: '2026-12-19T08:40:00.000Z',
              ended_cause: 'OFFICER',
              end_note: 'The wrong rider',
            }),
          }),
          'v2',
        ),
    });
    expect(
      await screen.findByText(
        /The hub keeps custody of the parcels until the rider acknowledges them\./,
      ),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Withdraw the approval' }));
    const question = await screen.findByRole('alertdialog', { name: 'Withdraw the approval?' });
    await user.click(within(question).getByRole('button', { name: 'Withdraw the approval' }));
    expect(await within(question).findByText('Say why the approval is withdrawn.')).toBeVisible();
    expect(sent(WITHDRAW)).toHaveLength(0);

    await user.type(
      within(question).getByRole('textbox', { name: /Why it is withdrawn/ }),
      'The wrong rider',
    );
    await user.click(within(question).getByRole('button', { name: 'Withdraw the approval' }));
    expect(await screen.findByText('The approval was withdrawn.')).toBeVisible();
    const post = sent(WITHDRAW)[0];
    expect(post?.headers.get('If-Match')).toBe('"v1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({ reason: 'The wrong rider' });
    // It is told as ended, with its cause and the officer's words, and the load can be approved again.
    expect(screen.getAllByText('Withdrawn').length).toBeGreaterThan(0);
    expect(screen.getByText(/The approval was withdrawn\. The wrong rider/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
  });

  // Break caught: a withdrawal asked of an approval that had ended already, told as done, or the question left open over the run as it now is.
  it('tells a withdrawal of an approval that no longer stands, and closes the question on the read', async () => {
    let gone = false;
    const { user } = open(
      () =>
        gone
          ? answer(
              roundSixRun01({
                blockers: [],
                review_token: 'token-2',
                approval: approvalOf(['a', 'b', 'c', 'd', 'e'], {
                  state: 'WITHDRAWN',
                  ended_at: '2026-12-19T08:40:00.000Z',
                  ended_cause: 'CALL_RECORDED',
                }),
              }),
              'v2',
            )
          : answer(
              roundSixRun01({ blockers: [], approval: approvalOf(['a', 'b', 'c', 'd', 'e']) }),
            ),
      APPROVER,
      {
        [WITHDRAW]: () => {
          gone = true;
          return refusal(409, 'STATE_CONFLICT');
        },
      },
    );
    await user.click(await screen.findByRole('button', { name: 'Withdraw the approval' }));
    const question = await screen.findByRole('alertdialog', { name: 'Withdraw the approval?' });
    await user.type(
      within(question).getByRole('textbox', { name: /Why it is withdrawn/ }),
      'The wrong rider',
    );
    await user.click(within(question).getByRole('button', { name: 'Withdraw the approval' }));
    expect(
      await within(question).findByText(
        'There is no live approval to withdraw, or the run changed after you read it. Read the run again.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // The run as it is: the approval ended because a call was recorded, and nothing is left to withdraw.
    expect(await screen.findByText(/A call was recorded\./)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Withdraw the approval' })).toBeNull();
    expect(sent(WITHDRAW)).toHaveLength(1);
  });

  // Break caught: a new hold on an approved parcel (X96) that leaves the approval drawn as standing, or an approval asked "replacing" the one that has ended.
  it('shows the approval a new hold ended, the hold in the way, and approves the revised list once the parcel is off, replacing nothing', async () => {
    const ended = approvalOf(['a', 'b', 'c', 'd', 'e'], {
      state: 'WITHDRAWN',
      ended_at: '2026-12-19T08:40:00.000Z',
      ended_cause: 'PARCEL_HELD',
    });
    const held = blockerFixture({
      rule: 'parcel_held',
      stop_id: STOP.e,
      order_id: ORDER.e,
      carry_paths: [],
      next_action: 'REMOVE_STOP',
    });
    const revised = roundSixRun01({
      stops: [
        stopFixture('a'),
        stopFixture('b'),
        stopFixture('c', { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 }),
        stopFixture('d', { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 }),
        stopFixture('e', { state: 'SKIPPED', skip_reason_code: 'STOP_REMOVED' }),
      ],
      parcel_count: 4,
      visit_count: 3,
      blockers: [],
      review_token: 'token-3',
      approval: ended,
    });
    let removed = false;
    const { user } = open(
      () =>
        removed
          ? answer(revised, 'v2')
          : answer(roundSixRun01({ blockers: [held], review_token: 'token-2', approval: ended })),
      APPROVER,
      {
        'GET /reason-definitions': () =>
          json(200, reasonsAnswer([{ code: 'HELD', label: 'Parcel held' }])),
        [`POST ${PATH}/remove-stop`]: () => {
          removed = true;
          return answer(editAnswerOf(revised), 'v2');
        },
        [APPROVE]: () => answer(roundSixRun01({ ...revised, approval: approvalOf(['a']) }), 'v3'),
      },
    );

    // The approval is told as ended, with its cause, and the new hold blocks the load: nothing is asked of the server yet.
    expect(await screen.findByText('Withdrawn')).toBeVisible();
    expect(screen.getByText(/A parcel was held\./)).toBeVisible();
    expect(
      within(screen.getByRole('list', { name: BLOCKS })).getByRole('listitem'),
    ).toHaveTextContent('TM-263: The parcel is held.');
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Withdraw the approval' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Take TM-263 off the run' }));
    const take = await screen.findByRole('alertdialog', { name: 'Take this parcel off the run?' });
    await user.selectOptions(await within(take).findByRole('combobox', { name: /Reason/ }), 'HELD');
    await user.click(within(take).getByRole('button', { name: 'Take off' }));
    await screen.findByText('The parcels are taken off the run and stay in its history.');

    // The revised list can be reviewed once it has been read: the approval that ended is not the one this replaces, and the new token and version are the ones sent.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Approve this load?' })).getByRole(
        'button',
        { name: 'Approve the load' },
      ),
    );
    expect(await screen.findByText(APPROVED_NOTICE)).toBeVisible();
    const post = sent(APPROVE)[0];
    expect(post?.headers.get('If-Match')).toBe('"v2"');
    expect(await post?.clone().json()).toEqual({ review_token: 'token-3', replaces: null });
  });

  // Break caught: an approval whose day has ended drawn as a good one, or an invitation to approve it again, which the server refuses after the day end.
  it('says an approval whose day has ended no longer stands, and offers no second approval over it', async () => {
    open(() =>
      answer(
        roundSixRun01({
          blockers: [],
          approval: approvalOf(['a', 'b', 'c', 'd', 'e'], { expired: true }),
        }),
      ),
    );
    expect(
      await screen.findByText('The day of this approval has ended, so it no longer stands.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve the load' })).toBeNull();
  });
});

/**
 * **A change whose checks have not been read is not a change with nothing in the way** (B9-03). The answer of the removal is the run without what blocks an approval; until the read that follows tells, the
 * page says the checks are unread, offers no carry and no approval, and a parcel is not told as one with no issue.
 */
describe('the approval after a change whose checks are not read yet', () => {
  const REMOVE = `POST ${PATH}/remove-stop`;

  async function takeOff(user: ReturnType<typeof open>['user']) {
    await user.click(await screen.findByRole('button', { name: 'Take TM-257 off the run' }));
    const take = await screen.findByRole('alertdialog', { name: 'Take this parcel off the run?' });
    await user.selectOptions(
      await within(take).findByRole('combobox', { name: /Reason/ }),
      'WRONG_ROUND',
    );
    await user.click(within(take).getByRole('button', { name: 'Take off' }));
  }

  // Break caught: the checks of a run that was edited drawn as none, with the approval offered on the token of the read before the edit.
  it('offers no carry and no approval, says why, and draws no parcel as one with no issue, until the checks are read', async () => {
    let taken = false;
    let reading: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      reading = resolve;
    });
    const { user } = open(
      () => (taken ? held : answer(roundSixRun01({ blockers: [CARRY_OFFER, CALL_OWED] }))),
      APPROVER,
      {
        'GET /reason-definitions': () =>
          json(200, reasonsAnswer([{ code: 'WRONG_ROUND', label: 'Wrong round' }])),
        [REMOVE]: () => {
          taken = true;
          return answer(editAnswerOf(withoutTheCarriedParcel()), 'v2');
        },
      },
    );
    await takeOff(user);

    expect(
      await screen.findByText('Reading what keeps the load from being approved…'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(
      screen.getByText(
        'The checks have not been read since the change, so the load cannot be approved yet.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Parcels you may carry with a reason' })).toBeNull();
    expect(screen.queryByRole('list', { name: BLOCKS })).toBeNull();
    // A parcel is not told to have no issue: the table says the checks were not read for each of the four that stay, and never "None".
    const table = await screen.findByRole('table', { name: 'Parcels of the run' });
    expect(within(table).getAllByText('Not read since the change')).toHaveLength(4);
    expect(within(table).queryByText('None')).toBeNull();

    reading(answer(withoutTheCarriedParcel(), 'v2'));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    expect(screen.queryByText('Reading what keeps the load from being approved…')).toBeNull();
  });

  // Break caught: an approval sent on the version of the answer of an edit with the token of a read before it: the token is the read's after the edit, or none is sent.
  it('sends the approval on the token of the read that followed the change, never on one from before it', async () => {
    let taken = false;
    const { user } = open(
      () =>
        taken
          ? answer(withoutTheCarriedParcel({ review_token: 'token-after' }), 'v2')
          : answer(roundSixRun01({ blockers: [CARRY_OFFER], review_token: 'token-before' })),
      APPROVER,
      {
        'GET /reason-definitions': () =>
          json(200, reasonsAnswer([{ code: 'WRONG_ROUND', label: 'Wrong round' }])),
        [REMOVE]: () => {
          taken = true;
          return answer(editAnswerOf(withoutTheCarriedParcel({ review_token: 'token-x' })), 'v2');
        },
        [APPROVE]: () =>
          answer(withoutTheCarriedParcel({ approval: approvalOf(['b', 'c', 'd', 'e']) }), 'v3'),
      },
    );
    await takeOff(user);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve the load' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Approve this load?' })).getByRole(
        'button',
        { name: 'Approve the load' },
      ),
    );
    expect(await screen.findByText(APPROVED_NOTICE)).toBeVisible();
    const post = sent(APPROVE)[0];
    expect(post?.headers.get('If-Match')).toBe('"v2"');
    expect(await post?.clone().json()).toEqual({ review_token: 'token-after', replaces: null });
  });
});

/**
 * **A question about the approval is answered about the load it was opened on** (B9-04). The approval and its withdrawal keep the run, the version and the review token they were opened on, and the carry the officer
 * had chosen, and send those as one command: when the load as the page reads it is another (a token that moved, an approval that ended), the question cannot be answered, and a new one starts clean.
 */
describe('a question about the approval that changes while it is open', () => {
  const CHANGED = /The load changed while this question was open/;
  const everyParcel = ['a', 'b', 'c', 'd', 'e'] as const;

  const readAgain = (queryClient: ReturnType<typeof open>['queryClient']) =>
    act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['dispatch', 'run'] });
    });

  // Break caught: an approval sent on the token and version of the read the page holds when the officer presses the button, and not on those of the load they were asked about, because another officer's call moved them while the question was open.
  it('cannot approve once the facts moved under it, and asks again on the new token and version', async () => {
    let token = 'token-1';
    let version = 'v1';
    const { user, queryClient } = open(
      () => answer(roundSixRun01({ blockers: [], review_token: token }), version),
      APPROVER,
      {
        [APPROVE]: () =>
          answer(roundSixRun01({ blockers: [], approval: approvalOf([...everyParcel]) }), 'v3'),
      },
    );
    await user.click(await screen.findByRole('button', { name: 'Approve the load' }));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });

    token = 'token-2';
    version = 'v2';
    await readAgain(queryClient);

    expect(await within(question).findByText(CHANGED)).toBeVisible();
    expect(within(question).getByRole('button', { name: 'Approve the load' })).toBeDisabled();
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
    expect(sent(APPROVE)).toHaveLength(0);

    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('button', { name: 'Approve the load' }));
    const again = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    expect(within(again).queryByText(CHANGED)).toBeNull();
    await user.click(within(again).getByRole('button', { name: 'Approve the load' }));
    expect(await screen.findByText(APPROVED_NOTICE)).toBeVisible();
    expect(sent(APPROVE)).toHaveLength(1);
    expect(sent(APPROVE)[0]?.headers.get('If-Match')).toBe('"v2"');
    expect(await sent(APPROVE)[0]?.clone().json()).toEqual({
      review_token: 'token-2',
      replaces: null,
    });
  });

  // Break caught: a withdrawal sent for an approval that another officer ended while the question was open, and the reason written about one approval kept for the next.
  it('cannot withdraw an approval that has ended meanwhile, and asks for the reason afresh each time it is opened', async () => {
    let ended = false;
    const live = () => roundSixRun01({ blockers: [], approval: approvalOf([...everyParcel]) });
    const { user, queryClient } = open(
      () =>
        ended
          ? answer(
              roundSixRun01({
                blockers: [],
                review_token: 'token-2',
                approval: approvalOf([...everyParcel], {
                  state: 'WITHDRAWN',
                  ended_at: '2026-12-19T08:40:00.000Z',
                  ended_cause: 'CALL_RECORDED',
                }),
              }),
              'v2',
            )
          : answer(live()),
      APPROVER,
    );
    // The reason written about this approval is not carried to the next opening of the question.
    await user.click(await screen.findByRole('button', { name: 'Withdraw the approval' }));
    const first = await screen.findByRole('alertdialog', { name: 'Withdraw the approval?' });
    await user.type(
      within(first).getByRole('textbox', { name: /Why it is withdrawn/ }),
      'The wrong rider',
    );
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('button', { name: 'Withdraw the approval' }));
    const second = await screen.findByRole('alertdialog', { name: 'Withdraw the approval?' });
    expect(within(second).getByRole('textbox', { name: /Why it is withdrawn/ })).toHaveValue('');
    await user.type(
      within(second).getByRole('textbox', { name: /Why it is withdrawn/ }),
      'The wrong rider',
    );

    ended = true;
    await readAgain(queryClient);

    expect(await within(second).findByText(CHANGED)).toBeVisible();
    expect(within(second).getByRole('button', { name: 'Withdraw the approval' })).toBeDisabled();
    await user.click(within(second).getByRole('button', { name: 'Withdraw the approval' }));
    expect(sent(WITHDRAW)).toHaveLength(0);
    await user.click(within(second).getByRole('button', { name: 'Cancel' }));
    // The approval ended of itself: nothing is left to withdraw, and the page says how it ended.
    expect(screen.queryByRole('button', { name: 'Withdraw the approval' })).toBeNull();
    expect(await screen.findByText(/A call was recorded\./)).toBeVisible();
  });

  // Break caught: a retry of an approval whose outcome was not known that sends the carry as the panel holds it now (the officer changed their words behind the question), under the key of the first.
  it('is sent again exactly as it was sent, carry included, under the same key, when its outcome was not known', async () => {
    let attempts = 0;
    const { user } = open(() => answer(roundSixRun01({ blockers: [CARRY_OFFER] })), APPROVER, {
      [APPROVE]: () => {
        attempts += 1;
        return attempts === 1
          ? refusal(500, 'INTERNAL_ERROR')
          : answer(roundSixRun01({ blockers: [], approval: approvalOf([...everyParcel]) }), 'v2');
      },
    });
    await user.click(await screen.findByRole('checkbox', { name: CARRY_BOX }));
    await user.type(screen.getByRole('textbox', { name: CARRY_WHY }), 'Reached twice');
    await user.click(screen.getByRole('button', { name: 'Approve the load' }));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
    expect(
      await within(question).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();

    // The officer's words in the page behind the question change: they are not what is sent again.
    await user.type(screen.getByRole('textbox', { name: CARRY_WHY }), ' and again');
    await user.click(within(question).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(APPROVED_NOTICE)).toBeVisible();

    expect(sent(APPROVE)).toHaveLength(2);
    const [first, second] = [sent(APPROVE)[0], sent(APPROVE)[1]];
    expect(await first?.clone().json()).toEqual({
      review_token: 'token-1',
      replaces: null,
      kept: [{ stop_id: STOP.a, reason: 'Reached twice' }],
    });
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
    expect(second?.headers.get('If-Match')).toBe(first?.headers.get('If-Match'));
  });
});

/**
 * **The words of the load carry no number a person typed** (B9-07): the reason a parcel was carried for, the note that ended an approval, and the words of the reports are masked as the run is judged.
 */
describe('a number typed into the words of the load', () => {
  const THE_NUMBER = /0\D{0,6}2\D{0,6}4\D{0,6}4\D{0,6}1\D{0,6}2\D{0,6}3\D{0,6}4\D{0,6}5\D{0,6}6/;

  // Break caught: the reason an officer gave for carrying a parcel, or the note that ended an approval, drawn with a number the officer typed into it.
  it('is masked in the reason a parcel was carried for and in the note that ended an approval', async () => {
    const carried = approvedParcel('a', {
      clearance: 'CARRIED',
      kept_reason: 'Reached 024/412/3456 twice',
      kept_paths: ['NOBODY_REACHED'],
      evidence_attempt_ids: [],
    });
    open(() =>
      answer(
        roundSixRun01({
          blockers: [],
          approval: approvalOf([], { parcels: [carried, approvedParcel('b')] }),
        }),
      ),
    );
    const judged = within(await screen.findByRole('list', { name: 'Parcels the approval judged' }));
    expect(judged.getAllByRole('listitem')[0]).toHaveTextContent(
      'TM-257: carried by the office. Reached *******456 twice (Nobody could be reached after two attempts)',
    );
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
  });

  it('is masked in the note of an approval that ended', async () => {
    open(() =>
      answer(
        roundSixRun01({
          blockers: [],
          approval: approvalOf(['a', 'b'], {
            state: 'WITHDRAWN',
            ended_at: '2026-12-19T08:40:00.000Z',
            ended_cause: 'OFFICER',
            end_note: 'Called 024    412   3456 about it',
          }),
        }),
      ),
    );
    expect(
      await screen.findByText(/The approval was withdrawn\. Called \*{7}456 about it/),
    ).toBeVisible();
    expect(document.body.innerHTML).not.toMatch(THE_NUMBER);
  });
});

describe('the approval of a run whose reply gives a token and no checks', () => {
  // Break caught: an approval gated on the token alone, so that a reply that carried a token and not what blocks the approval was approved on what nobody had read.
  it('stays off: a token is not the checks', async () => {
    open(() =>
      answer({
        ...editAnswerOf(roundSixRun01({ blockers: [CARRY_OFFER] })),
        review_token: 'token-1',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Approve the load' })).toBeDisabled();
    expect(
      screen.getByText(
        'The checks have not been read since the change, so the load cannot be approved yet.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Parcels you may carry with a reason' })).toBeNull();
    expect(sent(APPROVE)).toHaveLength(0);
  });
});
