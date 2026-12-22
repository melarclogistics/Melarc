import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  installFakeApi,
  json,
  type FakeApi,
  type Handler,
} from '../../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../../test-support/interface-states';
import { renderApp } from '../../../../test-support/render-app';
import {
  approvalOf,
  approvedParcel,
  blockerFixture,
  editAnswerOf,
  fixtureId,
  nth,
  ORDER,
  OTHER_RUN_ID,
  receiptFixture,
  roundSixRun01,
  roundSixRun02,
  runApi,
  runFixture,
  RUN_ID,
  STOP,
} from '../../../../test-support/run-fixture';
import { etag, refusal } from '../../../../test-support/staff-api';
import { MOST_RUNS_IN_A_REVIEW } from './run-presentation';
import { runsOf } from './RunsReviewPage';

/**
 * `/delivery-runs/review?run=…&run=…` (SLICE-002, E4 R13; X95 and X96, Round 6 §6.3): several runs reviewed together and **each approved by its own act**. A blocked run stays a draft with its parcels named
 * beside the one that was approved; a refusal, a success and a fee dispute that ends an approval belong to one run alone; **the choices of one run are never the choices of another**. The address holds
 * identifiers and nothing else, and only the runs it names are read.
 */
const REVIEW = `/delivery-runs/review?run=${RUN_ID}&run=${OTHER_RUN_ID}`;
const READ_01 = `GET /delivery-runs/${RUN_ID}`;
const READ_02 = `GET /delivery-runs/${OTHER_RUN_ID}`;
const APPROVE_01 = `POST /delivery-runs/${RUN_ID}/approve-load`;
const APPROVE_02 = `POST /delivery-runs/${OTHER_RUN_ID}/approve-load`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
const APPROVER = ['dispatch.read', 'dispatch.run.dispatch'];
const RUN_01 = 'ACC-DR-7KQ2MZ';
const RUN_02 = 'ACC-DR-9XM4TQ';
const BLOCKS = 'What keeps the load from being approved';
const APPROVED_NOTICE =
  'The load is approved. The hub keeps the parcels until the rider acknowledges them.';

const CARRY_A = blockerFixture({
  rule: 'unreached',
  stop_id: STOP.a,
  order_id: ORDER.a,
  carry_paths: ['NOBODY_REACHED'],
  next_action: 'CHOOSE_CARRY_OR_REMOVE',
});
const CARRY_F = blockerFixture({
  rule: 'unreached',
  stop_id: STOP.f,
  order_id: ORDER.f,
  carry_paths: ['NOBODY_REACHED'],
  next_action: 'CHOOSE_CARRY_OR_REMOVE',
});
const MOTORCYCLE = blockerFixture({
  code: 'NO_SERVICEABLE_MOTORCYCLE',
  rule: 'motorcycle_reported',
  stop_id: null,
  order_id: null,
  carry_paths: [],
  next_action: 'CHANGE_MOTORCYCLE_OR_RIDER',
});

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

const answer = (body: unknown, version = 'v1'): Response => json(200, body, etag(version));

function open(
  handlers: Record<string, Handler> = {},
  keys: readonly string[] = APPROVER,
  path = REVIEW,
) {
  api = installFakeApi(
    runApi(keys, () => answer(roundSixRun01()), {
      [READ_02]: () => answer(roundSixRun02(), 'o1'),
      ...handlers,
    }),
  );
  return renderApp(path);
}

const sent = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );

const card = (code: string) => screen.findByRole('region', { name: code });
const approve = (region: HTMLElement) =>
  within(region).getByRole('button', { name: 'Approve the load' });

/** The question of an approval, answered yes. */
async function confirmTheApproval(user: ReturnType<typeof renderApp>['user']) {
  const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
  await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
}

