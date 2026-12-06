import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { RiderGrounds, RiderStatus } from '../../../platform/rider/rider-shape';
import { RIDER_STATUSES, RIDER_SUSPENSION_GROUNDS } from '../../../platform/rider/rider-shape';
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import {
  OTHER_RIDER_ID,
  riderDetailFixture,
  riderDeviceFixture,
  riderFixture,
  riderStandingFixture,
  RIDER_HUB_ID,
  RIDER_ID,
} from '../../../test-support/rider-fixture';
import { renderApp } from '../../../test-support/render-app';
import { renderWithProviders } from '../../../test-support/render-providers';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import { RiderStandingPanel } from './RiderStandingPanel';

/**
 * The *Standing* panel of `/admin/riders/{id}` (`getRider`, `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider`; SLICE-009, Milestone B, S9.18; AC-RIDER-14 to AC-RIDER-27).
 * It is drawn for every reader of the record: the status in words, the grounds of a suspension, one sentence of what the status does and does not change and, only when the read says so, the notice of
 * a run in progress. The four acts are offered only to the holder of each one's key and only from the statuses each starts from; each is a dialog that says what it does and leaves, sends the
 * version read (`If-Match`, exactly as read) with no key, and says once it is done what it recorded and never more. **The words were approved on 6 December 2026 (D-09-17)**: the sentences here are the screen's own.
 */
const RECORD = `GET /ops/riders/${RIDER_ID}`;
const ACT = (name: string) => `POST /ops/riders/${RIDER_ID}/${name}`;
const AVAILABILITY = ACT('availability');
const SUSPEND = ACT('suspend');
const REACTIVATE = ACT('reactivate');
const OFFBOARD = ACT('offboard');

const READER = ['dispatch.read'];
const SET_AVAILABILITY = 'staff.rider_availability.set';
const CREATE_SUSPENSION = 'staff.suspension.create';
const LIFT_SUSPENSION = 'staff.suspension.lift';
const OFFBOARD_KEY = 'staff.identity.offboard';
/** A session that holds all four keys (a Senior Ops, in the portal's own bundles) and may read the runs. */
const ALL = [
  ...READER,
  SET_AVAILABILITY,
  CREATE_SUSPENSION,
  LIFT_SUSPENSION,
  OFFBOARD_KEY,
  'pickup.read',
];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
const CHANGED = 'This rider changed. Nothing was changed: reload it, then choose again.';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

/** The record of a rider in a status: grounds exactly while suspended, and the standing the test says. */
function recordOf(
  status: RiderStatus,
  standing: Parameters<typeof riderStandingFixture>[0] = {},
  rider: Parameters<typeof riderFixture>[0] = {},
) {
  return riderDetailFixture(
    riderFixture({ status, ...rider }),
    [riderDeviceFixture()],
    undefined,
    riderStandingFixture({
      suspension_grounds: status === 'SUSPENDED' ? 'SAFETY_VIOLATION' : null,
      ...standing,
    }),
  );
}

function open(
  keys: readonly string[] = ALL,
  record: unknown = recordOf('ACTIVE'),
  handlers: Record<string, Handler> = {},
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, { authorized_hubs: [{ id: RIDER_HUB_ID, display_name: 'Accra Central' }] }),
      { [RECORD]: () => json(200, record, etag('v1')), ...handlers },
    ),
  );
  return renderApp(`/admin/riders/${RIDER_ID}`);
}

const panel = () => screen.findByRole('region', { name: 'Standing' });
const dialog = () => screen.findByRole('alertdialog');
const reads = () =>
  api.requests.filter((request) => request.url.endsWith(`/ops/riders/${RIDER_ID}`));
const sent = (name: string) =>
  api.requests.filter(
    (request) =>
      request.method === 'POST' && request.url.endsWith(`/ops/riders/${RIDER_ID}/${name}`),
  );

/** The names of the buttons of a panel, in the order they are drawn. */
const buttonsOf = (region: HTMLElement): string[] =>
  within(region)
    .queryAllByRole('button')
    .map((button) => button.textContent);

/** The text of a fact of a region, by its label. */
function factIn(region: HTMLElement, label: string): string | null {
  const term = [...region.querySelectorAll('dt')].find((each) => each.textContent === label);
  return term?.nextElementSibling?.textContent ?? null;
}

/** What each status says of the standing, word for word (approved 6 December 2026, D-09-17). */
const SENTENCES: Readonly<Record<RiderStatus, string>> = {
  PENDING_APPROVAL:
    'There is no standing to change until the rider is approved: availability, suspension and offboarding start from an approved rider.',
  ACTIVE:
    'An active rider is available for runs. Any other status signs them out and stops them being given a run, and takes back nothing they hold.',
  INACTIVE:
    'An inactive rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
  TEMPORARILY_UNAVAILABLE:
    'A temporarily unavailable rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
  SUSPENDED:
    'A suspended rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
  OFFBOARDED:
    'An offboarded rider has left for good: no sign-in, no run and no new handset. Their record, devices and history are kept, and nothing is deleted.',
  REJECTED:
    'A rejected rider has no standing to change: the application was refused, and the record is kept.',
};

const LABELS: Readonly<Record<RiderStatus, string>> = {
  PENDING_APPROVAL: 'Awaiting approval',
  ACTIVE: 'Active',
  INACTIVE: 'Inactive',
  TEMPORARILY_UNAVAILABLE: 'Temporarily unavailable',
  SUSPENDED: 'Suspended',
  OFFBOARDED: 'Offboarded',
  REJECTED: 'Rejected',
};

const GROUNDS: Readonly<Record<RiderGrounds, string>> = {
  SAFETY_VIOLATION: 'Safety violation',
  POLICY_OR_CONDUCT_VIOLATION: 'Policy or conduct violation',
  REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE: 'Repeated performance or attendance failure',
  SECURITY_BREACH: 'Security breach',
};

describe('the Standing panel: what it says', () => {
  // Break caught (surfaces/ops-portal.md, the rider record): a status told only by the header's badge, or a sentence of what it does that is the wrong status's.
  it.each(RIDER_STATUSES)(
    'says the status in words, and what it does and does not change: %s',
    async (status) => {
      open(READER, recordOf(status));

      const region = await panel();
      expect(factIn(region, 'Status')).toBe(LABELS[status]);
      expect(within(region).getByText(SENTENCES[status])).toBeVisible();
      // The status is told apart from the readiness: the panel says nothing of a PIN being set or a device being active.
      expect(factIn(region, 'Readiness')).toBeNull();
    },
  );

  // Break caught: the grounds of a suspension drawn as their code, drawn for a rider who is not suspended, or one of the four told as another.
  it.each(RIDER_SUSPENSION_GROUNDS)(
    'says the grounds of a suspension in words: %s',
    async (grounds) => {
      open(READER, recordOf('SUSPENDED', { suspension_grounds: grounds }));

      const region = await panel();
      expect(factIn(region, 'Grounds')).toBe(GROUNDS[grounds]);
      expect(region.textContent).not.toContain(grounds);
    },
  );

  it.each(RIDER_STATUSES.filter((status) => status !== 'SUSPENDED'))(
    'has no grounds for a rider who is %s',
    async (status) => {
      open(READER, recordOf(status));

      const region = await panel();
      expect(factIn(region, 'Grounds')).toBeNull();
    },
  );

  it('is drawn to a reader of the record who holds none of the four keys, and offers that reader no act', async () => {
    open(READER, recordOf('ACTIVE'));

    const region = await panel();
    expect(within(region).getByText(SENTENCES.ACTIVE)).toBeVisible();
    expect(buttonsOf(region)).toEqual([]);
    // No refusal is drawn where nothing was asked: an officer without the keys is told no more than the status.
    expect(within(region).queryByRole('alert')).toBeNull();
  });
});

