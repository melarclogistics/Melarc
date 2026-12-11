import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatInstant } from '../../../platform/time/format-time';

// The real formatter, watched: what the history draws is told by the instants it formats (the history's memo, the SLICE-009 findings, item 5). Everything else of it is the real one.
vi.mock('../../../platform/time/format-time', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../platform/time/format-time')>();
  return { ...original, formatInstant: vi.fn(original.formatInstant) };
});
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { reasonFixture } from '../../../test-support/reason-fixture';
import { renderApp } from '../../../test-support/render-app';
import {
  bundleChangesAnswer,
  etag,
  refusal,
  sessionWith,
  staffApi,
} from '../../../test-support/staff-api';
import {
  BUNDLE_ID,
  bundleChangeFixture,
  bundleFixture,
  CHANGE_ID,
  decidedChangeFixture,
  HUB_ID,
  PRIVILEGED_BUNDLE_ID,
  STAFF_ID,
  staffIdentityFixture,
} from '../../../test-support/staff-fixture';
import { wcagViolations } from '../../../test-support/wcag';
import type { StaffStatus } from '../../../platform/staff/staff-shape';

/**
 * The *Authority* panel of `/admin/staff/{id}` (`getStaffIdentity`, `listStaffBundleChanges`, `proposeBundleChange`, `approveBundleChange`; SLICE-009, Milestone D, S9.29), the sibling of *Standing*. It
 * is drawn for every reader of the record: the role the person holds now by name, the one change awaiting a decision with what approving it does, and the history of every change, newest first, with
 * no note ever. The acts are offered by the held keys, the status and the history, never on the signed-in person's own record and not while the page is out of date; each sends the version read and
 * no key, **a decision names the open change it restates and no bundle**, and a conflict makes the page out of date until the record **and** the history have both been read again. **The words were
 * approved on 6 December 2026 (D-09-17)**: the sentences here are the screen's own.
 */
const RECORD = `GET /staff-identities/${STAFF_ID}`;
const HISTORY = `GET /staff-identities/${STAFF_ID}/bundle-changes`;
const BUNDLES_READ = 'GET /staff-role-bundles/assignable';
const REASONS = 'GET /reason-definitions';
const PROPOSE = `POST /staff-identities/${STAFF_ID}/bundle`;
const DECIDE = `POST /staff-identities/${STAFF_ID}/bundle/approve`;

const READER = ['staff.read'];
const ASSIGN = 'permission.bundle.assign';
const APPROVE = 'permission.bundle.approve';
const BUNDLE_READ = 'permission.assignable_bundle.read';
const REASON_READ = 'settings.reason.read';
/** A session that may propose and decide (a Senior Ops or a Platform Admin, in the portal's own bundles), and read what both need. */
const ALL = [...READER, ASSIGN, APPROVE, BUNDLE_READ, REASON_READ];
const PROPOSER = [...READER, ASSIGN, BUNDLE_READ, REASON_READ];
const DECIDER = [...READER, APPROVE, BUNDLE_READ];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
/** The signed-in person: the one the session fixture names. */
const ME = '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
const CHANGED = 'This profile changed. Nothing was changed: reload it, then choose again.';
const OTHER_HUB = 'This profile belongs to a hub your account does not work in.';
const HUB_LEAD_ID = 'b0000000-0000-4000-8000-000000000003';
const SECOND_CHANGE = 'e1000000-0000-4000-8000-000000000002';
const NOTE_PLANTED = 'A note the API never returns: SECRET-NOTE-7f3a';
/** What a later read of the profile has that the first had not, so that the page can be seen to hold it. */
const MOVED_PHONE = '+233200000042';

const PROPOSE_BUTTON = 'Propose a new role';
const APPROVE_BUTTON = 'Approve change';
const REFUSE_BUTTON = 'Refuse change';
const OWN = 'You can’t propose or decide a change to your own role.';
const PLATFORM_ADMIN = 'A Platform Admin decides this change.';
const PROPOSER_LINE =
  'You proposed this change. Another officer decides it, unless you are a Platform Admin.';
const SIGNS_OUT =
  'Approving it signs Kofi Boateng out of every session, and they sign in again with the new role. Refusing it changes nothing.';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

/** The three roles of these tests: the one in force (ordinary), a privileged one, and another ordinary one. */
const ROLES = () =>
  json(200, {
    items: [
      bundleFixture(),
      bundleFixture({
        id: PRIVILEGED_BUNDLE_ID,
        name: 'Senior Ops',
        requires_platform_admin_approval: true,
      }),
      bundleFixture({ id: HUB_LEAD_ID, name: 'Hub Lead' }),
    ],
  });

/** The reasons of a change of role, the domain's own: one asks for a note. */
const REASONS_ANSWER = () =>
  json(200, [
    reasonFixture({
      code: 'ROLE_CHANGE',
      domain: 'BUNDLE_CHANGE',
      label: 'Role change',
      permittedOperations: [{ operationId: 'proposeBundleChange', branch: null }],
    }),
    reasonFixture({
      code: 'ACCESS_REDUCTION',
      domain: 'BUNDLE_CHANGE',
      label: 'Access reduction',
      requiresNote: true,
      permittedOperations: [{ operationId: 'proposeBundleChange', branch: null }],
    }),
  ]);

const recordOf = (
  status: StaffStatus = 'ACTIVE',
  overrides: Parameters<typeof staffIdentityFixture>[0] = {},
) => staffIdentityFixture({ status, ...overrides });

/** Opens the record at an address, as a session that holds the keys, signed in as `principalId`. */
function openFor(
  address: string,
  keys: readonly string[],
  record: unknown,
  handlers: Record<string, Handler> = {},
  principalId = ME,
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        principal_id: principalId,
        authorized_hubs: [{ id: HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [`GET /staff-identities/${address}`]: () => json(200, record, etag('v1')),
        [BUNDLES_READ]: ROLES,
        [REASONS]: REASONS_ANSWER,
        ...handlers,
      },
    ),
  );
  return renderApp(`/admin/staff/${address}`);
}

const open = (
  keys: readonly string[] = ALL,
  history: readonly unknown[] = [],
  handlers: Record<string, Handler> = {},
  record: unknown = recordOf('ACTIVE'),
) =>
  openFor(STAFF_ID, keys, record, { [HISTORY]: () => bundleChangesAnswer(history), ...handlers });