describe('two runs reviewed together', () => {
  // Break caught (X95): one act that approves both, or a blocked run approved with the other; each run is asked for alone, on its own version and its own review token.
  it('approves each run by its own act: the run with TM-257 and TM-255 in the way stays a draft and named, the other is approved', async () => {
    const { user } = open({
      [APPROVE_02]: () => answer(roundSixRun02({ approval: approvalOf(['f', 'g']) }), 'o2'),
    });
    const one = await card(RUN_01);
    const two = await card(RUN_02);
    expect(await screen.findByText('0 approved. 1 needs attention.')).toBeVisible();

    // The first run is a draft with both parcels named, each with its rule, and cannot be approved from here.
    expect(within(one).getByText('Draft')).toBeVisible();
    const blocked = within(within(one).getByRole('list', { name: BLOCKS })).getAllByRole(
      'listitem',
    );
    expect(blocked).toHaveLength(2);
    expect(blocked[0]).toHaveTextContent('TM-257: The recipient could not be reached.');
    expect(blocked[1]).toHaveTextContent('TM-255: The rider still owes this call.');
    expect(approve(one)).toBeDisabled();
    expect(within(one).getByRole('link', { name: 'Open the run to act on these' })).toHaveAttribute(
      'href',
      `/delivery-runs/${RUN_ID}`,
    );
    // The second run has nothing in the way, and says what the server counts.
    expect(within(two).queryByRole('list', { name: BLOCKS })).toBeNull();
    expect(approve(two)).toBeEnabled();
    expect(within(two).getAllByText('GH₵42.00').length).toBeGreaterThan(0);

    await user.click(approve(two));
    await confirmTheApproval(user);
    expect(await within(two).findByText(APPROVED_NOTICE)).toBeVisible();
    expect(within(two).getAllByText('Approved').length).toBeGreaterThan(0);
    expect(await screen.findByText('1 approved. 1 needs attention.')).toBeVisible();

    // One request, for the second run alone, on its own version and token; the first was never asked.
    expect(sent(APPROVE_02)).toHaveLength(1);
    const post = sent(APPROVE_02)[0];
    expect(post?.headers.get('If-Match')).toBe('"o1"');
    expect(post?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(await post?.clone().json()).toEqual({ review_token: 'token-o', replaces: null });
    expect(sent(APPROVE_01)).toHaveLength(0);
    // The first run is still a draft with its parcels named, and the approved one stays visible beside it.
    expect(within(one).getByText('Draft')).toBeVisible();
    expect(within(one).getByRole('list', { name: BLOCKS })).toBeVisible();
    expect(approve(one)).toBeDisabled();
    expect(screen.queryByRole('button', { name: /start|dispatch/i })).toBeNull();
  });

  // Break caught (X96): a run counted approved after a fee dispute ended its approval, because the page kept what it drew when the officer approved it.
  it('draws a new hold that ended the second run’s approval: told as ended, the hold in the way, and the run no longer counted approved', async () => {
    let disputed = false;
    const standing = () => roundSixRun02({ approval: approvalOf(['f', 'g']) });
    const ended = () =>
      roundSixRun02({
        review_token: 'token-o2',
        approval: approvalOf(['f', 'g'], {
          state: 'WITHDRAWN',
          ended_at: '2026-12-19T08:40:00.000Z',
          ended_cause: 'PARCEL_HELD',
        }),
        blockers: [
          blockerFixture({
            rule: 'parcel_held',
            stop_id: STOP.f,
            order_id: ORDER.f,
            carry_paths: [],
            next_action: 'REMOVE_STOP',
          }),
        ],
      });
    const { user } = open({
      [READ_02]: () => (disputed ? answer(ended(), 'o3') : answer(standing(), 'o2')),
    });
    const two = await card(RUN_02);
    expect(await screen.findByText('1 approved. 1 needs attention.')).toBeVisible();
    expect(within(two).getAllByText('Approved').length).toBeGreaterThan(0);

    disputed = true;
    await user.click(screen.getByRole('button', { name: 'Read the runs again' }));
    expect(await screen.findByText('0 approved. 2 need attention.')).toBeVisible();
    const after = await card(RUN_02);
    expect(within(after).getAllByText('Withdrawn').length).toBeGreaterThan(0);
    expect(within(after).getByText(/A parcel was held\./)).toBeVisible();
    expect(
      within(within(after).getByRole('list', { name: BLOCKS })).getByRole('listitem'),
    ).toHaveTextContent('TM-270: The parcel is held.');
    expect(within(after).queryByText('Approved')).toBeNull();
    expect(approve(after)).toBeDisabled();
    // Both runs were read again, and nothing was asked of either.
    expect(sent(READ_01)).toHaveLength(2);
    expect(sent(READ_02)).toHaveLength(2);
    expect(sent(APPROVE_01)).toHaveLength(0);
    expect(sent(APPROVE_02)).toHaveLength(0);
  });

  // Break caught: the choice made for one run applied to another run, or sent with it (a carry belongs to the parcel and the run the officer chose it on).
  it('keeps the choices of each run to itself: a carry chosen on one run is sent for that run alone', async () => {
    const { user } = open({
      [READ_01]: () => answer(roundSixRun01({ blockers: [CARRY_A] }), 'v1'),
      [READ_02]: () => answer(roundSixRun02({ blockers: [CARRY_F] }), 'o1'),
      [APPROVE_01]: () =>
        answer(
          roundSixRun01({
            blockers: [],
            review_token: 'token-2',
            approval: approvalOf(['a', 'b', 'c', 'd', 'e'], {
              parcels: [
                approvedParcel('a', {
                  clearance: 'CARRIED',
                  kept_reason: 'Reached by the office twice',
                  kept_paths: ['NOBODY_REACHED'],
                  evidence_attempt_ids: [],
                }),
              ],
            }),
          }),
          'v2',
        ),
    });
    const one = await card(RUN_01);
    const two = await card(RUN_02);
    await user.click(
      within(one).getByRole('checkbox', { name: 'Carry TM-257 without the rider’s call' }),
    );
    await user.type(
      within(one).getByRole('textbox', { name: /Why TM-257 is carried/ }),
      'Reached by the office twice',
    );
    // The other run's offer is its own: nothing of it is chosen, and it still cannot be approved.
    expect(
      within(two).getByRole('checkbox', { name: 'Carry TM-270 without the rider’s call' }),
    ).not.toBeChecked();
    expect(approve(two)).toBeDisabled();

    await user.click(approve(one));
    await confirmTheApproval(user);
    expect(await within(one).findByText(APPROVED_NOTICE)).toBeVisible();
    expect(await sent(APPROVE_01)[0]?.clone().json()).toEqual({
      review_token: 'token-1',
      replaces: null,
      kept: [{ stop_id: STOP.a, reason: 'Reached by the office twice' }],
    });
    expect(sent(APPROVE_02)).toHaveLength(0);
    expect(
      within(two).getByRole('checkbox', { name: 'Carry TM-270 without the rider’s call' }),
    ).not.toBeChecked();
    expect(approve(two)).toBeDisabled();
  });

  // Break caught (X95: each result is its own): a refusal told on the page and not on the run it belongs to, or one run's refusal stopping the approval of the other.
  it('tells a refusal on the run it belongs to, and approves the other run all the same', async () => {
    let refused = false;
    const { user } = open({
      [READ_01]: () =>
        refused
          ? answer(roundSixRun01({ review_token: 'token-2', blockers: [MOTORCYCLE] }), 'v2')
          : answer(roundSixRun01({ blockers: [] }), 'v1'),
      [APPROVE_01]: () => {
        refused = true;
        return refusal(422, 'NO_SERVICEABLE_MOTORCYCLE', {
          violations: [
            {
              in: 'run',
              pointer: '/rider',
              rule: 'motorcycle_reported',
              code: 'NO_SERVICEABLE_MOTORCYCLE',
            },
          ],
        });
      },
      [APPROVE_02]: () => answer(roundSixRun02({ approval: approvalOf(['f', 'g']) }), 'o2'),
    });
    const one = await card(RUN_01);
    const two = await card(RUN_02);
    await user.click(approve(one));
    const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
    await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
    expect(
      await within(question).findByText(
        'The load was not approved: the motorcycle cannot be used today. Every check that failed is listed below.',
      ),
    ).toBeVisible();
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));

    // The refusal is on the first run, whole, with what stands now beside it; the second run has none.
    const told = await within(one).findByRole('region', {
      name: 'The last attempt to approve was refused',
    });
    expect(
      within(told).getByRole('list', { name: 'Checks that failed in the last attempt' }),
    ).toHaveTextContent('The run: The rider’s motorcycle has a report open.');
    expect(told).toHaveTextContent('This still stands: it is in the list above.');
    expect(
      within(two).queryByRole('region', { name: 'The last attempt to approve was refused' }),
    ).toBeNull();
    expect(await screen.findByText('0 approved. 1 needs attention.')).toBeVisible();

    // The second run is approved all the same, and the refused one is not asked again.
    await user.click(approve(two));
    await confirmTheApproval(user);
    expect(await within(two).findByText(APPROVED_NOTICE)).toBeVisible();
    expect(await screen.findByText('1 approved. 1 needs attention.')).toBeVisible();
    expect(sent(APPROVE_01)).toHaveLength(1);
    expect(sent(APPROVE_02)).toHaveLength(1);
    expect(document.body.textContent).not.toContain('The API answered');
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
  });

  // Break caught: the approval offered, in a review where every card has one, to a session that does not hold its key: the server would refuse each, and a button that cannot work teaches nothing.
  it('shows a session without the key of the approval the runs and what is in their way, and no act of approving', async () => {
    open({}, ['dispatch.read']);
    const one = await card(RUN_01);
    const two = await card(RUN_02);
    expect(within(one).getByRole('list', { name: BLOCKS })).toBeVisible();
    for (const region of [one, two]) {
      expect(within(region).queryByRole('button', { name: 'Approve the load' })).toBeNull();
      expect(
        within(region).queryByRole('group', { name: 'Parcels you may carry with a reason' }),
      ).toBeNull();
    }
    expect(screen.getByText('0 approved. 1 needs attention.')).toBeVisible();
  });

  // Break caught (Batch 12, finding F): the release for calls drawn in a review of several runs, where nothing is acted on (the officer is sent to the run's own page): a third place that could say what the other two do not.
  it('draws the blocker that names the release and offers no release: the run’s own page does that', async () => {
    open(
      {
        [READ_01]: () =>
          answer(
            runFixture({
              blockers: [
                blockerFixture({
                  code: 'STATE_CONFLICT',
                  rule: 'not_released',
                  stop_id: null,
                  order_id: null,
                  carry_paths: [],
                  next_action: 'RELEASE_FOR_CALLS',
                }),
              ],
            }),
          ),
      },
      ['dispatch.read', 'dispatch.run.assign', 'dispatch.run.dispatch'],
    );
    const one = await card(RUN_01);

    expect(within(one).getByText(/The run has not been released for calls\./)).toBeVisible();
    expect(within(one).queryByRole('button', { name: 'Release for calls' })).toBeNull();
    expect(within(one).getByRole('link', { name: 'Open the run to act on these' })).toHaveAttribute(
      'href',
      `/delivery-runs/${RUN_ID}`,
    );
  });

  // Break caught: a run that cannot be read taking the others with it, or its failure told with nothing to do about it.
  it('tells a run that cannot be read beside the others, and reads it again when asked', async () => {
    let reads = 0;
    const { user } = open({
      [READ_01]: () => {
        reads += 1;
        return reads === 1
          ? refusal(500, 'INTERNAL_ERROR')
          : answer(roundSixRun01({ blockers: [] }), 'v1');
      },
    });
    const two = await card(RUN_02);
    expect(within(two).getByText('Draft')).toBeVisible();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This delivery run could not be loaded.');
    expect(screen.getByText('0 approved. 1 needs attention.')).toBeVisible();
    expect(screen.queryByText(DIAGNOSTIC)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card(RUN_01)).toBeVisible();
    expect(screen.getByText('0 approved. 0 need attention.')).toBeVisible();
  });
});