/** The notice of goods in hand: what the read says of a rider who holds a run in progress (a derived fact, never an act). */
const NOTICE =
  'Kwame Mensah has a pickup run in progress. A status does not move it: to hand the run to another rider, open the custody handover of that run.';
const RUN_ID = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
const OTHER_RUN_ID = '88888888-9999-4aaa-8bbb-cccccccccccc';
const run = (
  overrides: Partial<{
    id: string;
    state: 'DISPATCHED' | 'IN_PROGRESS';
    service_date: string;
    assigned_to_rider: boolean;
  }> = {},
) => ({
  id: RUN_ID,
  state: 'IN_PROGRESS' as const,
  service_date: '2026-12-05',
  assigned_to_rider: true,
  ...overrides,
});

describe('the Standing panel: the runs that need Ops', () => {
  // Break caught: a rider's goods that the panel says a rider holds and not whose they are, or a link to the general list where the run itself is named (the officer still has to find it).
  it('names the run whose goods the rider holds, says who holds them, and opens that run', async () => {
    open(ALL, recordOf('ACTIVE', { holds_run_in_progress: true, runs: [run()] }));

    const region = await panel();
    const item = within(region).getByText(
      'The run of Sat 5 Dec 2026: assigned to Kwame Mensah, who is responsible for it.',
    );
    expect(item).toBeVisible();
    expect(
      within(region).getByRole('link', { name: 'Open the run of Sat 5 Dec 2026' }),
    ).toHaveAttribute('href', `/manifests/${RUN_ID}`);
    // The way to move the goods is the existing handover of that run: said once, in the notice, and never offered as an act here.
    expect(within(region).getByText(NOTICE)).toBeVisible();
    expect(within(region).queryByRole('button', { name: /hand|transfer|cancel/i })).toBeNull();
  });

  // Break caught: a run handed to a rider told as the rider's own (the officer would look for the assigned rider's goods in the wrong hands), or a first rider still told of a run that was handed on.
  it('says that a run handed to the rider is assigned to another rider', async () => {
    open(
      ALL,
      recordOf('ACTIVE', {
        holds_run_in_progress: true,
        runs: [run({ assigned_to_rider: false })],
      }),
    );

    expect(
      within(await panel()).getByText(
        'The run of Sat 5 Dec 2026: handed to Kwame Mensah, who is responsible for it now. It is assigned to another rider.',
      ),
    ).toBeVisible();
  });

  // Break caught: a dispatched run that cannot start left unsaid, told as an act (the panel cancels nothing and gives nothing to another rider), or told for a rider who is active.
  it.each(['TEMPORARILY_UNAVAILABLE', 'INACTIVE', 'SUSPENDED', 'OFFBOARDED'] as const)(
    'says that a dispatched run of a rider who is %s has not started and cannot, and opens it',
    async (status) => {
      open(ALL, recordOf(status, { runs: [run({ state: 'DISPATCHED' })] }));

      const region = await panel();
      const note = within(region).getByText(
        'Kwame Mensah has a dispatched run that has not started. Kwame Mensah cannot start it now, and a dispatched run is not given to another rider: open it to cancel it, then plan its requests again.',
      );
      expect(note).toHaveAttribute('role', 'note');
      expect(within(note).queryByRole('button')).toBeNull();
      expect(
        within(region).getByRole('link', { name: 'Open the run of Sat 5 Dec 2026' }),
      ).toHaveAttribute('href', `/manifests/${RUN_ID}`);
      // Nothing here moves, cancels or reassigns the run: the standing's acts are the rider's own.
      expect(
        within(region).queryByRole('button', { name: /cancel|reassign|transfer/i }),
      ).toBeNull();
    },
  );

  // Break caught: several runs told as one, or one link for all (the officer opens the wrong run), or a count that is not the number named.
  it('names each of several dispatched runs, counts them, and opens each', async () => {
    open(
      ALL,
      recordOf('SUSPENDED', {
        runs: [
          run({ state: 'DISPATCHED' }),
          run({ id: OTHER_RUN_ID, state: 'DISPATCHED', service_date: '2026-12-06' }),
        ],
      }),
    );

    const region = await panel();
    expect(
      within(region).getByText(
        'Kwame Mensah has 2 dispatched runs that have not started. Kwame Mensah cannot start them now, and a dispatched run is not given to another rider: open each to cancel it, then plan its requests again.',
      ),
    ).toBeVisible();
    expect(
      within(region).getByRole('link', { name: 'Open the run of Sat 5 Dec 2026' }),
    ).toHaveAttribute('href', `/manifests/${RUN_ID}`);
    expect(
      within(region).getByRole('link', { name: 'Open the run of Sun 6 Dec 2026' }),
    ).toHaveAttribute('href', `/manifests/${OTHER_RUN_ID}`);
  });

  // Break caught: a dispatched run and goods in hand told as the same thing, or the two notices confused when a rider has both.
  it('tells the goods in hand and the dispatched run apart when a rider has both', async () => {
    open(
      ALL,
      recordOf('SUSPENDED', {
        holds_run_in_progress: true,
        runs: [run(), run({ id: OTHER_RUN_ID, state: 'DISPATCHED', service_date: '2026-12-06' })],
      }),
    );

    const region = await panel();
    expect(within(region).getByText(NOTICE)).toBeVisible();
    expect(within(region).getByText(/has a dispatched run that has not started/)).toBeVisible();
    expect(within(region).getAllByRole('link')).toHaveLength(2);
  });

  // Break caught: a list that stops at ten without saying so, or a general list instead of the one filtered by the state the officer needs.
  it('offers the list of the runs in the state when ten are named, and not before', async () => {
    const ten = Array.from({ length: 10 }, (_, index) =>
      run({
        id: `${String(index + 1).padStart(8, '0')}-8888-4999-8aaa-bbbbbbbbbbbb`,
        state: 'DISPATCHED',
        service_date: `2026-12-${String(index + 10).padStart(2, '0')}`,
      }),
    );
    const view = open(ALL, recordOf('SUSPENDED', { runs: ten }));
    const region = await panel();
    expect(within(region).getByRole('link', { name: 'See every dispatched run' })).toHaveAttribute(
      'href',
      '/manifests?state=DISPATCHED',
    );
    view.unmount();
    api.restore();

    open(ALL, recordOf('SUSPENDED', { runs: ten.slice(0, 9) }));
    expect(
      within(await panel()).queryByRole('link', { name: 'See every dispatched run' }),
    ).toBeNull();
  });
});