const panel = () => screen.findByRole('region', { name: 'Authority' });
/** The panel once its history has been read: its acts are drawn with it. */
async function settled(): Promise<HTMLElement> {
  const region = await panel();
  await within(region).findByRole('heading', { name: 'History' });
  return region;
}
const dialog = () => screen.findByRole('alertdialog');
const posts = (route: string) =>
  api.requests.filter(
    (request) =>
      request.method === 'POST' &&
      `POST ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const readsOf = (route: string) =>
  api.requests.filter(
    (request) =>
      request.method === 'GET' &&
      `GET ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const bodyOf = async (request: Request | undefined): Promise<Record<string, unknown>> => {
  if (request === undefined) throw new Error('nothing was sent');
  return (await request.clone().json()) as Record<string, unknown>;
};

/** The names of the acts of the panel, in the order they are drawn (not the *Try again* of a read). */
const actsOf = (region: HTMLElement): string[] =>
  within(region)
    .queryAllByRole('button')
    .map((button) => button.textContent)
    .filter((name) => name !== 'Try again');

/** The text of a fact of a region, by its label. */
function factIn(region: HTMLElement, label: string): string | null {
  const term = [...region.querySelectorAll('dt')].find((each) => each.textContent === label);
  return term?.nextElementSibling?.textContent ?? null;
}

const at = (instant: string): string => formatInstant(instant) ?? '';

describe('the Authority panel: what it shows', () => {
  // Break caught: the role told by its id, or not at all to a reader who can read the roles; a person with no change yet told as nothing at all.
  it('names the role the person holds now, and says in words that no change was ever proposed', async () => {
    open(DECIDER);
    const region = await settled();

    expect(factIn(region, 'Role now')).toBe('Ops Staff');
    expect(
      within(region).getByText('No change of role has been proposed for Kofi Boateng.'),
    ).toBeVisible();
    expect(region.textContent).not.toContain(BUNDLE_ID);
    expect(actsOf(region)).toEqual([]);
  });

  // Break caught: a reader who cannot read the roles shown "Another role" or an id, where the history already named the role.
  it('names the role from the history for a reader who cannot read the roles, and leaves it out when nothing names it', async () => {
    const view = open(READER, [
      decidedChangeFixture({
        to_role_bundle_id: BUNDLE_ID,
        to_role_bundle_name: 'Ops Staff',
        from_role_bundle_id: PRIVILEGED_BUNDLE_ID,
        from_role_bundle_name: 'Senior Ops',
      }),
    ]);
    expect(factIn(await settled(), 'Role now')).toBe('Ops Staff');
    view.unmount();
    api.restore();

    open(READER);
    const region = await settled();
    expect(factIn(region, 'Role now')).toBeNull();
    expect(region.textContent).not.toMatch(/Another role/);
    expect(region.textContent).not.toContain(BUNDLE_ID);
  });

  // Break caught (AC-STAFFADM-23): the open change drawn without what it changes, why, who asked, or what approving it does to the person.
  it('shows the change awaiting a decision: from what to what, the reason, who proposed it and when, and that approving it signs the person out', async () => {
    open(READER, [bundleChangeFixture()]);
    const region = await settled();

    const waiting = within(region).getByRole('heading', { name: 'Awaiting a decision' });
    expect(waiting).toBeVisible();
    expect(factIn(region, 'Change')).toBe('From Ops Staff to Senior Ops');
    expect(factIn(region, 'Reason')).toBe('Role change');
    expect(factIn(region, 'Proposed by')).toBe(`Abena Owusu, ${at('2026-12-01T09:30:00.000Z')}`);
    expect(within(region).getByText(SIGNS_OUT)).toBeVisible();
    // A reader who holds neither key is offered nothing and told nothing of what is withheld.
    expect(actsOf(region)).toEqual([]);
    expect(within(region).queryByText(OWN)).toBeNull();
  });

  // Break caught (AC-STAFFADM-20): the Platform Admin's decision said by a bundle's name, or not said where only the bundle in force is privileged.
  it.each([
    ['the bundle proposed', bundleChangeFixture(), true],
    [
      'the bundle in force',
      bundleChangeFixture({
        from_role_bundle_id: PRIVILEGED_BUNDLE_ID,
        from_role_bundle_name: 'Senior Ops',
        to_role_bundle_id: HUB_LEAD_ID,
        to_role_bundle_name: 'Hub Lead',
      }),
      true,
    ],
    [
      'neither bundle',
      bundleChangeFixture({ to_role_bundle_id: HUB_LEAD_ID, to_role_bundle_name: 'Hub Lead' }),
      false,
    ],
  ] as const)(
    'says a Platform Admin decides it where %s is privileged: %s',
    async (_label, change, said) => {
      open(DECIDER, [change]);
      const region = await settled();

      expect(within(region).queryByText(PLATFORM_ADMIN) !== null).toBe(said);
    },
  );

  // Break caught (AC-STAFFADM-23): a history out of order, a state in the API's words, a decider drawn for a change nobody decided, or a note drawn that the API never returns.
  it('lists every change newest first, with its state in words, both roles, the reason, the proposer and the decider, and never a note', async () => {
    const changes = [
      { ...bundleChangeFixture({ id: SECOND_CHANGE }), note: NOTE_PLANTED },
      {
        ...decidedChangeFixture({
          state: 'REJECTED',
          to_role_bundle_id: HUB_LEAD_ID,
          to_role_bundle_name: 'Hub Lead',
          reason_label: 'Assignment correction',
          proposed_at: '2026-11-20T08:00:00.000Z',
          decided_at: '2026-11-21T10:15:00.000Z',
        }),
        note: NOTE_PLANTED,
        decision_note: NOTE_PLANTED,
      },
    ];
    open(READER, changes);
    const region = await settled();

    const list = within(region).getByRole('list', {
      name: 'Changes of role for Kofi Boateng, newest first',
    });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Awaiting a decision');
    expect(items[0]).toHaveTextContent('From Ops Staff to Senior Ops');
    expect(items[0]).toHaveTextContent(`Abena Owusu, ${at('2026-12-01T09:30:00.000Z')}`);
    expect(items[0]).not.toHaveTextContent('Decided by');
    expect(items[1]).toHaveTextContent('Refused');
    expect(items[1]).toHaveTextContent('From Ops Staff to Hub Lead');
    expect(items[1]).toHaveTextContent('Assignment correction');
    expect(items[1]).toHaveTextContent(`Yaw Asante, ${at('2026-11-21T10:15:00.000Z')}`);
    expect(document.body.textContent).not.toContain('SECRET-NOTE');
    expect(document.body.textContent).not.toMatch(/PROPOSED|REJECTED|ROLE_CHANGE/);
  });

  // Break caught (surfaces/ops-portal.md section 8): a history that failed read as a person with no change, or offering acts on what was not read.
  it('tells a history that could not be read as a failure with Try again, never as an empty history, and offers no act until it is read', async () => {
    let reading = 0;
    const view = open(ALL, [], {
      [HISTORY]: () => {
        reading += 1;
        return reading === 1 ? refusal(500, 'INTERNAL') : bundleChangesAnswer([]);
      },
    });
    const region = await panel();

    expect(
      await within(region).findByText('The changes of role could not be loaded.'),
    ).toBeVisible();
    expect(within(region).queryByText(/No change of role has been proposed/)).toBeNull();
    expect(actsOf(region)).toEqual([]);
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);

    await view.user.click(within(region).getByRole('button', { name: 'Try again' }));
    expect(await within(region).findByText(/No change of role has been proposed/)).toBeVisible();
    expect(actsOf(region)).toEqual([PROPOSE_BUTTON]);
  });

  it('has no WCAG 2.2 A or AA violation with a change awaiting a decision and its acts', async () => {
    const view = open(ALL, [bundleChangeFixture(), decidedChangeFixture({ id: SECOND_CHANGE })]);
    await settled();
    expect(await wcagViolations(view.container)).toEqual([]);
  });
});