describe('the address of a review', () => {
  // Break caught: an identifier typed into the address that is not a run read as one, a run read twice, or a run the address did not name read at all.
  it('reads only the runs it names, each once, and ignores what is not a run', async () => {
    open(
      {},
      APPROVER,
      `/delivery-runs/review?run=${RUN_ID}&run=${RUN_ID}&run=not-an-id&run=${OTHER_RUN_ID}`,
    );
    expect(await card(RUN_01)).toBeVisible();
    expect(await card(RUN_02)).toBeVisible();
    expect(screen.getAllByRole('region', { name: /^ACC-DR-/ })).toHaveLength(2);
    expect(sent(READ_01)).toHaveLength(1);
    expect(sent(READ_02)).toHaveLength(1);
  });

  // Break caught: a review of nothing that reads the whole day's runs, or one that draws a count of nothing as a result.
  it('says no run is chosen, and reads none, when the address names none', async () => {
    open({}, APPROVER, '/delivery-runs/review');
    expect(await screen.findByRole('heading', { level: 2, name: 'No run chosen' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'the day’s delivery runs' })).toHaveAttribute(
      'href',
      '/delivery-runs',
    );
    expect(screen.queryByRole('button', { name: 'Read the runs again' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(
      api.requests.filter((request) => new URL(request.url).pathname.includes('/delivery-runs')),
    ).toHaveLength(0);
  });

  // Break caught: a count of runs drawn before the runs were read, which says nought approved and nought in need while nothing is known.
  it('draws no count while the runs are still being read', async () => {
    open({ [READ_01]: () => new Promise<Response>(() => undefined) });
    expect(await screen.findByText('Loading the run…')).toBeVisible();
    expect(screen.queryByText(/approved\. /)).toBeNull();
    // The run that was read is drawn all the same.
    expect(await card(RUN_02)).toBeVisible();
    expect(screen.queryByText(/approved\. /)).toBeNull();
  });
});

describeInterfaceStates('the review of delivery runs', {
  loading: {
    test: async () => {
      open({
        [READ_01]: () => new Promise<Response>(() => undefined),
        [READ_02]: () => new Promise<Response>(() => undefined),
      });
      expect((await screen.findAllByText('Loading the run…')).length).toBe(2);
    },
  },
  empty: {
    test: async () => {
      open({}, APPROVER, '/delivery-runs/review');
      expect(await screen.findByRole('heading', { level: 2, name: 'No run chosen' })).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const { user } = open(
        {
          [READ_01]: () => answer(roundSixRun01({ blockers: [CARRY_A] })),
        },
        APPROVER,
        `/delivery-runs/review?run=${RUN_ID}`,
      );
      const one = await card(RUN_01);
      await user.click(
        within(one).getByRole('checkbox', { name: 'Carry TM-257 without the rider’s call' }),
      );
      await user.click(approve(one));
      expect(
        await within(one).findByText('Give your reason for carrying this parcel.'),
      ).toBeVisible();
      expect(sent(APPROVE_01)).toHaveLength(0);
    },
  },
  error: {
    test: async () => {
      open({ [READ_01]: () => refusal(500, 'INTERNAL_ERROR') });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This delivery run could not be loaded.',
      );
      expect(screen.queryByText(DIAGNOSTIC)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let reads = 0;
      const { user } = open({
        [READ_01]: () => {
          reads += 1;
          return reads === 1 ? refusal(500, 'INTERNAL_ERROR') : answer(roundSixRun01());
        },
      });
      await user.click(await screen.findByRole('button', { name: 'Try again' }));
      expect(await card(RUN_01)).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const { user } = open({
        [APPROVE_02]: () => refusal(409, 'STATE_CONFLICT', { rule: 'facts_changed' }),
      });
      const two = await card(RUN_02);
      await user.click(approve(two));
      const question = await screen.findByRole('alertdialog', { name: 'Approve this load?' });
      await user.click(within(question).getByRole('button', { name: 'Approve the load' }));
      expect(
        await within(question).findByText(
          'What you were shown changed before the approval was asked for. Nothing was approved: read the run again and check each parcel.',
        ),
      ).toBeVisible();
      expect(within(question).getByRole('button', { name: 'Reload the record' })).toBeVisible();
      await user.click(within(question).getByRole('button', { name: 'Reload the record' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
      expect(sent(READ_02)).toHaveLength(2);
    },
  },
  success: {
    test: async () => {
      const { user } = open({
        [APPROVE_02]: () => answer(roundSixRun02({ approval: approvalOf(['f', 'g']) }), 'o2'),
      });
      const two = await card(RUN_02);
      await user.click(approve(two));
      await confirmTheApproval(user);
      expect(await within(two).findByText(APPROVED_NOTICE)).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open({}, ['staff.read']);
      expect(
        await screen.findByText(
          'Your account can’t see delivery runs. Ask an administrator for access.',
        ),
      ).toBeVisible();
      expect(
        api.requests.filter((request) => new URL(request.url).pathname.includes('/delivery-runs')),
      ).toHaveLength(0);
    },
  },
});

/**
 * **A review of more than twelve runs reads and shows them twelve at a time, and drops none** (B9-06b). The whole selection stays in the address; the page says which runs of how many are on screen and how many
 * remain to be reviewed, counts only the group on screen and says so, and each run keeps its own approval (there is no bulk act). More than a hundred is refused in words and nothing is read.
 */
describe('a review of more than twelve runs', () => {
  const idOf = (index: number): string => fixtureId(2000 + index);
  const codeOf = (index: number): string => `ACC-DR-${String(2000 + index)}`;
  const runAt = (index: number, overrides: Record<string, unknown> = {}) =>
    roundSixRun02({
      id: idOf(index),
      code: codeOf(index),
      review_token: `token-${String(index)}`,
      ...overrides,
    });
  const readOf = (index: number) => `GET /delivery-runs/${idOf(index)}`;
  const approveOf = (index: number) => `POST /delivery-runs/${idOf(index)}/approve-load`;
  const addressOf = (count: number): string =>
    `/delivery-runs/review?${Array.from({ length: count }, (_, index) => `run=${idOf(index)}`).join('&')}`;

  function openMany(count: number, handlers: Record<string, Handler> = {}) {
    const reads = Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        readOf(index),
        () => answer(runAt(index), `v${String(index)}`),
      ]),
    );
    api = installFakeApi(
      runApi(APPROVER, () => answer(runAt(0), 'v0'), { ...reads, ...handlers }, idOf(0)),
    );
    return renderApp(addressOf(count));
  }
  const cards = () => screen.queryAllByRole('region', { name: /^ACC-DR-2/ });

  // Break caught: a thirteenth run chosen and never shown, because the review kept the first twelve and said nothing.
  it('shows twelve of thirteen runs, says which and how many remain, reads only those twelve and counts only them', async () => {
    openMany(13);
    expect(await screen.findByRole('region', { name: codeOf(11) })).toBeVisible();
    await waitFor(() => {
      expect(cards()).toHaveLength(12);
    });
    expect(screen.getAllByText(/Runs 1 to 12 of 13\./).length).toBeGreaterThan(0);
    expect(screen.getByText(/1 run remains to be reviewed in the other groups\./)).toBeVisible();
    // The count is of the group on screen, and says so: it is never the whole.
    expect(
      await screen.findByText(
        'In these 12 runs: 0 approved. 0 need attention. 1 run is in the other groups and not counted here.',
      ),
    ).toBeVisible();
    // The thirteenth was not read: the reads are of the group on screen.
    expect(sent(readOf(12))).toHaveLength(0);
    expect(sent(readOf(0))).toHaveLength(1);
    expect(screen.queryByRole('region', { name: codeOf(12) })).toBeNull();
    // The way on is drawn above the runs and below them.
    expect(screen.getAllByRole('button', { name: 'Next runs' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Previous runs' })).toBeNull();
  });

  // Break caught: the thirteenth run not reachable, or approved by an act that was sent for every run, or on the token and the version of another.
  it('reaches the thirteenth run on the next group, and approving it sends its own request and no other', async () => {
    const { user } = openMany(13, {
      [approveOf(12)]: () =>
        answer(runAt(12, { approval: approvalOf(['f', 'g']), review_token: 'token-12b' }), 'v12b'),
    });
    await screen.findByRole('region', { name: codeOf(11) });
    await user.click(nth(screen.getAllByRole('button', { name: 'Next runs' }), 0));

    const last = await screen.findByRole('region', { name: codeOf(12) });
    expect(screen.getAllByText(/Run 13 of 13\./).length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: codeOf(0) })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next runs' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Previous runs' }).length).toBeGreaterThan(0);
    expect(
      await screen.findByText(
        'In this run: 0 approved. 0 need attention. 12 runs are in the other groups and not counted here.',
      ),
    ).toBeVisible();
    expect(screen.getByText(/Every run of the selection has been shown\./)).toBeVisible();

    await user.click(within(last).getByRole('button', { name: 'Approve the load' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Approve this load?' })).getByRole(
        'button',
        { name: 'Approve the load' },
      ),
    );
    expect(await within(last).findByText(APPROVED_NOTICE)).toBeVisible();
    // Its own request, on its own version and token; no other run was asked.
    const approvals = api.requests.filter((request) =>
      new URL(request.url).pathname.endsWith('/approve-load'),
    );
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.url).toContain(idOf(12));
    expect(approvals[0]?.headers.get('If-Match')).toBe('"v12"');
    expect(await approvals[0]?.clone().json()).toEqual({
      review_token: 'token-12',
      replaces: null,
    });
    expect(await screen.findByText(/1 approved\. 0 need attention\./)).toBeVisible();
  });

  // Break caught: the selection narrowed to the group on screen (the address rewritten), or a choice typed for a run lost when the officer went to look at the others and came back.
  it('keeps the whole selection in the address and what was typed for a run, moving between the groups', async () => {
    const carry = blockerFixture({
      rule: 'unreached',
      stop_id: STOP.f,
      order_id: ORDER.f,
      carry_paths: ['NOBODY_REACHED'],
      next_action: 'CHOOSE_CARRY_OR_REMOVE',
    });
    const { user, router } = openMany(13, {
      [readOf(0)]: () => answer(runAt(0, { blockers: [carry] }), 'v0'),
    });
    const first = await screen.findByRole('region', { name: codeOf(0) });
    await user.click(
      within(first).getByRole('checkbox', { name: 'Carry TM-270 without the rider’s call' }),
    );
    await user.type(
      within(first).getByRole('textbox', { name: /Why TM-270 is carried/ }),
      'Reached twice',
    );

    await user.click(nth(screen.getAllByRole('button', { name: 'Next runs' }), 0));
    await screen.findByRole('region', { name: codeOf(12) });
    // The whole selection is still in the address, every run of it, in the order it was chosen.
    const named = new URLSearchParams(router.state.location.search).getAll('run');
    expect(named).toEqual(Array.from({ length: 13 }, (_, index) => idOf(index)));

    await user.click(nth(screen.getAllByRole('button', { name: 'Previous runs' }), 0));
    const back = await screen.findByRole('region', { name: codeOf(0) });
    expect(within(back).getByRole('textbox', { name: /Why TM-270 is carried/ })).toHaveValue(
      'Reached twice',
    );
    expect(screen.queryByRole('region', { name: codeOf(12) })).toBeNull();
    // Coming back reads the group again (twelve reads), and never the others at once.
    await waitFor(() => {
      expect(sent(readOf(0))).toHaveLength(2);
    });
    expect(sent(readOf(12))).toHaveLength(1);
    expect(sent(approveOf(0))).toHaveLength(0);
  });

  // Break caught: a button of the keyboard's reach only by the pointer, or focus lost to the page when the button the officer pressed has gone with the last group.
  it('is reached and used from the keyboard, and keeps the officer’s place on the line that says where they are', async () => {
    const { user } = openMany(13);
    await screen.findByRole('region', { name: codeOf(11) });
    const next = nth(screen.getAllByRole('button', { name: 'Next runs' }), 0);
    act(() => {
      next.focus();
    });
    expect(next).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('region', { name: codeOf(12) });
    await waitFor(() => {
      expect(document.activeElement).toHaveTextContent('Run 13 of 13.');
    });
  });

  // Break caught: a review of more than a hundred runs drawn from the first twelve, as if the rest were not asked for.
  it('refuses more than a hundred runs in words, reads none and draws no group', async () => {
    expect(MOST_RUNS_IN_A_REVIEW).toBe(100);
    api = installFakeApi(runApi(APPROVER, () => answer(runAt(0), 'v0'), {}, idOf(0)));
    renderApp(addressOf(MOST_RUNS_IN_A_REVIEW + 1));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Too many runs for one review' }),
    ).toBeVisible();
    expect(
      screen.getByText(/The address names 101 runs\. One review holds at most 100/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Next runs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Read the runs again' })).toBeNull();
    expect(
      api.requests.filter((request) =>
        /\/delivery-runs\/[0-9a-f-]{36}$/.test(new URL(request.url).pathname),
      ),
    ).toEqual([]);
  });
});

describe('the runs an address names', () => {
  const id = (n: number) => fixtureId(3000 + n);
  const query = (...ids: string[]) => new URLSearchParams(ids.map((each) => ['run', each]));

  // Break caught: a run past the twelfth dropped from the list without a word.
  it('keeps every real run once, in the order they were chosen, with no limit of its own', () => {
    const many = Array.from({ length: 150 }, (_, index) => id(index));
    expect(runsOf(query(...many))).toEqual(many);
    expect(runsOf(query(id(1), id(2), id(1), 'not-an-id', id(3)))).toEqual([id(1), id(2), id(3)]);
    expect(runsOf(new URLSearchParams())).toEqual([]);
  });
});

/**
 * **A card and the total of a review agree by construction** (B9-04): where a load stands is decided once (`loadStandingOf`), and the badge of a card and the count of the approved are both read from it. An approval
 * whose day has ended is not counted approved and is not told approved; a load the rider received is both.
 */
describe('the card and the total of a review of runs that stand differently', () => {
  const four = (index: number) => fixtureId(4000 + index);
  const code = (index: number) => `ACC-DR-${String(4000 + index)}`;
  const base = (index: number, overrides: Record<string, unknown> = {}) =>
    roundSixRun02({ id: four(index), code: code(index), ...overrides });
  const world: Record<string, Record<string, unknown>> = {
    live: base(0, { approval: approvalOf(['f', 'g']) }),
    expired: base(1, { approval: approvalOf(['f', 'g'], { expired: true }) }),
    received: base(2, {
      state: 'DISPATCHED',
      dispatched_at: '2026-12-19T08:30:00.000Z',
      approval: approvalOf(['f', 'g'], { state: 'RECEIVED', ended_cause: 'RECEIVED' }),
      receipt: receiptFixture({ parcel_count: 2 }),
    }),
    recalled: base(3, {
      approval: approvalOf(['f', 'g'], { state: 'SUPERSEDED', ended_cause: 'REPLACED' }),
      receipt: receiptFixture({ state: 'RECALLED', recalled_at: '2026-12-19T09:30:00.000Z' }),
    }),
  };

  // Break caught: a run counted approved by the total that its card tells as expired, or told approved by the card that the total leaves out (the three files each read the approval their own way).
  it('count the same runs approved: the badge of each card and the total are read from one classification', async () => {
    api = installFakeApi(
      runApi(
        APPROVER,
        () => answer(world.live),
        Object.fromEntries(
          Object.entries(world).map(([, run], index) => [
            `GET /delivery-runs/${four(index)}`,
            () => answer(run),
          ]),
        ),
        four(0),
      ),
    );
    renderApp(
      `/delivery-runs/review?${[0, 1, 2, 3].map((index) => `run=${four(index)}`).join('&')}`,
    );
    const live = await screen.findByRole('region', { name: code(0) });
    const expired = await screen.findByRole('region', { name: code(1) });
    const received = await screen.findByRole('region', { name: code(2) });
    const recalled = await screen.findByRole('region', { name: code(3) });

    expect(within(live).getAllByText('Approved').length).toBeGreaterThan(0);
    expect(within(expired).getAllByText('Approval expired').length).toBeGreaterThan(0);
    expect(within(expired).queryByText('Approved')).toBeNull();
    expect(within(received).getAllByText('Received by the rider').length).toBeGreaterThan(0);
    expect(within(recalled).getAllByText('Recalled').length).toBeGreaterThan(0);
    // An approval whose day has ended is offered no withdrawal and no second approval over it; a load that stands is offered its withdrawal.
    expect(within(expired).queryByRole('button', { name: 'Withdraw the approval' })).toBeNull();
    expect(within(expired).queryByRole('button', { name: 'Approve the load' })).toBeNull();
    expect(within(live).getByRole('button', { name: 'Withdraw the approval' })).toBeVisible();

    // The cards that tell their load approved are exactly the runs the total counts: two, the one that stands and the one the rider received. The expired one needs attention.
    const told = [live, expired, received, recalled].filter(
      (card) =>
        within(card).queryAllByText('Approved').length > 0 ||
        within(card).queryAllByText('Received by the rider').length > 0,
    ).length;
    expect(told).toBe(2);
    expect(await screen.findByText('2 approved. 1 needs attention.')).toBeVisible();
  });
});

/**
 * **A run whose checks were not read is neither clear nor blocked** (B9-03): a review that draws such a run says so, offers no approval for it and counts it as what it is, never as nothing in the way.
 */
describe('a run in a review whose checks have not been read', () => {
  // Break caught: a run whose read did not carry the checks counted as one with nothing in the way, and its approval offered.
  it('says the checks are unread, offers no approval, and counts the run as unread', async () => {
    const { user } = open({ [READ_02]: () => answer(editAnswerOf(roundSixRun02()), 'o1') });
    const two = await card(RUN_02);
    expect(
      within(two).getByRole('heading', { name: 'The checks have not been read since the change' }),
    ).toBeVisible();
    expect(approve(two)).toBeDisabled();
    expect(
      within(two).getByText(
        'The checks have not been read since the change, so the load cannot be approved yet.',
      ),
    ).toBeVisible();
    expect(
      await screen.findByText(
        /0 approved\. 1 needs attention\. 1 run has checks not read since the last change\./,
      ),
    ).toBeVisible();
    // The retry reads that run again, and the run is told as the read tells.
    api.on(READ_02, () => answer(roundSixRun02(), 'o2'));
    await user.click(within(two).getByRole('button', { name: 'Read the checks' }));
    await waitFor(() => {
      expect(approve(two)).toBeEnabled();
    });
    expect(await screen.findByText('0 approved. 1 needs attention.')).toBeVisible();
  });
});