describe('the Standing panel: the run in progress', () => {
  // Break caught (AC-RIDER-19): the notice drawn from nothing, or left out when the read says the rider holds a run.
  it('is drawn when the read says the rider holds a run', async () => {
    open(ALL, recordOf('ACTIVE', { holds_run_in_progress: true }));

    const region = await panel();
    expect(within(region).getByText(NOTICE)).toBeVisible();
  });

  // Break caught: the notice drawn when the read said the rider holds no run, as a warning that is always there.
  it('is not drawn when the read says the rider holds no run', async () => {
    open(ALL, recordOf('ACTIVE', { holds_run_in_progress: false }));

    const region = await panel();
    expect(within(region).queryByText(/pickup run in progress/)).toBeNull();
    expect(within(region).queryByRole('link')).toBeNull();
  });

  // Break caught: a link to the general list of runs, which leaves the officer to find the run among every run of the hub, or a link the server did not name (the read of runs is the server's to judge: when it names none, the reader is told that the rider holds a run and nothing more).
  it('is drawn without a link when the read names no run, whatever the reader holds', async () => {
    open(ALL, recordOf('ACTIVE', { holds_run_in_progress: true }));

    const region = await panel();
    expect(within(region).getByText(NOTICE)).toBeVisible();
    expect(within(region).queryByRole('link')).toBeNull();
  });

  // Break caught: the notice offered as an act, so that a status or the panel is taken to move the run. It is a derived fact and never an act.
  it('is a note and no act, whatever the status, and tells nothing of the status', async () => {
    for (const status of ['ACTIVE', 'SUSPENDED', 'OFFBOARDED'] as const) {
      const view = open(ALL, recordOf(status, { holds_run_in_progress: true }));
      const region = await panel();
      const note = within(region).getByText(NOTICE);
      expect(note).toHaveAttribute('role', 'note');
      expect(within(note).queryByRole('button')).toBeNull();
      expect(note.textContent).not.toMatch(/suspend|offboard|inactive|unavailable/i);
      view.unmount();
      api.restore();
    }
  });

  // Break caught (the Product Owner's rule, surfaces/ops-portal.md): a read that failed drawn as a rider with no run. A record without its standing is refused whole, so the page says the rider
  // could not be read and offers Try again, and draws neither a panel nor the absence of a run.
  it.each([
    ['no standing', { rider: riderFixture(), devices: [] }],
    [
      'a standing with no fact of a run',
      { rider: riderFixture(), devices: [], standing: { suspension_grounds: null } },
    ],
    [
      'a standing whose run is not a boolean',
      {
        rider: riderFixture(),
        devices: [],
        standing: { holds_run_in_progress: 'no', suspension_grounds: null },
      },
    ],
  ])(
    'says the rider could not be read, with Try again, for a record with %s',
    async (_label, body) => {
      let reading = 0;
      const view = open(ALL, body, {
        [RECORD]: () => {
          reading += 1;
          return reading === 1
            ? json(200, body, etag('v1'))
            : json(200, recordOf('ACTIVE', { holds_run_in_progress: true }), etag('v2'));
        },
      });

      expect(await screen.findByText('This rider could not be loaded.')).toBeVisible();
      expect(screen.queryByRole('region', { name: 'Standing' })).toBeNull();
      expect(screen.queryByText(/pickup run in progress/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Suspend|Offboard|availability/ })).toBeNull();

      await view.user.click(screen.getByRole('button', { name: /Try again/ }));
      expect(await screen.findByText(NOTICE)).toBeVisible();
    },
  );
});

describe('the Standing panel: the acts a session is offered', () => {
  // Break caught (state-machines.md section 27): an act offered from a status it does not start from, which the server refuses, or one left out where it applies.
  it.each([
    ['PENDING_APPROVAL', []],
    ['ACTIVE', ['Set availability', 'Suspend rider', 'Offboard rider']],
    ['INACTIVE', ['Set availability', 'Suspend rider', 'Offboard rider']],
    ['TEMPORARILY_UNAVAILABLE', ['Set availability', 'Suspend rider', 'Offboard rider']],
    ['SUSPENDED', ['Reactivate rider', 'Offboard rider']],
    ['OFFBOARDED', []],
    ['REJECTED', []],
  ] as const)(
    'offers a holder of the four keys, for a rider who is %s, %j',
    async (status, names) => {
      open(ALL, recordOf(status));

      const region = await panel();
      expect(buttonsOf(region)).toEqual([...names]);
    },
  );

  // Break caught (the session lists keys, and a screen names none): an act offered to a session that does not hold its key, or one that needs another's.
  it.each([
    [SET_AVAILABILITY, 'ACTIVE', ['Set availability']],
    [SET_AVAILABILITY, 'SUSPENDED', []],
    [CREATE_SUSPENSION, 'ACTIVE', ['Suspend rider']],
    [CREATE_SUSPENSION, 'SUSPENDED', []],
    [LIFT_SUSPENSION, 'SUSPENDED', ['Reactivate rider']],
    [LIFT_SUSPENSION, 'ACTIVE', []],
    [OFFBOARD_KEY, 'ACTIVE', ['Offboard rider']],
    [OFFBOARD_KEY, 'SUSPENDED', ['Offboard rider']],
  ] as const)(
    'offers a session that holds only %s, for a rider who is %s, %j',
    async (key, status, names) => {
      open([...READER, key], recordOf(status));

      const region = await panel();
      expect(buttonsOf(region)).toEqual([...names]);
    },
  );

  it('offers no act at all to a session that holds none of the four keys, in any status', async () => {
    for (const status of RIDER_STATUSES) {
      const view = open(READER, recordOf(status));
      const region = await panel();
      expect(buttonsOf(region), status).toEqual([]);
      view.unmount();
      api.restore();
    }
  });

  // Break caught: a role named for an act, or a key drawn as the reason none is offered. The test renders fail on a key of the catalogue drawn anywhere; this is the role.
  it('names no role and no key', async () => {
    open(ALL, recordOf('ACTIVE', { holds_run_in_progress: true }));

    const region = await panel();
    expect(region.textContent).not.toMatch(
      /Ops Staff|Senior Ops|Platform Admin|rider_availability|suspension\.|identity\.offboard/,
    );
    expect(region).toBeVisible();
  });
});