describe('the Authority panel: the acts a session is offered', () => {
  // Break caught (the session lists keys, and a screen names none): an act offered to a session without its key, a proposal beside an open change (the table holds one), or a decision with none.
  it.each([
    ['a holder of both keys, with no change open', ALL, [], [PROPOSE_BUTTON]],
    [
      'a holder of both keys, with a change open',
      ALL,
      [bundleChangeFixture()],
      [APPROVE_BUTTON, REFUSE_BUTTON],
    ],
    [
      'a holder of the proposing key alone, with a change open',
      PROPOSER,
      [bundleChangeFixture()],
      [],
    ],
    ['a holder of the deciding key alone, with no change open', DECIDER, [], []],
    [
      'a holder of the deciding key alone, with a change open',
      DECIDER,
      [bundleChangeFixture()],
      [APPROVE_BUTTON, REFUSE_BUTTON],
    ],
    [
      'a holder of the proposing key who cannot read the roles',
      [...READER, ASSIGN, REASON_READ],
      [],
      [],
    ],
    ['a reader who holds neither key', READER, [bundleChangeFixture()], []],
  ] as const)('offers %s: %j', async (_label, keys, history, names) => {
    open(keys, history);
    expect(actsOf(await settled())).toEqual([...names]);
  });

  // Break caught (state-machines.md section 28): an act offered for a person who is not active, which the server refuses.
  it.each(['PENDING_APPROVAL', 'SUSPENDED', 'REJECTED', 'OFFBOARDED'] as const)(
    'offers no act for a person who is %s, and says a role is changed only while the person is active',
    async (status) => {
      open(ALL, [bundleChangeFixture()], {}, recordOf(status));
      const region = await settled();

      expect(actsOf(region)).toEqual([]);
      expect(
        within(region).getByText('A role can be changed only while the person is active.'),
      ).toBeVisible();
    },
  );

  // Break caught (D-09-21, `act_on_oneself`): a change of one's own role offered, which the server refuses (a Platform Admin included) after the officer has chosen it.
  it('offers neither act on the signed-in person’s own record, and says why in one line to a holder of a key', async () => {
    openFor(ME, ALL, recordOf('ACTIVE', { id: ME }), {
      [`GET /staff-identities/${ME}/bundle-changes`]: () =>
        bundleChangesAnswer([bundleChangeFixture({ staff_identity_id: ME })]),
    });
    const region = await settled();

    expect(actsOf(region)).toEqual([]);
    expect(within(region).getByText(OWN)).toBeVisible();
    expect(posts(DECIDE)).toEqual([]);
  });

  it('says nothing of one’s own record to a reader who holds neither key', async () => {
    openFor(ME, READER, recordOf('ACTIVE', { id: ME }));
    const region = await settled();
    expect(within(region).queryByText(OWN)).toBeNull();
  });

  // Break caught: the proposer told nothing, or refused the buttons the server may accept (a Platform Admin decides what they proposed for another person).
  it('tells the proposer of the open change that another officer decides it, and offers the decision all the same', async () => {
    open(ALL, [bundleChangeFixture({ proposed_by: ME, proposed_by_name: 'Synthetic Officer' })]);
    const region = await settled();

    expect(within(region).getByText(PROPOSER_LINE)).toBeVisible();
    expect(actsOf(region)).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
  });

  it('says nothing of the proposer to another officer', async () => {
    open(ALL, [bundleChangeFixture()]);
    expect(within(await settled()).queryByText(PROPOSER_LINE)).toBeNull();
  });
});

describe('propose a new role', () => {
  async function begin(handlers: Record<string, Handler> = {}, history: readonly unknown[] = []) {
    const view = open(ALL, history, handlers);
    await view.user.click(within(await settled()).getByRole('button', { name: PROPOSE_BUTTON }));
    return { view, confirm: await dialog() };
  }
  const roleOf = (confirm: HTMLElement) =>
    within(confirm).getByRole('combobox', { name: /New role/ });
  const reasonOf = (confirm: HTMLElement) =>
    within(confirm).getByRole('combobox', { name: /Reason/ });
  const noteOf = (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Note/ });

  // Break caught (the SLICE-009 findings, item 5, the Product Owner's ruling of 7 December 2026): the whole history drawn again on every key typed in the dialog, which a long history makes slow.
  it('does not draw the history again while a note is typed', async () => {
    const history = Array.from({ length: 3 }, () =>
      decidedChangeFixture({ id: crypto.randomUUID() }),
    );
    const { view, confirm } = await begin({}, history);
    const drawn = vi.mocked(formatInstant).mock.calls.length;

    await view.user.type(noteOf(confirm), 'Takes on the hub');

    expect(noteOf(confirm)).toHaveValue('Takes on the hub');
    expect(vi.mocked(formatInstant).mock.calls.length).toBe(drawn);
  });

  // Break caught: the role in force offered as a new one (the server refuses it), a privileged role not marked, a reason from another domain, or a choice made for the officer.
  it('offers every assignable role but the one in force, marks the ones a Platform Admin decides, and reads the reasons of a change of role', async () => {
    const { confirm } = await begin();

    expect(within(confirm).getByText('Propose a new role for Kofi Boateng?')).toBeVisible();
    expect(factIn(confirm, 'Role now')).toBe('Ops Staff');
    expect(
      within(roleOf(confirm))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose the new role', 'Senior Ops (a Platform Admin decides)', 'Hub Lead']);
    expect(roleOf(confirm)).toHaveValue('');
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    expect(
      within(reasonOf(confirm))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose a reason', 'Role change', 'Access reduction']);
    const [read] = readsOf(REASONS);
    expect(new URL(read?.url ?? '').searchParams.get('operation')).toBe('proposeBundleChange');
    expect(new URL(read?.url ?? '').searchParams.has('branch')).toBe(false);
    expect(noteOf(confirm)).toHaveValue('');
    expect(
      within(confirm).getByText(
        'Proposing changes nothing yet: Kofi Boateng keeps their role and stays signed in until the change is approved. Approving it signs them out of every session.',
      ),
    ).toBeVisible();
  });

  it('says a Platform Admin decides the change once a privileged role is chosen', async () => {
    const { view, confirm } = await begin();
    expect(within(confirm).queryByText(PLATFORM_ADMIN)).toBeNull();
    await view.user.selectOptions(roleOf(confirm), PRIVILEGED_BUNDLE_ID);
    expect(within(confirm).getByText(PLATFORM_ADMIN)).toBeVisible();
    await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
    expect(within(confirm).queryByText(PLATFORM_ADMIN)).toBeNull();
  });

  // Break caught: a proposal sent with no role or no reason, so that the server is asked what a screen could tell at the field.
  it('asks for the role and the reason at their fields before anything is sent, and for a note where the reason needs one', async () => {
    const { view, confirm } = await begin();
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));

    expect(await within(confirm).findByText('Choose the new role.')).toBeVisible();
    expect(within(confirm).getByText('Choose a reason for the change.')).toBeVisible();
    expect(roleOf(confirm)).toHaveFocus();

    await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
    await view.user.selectOptions(reasonOf(confirm), 'ACCESS_REDUCTION');
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));
    expect(await within(confirm).findByText('Enter a note for this reason.')).toBeVisible();
    expect(posts(PROPOSE)).toEqual([]);
  });

  // Break caught (AC-STAFFADM-16/17): a proposal that names the bundle it changes from, sends a key, or is sent on another version than the one read; or one told as a change made.
  it('sends the role, the reason and the note under the version read, with no key and no origin, and reads the record and the history again', async () => {
    let historyReads = 0;
    const { view, confirm } = await begin({
      [HISTORY]: () => {
        historyReads += 1;
        return bundleChangesAnswer(
          historyReads === 1
            ? []
            : [
                bundleChangeFixture({
                  to_role_bundle_id: HUB_LEAD_ID,
                  to_role_bundle_name: 'Hub Lead',
                }),
              ],
        );
      },
      [PROPOSE]: () =>
        json(
          200,
          bundleChangeFixture({ to_role_bundle_id: HUB_LEAD_ID, to_role_bundle_name: 'Hub Lead' }),
        ),
    });
    await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');
    await view.user.type(noteOf(confirm), '  Runs the hub now  ');
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));

    expect(
      await screen.findByText(
        'A change of role to Hub Lead is proposed for Kofi Boateng. Nothing changes until it is approved.',
      ),
    ).toBeVisible();
    const [sent] = posts(PROPOSE);
    expect(sent?.headers.get('If-Match')).toBe('"v1"');
    expect(sent?.headers.has('Idempotency-Key')).toBe(false);
    expect(await bodyOf(sent)).toEqual({
      to_role_bundle_id: HUB_LEAD_ID,
      reason_code: 'ROLE_CHANGE',
      note: 'Runs the hub now',
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // The record and the history are read again: the change now awaits a decision, and the proposal is not offered beside it.
    await waitFor(() => {
      expect(historyReads).toBe(2);
    });
    const region = await panel();
    expect(
      await within(region).findByText('From Ops Staff to Hub Lead', { selector: 'dd' }),
    ).toBeVisible();
    expect(actsOf(region)).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
    expect(readsOf(RECORD).length).toBe(2);
  });

  // Break caught (the external review, finding 3): a proposal sent on the version the page holds when it is confirmed and not the one the officer reviewed, once the profile is read again beneath the open dialog. The panel holds the version with the dialog (`Opened.version`); this keeps it so.
  it('is sent on the version that was on screen when its dialog was opened, and never the one the page read beneath it', async () => {
    let reading = 0;
    const { view, confirm } = await begin({
      [RECORD]: () => {
        reading += 1;
        return reading === 1
          ? json(200, recordOf('ACTIVE'), etag('v1'))
          : json(200, recordOf('ACTIVE', { phone: MOVED_PHONE }), etag('v2'));
      },
      // The server is at "v2" by then: it takes a proposal on that version, and refuses any other as the conflict it is.
      [PROPOSE]: (request) =>
        request.headers.get('If-Match') === '"v2"'
          ? json(
              200,
              bundleChangeFixture({
                to_role_bundle_id: HUB_LEAD_ID,
                to_role_bundle_name: 'Hub Lead',
              }),
            )
          : refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');

    // The profile is read again beneath the open dialog, and the page now holds "v2".
    await view.queryClient.refetchQueries({ queryKey: ['staff', 'identity', STAFF_ID] });
    expect(await screen.findByText(MOVED_PHONE)).toBeVisible();
    expect(reading).toBe(2);
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));

    await waitFor(() => {
      expect(posts(PROPOSE)).toHaveLength(1);
    });
    expect(posts(PROPOSE)[0]?.headers.get('If-Match')).toBe('"v1"');
    expect(await within(confirm).findByText(CHANGED)).toBeVisible();
    expect(posts(PROPOSE)).toHaveLength(1);
  });

  // Break caught: a history whose re-read failed, kept on the screen as it was, taken for the person's history now, so that a second proposal is offered beside the one just made.
  it('offers nothing on a history whose re-read failed after a proposal, and says so with Try again', async () => {
    let historyReads = 0;
    const { view, confirm } = await begin({
      [HISTORY]: () => {
        historyReads += 1;
        return historyReads === 1 ? bundleChangesAnswer([]) : refusal(500, 'INTERNAL');
      },
      [PROPOSE]: () => json(200, bundleChangeFixture()),
    });
    await view.user.selectOptions(roleOf(confirm), PRIVILEGED_BUNDLE_ID);
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));
    await screen.findByText(/is proposed for Kofi Boateng/);
    await waitFor(() => {
      expect(historyReads).toBe(2);
    });

    const region = await panel();
    expect(await within(region).findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(actsOf(region)).toEqual([]);
    expect(posts(PROPOSE)).toHaveLength(1);
  });

  it('sends no note when none was written', async () => {
    const { view, confirm } = await begin({
      [PROPOSE]: () => json(200, bundleChangeFixture()),
    });
    await view.user.selectOptions(roleOf(confirm), PRIVILEGED_BUNDLE_ID);
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));

    await screen.findByText(/is proposed for Kofi Boateng/);
    expect(await bodyOf(posts(PROPOSE)[0])).toEqual({
      to_role_bundle_id: PRIVILEGED_BUNDLE_ID,
      reason_code: 'ROLE_CHANGE',
    });
  });

  // Break caught (AC-STAFFADM-22): the role refused by the server told in a banner nobody can connect to the field, or the reason that was retired told nowhere.
  it.each([
    [
      'the role',
      refusal(400, 'VALIDATION_FAILED', {
        violations: [
          { in: 'body', pointer: '/to_role_bundle_id', rule: 'not_the_bundle_in_force' },
        ],
      }),
      'This role can’t be given: it is not one that can be assigned, or it is the role the person holds now. Choose another.',
      /New role/,
    ],
    [
      'the reason',
      refusal(422, 'REASON_NOT_ACTIVE'),
      'That reason can’t be used any more. Choose another.',
      /Reason/,
    ],
    [
      'the note',
      refusal(400, 'VALIDATION_FAILED', {
        violations: [{ in: 'body', pointer: '/note', rule: 'screening' }],
      }),
      'The note was not accepted. Keep it to one line of at most 1000 characters, with no email address or phone number in it.',
      /Note/,
    ],
  ] as const)(
    'marks %s the server refuses at its field, in words',
    async (_label, answer, words, field) => {
      const { view, confirm } = await begin({ [PROPOSE]: () => answer.clone() });
      await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
      await waitFor(() => {
        expect(reasonOf(confirm)).toBeVisible();
      });
      await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');
      await view.user.type(noteOf(confirm), 'Write to ama@example.test');
      await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));

      const role = field.source === 'Note' ? 'textbox' : 'combobox';
      await waitFor(() => {
        expect(within(confirm).getByRole(role, { name: field })).toHaveAttribute(
          'aria-invalid',
          'true',
        );
      });
      expect((await within(confirm).findAllByText(words)).length).toBeGreaterThan(0);
      expect(noteOf(confirm)).toHaveValue('Write to ama@example.test');
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
      // A refusal at a field is not a profile that moved: nothing says it did.
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    },
  );

  it('reads the reasons again when the one chosen is no longer active', async () => {
    const { view, confirm } = await begin({ [PROPOSE]: () => refusal(422, 'REASON_NOT_ACTIVE') });
    await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));

    await within(confirm).findAllByText('That reason can’t be used any more. Choose another.');
    await waitFor(() => {
      expect(readsOf(REASONS)).toHaveLength(2);
    });
  });
});