describe('set availability', () => {
  const RECORD_OF = (status: RiderStatus) => json(200, recordOf(status), etag('v2'));

  // Break caught: the current status offered as a choice, or a status the act does not move to, or a choice made for the officer.
  it.each([
    ['ACTIVE', ['Inactive', 'Temporarily unavailable']],
    ['INACTIVE', ['Active', 'Temporarily unavailable']],
    ['TEMPORARILY_UNAVAILABLE', ['Active', 'Inactive']],
  ] as const)(
    'offers a rider who is %s the other two statuses of the three, with nothing chosen: %j',
    async (status, labels) => {
      const view = open(ALL, recordOf(status));
      await view.user.click(
        within(await panel()).getByRole('button', { name: 'Set availability' }),
      );

      const confirm = await dialog();
      expect(within(confirm).getByText('Set Kwame Mensah’s availability?')).toBeVisible();
      const radios = within(confirm).getAllByRole<HTMLInputElement>('radio');
      expect(radios.map((radio) => radio.labels?.[0]?.textContent)).toEqual([...labels]);
      expect(radios.some((radio) => radio.checked)).toBe(false);
      expect(within(confirm).getByRole('textbox', { name: /Note/ })).toHaveValue('');
    },
  );

  // Break caught (AC-RIDER-15): the dialog silent on what a move does to the rider's session, or on what a move back does not do.
  it('says that a move out of Active signs the rider out and that a move back signs nobody in', async () => {
    const view = open(ALL, recordOf('ACTIVE'));
    await view.user.click(within(await panel()).getByRole('button', { name: 'Set availability' }));

    const confirm = await dialog();
    expect(
      within(confirm).getByText(
        'A move out of Active signs the rider out, and a move back to Active signs nobody in: the rider signs in on their handset. While a rider is inactive or temporarily unavailable they cannot sign in or be given a run, and their handset and PIN are kept.',
      ),
    ).toBeVisible();
  });

  // Break caught: a request sent without a status, or with a note of more than one line, which the server refuses with nothing marked on the page.
  it('asks for the status at the choice, and for a note of one line at the note, before anything is sent', async () => {
    const view = open(ALL, recordOf('ACTIVE'));
    await view.user.click(within(await panel()).getByRole('button', { name: 'Set availability' }));
    const confirm = await dialog();

    await view.user.click(within(confirm).getByRole('button', { name: 'Set availability' }));
    expect(
      await within(confirm).findByText('Choose the availability to move this rider to.'),
    ).toBeVisible();
    expect(within(confirm).getAllByRole('radio')[0]).toHaveAttribute('aria-invalid', 'true');

    await view.user.click(within(confirm).getByRole('radio', { name: 'Inactive' }));
    await view.user.type(within(confirm).getByRole('textbox', { name: /Note/ }), 'one{Enter}two');
    await view.user.click(within(confirm).getByRole('button', { name: 'Set availability' }));
    expect(
      await within(confirm).findByText(/The note was not accepted\. Keep it to one line/),
    ).toBeVisible();
    expect(within(confirm).getByRole('textbox', { name: /Note/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(sent('availability')).toEqual([]);
  });

  // Break caught (AC-RIDER-15): a request that carries a key, a version of another read, or a note that is blank; or a record that is read again where the act's own answer says how it stands.
  it('sends the status and the note under the version read, with no key, and shows the record as the answer says it stands', async () => {
    const view = open(ALL, recordOf('ACTIVE'), { [AVAILABILITY]: () => RECORD_OF('INACTIVE') });
    await view.user.click(within(await panel()).getByRole('button', { name: 'Set availability' }));
    const confirm = await dialog();
    await view.user.click(within(confirm).getByRole('radio', { name: 'Inactive' }));
    await view.user.type(within(confirm).getByRole('textbox', { name: /Note/ }), 'Away for a week');
    await view.user.click(within(confirm).getByRole('button', { name: 'Set availability' }));

    expect(
      await screen.findByText(
        'Kwame Mensah is now inactive. They cannot sign in or be given a run, and any session they had has ended.',
      ),
    ).toBeVisible();
    const [request] = sent('availability');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ status: 'INACTIVE', note: 'Away for a week' });
    // The panel is the answer's: the read still says Active at "v1", so a page that read again would draw it as it was.
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Inactive');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(reads()).toHaveLength(1);
  });

  // Break caught: the next act taking the version of the first read and not the one the last answer gave, so that a second act by the same officer is refused as a conflict.
  it('takes the version of the answer for the next act', async () => {
    const view = open(ALL, recordOf('ACTIVE'), {
      [AVAILABILITY]: () => RECORD_OF('INACTIVE'),
      [SUSPEND]: () =>
        json(200, recordOf('SUSPENDED', { suspension_grounds: 'SECURITY_BREACH' }), etag('v3')),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: 'Set availability' }));
    await view.user.click(within(await dialog()).getByRole('radio', { name: 'Inactive' }));
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Set availability' }));
    await screen.findByText(/is now inactive/);

    await view.user.click(within(await panel()).getByRole('button', { name: 'Suspend rider' }));
    const second = await dialog();
    await view.user.selectOptions(
      within(second).getByRole('combobox', { name: /Grounds/ }),
      'SECURITY_BREACH',
    );
    await view.user.type(
      within(second).getByRole('textbox', { name: /Reason/ }),
      'Shared a handset',
    );
    await view.user.click(within(second).getByRole('button', { name: 'Suspend' }));

    await screen.findByText(/^Kwame Mensah is suspended\./);
    expect(sent('suspend')[0]?.headers.get('If-Match')).toBe('"v2"');
  });

  it('leaves a note of blanks out, and sends the status alone', async () => {
    const view = open(ALL, recordOf('ACTIVE'), {
      [AVAILABILITY]: () => RECORD_OF('TEMPORARILY_UNAVAILABLE'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: 'Set availability' }));
    const confirm = await dialog();
    await view.user.click(within(confirm).getByRole('radio', { name: 'Temporarily unavailable' }));
    await view.user.type(within(confirm).getByRole('textbox', { name: /Note/ }), '   ');
    await view.user.click(within(confirm).getByRole('button', { name: 'Set availability' }));

    await screen.findByText(/is now temporarily unavailable/);
    expect(await sent('availability')[0]?.json()).toEqual({ status: 'TEMPORARILY_UNAVAILABLE' });
  });

  // Break caught: what an availability did told in the wrong words, or told as signing the rider in.
  it.each([
    [
      'INACTIVE',
      'ACTIVE',
      'Kwame Mensah is active again. This signs nobody in: the rider signs in on their handset.',
    ],
    [
      'ACTIVE',
      'TEMPORARILY_UNAVAILABLE',
      'Kwame Mensah is now temporarily unavailable. They cannot sign in or be given a run, and any session they had has ended.',
    ],
  ] as const)(
    'says, for a rider moved from %s to %s, what was recorded',
    async (from, to, words) => {
      const view = open(ALL, recordOf(from), { [AVAILABILITY]: () => RECORD_OF(to) });
      await view.user.click(
        within(await panel()).getByRole('button', { name: 'Set availability' }),
      );
      await view.user.click(within(await dialog()).getByRole('radio', { name: LABELS[to] }));
      await view.user.click(
        within(await dialog()).getByRole('button', { name: 'Set availability' }),
      );

      expect(await screen.findByText(words)).toBeVisible();
    },
  );
});