describe('approve or refuse the change awaiting a decision', () => {
  async function begin(
    button: string,
    handlers: Record<string, Handler> = {},
    history: readonly unknown[] = [bundleChangeFixture()],
    keys: readonly string[] = ALL,
  ) {
    const view = open(keys, history, handlers);
    await view.user.click(within(await settled()).getByRole('button', { name: button }));
    return { view, confirm: await dialog() };
  }
  const noteOf = (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Note/ });

  // Break caught (D-09-09 (e)): a decision whose dialog does not say exactly what is decided, or an approval that does not say it signs the person out.
  it.each([
    [
      APPROVE_BUTTON,
      'Approve the change of role for Kofi Boateng?',
      'Kofi Boateng gets the role Senior Ops now and is signed out of every session. They sign in again with the new role.',
    ],
    [
      REFUSE_BUTTON,
      'Refuse the change of role for Kofi Boateng?',
      'Refusing changes nothing: Kofi Boateng keeps the role Ops Staff and stays signed in. The proposal stays in the history as refused.',
    ],
  ])(
    'restates the exact change for %s, and what deciding it does',
    async (button, title, consequence) => {
      const { confirm } = await begin(button);

      expect(within(confirm).getByText(title)).toBeVisible();
      expect(factIn(confirm, 'Change')).toBe('From Ops Staff to Senior Ops');
      expect(factIn(confirm, 'Reason')).toBe('Role change');
      expect(factIn(confirm, 'Proposed by')).toBe(`Abena Owusu, ${at('2026-12-01T09:30:00.000Z')}`);
      expect(within(confirm).getByText(consequence)).toBeVisible();
      expect(noteOf(confirm)).toHaveValue('');
    },
  );

  // Break caught (D-09-09 (e)): a decision that names a bundle, names no proposal or another one, sends a key, or is sent on a version other than the one read.
  it.each([
    [
      APPROVE_BUTTON,
      true,
      'Kofi Boateng now has the role Senior Ops and is signed out of every session.',
    ],
    [REFUSE_BUTTON, false, 'The change of role for Kofi Boateng is refused. Nothing changed.'],
  ] as const)(
    '%s sends the change it restates and the decision, under the version read, with no bundle and no key',
    async (button, approved, done) => {
      let historyReads = 0;
      const { view, confirm } = await begin(button, {
        [HISTORY]: () => {
          historyReads += 1;
          return bundleChangesAnswer([
            historyReads === 1
              ? bundleChangeFixture()
              : decidedChangeFixture({ state: approved ? 'APPROVED' : 'REJECTED' }),
          ]);
        },
        [DECIDE]: () =>
          json(200, decidedChangeFixture({ state: approved ? 'APPROVED' : 'REJECTED' })),
      });
      await view.user.type(noteOf(confirm), 'Checked with the hub lead');
      await view.user.click(within(confirm).getByRole('button', { name: button }));

      expect(await screen.findByText(done)).toBeVisible();
      const [sent] = posts(DECIDE);
      expect(sent?.headers.get('If-Match')).toBe('"v1"');
      expect(sent?.headers.has('Idempotency-Key')).toBe(false);
      const body = await bodyOf(sent);
      expect(body).toEqual({
        bundle_change_id: CHANGE_ID,
        approved,
        note: 'Checked with the hub lead',
      });
      expect(Object.keys(body).filter((field) => /role|bundle_id/.test(field))).toEqual([]);
      // The record and the history are read again: the change is decided, and nothing awaits a decision.
      await waitFor(() => {
        expect(historyReads).toBe(2);
      });
      const region = await panel();
      await waitFor(() => {
        expect(within(region).queryByRole('heading', { name: 'Awaiting a decision' })).toBeNull();
      });
      expect(actsOf(region)).toEqual([PROPOSE_BUTTON]);
    },
  );

  // Break caught (D-09-09 (e)): a decision that names the change the page holds now and not the one the officer is looking at, once the history is read again beneath the open dialog (a refetch, an act in another tab). The page does not re-read by itself
  // (`READ_ONCE`), so this makes the re-read happen: the dialog keeps restating, and sending, the very change it was opened on.
  it('names the change it restates even when the history is read again beneath the open dialog, and never the one the page holds now', async () => {
    let historyReads = 0;
    const { view, confirm } = await begin(APPROVE_BUTTON, {
      [HISTORY]: () => {
        historyReads += 1;
        return bundleChangesAnswer([
          historyReads === 1 ? bundleChangeFixture() : bundleChangeFixture({ id: SECOND_CHANGE }),
        ]);
      },
      [DECIDE]: () => json(200, decidedChangeFixture({ state: 'APPROVED' })),
    });
    await view.queryClient.refetchQueries({ queryKey: ['staff', 'bundle-changes', STAFF_ID] });
    await waitFor(() => {
      expect(historyReads).toBe(2);
    });
    expect(factIn(confirm, 'Change')).toBe('From Ops Staff to Senior Ops');
    await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));

    await waitFor(() => {
      expect(posts(DECIDE)).toHaveLength(1);
    });
    expect(await bodyOf(posts(DECIDE)[0])).toEqual({ bundle_change_id: CHANGE_ID, approved: true });
  });

  // Break caught (the external review, finding 3): a decision sent on the version the page holds when it is confirmed and not the one the officer reviewed, once the profile is read again beneath the open dialog. The panel holds the version with the dialog (`Opened.version`); this keeps it so.
  it.each([APPROVE_BUTTON, REFUSE_BUTTON])(
    '%s is sent on the version that was on screen when its dialog was opened, and never the one the page read beneath it',
    async (button) => {
      let reading = 0;
      const { view, confirm } = await begin(button, {
        [RECORD]: () => {
          reading += 1;
          return reading === 1
            ? json(200, recordOf('ACTIVE'), etag('v1'))
            : json(200, recordOf('ACTIVE', { phone: MOVED_PHONE }), etag('v2'));
        },
        // The server is at "v2" by then: it decides on that version, and refuses any other as the conflict it is.
        [DECIDE]: (request) =>
          request.headers.get('If-Match') === '"v2"'
            ? json(200, decidedChangeFixture())
            : refusal(409, 'STATE_CONFLICT'),
      });

      // The profile is read again beneath the open dialog, and the page now holds "v2".
      await view.queryClient.refetchQueries({ queryKey: ['staff', 'identity', STAFF_ID] });
      expect(await screen.findByText(MOVED_PHONE)).toBeVisible();
      expect(reading).toBe(2);
      await view.user.click(within(confirm).getByRole('button', { name: button }));

      await waitFor(() => {
        expect(posts(DECIDE)).toHaveLength(1);
      });
      expect(posts(DECIDE)[0]?.headers.get('If-Match')).toBe('"v1"');
      expect(await within(confirm).findByText(CHANGED)).toBeVisible();
      expect(posts(DECIDE)).toHaveLength(1);
    },
  );

  // Break caught (surfaces/ops-portal.md, the staff record): the refusals of a decision told as one, in another act's words, with a diagnostic, a role or a key.
  it.each([
    ['PERMISSION_DENIED', 403, 'Your account can’t do this.'],
    [
      'INSUFFICIENT_AUTHORITY',
      403,
      'This change involves a role that needs a Platform Admin to decide it.',
    ],
    [
      'SELF_APPROVAL_FORBIDDEN',
      403,
      'You proposed this change, so another officer decides it. Nothing was changed.',
    ],
    ['HUB_SCOPE_VIOLATION', 403, OTHER_HUB],
    ['NOT_FOUND', 404, 'This profile could not be found. It may have been removed.'],
  ] as const)(
    'tells a decision refused as %s in plain words, keeps the note and the dialog, and does not mark the page out of date',
    async (code, status, words) => {
      const { view, confirm } = await begin(APPROVE_BUTTON, {
        [DECIDE]: () => refusal(status, code),
      });
      await view.user.type(noteOf(confirm), 'Checked');
      await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));

      expect(await within(confirm).findByText(words)).toBeVisible();
      expect(screen.getByRole('alertdialog')).toBe(confirm);
      expect(noteOf(confirm)).toHaveValue('Checked');
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
      // The refusal names no role and no key (the dialog restates the change above it, whose roles are the person's, by the names the server gave).
      const told = within(confirm).getByText(words).parentElement?.textContent ?? '';
      expect(told).toContain(words);
      expect(told).not.toMatch(/Ops Staff|Senior Ops|permission|bundle\./);
      expect(screen.queryByText(CHANGED)).toBeNull();

      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
      expect(actsOf(await panel())).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
    },
  );

  // Break caught (D-09-09 (g), D-09-21): a refusal of the platform told as a stale record, so that the officer reloads a profile that did not change, or the banner raised for it.
  it.each([
    [
      'last_platform_admin',
      'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is changed to a role without it.',
    ],
    ['act_on_oneself', 'You can’t do this to your own account.'],
    // The review of 6 December 2026, finding 1 (D-09-22, decided 6 December 2026): the role needs an authenticator the person has not set up; the profile did not change, so the page does not ask the officer to reload it.
    [
      'authenticator_required',
      'This person has no authenticator set up, so they can’t be given a role that needs one. Send them an authenticator link from their profile first. Nothing was changed.',
    ],
  ])(
    'tells a decision refused for the rule %s in its own words, in the dialog, and changes nothing on the page',
    async (rule, words) => {
      const { view, confirm } = await begin(APPROVE_BUTTON, {
        [DECIDE]: () => refusal(409, 'STATE_CONFLICT', { rule }),
      });
      await view.user.type(noteOf(confirm), 'Checked');
      await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));

      expect(await within(confirm).findByText(words)).toBeVisible();
      expect(confirm.textContent).not.toContain(rule);
      expect(noteOf(confirm)).toHaveValue('Checked');
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText(CHANGED)).toBeNull();
      expect(actsOf(await panel())).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
    },
  );

  it('says it is not known whether a decision was done, offers the record and no retry', async () => {
    const { view, confirm } = await begin(APPROVE_BUTTON, {
      [DECIDE]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));

    expect(
      await within(confirm).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    expect(within(confirm).queryByRole('button', { name: 'Try again' })).toBeNull();
    const before = readsOf(HISTORY).length;
    await view.user.click(within(confirm).getByRole('button', { name: 'Check the record' }));
    await waitFor(() => {
      expect(readsOf(HISTORY).length).toBe(before + 1);
    });
    expect(posts(DECIDE)).toHaveLength(1);
  });
});