describe('suspend', () => {
  const SUSPENDED = (grounds: RiderGrounds, standing = {}) =>
    json(200, recordOf('SUSPENDED', { suspension_grounds: grounds, ...standing }), etag('v2'));

  async function openSuspend(record = recordOf('ACTIVE'), handlers: Record<string, Handler> = {}) {
    const view = open(ALL, record, handlers);
    await view.user.click(within(await panel()).getByRole('button', { name: 'Suspend rider' }));
    return { view, confirm: await dialog() };
  }

  // Break caught (AC-RIDER-18): a field of more than four grounds, grounds in their codes or in another order, or a choice made for the officer.
  it('asks for one of the four grounds, in words and in the contract’s order, with none chosen, and a reason', async () => {
    const { confirm } = await openSuspend();

    expect(within(confirm).getByText('Suspend Kwame Mensah?')).toBeVisible();
    const grounds = within(confirm).getByRole('combobox', { name: /Grounds/ });
    expect(
      within(grounds)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Choose the grounds',
      'Safety violation',
      'Policy or conduct violation',
      'Repeated performance or attendance failure',
      'Security breach',
    ]);
    expect(grounds).toHaveValue('');
    expect(within(confirm).getByRole('textbox', { name: /Reason/ })).toHaveValue('');
    expect(
      within(confirm).getByText(
        'A suspension signs the rider out and stops them signing in or being given a run. It keeps their handset and PIN, and it does not move a run or take back anything they hold.',
      ),
    ).toBeVisible();
  });

  // Break caught (AC-RIDER-18): grounds or a reason missing and sent, so that the server is asked what a screen could tell at the field.
  it('asks for the grounds and the reason at their fields before anything is sent', async () => {
    const { view, confirm } = await openSuspend();

    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));

    expect(await within(confirm).findByText('Choose the grounds of the suspension.')).toBeVisible();
    expect(await within(confirm).findByText('Say why this rider is suspended.')).toBeVisible();
    expect(within(confirm).getByRole('combobox', { name: /Grounds/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(within(confirm).getByRole('textbox', { name: /Reason/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(sent('suspend')).toEqual([]);

    // A reason of more than one line is refused at the reason, and so is one that is only blanks.
    await view.user.selectOptions(
      within(confirm).getByRole('combobox', { name: /Grounds/ }),
      'SAFETY_VIOLATION',
    );
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'one{Enter}two');
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));
    expect(
      await within(confirm).findByText(/The reason was not accepted\. Keep it to one line/),
    ).toBeVisible();
    expect(sent('suspend')).toEqual([]);
  });

  // Break caught (AC-RIDER-18): a suspension sent without its grounds, or with a reason that is not as typed, a key, or a version other than the one read.
  it('sends the grounds and the reason under the version read, with no key, and shows the grounds of the suspension', async () => {
    const { view, confirm } = await openSuspend(recordOf('ACTIVE'), {
      [SUSPEND]: () => SUSPENDED('POLICY_OR_CONDUCT_VIOLATION'),
    });
    await view.user.selectOptions(
      within(confirm).getByRole('combobox', { name: /Grounds/ }),
      'POLICY_OR_CONDUCT_VIOLATION',
    );
    await view.user.type(
      within(confirm).getByRole('textbox', { name: /Reason/ }),
      '  Took a customer’s parcel home  ',
    );
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));

    expect(
      await screen.findByText(
        'Kwame Mensah is suspended. They cannot sign in or be given a run, any session they had has ended, and their handset and PIN are kept.',
      ),
    ).toBeVisible();
    const [request] = sent('suspend');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({
      grounds: 'POLICY_OR_CONDUCT_VIOLATION',
      reason: 'Took a customer’s parcel home',
    });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Suspended');
    expect(factIn(region, 'Grounds')).toBe('Policy or conduct violation');
    // The acts follow the new status: the suspension is lifted by another act.
    expect(buttonsOf(region)).toEqual(['Reactivate rider', 'Offboard rider']);
  });

  // Break caught (AC-RIDER-19): a suspension refused or hidden because the rider holds a run, or the run told as moved. It is accepted, and the record says the rider holds one.
  it('accepts the suspension of a rider that holds a run, and draws the notice of the run, which it did not move', async () => {
    const { view, confirm } = await openSuspend(
      recordOf('ACTIVE', { holds_run_in_progress: true }),
      {
        [SUSPEND]: () => SUSPENDED('SAFETY_VIOLATION', { holds_run_in_progress: true }),
      },
    );
    expect(within(await panel()).getByText(/pickup run in progress/)).toBeVisible();
    await view.user.selectOptions(
      within(confirm).getByRole('combobox', { name: /Grounds/ }),
      'SAFETY_VIOLATION',
    );
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'No helmet');
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));

    const done = await screen.findByText(/^Kwame Mensah is suspended\./);
    expect(done.textContent).not.toMatch(/in progress|moved|handover|another rider/);
    expect(within(await panel()).getByText(/has a pickup run in progress/)).toBeVisible();
    expect(sent('suspend')).toHaveLength(1);
  });
});

describe('reactivate', () => {
  async function openReactivate(handlers: Record<string, Handler> = {}) {
    const view = open(ALL, recordOf('SUSPENDED'), handlers);
    await view.user.click(within(await panel()).getByRole('button', { name: 'Reactivate rider' }));
    return { view, confirm: await dialog() };
  }

  // Break caught (AC-RIDER-20): a reactivation told as signing the rider in, which it never does.
  it('says that the rider is not signed in again: they sign in on their handset', async () => {
    const { confirm } = await openReactivate();

    expect(within(confirm).getByText('Reactivate Kwame Mensah?')).toBeVisible();
    expect(
      within(confirm).getByText(
        'Reactivating a rider lifts the suspension and makes them active. It does not sign them in: the rider signs in again on their handset, which was kept.',
      ),
    ).toBeVisible();
  });

  it('asks for the reason at its field before anything is sent', async () => {
    const { view, confirm } = await openReactivate();

    await view.user.click(within(confirm).getByRole('button', { name: 'Reactivate' }));

    expect(await within(confirm).findByText('Say why this suspension is lifted.')).toBeVisible();
    expect(sent('reactivate')).toEqual([]);
  });

  // Break caught (AC-RIDER-20): a reactivation sent with grounds or a status, or without the version read, or one that leaves the grounds on the record.
  it('sends the reason alone under the version read, with no key, and shows the rider active with no grounds', async () => {
    const { view, confirm } = await openReactivate({
      [REACTIVATE]: () => json(200, recordOf('ACTIVE'), etag('v2')),
    });
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Retrained');
    await view.user.click(within(confirm).getByRole('button', { name: 'Reactivate' }));

    expect(
      await screen.findByText(
        'Kwame Mensah is active again. This signs nobody in: the rider signs in on their handset.',
      ),
    ).toBeVisible();
    const [request] = sent('reactivate');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ reason: 'Retrained' });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Active');
    expect(factIn(region, 'Grounds')).toBeNull();
    expect(buttonsOf(region)).toEqual(['Set availability', 'Suspend rider', 'Offboard rider']);
  });
});

describe('offboard', () => {
  async function openOffboard(record = recordOf('ACTIVE'), handlers: Record<string, Handler> = {}) {
    const view = open(ALL, record, handlers);
    await view.user.click(within(await panel()).getByRole('button', { name: 'Offboard rider' }));
    return { view, confirm: await dialog() };
  }

  // Break caught (AC-RIDER-21, AC-RIDER-22): the dialog silent on what cannot be undone, or naming a second approver an offboarding does not have.
  it.each(['ACTIVE', 'SUSPENDED'] as const)(
    'says what cannot be undone, and names no second approver, for a rider who is %s',
    async (status) => {
      const { confirm } = await openOffboard(recordOf(status));

      expect(within(confirm).getByText('Offboard Kwame Mensah?')).toBeVisible();
      const words = within(confirm).getByText(/Offboarding cannot be undone/);
      expect(words.textContent).toBe(
        'Offboarding cannot be undone. The rider’s sessions end, any handset bound to them is revoked, any pending enrolment ends, and they cannot be bound to a handset again. Nothing is deleted: their record, devices and history are kept.',
      );
      expect(confirm.textContent).not.toMatch(/approv|second|another officer|maker|checker/i);
    },
  );

  it('asks for the reason at its field before anything is sent', async () => {
    const { view, confirm } = await openOffboard();

    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    expect(await within(confirm).findByText('Say why this rider is offboarded.')).toBeVisible();
    expect(sent('offboard')).toEqual([]);
  });

  // Break caught (AC-RIDER-21): an offboarding sent with a key, a status or an approver, or told as more than it did; and an act offered to a rider who has left.
  it('sends the reason alone under the version read, with no key, says what it recorded, and offers no act to a rider who has left', async () => {
    const { view, confirm } = await openOffboard(recordOf('ACTIVE'), {
      [OFFBOARD]: () =>
        json(200, recordOf('OFFBOARDED', {}, { has_active_device: false }), etag('v2')),
    });
    await view.user.type(
      within(confirm).getByRole('textbox', { name: /Reason/ }),
      'Left the company',
    );
    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    expect(
      await screen.findByText(
        'Kwame Mensah is offboarded, for good. Any session has ended and any handset is revoked. Nothing was deleted.',
      ),
    ).toBeVisible();
    const [request] = sent('offboard');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ reason: 'Left the company' });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Offboarded');
    expect(buttonsOf(region)).toEqual([]);
  });
});