/**
 * **The owner's requirement**: after a conflict of either act the page is out of date for that profile until a read of it succeeds, **the record and the history both**. Starting a reload, or one that
 * fails, lifts nothing; what was typed stays where the pattern keeps it; nothing is sent again until the officer confirms again, deliberately, on the fresh read.
 */
describe('a profile or a change that moved', () => {
  /** Reads that answer, one after another, what the list says; the last one answers every later read. */
  const sequence = (...answers: (() => Response | Promise<Response>)[]) => {
    let reading = 0;
    return {
      count: () => reading,
      handler: (): Response | Promise<Response> => {
        reading += 1;
        const answer = answers[Math.min(reading, answers.length) - 1];
        if (answer === undefined) throw new Error('no answer');
        return answer();
      },
    };
  };
  const noteOf = (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Note/ });

  /** Decides the open change, is refused with a conflict that declares no rule, and leaves the dialog: the page is out of date. */
  async function conflictOnDecision(view: ReturnType<typeof open>) {
    await view.user.click(within(await settled()).getByRole('button', { name: APPROVE_BUTTON }));
    const confirm = await dialog();
    await view.user.type(noteOf(confirm), 'Checked');
    await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));
    expect(await within(confirm).findByText(CHANGED)).toBeVisible();
    expect(within(confirm).getByRole('button', { name: 'Reload the record' })).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
  }

  // Break caught: the warning lifted when a reload was merely started or failed, so that a decision is offered again on the history the server refused; or the note lost; or a reload that mends sending it again.
  it('keeps every act unavailable through a reload that fails, lifts it only once the record and the history are both read again, keeps the note and sends nothing by itself', async () => {
    const history = sequence(
      () => bundleChangesAnswer([bundleChangeFixture()]),
      () => refusal(500, 'INTERNAL'),
      () => bundleChangesAnswer([bundleChangeFixture()]),
    );
    const decisions = sequence(
      () => refusal(409, 'STATE_CONFLICT'),
      () => json(200, decidedChangeFixture()),
    );
    // The record's version moves on the first reload: a record read with another version is not enough while the history the page draws is the one the server refused.
    const record = sequence(
      () => json(200, recordOf('ACTIVE'), etag('v1')),
      () => json(200, recordOf('ACTIVE'), etag('v2')),
    );
    const view = open(ALL, [], {
      [RECORD]: record.handler,
      [HISTORY]: history.handler,
      [DECIDE]: decisions.handler,
    });
    await conflictOnDecision(view);

    // The page says so, in the banner with Reload; nothing is offered on what was not read again.
    expect(await screen.findByText(CHANGED)).toBeVisible();
    expect(actsOf(await panel())).toEqual([]);

    // A reload whose history fails: the record was read, the history was not, and the warning stays.
    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(history.count()).toBe(2);
    });
    const region = await panel();
    expect(await within(region).findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.getByText(CHANGED)).toBeVisible();
    expect(actsOf(region)).toEqual([]);
    expect(posts(DECIDE)).toHaveLength(1);

    // The reload that mends: both are read, the warning goes, and the decision is offered again on the fresh read.
    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(history.count()).toBe(3);
    });
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(actsOf(await panel())).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
    expect(posts(DECIDE)).toHaveLength(1);

    // The note typed is there to be read, and the officer confirms again on purpose.
    await view.user.click(within(await panel()).getByRole('button', { name: APPROVE_BUTTON }));
    const again = await dialog();
    expect(noteOf(again)).toHaveValue('Checked');
    expect(posts(DECIDE)).toHaveLength(1);
    await view.user.click(within(again).getByRole('button', { name: APPROVE_BUTTON }));
    await screen.findByText(/now has the role Senior Ops/);
    expect(posts(DECIDE)).toHaveLength(2);
    // Sent on the version of the fresh read, and naming the change the officer is looking at.
    expect(posts(DECIDE)[1]?.headers.get('If-Match')).toBe('"v2"');
    expect(await bodyOf(posts(DECIDE)[1])).toEqual({
      bundle_change_id: CHANGE_ID,
      approved: true,
      note: 'Checked',
    });
  });

  // Break caught: the warning lifted by a record read alone, while the history the page draws is the one the server refused.
  it('keeps the warning through a reload whose record fails, even when the history is read', async () => {
    const record = sequence(
      () => json(200, recordOf('ACTIVE'), etag('v1')),
      () => refusal(500, 'INTERNAL'),
      () => json(200, recordOf('ACTIVE'), etag('v1')),
    );
    const view = open(ALL, [bundleChangeFixture()], {
      [RECORD]: record.handler,
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await conflictOnDecision(view);

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(record.count()).toBe(2);
    });
    await waitFor(() => {
      expect(readsOf(HISTORY).length).toBe(2);
    });
    expect(screen.getByText(CHANGED)).toBeVisible();
    expect(actsOf(await panel())).toEqual([]);

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(actsOf(await panel())).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
  });

  // Break caught: the warning lifted the moment a reload is started.
  it('lifts nothing while a reload is on its way', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const history = sequence(
      () => bundleChangesAnswer([bundleChangeFixture()]),
      () => gate,
    );
    const view = open(ALL, [], {
      [HISTORY]: history.handler,
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await conflictOnDecision(view);

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(history.count()).toBe(2);
    });
    expect(screen.getByText(CHANGED)).toBeVisible();
    expect(actsOf(await panel())).toEqual([]);

    release(bundleChangesAnswer([bundleChangeFixture()]));
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
  });

  // Break caught (D-09-09 (e)): after a proposal was replaced, a decision that names the old one, is sent on the old version, or restates what the officer no longer sees.
  it('shows the new open change after a reload, and a decision names the new one on the fresh version', async () => {
    const replaced = bundleChangeFixture({
      id: SECOND_CHANGE,
      to_role_bundle_id: HUB_LEAD_ID,
      to_role_bundle_name: 'Hub Lead',
      proposed_by_name: 'Kwame Mensah',
      proposed_at: '2026-12-03T11:00:00.000Z',
    });
    const history = sequence(
      () => bundleChangesAnswer([bundleChangeFixture()]),
      () => bundleChangesAnswer([replaced, decidedChangeFixture({ state: 'REJECTED' })]),
    );
    const record = sequence(
      () => json(200, recordOf('ACTIVE'), etag('v1')),
      () => json(200, recordOf('ACTIVE'), etag('v2')),
    );
    const decisions = sequence(
      () => refusal(409, 'STATE_CONFLICT'),
      () =>
        json(
          200,
          decidedChangeFixture({
            id: SECOND_CHANGE,
            to_role_bundle_id: HUB_LEAD_ID,
            to_role_bundle_name: 'Hub Lead',
          }),
        ),
    );
    const view = open(ALL, [], {
      [RECORD]: record.handler,
      [HISTORY]: history.handler,
      [DECIDE]: decisions.handler,
    });
    await conflictOnDecision(view);
    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });

    const region = await panel();
    expect(factIn(region, 'Change')).toBe('From Ops Staff to Hub Lead');
    expect(factIn(region, 'Proposed by')).toBe(`Kwame Mensah, ${at('2026-12-03T11:00:00.000Z')}`);
    await view.user.click(within(region).getByRole('button', { name: APPROVE_BUTTON }));
    const again = await dialog();
    expect(factIn(again, 'Change')).toBe('From Ops Staff to Hub Lead');
    expect(posts(DECIDE)).toHaveLength(1);
    await view.user.click(within(again).getByRole('button', { name: APPROVE_BUTTON }));

    await screen.findByText(/now has the role Hub Lead/);
    const second = posts(DECIDE)[1];
    expect(second?.headers.get('If-Match')).toBe('"v2"');
    expect(await bodyOf(second)).toEqual({
      bundle_change_id: SECOND_CHANGE,
      approved: true,
      note: 'Checked',
    });
  });

  // Break caught: a decision offered again on a change another officer has already decided.
  it('shows the change decided and offers no decision after a reload, when another officer already decided it', async () => {
    const history = sequence(
      () => bundleChangesAnswer([bundleChangeFixture()]),
      () => bundleChangesAnswer([decidedChangeFixture()]),
    );
    const record = sequence(
      () => json(200, recordOf('ACTIVE'), etag('v1')),
      () => json(200, recordOf('ACTIVE', { role_bundle_id: PRIVILEGED_BUNDLE_ID }), etag('v2')),
    );
    const view = open(DECIDER, [], {
      [RECORD]: record.handler,
      [HISTORY]: history.handler,
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await conflictOnDecision(view);
    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });

    const region = await panel();
    await waitFor(() => {
      expect(factIn(region, 'Role now')).toBe('Senior Ops');
    });
    expect(within(region).queryByRole('heading', { name: 'Awaiting a decision' })).toBeNull();
    expect(actsOf(region)).toEqual([]);
    const [item] = within(region).getAllByRole('listitem');
    expect(item).toHaveTextContent('Approved');
    expect(item).toHaveTextContent(`Yaw Asante, ${at('2026-12-02T14:05:00.000Z')}`);
    expect(posts(DECIDE)).toHaveLength(1);
  });

  // Break caught: a proposal kept after the profile moved with the role chosen on what was read before, or the reason and the note lost with it.
  it('clears the new role and keeps the reason and the note after a proposal met a conflict, and sends on the fresh version', async () => {
    const record = sequence(
      () => json(200, recordOf('ACTIVE'), etag('v1')),
      () => json(200, recordOf('ACTIVE'), etag('v2')),
    );
    const proposals = sequence(
      () => refusal(409, 'STATE_CONFLICT'),
      () =>
        json(
          200,
          bundleChangeFixture({ to_role_bundle_id: HUB_LEAD_ID, to_role_bundle_name: 'Hub Lead' }),
        ),
    );
    const view = open(ALL, [], { [RECORD]: record.handler, [PROPOSE]: proposals.handler });
    await view.user.click(within(await settled()).getByRole('button', { name: PROPOSE_BUTTON }));
    const confirm = await dialog();
    const roleOf = (box: HTMLElement) => within(box).getByRole('combobox', { name: /New role/ });
    const reasonOf = (box: HTMLElement) => within(box).getByRole('combobox', { name: /Reason/ });
    await view.user.selectOptions(roleOf(confirm), HUB_LEAD_ID);
    await waitFor(() => {
      expect(reasonOf(confirm)).toBeVisible();
    });
    await view.user.selectOptions(reasonOf(confirm), 'ROLE_CHANGE');
    await view.user.type(noteOf(confirm), 'Runs the hub');
    await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));
    expect(await within(confirm).findByText(CHANGED)).toBeVisible();

    // Read again from the dialog: it closes, and the page is read again.
    await view.user.click(within(confirm).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await view.user.click(within(await panel()).getByRole('button', { name: PROPOSE_BUTTON }));
    const again = await dialog();
    expect(roleOf(again)).toHaveValue('');
    await waitFor(() => {
      expect(reasonOf(again)).toHaveValue('ROLE_CHANGE');
    });
    expect(noteOf(again)).toHaveValue('Runs the hub');
    expect(posts(PROPOSE)).toHaveLength(1);

    await view.user.selectOptions(roleOf(again), HUB_LEAD_ID);
    await view.user.click(within(again).getByRole('button', { name: 'Propose change' }));
    await screen.findByText(/is proposed for Kofi Boateng/);
    expect(posts(PROPOSE)[1]?.headers.get('If-Match')).toBe('"v2"');
  });

  // Break caught: the two panels of the record out of date one at a time, so that a standing act is offered on a profile whose authority the server has just refused, and the other way round.
  it('makes the Standing panel out of date with the Authority panel, and the other way round', async () => {
    const view = open([...ALL, 'staff.suspension.create'], [bundleChangeFixture()], {
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    const standing = await screen.findByRole('region', { name: 'Standing' });
    expect(
      within(standing)
        .getAllByRole('button')
        .map((each) => each.textContent),
    ).toEqual(['Suspend staff member']);
    await conflictOnDecision(view);

    expect(await screen.findByText(CHANGED)).toBeVisible();
    expect(within(standing).queryAllByRole('button')).toEqual([]);
    view.unmount();
    api.restore();

    // A conflict of the standing makes the authority out of date too.
    const other = open([...ALL, 'staff.suspension.create'], [bundleChangeFixture()], {
      [`POST /staff-identities/${STAFF_ID}/suspend`]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await settled();
    await other.user.click(
      within(await screen.findByRole('region', { name: 'Standing' })).getByRole('button', {
        name: 'Suspend staff member',
      }),
    );
    const suspend = await dialog();
    await other.user.selectOptions(
      within(suspend).getByRole('combobox', { name: /Grounds/ }),
      'SAFETY_VIOLATION',
    );
    await other.user.type(within(suspend).getByRole('textbox', { name: /Reason/ }), 'No helmet');
    await other.user.click(within(suspend).getByRole('button', { name: 'Suspend' }));
    await within(suspend).findByText(CHANGED);
    await other.user.click(within(suspend).getByRole('button', { name: 'Cancel' }));
    expect(actsOf(await panel())).toEqual([]);
  });
});

/**
 * **A long history is a history** (the external review, finding 6). The API lists every proposal of a person and does not page, so the panel draws every one however many there are, and the person's
 * open proposal is found, and decided, wherever it sits in the list: a new proposal could be the 501st. (The portal had a ceiling of its own at 500, which refused the whole answer at 501: no
 * history was drawn, and the proposal that made it so long could not be decided through the panel.) The list is drawn in full, as it always was: it is not paged, and each change of the panel draws
 * every row of it again, which is what these tests spend their time on.
 */
describe('a long history of changes of role', () => {
  const idOf = (position: number): string =>
    `e2000000-0000-4000-8000-${String(position).padStart(12, '0')}`;
  /** `count` changes, newest first, all decided but the one at `position`, when there is one: the person's open change (`CHANGE_ID`). */
  const longHistory = (count: number, position?: number) =>
    Array.from({ length: count }, (_, each) =>
      each === position ? bundleChangeFixture() : decidedChangeFixture({ id: idOf(each) }),
    );
  /** The changes the history draws, one `li` each. */
  const drawn = (region: HTMLElement) => region.querySelectorAll('li.staff-authority__change');
  /** The panel once all `count` changes of its history are drawn. */
  async function drawnPanel(count: number): Promise<HTMLElement> {
    const region = await panel();
    await waitFor(() => {
      expect(drawn(region)).toHaveLength(count);
    });
    return region;
  }
  /** What awaits a decision, apart from the history that also lists it. */
  const waitingIn = (region: HTMLElement): HTMLElement => {
    const waiting = region.querySelector<HTMLElement>('section.staff-authority__open');
    if (waiting === null) throw new Error('no change awaits a decision');
    return waiting;
  };

  // Break caught: a history of 501 refused whole, so that nothing of it is drawn and the open change is neither shown nor decidable.
  it('draws all 501 changes and approves the open one, the 501st, through the panel', async () => {
    const view = open(ALL, longHistory(501, 500), {
      [DECIDE]: () => json(200, decidedChangeFixture({ state: 'APPROVED' })),
    });
    const region = await drawnPanel(501);

    expect(
      within(waitingIn(region)).getByRole('heading', { name: 'Awaiting a decision' }),
    ).toBeVisible();
    expect(factIn(waitingIn(region), 'Change')).toBe('From Ops Staff to Senior Ops');
    expect(actsOf(region)).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);

    await view.user.click(within(region).getByRole('button', { name: APPROVE_BUTTON }));
    const confirm = await dialog();
    expect(factIn(confirm, 'Change')).toBe('From Ops Staff to Senior Ops');
    await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));

    expect(await screen.findByText(/now has the role Senior Ops/)).toBeVisible();
    expect(await bodyOf(posts(DECIDE)[0])).toEqual({ bundle_change_id: CHANGE_ID, approved: true });
  });

  it('refuses the open change, the 501st, through the panel, naming it', async () => {
    const view = open(ALL, longHistory(501, 500), {
      [DECIDE]: () => json(200, decidedChangeFixture({ state: 'REJECTED' })),
    });
    const region = await drawnPanel(501);

    await view.user.click(within(region).getByRole('button', { name: REFUSE_BUTTON }));
    await view.user.click(within(await dialog()).getByRole('button', { name: REFUSE_BUTTON }));

    expect(
      await screen.findByText('The change of role for Kofi Boateng is refused. Nothing changed.'),
    ).toBeVisible();
    expect(await bodyOf(posts(DECIDE)[0])).toEqual({
      bundle_change_id: CHANGE_ID,
      approved: false,
    });
  });

  // Break caught (the reviewer's case): the proposal that makes the history 501 long refused with it, so that the officer who proposed it, or another, finds the history gone and no way to decide it.
  it('shows the proposal that makes the history 501 long once the history is read again, and offers its decision in the place of a new proposal', async () => {
    let reading = 0;
    const decided = longHistory(500);
    const view = open(ALL, [], {
      [HISTORY]: () => {
        reading += 1;
        return bundleChangesAnswer(reading === 1 ? decided : [bundleChangeFixture(), ...decided]);
      },
    });
    const before = await drawnPanel(500);
    expect(actsOf(before)).toEqual([PROPOSE_BUTTON]);

    await view.queryClient.refetchQueries({ queryKey: ['staff', 'bundle-changes', STAFF_ID] });

    const after = await drawnPanel(501);
    expect(reading).toBe(2);
    expect(
      within(waitingIn(after)).getByRole('heading', { name: 'Awaiting a decision' }),
    ).toBeVisible();
    expect(factIn(waitingIn(after), 'Change')).toBe('From Ops Staff to Senior Ops');
    expect(actsOf(after)).toEqual([APPROVE_BUTTON, REFUSE_BUTTON]);
  });
});