/** Opens the dialog of an act on an active or suspended rider, fills what it needs and presses its confirmation. */
const ACTS = [
  {
    act: 'availability',
    path: AVAILABILITY,
    status: 'ACTIVE',
    button: 'Set availability',
    confirm: 'Set availability',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.click(within(confirm).getByRole('radio', { name: 'Inactive' }));
      await view.user.type(
        within(confirm).getByRole('textbox', { name: /Note/ }),
        'Away this week',
      );
    },
    kept: (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Note/ }),
    chosen: (confirm: HTMLElement) =>
      within(confirm)
        .getAllByRole<HTMLInputElement>('radio')
        .some((radio) => radio.checked),
    words: 'Away this week',
  },
  {
    act: 'suspend',
    path: SUSPEND,
    status: 'ACTIVE',
    button: 'Suspend rider',
    confirm: 'Suspend',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.selectOptions(
        within(confirm).getByRole('combobox', { name: /Grounds/ }),
        'SAFETY_VIOLATION',
      );
      await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'No helmet');
    },
    kept: (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Reason/ }),
    chosen: (confirm: HTMLElement) =>
      within(confirm).getByRole<HTMLSelectElement>('combobox', { name: /Grounds/ }).value !== '',
    words: 'No helmet',
  },
  {
    act: 'reactivate',
    path: REACTIVATE,
    status: 'SUSPENDED',
    button: 'Reactivate rider',
    confirm: 'Reactivate',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Retrained');
    },
    kept: (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Reason/ }),
    chosen: () => false,
    words: 'Retrained',
  },
  {
    act: 'offboard',
    path: OFFBOARD,
    status: 'ACTIVE',
    button: 'Offboard rider',
    confirm: 'Offboard',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Left');
    },
    kept: (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Reason/ }),
    chosen: () => false,
    words: 'Left',
  },
] as const;

describe('the three refusals of a standing act, none naming a role or a key', () => {
  // Break caught (surfaces/ops-portal.md, the rider record): the three refusals told as one, in another act's words, or with a diagnostic, a role or a key.
  it.each(
    ACTS.flatMap((each) => [
      [each, 'PERMISSION_DENIED', 403, 'Your account can’t do this.'] as const,
      [each, 'HUB_SCOPE_VIOLATION', 403, 'You can’t act on a rider of another hub.'] as const,
    ]),
  )(
    'tells %j refused as %s, in plain words, and keeps what was typed',
    async (each, code, status, words) => {
      const view = open(ALL, recordOf(each.status), { [each.path]: () => refusal(status, code) });
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const confirm = await dialog();
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      expect(await within(confirm).findByText(words)).toBeVisible();
      expect(screen.getByRole('alertdialog')).toBe(confirm);
      expect(each.kept(confirm)).toHaveValue(each.words);
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
      // The refusal names the capability or the hub, in plain words: never a role and never a key (a key of the catalogue drawn anywhere fails the render itself).
      expect(confirm.textContent).not.toMatch(
        /Ops Staff|Senior Ops|Platform Admin|permission|\.suspension\.|identity\.offboard|rider_availability/,
      );
      // Nothing changed: the page is as it was read, and the act can be tried again or left.
      expect(sent(each.act)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    },
  );

  // Break caught: a rider that is gone told as a refusal of authority.
  it.each(ACTS)('tells a rider that is not there as that, for %j', async (each) => {
    const view = open(ALL, recordOf(each.status), { [each.path]: () => refusal(404, 'NOT_FOUND') });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

    expect(await within(confirm).findByText('This rider could not be found.')).toBeVisible();
  });
});

describe('a rider that changed', () => {
  // Break caught (surfaces/ops-portal.md, `stale/conflict`): a standing act kept after the rider moved, so that it is sent again on what was not read again, or the words typed lost with it.
  it.each(ACTS)(
    'says so with Reload for %j, clears the choice and keeps the words, and reads the rider again on Reload',
    async (each) => {
      let reading = 0;
      const view = open(ALL, recordOf(each.status), {
        [RECORD]: () => {
          reading += 1;
          return json(200, recordOf(each.status), etag(`v${String(reading)}`));
        },
        [each.path]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const confirm = await dialog();
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      // The dialog says the rider changed, and offers to read it again.
      expect(await within(confirm).findByText(CHANGED)).toBeVisible();
      expect(within(confirm).getByRole('button', { name: 'Reload the record' })).toBeVisible();
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));

      // The record says so too, with Reload. Nothing is done on what was not read again: no act is offered, and the version read once is sent once.
      expect(await screen.findByText(CHANGED)).toBeVisible();
      const region = await panel();
      expect(buttonsOf(region)).toEqual([]);
      expect(sent(each.act)).toHaveLength(1);

      await view.user.click(screen.getByRole('button', { name: 'Reload' }));
      await waitFor(() => {
        expect(reading).toBe(2);
      });
      expect(screen.queryByText(CHANGED)).toBeNull();

      // After the reload the act is offered again: the choice is gone and the words typed stay.
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const again = await dialog();
      expect(each.chosen(again)).toBe(false);
      expect(each.kept(again)).toHaveValue(each.words);
    },
  );

  /** The reads of a rider in the order the cases below need them: the first as the page was opened, the second that fails, and every one after it as the rider now is. */
  const readsThat = (first: unknown, later: unknown): { handler: Handler; count: () => number } => {
    let reading = 0;
    return {
      count: () => reading,
      handler: () => {
        reading += 1;
        if (reading === 1) return json(200, first, etag('v1'));
        if (reading === 2) return refusal(500, 'INTERNAL_ERROR');
        return json(200, later, etag('v3'));
      },
    };
  };

  // Break caught (the external review, finding 3): the warning that the rider changed cleared when a reload was merely started, so that after one that fails the acts are offered again on the record the server has refused (with its old version); or the words typed lost with a reload that failed.
  it.each(ACTS)(
    'keeps every act unavailable through a reload that fails, and the words typed: %j',
    async (each) => {
      const read = readsThat(recordOf(each.status), recordOf(each.status));
      const view = open(ALL, recordOf(each.status), {
        [RECORD]: read.handler,
        [each.path]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const confirm = await dialog();
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
      await view.user.click(
        await within(confirm).findByRole('button', { name: 'Reload the record' }),
      );

      // The reload failed: the page says so, and it still says the rider changed. The record it draws is the one the server refused, so nothing is offered on it.
      await waitFor(() => {
        expect(read.count()).toBe(2);
      });
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
      expect(await screen.findByText(CHANGED)).toBeVisible();
      expect(buttonsOf(await panel())).toEqual([]);
      expect(sent(each.act)).toHaveLength(1);

      // The way to read it again is still offered, and it is the one that lifts the warning: a read that failed is no fresh read.
      await view.user.click(screen.getByRole('button', { name: 'Reload' }));
      await waitFor(() => {
        expect(read.count()).toBe(3);
      });
      await waitFor(() => {
        expect(screen.queryByText(CHANGED)).toBeNull();
      });
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

      // The act is offered again, the choice is gone and the words typed stay; nothing was sent but the one act that was refused.
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const again = await dialog();
      expect(each.chosen(again)).toBe(false);
      expect(each.kept(again)).toHaveValue(each.words);
      expect(sent(each.act)).toHaveLength(1);
    },
  );

  // Break caught: the same through the banner's own Reload, with the dialog left first: a Reload that fails lifts nothing, and the one that mends shows the rider as it now is, and only the acts that record allows.
  it('keeps the warning through a Reload of the banner that fails, and shows the rider as it now is after the one that mends', async () => {
    const each = ACTS[3];
    // Another officer suspended the rider meanwhile.
    const read = readsThat(recordOf('ACTIVE'), recordOf('SUSPENDED'));
    const view = open(ALL, recordOf('ACTIVE'), {
      [RECORD]: read.handler,
      [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    expect(await within(confirm).findByText(CHANGED)).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(CHANGED)).toBeVisible();

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(read.count()).toBe(2);
    });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.getByText(CHANGED)).toBeVisible();
    expect(buttonsOf(await panel())).toEqual([]);

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(read.count()).toBe(3);
    });
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Suspended');
    expect(buttonsOf(region)).toEqual(['Reactivate rider', 'Offboard rider']);
    expect(sent('offboard')).toHaveLength(1);
  });

  // Break caught: the warning that lasted only as long as the page's own Reload, so that a read that succeeded another way (the *Try again* of a page kept after a failed read) leaves a fresh rider under a warning that no longer holds.
  it('lifts the warning with any read of the rider that succeeds, the Try again of the page kept after a failed read included', async () => {
    const each = ACTS[3];
    const read = readsThat(recordOf('ACTIVE'), recordOf('SUSPENDED'));
    const view = open(ALL, recordOf('ACTIVE'), {
      [RECORD]: read.handler,
      [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    await view.user.click(
      await within(confirm).findByRole('button', { name: 'Reload the record' }),
    );
    await waitFor(() => {
      expect(read.count()).toBe(2);
    });
    expect(await screen.findByText(CHANGED)).toBeVisible();

    await view.user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(read.count()).toBe(3);
    });
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Suspended');
    expect(buttonsOf(region)).toEqual(['Reactivate rider', 'Offboard rider']);
  });

  // Break caught: an answer about another rider taken as a read of this one, so that the warning goes and the acts of the record on the screen come back.
  it('does not take an answer about another rider for a read of this one, and keeps the warning', async () => {
    const each = ACTS[3];
    let reading = 0;
    const view = open(ALL, recordOf('ACTIVE'), {
      [RECORD]: () => {
        reading += 1;
        return reading === 1
          ? json(200, recordOf('ACTIVE'), etag('v1'))
          : json(200, riderDetailFixture(riderFixture({ id: OTHER_RIDER_ID })), etag('v2'));
      },
      [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    await view.user.click(
      await within(confirm).findByRole('button', { name: 'Reload the record' }),
    );

    await waitFor(() => {
      expect(reading).toBe(2);
    });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(await screen.findByText(CHANGED)).toBeVisible();
    expect(buttonsOf(await panel())).toEqual([]);
    expect(factIn(await panel(), 'Status')).toBe('Active');
  });

  // Break caught: the warning that goes only with a read that brings another version, so that a conflict the server raised for a rider that did not move (the version read is the one that was refused) leaves the page out of date for good, with no act offered.
  it('lifts the warning with a read that succeeded even when the version it brings is the one that was refused', async () => {
    const each = ACTS[3];
    let reading = 0;
    const view = open(ALL, recordOf('ACTIVE'), {
      [RECORD]: () => {
        reading += 1;
        return json(200, recordOf('ACTIVE'), etag('v1'));
      },
      [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    expect(await within(confirm).findByText(CHANGED)).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(CHANGED)).toBeVisible();
    expect(buttonsOf(await panel())).toEqual([]);

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(reading).toBe(2);
    });
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(buttonsOf(await panel())).toEqual([
      'Set availability',
      'Suspend rider',
      'Offboard rider',
    ]);
  });

  it('reads the rider again from the dialog, closes it, and keeps the words typed', async () => {
    let reading = 0;
    const each = ACTS[1];
    const view = open(ALL, recordOf('ACTIVE'), {
      [RECORD]: () => {
        reading += 1;
        return json(200, recordOf('ACTIVE'), etag(`v${String(reading)}`));
      },
      [SUSPEND]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    await view.user.click(
      await within(confirm).findByRole('button', { name: 'Reload the record' }),
    );

    await waitFor(() => {
      expect(reading).toBe(2);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    expect(each.kept(await dialog())).toHaveValue(each.words);
  });

  // Break caught: a plain cancel that keeps what was typed for the next time the act is opened, so that words written for one rider's act are offered for another's.
  it('forgets what was typed when the dialog is cancelled and the rider has not changed', async () => {
    const each = ACTS[1];
    const view = open(ALL, recordOf('ACTIVE'));
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    await each.fill(view, await dialog());
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const again = await dialog();
    expect(each.kept(again)).toHaveValue('');
    expect(each.chosen(again)).toBe(false);
  });
});

describe('the version a confirmation is bound to', () => {
  /** What a later read of the rider has that the first had not, so that the page can be seen to hold it. */
  const MOVED_PHONE = '+233200000042';

  // Break caught (the external review, finding 3): a confirmation built from the version the page holds when it is pressed and not the one the officer reviewed, so that a rider read again beneath an open dialog is acted on, an offboarding included, on a version nobody saw.
  it.each(ACTS)(
    'sends the version that was on screen when the dialog of %j was opened, and never the one the page read beneath it',
    async (each) => {
      let reading = 0;
      const view = open(ALL, recordOf(each.status), {
        [RECORD]: () => {
          reading += 1;
          return reading === 1
            ? json(200, recordOf(each.status), etag('v1'))
            : json(200, recordOf(each.status, {}, { phone: MOVED_PHONE }), etag('v2'));
        },
        // The server is at "v2" by then: it does what it is asked on that version, and refuses any other as the conflict it is.
        [each.path]: (request) =>
          request.headers.get('If-Match') === '"v2"'
            ? json(200, recordOf(each.status), etag('v3'))
            : refusal(409, 'STATE_CONFLICT'),
      });
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const confirm = await dialog();
      await each.fill(view, confirm);

      // The rider is read again beneath the open dialog, and the page now holds "v2".
      await view.queryClient.refetchQueries({ queryKey: ['riders', 'rider', RIDER_ID] });
      expect(await screen.findByText(MOVED_PHONE)).toBeVisible();
      expect(reading).toBe(2);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      // What went out is what the officer reviewed, and nothing else was sent: the server says the rider changed, as it does for any act on a version that moved, and the dialog offers the record.
      await waitFor(() => {
        expect(sent(each.act)).toHaveLength(1);
      });
      expect(sent(each.act)[0]?.headers.get('If-Match')).toBe('"v1"');
      expect(await within(confirm).findByText(CHANGED)).toBeVisible();
      expect(within(confirm).getByRole('button', { name: 'Reload the record' })).toBeVisible();
      expect(sent(each.act)).toHaveLength(1);
    },
  );

  // Break caught: the same at the panel, apart from the page that reads for it: a panel that is given another version while a confirmation is open must still send the one it was opened on.
  it('is held by the panel itself: given another version while the offboarding is open, it still sends the one it was opened on', async () => {
    api = installFakeApi(
      staffApi(sessionWith(ALL), {
        [OFFBOARD]: () => json(200, recordOf('OFFBOARDED'), etag('v3')),
      }),
    );
    const panelOf = (version: string) => (
      <RiderStandingPanel
        rider={riderFixture()}
        standing={riderStandingFixture()}
        version={version}
        outOfDate={false}
        onChanged={() => undefined}
        onReload={() => undefined}
      />
    );
    const view = renderWithProviders(panelOf('"v1"'), { signedIn: sessionWith(ALL) });
    await view.user.click(await screen.findByRole('button', { name: 'Offboard rider' }));
    const confirm = await dialog();
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Left');

    view.rerenderUi(panelOf('"v2"'));
    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    await waitFor(() => {
      expect(sent('offboard')).toHaveLength(1);
    });
    expect(sent('offboard')[0]?.headers.get('If-Match')).toBe('"v1"');
  });
});

describe('a standing act refused at a field, or whose outcome is not known', () => {
  // Break caught: the server's refusal of a free text told in a banner nobody can connect to the field, or the grounds it refused told at the reason.
  it('marks the field the server names, in words, and keeps what was typed', async () => {
    const each = ACTS[1];
    const view = open(ALL, recordOf('ACTIVE'), {
      [SUSPEND]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/reason', rule: 'screening' }],
        }),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

    const reason = within(confirm).getByRole('textbox', { name: /Reason/ });
    await waitFor(() => {
      expect(reason).toHaveAttribute('aria-invalid', 'true');
    });
    expect(within(confirm).getAllByText(/The reason was not accepted\./).length).toBeGreaterThan(0);
    expect(reason).toHaveValue('No helmet');
    expect(reason).toHaveFocus();
  });

  it('marks the grounds when the server refuses them', async () => {
    const view = open(ALL, recordOf('ACTIVE'), {
      [SUSPEND]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/grounds', rule: 'enum' }],
        }),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: 'Suspend rider' }));
    const confirm = await dialog();
    await ACTS[1].fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));

    await waitFor(() => {
      expect(within(confirm).getByRole('combobox', { name: /Grounds/ })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    });
    expect(
      within(confirm).getAllByText('Choose the grounds of the suspension.').length,
    ).toBeGreaterThan(0);
  });

  it('puts a blank reason that only the server saw at the reason, in the act’s words', async () => {
    const view = open(ALL, recordOf('SUSPENDED'), {
      [OFFBOARD]: () => refusal(422, 'REASON_REQUIRED'),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: 'Offboard rider' }));
    const confirm = await dialog();
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Left');
    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    await waitFor(() => {
      expect(within(confirm).getByRole('textbox', { name: /Reason/ })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    });
    expect(
      within(confirm).getAllByText('Say why this rider is offboarded.').length,
    ).toBeGreaterThan(0);
  });

  // Break caught: an answer that never arrived told as a refusal, or with a retry for an act that takes no key (sent again after it was done, it would meet a record that has moved).
  it('says it is not known whether the act was done, offers the record and no retry, and reads the rider on Check the record', async () => {
    let reading = 0;
    const each = ACTS[3];
    const view = open(ALL, recordOf('ACTIVE'), {
      [RECORD]: () => {
        reading += 1;
        return json(200, recordOf('ACTIVE'), etag(`v${String(reading)}`));
      },
      [OFFBOARD]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const confirm = await dialog();
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

    expect(
      await within(confirm).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    expect(within(confirm).queryByRole('button', { name: 'Try again' })).toBeNull();
    // What may have been done stays in front of the officer: no Cancel while the outcome is unknown.
    expect(within(confirm).queryByRole('button', { name: 'Cancel' })).toBeNull();
    await view.user.click(within(confirm).getByRole('button', { name: 'Check the record' }));
    await waitFor(() => {
      expect(reading).toBe(2);
    });
    expect(sent('offboard')).toHaveLength(1);
  });
});

describe('the roster after an act', () => {
  // Break caught: a roster read before the act (its status filter, the rider picker of a run) shown as it was, so that a rider offboarded is still offered for a run.
  it('is marked out of date by an act that was done, and the rider’s record is the answer’s', async () => {
    const view = open(ALL, recordOf('ACTIVE'), {
      [AVAILABILITY]: () => json(200, recordOf('INACTIVE'), etag('v2')),
    });
    view.queryClient.setQueryData(['riders', 'list', 'ACTIVE', null, '', null], {
      items: [],
      nextPageToken: null,
    });
    await view.user.click(within(await panel()).getByRole('button', { name: 'Set availability' }));
    await view.user.click(within(await dialog()).getByRole('radio', { name: 'Inactive' }));
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Set availability' }));
    await screen.findByText(/is now inactive/);

    const roster = view.queryClient
      .getQueryCache()
      .find({ queryKey: ['riders', 'list', 'ACTIVE', null, '', null] });
    expect(roster?.state.isInvalidated).toBe(true);
    const record = view.queryClient.getQueryData<{ readonly etag: string }>([
      'riders',
      'rider',
      RIDER_ID,
    ]);
    expect(record?.etag).toBe('"v2"');
  });
});

describeInterfaceStates('The rider’s standing', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      open(ALL, recordOf('ACTIVE'), { [RECORD]: () => gate });
      expect(await screen.findByText('Loading the rider…')).toBeInTheDocument();
      // Nothing of the standing is drawn while the rider is read: not the status, not a notice of a run, and not the absence of one.
      expect(screen.queryByRole('region', { name: 'Standing' })).toBeNull();
      release(json(200, recordOf('ACTIVE', { holds_run_in_progress: true }), etag('v1')));
      expect(await screen.findByText(/has a pickup run in progress/)).toBeVisible();
    },
  },
  empty: {
    inapplicable:
      'A rider always has a status, so the panel always has something to say: a standing that is empty is a record that could not be read, which is the error state.',
  },
  'validation error': {
    test: async () => {
      const view = open(ALL, recordOf('ACTIVE'));
      await view.user.click(within(await panel()).getByRole('button', { name: 'Suspend rider' }));
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
      expect(await screen.findByText('Choose the grounds of the suspension.')).toBeVisible();
      expect(sent('suspend')).toEqual([]);
    },
  },
  error: {
    test: async () => {
      open(ALL, recordOf('ACTIVE'), { [RECORD]: () => refusal(500, 'INTERNAL') });
      expect(await screen.findByText('This rider could not be loaded.')).toBeVisible();
      expect(screen.queryByRole('region', { name: 'Standing' })).toBeNull();
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  },
  retry: {
    test: async () => {
      let reading = 0;
      const view = open(ALL, recordOf('ACTIVE'), {
        [RECORD]: () => {
          reading += 1;
          return reading === 1
            ? refusal(503, 'SETTING_MISSING')
            : json(200, recordOf('ACTIVE'), etag('v1'));
        },
      });
      await view.user.click(await screen.findByRole('button', { name: /Try again/ }));
      expect(await panel()).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const view = open(ALL, recordOf('ACTIVE'), {
        [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await view.user.click(within(await panel()).getByRole('button', { name: 'Offboard rider' }));
      await view.user.type(within(await dialog()).getByRole('textbox', { name: /Reason/ }), 'Left');
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Offboard' }));
      expect(await within(await dialog()).findByText(CHANGED)).toBeVisible();
      expect(
        within(await dialog()).getByRole('button', { name: 'Reload the record' }),
      ).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const view = open(ALL, recordOf('ACTIVE'), {
        [AVAILABILITY]: () => json(200, recordOf('INACTIVE'), etag('v2')),
      });
      await view.user.click(
        within(await panel()).getByRole('button', { name: 'Set availability' }),
      );
      await view.user.click(within(await dialog()).getByRole('radio', { name: 'Inactive' }));
      await view.user.click(
        within(await dialog()).getByRole('button', { name: 'Set availability' }),
      );
      expect(await screen.findByText(/Kwame Mensah is now inactive/)).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(READER, recordOf('SUSPENDED'));
      const region = await panel();
      expect(within(region).getByText(SENTENCES.SUSPENDED)).toBeVisible();
      expect(buttonsOf(region)).toEqual([]);
    },
  },
});