describeInterfaceStates('A person’s authority', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      open(ALL, [], { [HISTORY]: () => gate });
      const region = await panel();
      expect(await within(region).findByText('Loading the changes of role…')).toBeInTheDocument();
      // Nothing is offered while the history is read: an act is offered on what was read.
      expect(actsOf(region)).toEqual([]);
      release(bundleChangesAnswer([]));
      expect(await within(region).findByRole('button', { name: PROPOSE_BUTTON })).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open(READER);
      expect(
        within(await settled()).getByText('No change of role has been proposed for Kofi Boateng.'),
      ).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const view = open(ALL);
      await view.user.click(within(await settled()).getByRole('button', { name: PROPOSE_BUTTON }));
      const confirm = await dialog();
      await view.user.click(within(confirm).getByRole('button', { name: 'Propose change' }));
      expect(await within(confirm).findByText('Choose the new role.')).toBeVisible();
      expect(posts(PROPOSE)).toEqual([]);
    },
  },
  error: {
    test: async () => {
      open(ALL, [], { [HISTORY]: () => refusal(500, 'INTERNAL') });
      const region = await panel();
      expect(
        await within(region).findByText('The changes of role could not be loaded.'),
      ).toBeVisible();
      expect(actsOf(region)).toEqual([]);
    },
  },
  retry: {
    test: async () => {
      let reading = 0;
      const view = open(READER, [], {
        [HISTORY]: () => {
          reading += 1;
          return reading === 1 ? refusal(500, 'INTERNAL') : bundleChangesAnswer([]);
        },
      });
      const region = await panel();
      await view.user.click(await within(region).findByRole('button', { name: 'Try again' }));
      expect(await within(region).findByText(/No change of role has been proposed/)).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const view = open(ALL, [bundleChangeFixture()], {
        [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await view.user.click(within(await settled()).getByRole('button', { name: APPROVE_BUTTON }));
      const confirm = await dialog();
      await view.user.click(within(confirm).getByRole('button', { name: APPROVE_BUTTON }));
      expect(await within(confirm).findByText(CHANGED)).toBeVisible();
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(await screen.findByRole('button', { name: 'Reload' })).toBeVisible();
      expect(actsOf(await panel())).toEqual([]);
    },
  },
  success: {
    test: async () => {
      const view = open(ALL, [bundleChangeFixture()], {
        [DECIDE]: () => json(200, decidedChangeFixture({ state: 'REJECTED' })),
      });
      await view.user.click(within(await settled()).getByRole('button', { name: REFUSE_BUTTON }));
      const confirm = await dialog();
      await view.user.click(within(confirm).getByRole('button', { name: REFUSE_BUTTON }));
      const news = await screen.findByText(
        'The change of role for Kofi Boateng is refused. Nothing changed.',
      );
      expect(news).toBeVisible();
      await waitFor(() => {
        expect(document.activeElement?.contains(news)).toBe(true);
      });
    },
  },
  'permission-restricted': {
    test: async () => {
      open(READER, [bundleChangeFixture()]);
      const region = await settled();
      expect(actsOf(region)).toEqual([]);
      // The reader is told the change and nothing of what is withheld; a key is never drawn (the render fails on one).
      expect(region.textContent).not.toMatch(/can’t|permission/);
    },
  },
});
