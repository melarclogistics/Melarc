import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { StaffStatus } from '../../../platform/staff/staff-shape';
import { STAFF_STATUSES } from '../../../platform/staff/staff-shape';
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { renderApp } from '../../../test-support/render-app';
import { renderWithProviders } from '../../../test-support/render-providers';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import {
  HUB_ID,
  OTHER_STAFF_ID,
  STAFF_ID,
  staffIdentityFixture,
} from '../../../test-support/staff-fixture';
import { StaffStandingPanel } from './StaffStandingPanel';

/**
 * The *Standing* panel of `/admin/staff/{id}` (`getStaffIdentity`, `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`; SLICE-009, Milestone C, S9.24). It is drawn for every
 * reader of the record: the status in words and one sentence of what the status does and does not change. The three acts are offered only to the holder of each one's key, only from the statuses each
 * starts from, never on the signed-in person's own record (one line says so) and not while the page is out of date; each is a dialog that says what it does and leaves, sends the version read
 * (`If-Match`, exactly as read) with no key, and says once it is done what it recorded and never more. **The words were approved on 6 December 2026 (D-09-17)**: the sentences here are the screen's own.
 */
const RECORD = `GET /staff-identities/${STAFF_ID}`;
const ACT = (name: string) => `POST /staff-identities/${STAFF_ID}/${name}`;
const SUSPEND = ACT('suspend');
const REACTIVATE = ACT('reactivate');
const OFFBOARD = ACT('offboard');

const READER = ['staff.read'];
const CREATE_SUSPENSION = 'staff.suspension.create';
const LIFT_SUSPENSION = 'staff.suspension.lift';
const OFFBOARD_KEY = 'staff.identity.offboard';
/** A session that holds all three keys of the standing (a Senior Ops or a Platform Admin, in the portal's own bundles). */
const ALL = [...READER, CREATE_SUSPENSION, LIFT_SUSPENSION, OFFBOARD_KEY];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;
/** The signed-in person: the one the session fixture names. A profile is the person's own when it has this identifier. */
const ME = '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
const CHANGED = 'This profile changed. Nothing was changed: reload it, then choose again.';
/** What an offboarding that did not complete because the profile changed says (the Product Owner's words of 5 December 2026). */
const OFFBOARD_NOT_COMPLETED =
  'Offboarding was not completed. Reload the profile and confirm again.';
const OTHER_HUB = 'This profile belongs to a hub your account does not work in.';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

/** The record of a person in a status. The version is the test's, `v1` unless it says. */
const recordOf = (
  status: StaffStatus,
  overrides: Parameters<typeof staffIdentityFixture>[0] = {},
) => staffIdentityFixture({ status, ...overrides });

/** Opens the record at an address, as a session that holds the keys, signed in as the person `principalId` is. */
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
      { [`GET /staff-identities/${address}`]: () => json(200, record, etag('v1')), ...handlers },
    ),
  );
  return renderApp(`/admin/staff/${address}`);
}

const open = (
  keys: readonly string[] = ALL,
  record: unknown = recordOf('ACTIVE'),
  handlers: Record<string, Handler> = {},
) => openFor(STAFF_ID, keys, record, handlers);

const panel = () => screen.findByRole('region', { name: 'Standing' });
const dialog = () => screen.findByRole('alertdialog');
const reads = () =>
  api.requests.filter((request) => request.url.endsWith(`/staff-identities/${STAFF_ID}`));
const sent = (name: string) =>
  api.requests.filter(
    (request) =>
      request.method === 'POST' && request.url.endsWith(`/staff-identities/${STAFF_ID}/${name}`),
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
const SENTENCES: Readonly<Record<StaffStatus, string>> = {
  PENDING_APPROVAL:
    'There is no standing to change until the profile is approved: suspension and offboarding start from an active person.',
  ACTIVE:
    'Suspending or offboarding an active person signs them out everywhere and stops them signing in. Neither takes back anything they made.',
  SUSPENDED:
    'A suspended person is signed out and cannot sign in until someone with authority reactivates them. Their password and authenticator are kept, and what they made stays.',
  OFFBOARDED:
    'An offboarded person is signed out for good. Every recovery link and setup link they held is dead, and nothing is deleted.',
  REJECTED:
    'A rejected profile has no standing to change: the application was refused, and the record is kept.',
};

const LABELS: Readonly<Record<StaffStatus, string>> = {
  PENDING_APPROVAL: 'Waiting for approval',
  ACTIVE: 'Active',
  REJECTED: 'Rejected',
  SUSPENDED: 'Suspended',
  OFFBOARDED: 'Offboarded',
};

const SUSPEND_BUTTON = 'Suspend staff member';
const REACTIVATE_BUTTON = 'Reactivate staff member';
const OFFBOARD_BUTTON = 'Offboard staff member';

describe('the Standing panel: what it says', () => {
  // Break caught (surfaces/ops-portal.md, the staff record): a status told only by the header's badge, or a sentence of what it does that is the wrong status's.
  it.each(STAFF_STATUSES)(
    'says the status in words, and what it does and does not change: %s',
    async (status) => {
      open(READER, recordOf(status));

      const region = await panel();
      expect(factIn(region, 'Status')).toBe(LABELS[status]);
      expect(within(region).getByText(SENTENCES[status])).toBeVisible();
      // No grounds and no reason are drawn: the record carries none, and the audit holds them.
      expect(factIn(region, 'Grounds')).toBeNull();
      expect(factIn(region, 'Reason')).toBeNull();
    },
  );

  it('is drawn to a reader of the record who holds none of the three keys, and offers that reader no act and no line', async () => {
    open(READER, recordOf('ACTIVE'));

    const region = await panel();
    expect(within(region).getByText(SENTENCES.ACTIVE)).toBeVisible();
    expect(buttonsOf(region)).toEqual([]);
    // Nothing is said of what is not offered: an officer without the keys is told no more than the status.
    expect(within(region).queryByRole('alert')).toBeNull();
    expect(region.querySelector('.staff-standing__own')).toBeNull();
    expect(region.textContent).not.toMatch(/can’t|cannot be offered|ask an administrator/i);
  });
});

describe('the Standing panel: the acts a session is offered', () => {
  // Break caught (state-machines.md section 13.3): an act offered from a status it does not start from, which the server refuses, or one left out where it applies.
  it.each([
    ['PENDING_APPROVAL', []],
    ['ACTIVE', [SUSPEND_BUTTON, OFFBOARD_BUTTON]],
    ['SUSPENDED', [REACTIVATE_BUTTON, OFFBOARD_BUTTON]],
    ['REJECTED', []],
    ['OFFBOARDED', []],
  ] as const)(
    'offers a holder of the three keys, for a person who is %s, %j',
    async (status, names) => {
      open(ALL, recordOf(status));

      const region = await panel();
      expect(buttonsOf(region)).toEqual([...names]);
    },
  );

  // Break caught (the session lists keys, and a screen names none): an act offered to a session that does not hold its key, or one that needs another's.
  it.each([
    [CREATE_SUSPENSION, 'ACTIVE', [SUSPEND_BUTTON]],
    [CREATE_SUSPENSION, 'SUSPENDED', []],
    [LIFT_SUSPENSION, 'SUSPENDED', [REACTIVATE_BUTTON]],
    [LIFT_SUSPENSION, 'ACTIVE', []],
    [OFFBOARD_KEY, 'ACTIVE', [OFFBOARD_BUTTON]],
    [OFFBOARD_KEY, 'SUSPENDED', [OFFBOARD_BUTTON]],
  ] as const)(
    'offers a session that holds only %s, for a person who is %s, %j',
    async (key, status, names) => {
      open([...READER, key], recordOf(status));

      const region = await panel();
      expect(buttonsOf(region)).toEqual([...names]);
    },
  );

  it('offers no act at all to a session that holds none of the three keys, in any status', async () => {
    for (const status of STAFF_STATUSES) {
      const view = open(READER, recordOf(status));
      const region = await panel();
      expect(buttonsOf(region), status).toEqual([]);
      view.unmount();
      api.restore();
    }
  });

  // Break caught: the offboarding drawn as the panel's second quiet button, or the others as danger, so that the one act that cannot be undone looks like the others.
  it('draws the offboarding as the panel’s one danger button', async () => {
    open(ALL, recordOf('ACTIVE'));

    const region = await panel();
    expect(within(region).getByRole('button', { name: SUSPEND_BUTTON })).toHaveClass(
      'ui-button--secondary',
    );
    expect(within(region).getByRole('button', { name: OFFBOARD_BUTTON })).toHaveClass(
      'ui-button--danger',
    );
  });

  // Break caught: a role named for an act, or a key drawn as the reason none is offered. The test renders fail on a key of the catalogue drawn anywhere; this is the role.
  it('names no role and no key', async () => {
    open(ALL, recordOf('ACTIVE'));

    const region = await panel();
    expect(region.textContent).not.toMatch(
      /Ops Staff|Senior Ops|Platform Admin|suspension\.|identity\.offboard/,
    );
    expect(region).toBeVisible();
  });
});

describe('the signed-in person’s own record', () => {
  const OWN = 'You can’t suspend or offboard your own account.';

  // Break caught (D-09-08, `act_on_oneself`): an act offered on one's own account, which the server refuses (a Platform Admin is no exception) after the officer has written a reason for it.
  it('offers no act on one’s own account, and says why in one line, to a holder of a key that would have offered one', async () => {
    openFor(ME, ALL, recordOf('ACTIVE', { id: ME }));
    const region = await panel();

    expect(buttonsOf(region)).toEqual([]);
    expect(within(region).getByText(OWN)).toBeVisible();
    expect(region.querySelectorAll('.staff-standing__own')).toHaveLength(1);
  });

  it('says nothing of it to a reader who holds none of the three keys, or none that would have offered an act', async () => {
    openFor(ME, READER, recordOf('ACTIVE', { id: ME }));
    expect(within(await panel()).queryByText(OWN)).toBeNull();
  });

  it('says nothing of it to a session whose only key starts from another status than the person’s', async () => {
    // An active person is offered no reactivation anywhere, so there was no act to withhold.
    openFor(ME, [...READER, LIFT_SUSPENSION], recordOf('ACTIVE', { id: ME }));
    const region = await panel();

    expect(buttonsOf(region)).toEqual([]);
    expect(within(region).queryByText(OWN)).toBeNull();
  });

  // Break caught: the line drawn on everyone's record, or the comparison made by the display name or by a case, so that the signed-in person is offered the act on their own account.
  it('is the person whose identifier the session names, whatever the case of either', async () => {
    const upper = ME.toUpperCase();
    openFor(upper, ALL, recordOf('ACTIVE', { id: upper }));
    const own = await panel();
    expect(within(own).getByText(OWN)).toBeVisible();
    expect(buttonsOf(own)).toEqual([]);
  });

  it('is not the line of another person’s record, where the acts are offered', async () => {
    open(ALL, recordOf('ACTIVE'));
    const region = await panel();

    expect(within(region).queryByText(OWN)).toBeNull();
    expect(buttonsOf(region)).toEqual([SUSPEND_BUTTON, OFFBOARD_BUTTON]);
  });
});

/** The dialog of an act, opened on a person in a status. */
async function openAct(
  button: string,
  record: unknown,
  handlers: Record<string, Handler> = {},
  keys: readonly string[] = ALL,
) {
  const view = open(keys, record, handlers);
  await view.user.click(within(await panel()).getByRole('button', { name: button }));
  return { view, confirm: await dialog() };
}

describe('suspend', () => {
  const SUSPENDED = (identity = recordOf('SUSPENDED')) => json(200, identity, etag('v2'));

  // Break caught: a field of more than four grounds, grounds in their codes or in another order, or a choice made for the officer.
  it('asks for one of the four grounds, in words and in the contract’s order, with none chosen, and a reason', async () => {
    const { confirm } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'));

    expect(within(confirm).getByText('Suspend Kofi Boateng?')).toBeVisible();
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
        'A suspension signs the person out everywhere and ends the browsers they trust. It keeps their password and authenticator, and they cannot sign in until it is lifted.',
      ),
    ).toBeVisible();
    expect(within(confirm).getByRole('button', { name: 'Suspend' })).toHaveClass(
      'ui-button--danger',
    );
  });

  // Break caught: grounds or a reason missing and sent, so that the server is asked what a screen could tell at the field.
  it('asks for the grounds and the reason at their fields before anything is sent', async () => {
    const { view, confirm } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'));

    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));

    expect(await within(confirm).findByText('Choose the grounds of the suspension.')).toBeVisible();
    expect(await within(confirm).findByText('Say why this person is suspended.')).toBeVisible();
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

    await view.user.clear(within(confirm).getByRole('textbox', { name: /Reason/ }));
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), '   ');
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));
    expect(await within(confirm).findByText('Say why this person is suspended.')).toBeVisible();
    expect(sent('suspend')).toEqual([]);
  });

  // Break caught: a suspension sent without its grounds, or with a reason that is not as typed, a key, or a version other than the one read.
  it('sends the grounds and the reason under the version read, with no key, and shows the person suspended, with no grounds drawn', async () => {
    const { view, confirm } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'), {
      [SUSPEND]: () => SUSPENDED(),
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
        'Kofi Boateng is suspended. They are signed out everywhere and the browsers they trust have ended; their password and authenticator are kept.',
      ),
    ).toBeVisible();
    const [request] = sent('suspend');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({
      grounds: 'POLICY_OR_CONDUCT_VIOLATION',
      reason: 'Took a customer’s parcel home',
    });
    // The panel and the header are the answer's: the read still says Active at "v1", so a page that read again would draw it as it was, and the record was read once.
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Suspended');
    expect(factIn(region, 'Grounds')).toBeNull();
    expect(screen.getByText('Suspended', { selector: '.ui-status-badge' })).toBeVisible();
    // The acts follow the new status: the suspension is lifted by another act.
    expect(buttonsOf(region)).toEqual([REACTIVATE_BUTTON, OFFBOARD_BUTTON]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(reads()).toHaveLength(1);
    // The news takes focus, because it replaces what the person was looking at.
    expect(region.querySelector('.staff-standing__notice')).toHaveFocus();
  });
});

describe('reactivate', () => {
  async function openReactivate(handlers: Record<string, Handler> = {}) {
    return openAct(REACTIVATE_BUTTON, recordOf('SUSPENDED'), handlers);
  }

  // Break caught: a reactivation told as signing the person in or as bringing a trusted browser back, which it never does.
  it('says that the person is not signed in again and no trusted browser comes back', async () => {
    const { confirm } = await openReactivate();

    expect(within(confirm).getByText('Reactivate Kofi Boateng?')).toBeVisible();
    expect(
      within(confirm).getByText(
        'Reactivating lifts the suspension and makes the person active. It does not sign them in, and no trusted browser comes back: they sign in afresh, with their authenticator code if one is asked for.',
      ),
    ).toBeVisible();
    expect(within(confirm).getByRole('button', { name: 'Reactivate' })).toHaveClass(
      'ui-button--primary',
    );
  });

  it('asks for the reason at its field before anything is sent', async () => {
    const { view, confirm } = await openReactivate();

    await view.user.click(within(confirm).getByRole('button', { name: 'Reactivate' }));

    expect(await within(confirm).findByText('Say why this suspension is lifted.')).toBeVisible();
    expect(sent('reactivate')).toEqual([]);
  });

  // Break caught: a reactivation sent with grounds or a status, or without the version read, or one that is told as more than it did.
  it('sends the reason alone under the version read, with no key, and shows the person active again', async () => {
    const { view, confirm } = await openReactivate({
      [REACTIVATE]: () => json(200, recordOf('ACTIVE'), etag('v2')),
    });
    await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Retrained');
    await view.user.click(within(confirm).getByRole('button', { name: 'Reactivate' }));

    expect(
      await screen.findByText(
        'Kofi Boateng is active again. This signs nobody in: they sign in afresh.',
      ),
    ).toBeVisible();
    const [request] = sent('reactivate');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ reason: 'Retrained' });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Active');
    expect(buttonsOf(region)).toEqual([SUSPEND_BUTTON, OFFBOARD_BUTTON]);
    expect(screen.getByText('Active', { selector: '.ui-status-badge' })).toBeVisible();
  });
});

describe('offboard', () => {
  async function openOffboard(record = recordOf('ACTIVE'), handlers: Record<string, Handler> = {}) {
    return openAct(OFFBOARD_BUTTON, record, handlers);
  }

  // Break caught: the dialog silent on what cannot be undone, or naming a second approver an offboarding does not have.
  it.each(['ACTIVE', 'SUSPENDED'] as const)(
    'says what cannot be undone, and names no second approver, for a person who is %s',
    async (status) => {
      const { confirm } = await openOffboard(recordOf(status));

      expect(within(confirm).getByText('Offboard Kofi Boateng?')).toBeVisible();
      const words = within(confirm).getByText(/Offboarding cannot be undone/);
      expect(words.textContent).toBe(
        'Offboarding cannot be undone. Every session and trusted browser of the person ends, every recovery link and setup link they were sent stops working, and they cannot sign in or be recovered. Nothing is deleted: their record and history are kept.',
      );
      expect(confirm.textContent).not.toMatch(/approv|second|another officer|maker|checker/i);
      expect(within(confirm).getByRole('button', { name: 'Offboard' })).toHaveClass(
        'ui-button--danger',
      );
    },
  );

  it('asks for the reason at its field before anything is sent', async () => {
    const { view, confirm } = await openOffboard();

    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    expect(await within(confirm).findByText('Say why this person is offboarded.')).toBeVisible();
    expect(sent('offboard')).toEqual([]);
  });

  // Break caught: an offboarding sent with a key, a status or an approver, or told as more than it did; and an act offered to a person who has left.
  it('sends the reason alone under the version read, with no key, says what it recorded, and offers no act to a person who has left', async () => {
    const { view, confirm } = await openOffboard(recordOf('ACTIVE'), {
      [OFFBOARD]: () => json(200, recordOf('OFFBOARDED'), etag('v2')),
    });
    await view.user.type(
      within(confirm).getByRole('textbox', { name: /Reason/ }),
      'Left the company',
    );
    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    expect(
      await screen.findByText(
        'Kofi Boateng is offboarded, for good. Every session and trusted browser has ended, and every recovery link and setup link is dead. Nothing was deleted.',
      ),
    ).toBeVisible();
    const [request] = sent('offboard');
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ reason: 'Left the company' });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Offboarded');
    expect(buttonsOf(region)).toEqual([]);
    expect(screen.getByText('Offboarded', { selector: '.ui-status-badge' })).toBeVisible();
  });
});

describe('the version each act takes', () => {
  // Break caught: the next act taking the version of the first read and not the one the last answer gave, so that a second act by the same officer is refused as a conflict.
  it('takes the version of the answer for the next act', async () => {
    const { view } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'), {
      [SUSPEND]: () => json(200, recordOf('SUSPENDED'), etag('v2')),
      [REACTIVATE]: () => json(200, recordOf('ACTIVE'), etag('v3')),
    });
    await view.user.selectOptions(
      within(await dialog()).getByRole('combobox', { name: /Grounds/ }),
      'SECURITY_BREACH',
    );
    await view.user.type(
      within(await dialog()).getByRole('textbox', { name: /Reason/ }),
      'Shared a password',
    );
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
    await screen.findByText(/^Kofi Boateng is suspended\./);

    await view.user.click(within(await panel()).getByRole('button', { name: REACTIVATE_BUTTON }));
    await view.user.type(
      within(await dialog()).getByRole('textbox', { name: /Reason/ }),
      'Retrained',
    );
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Reactivate' }));
    await screen.findByText(/^Kofi Boateng is active again\./);

    expect(sent('reactivate')[0]?.headers.get('If-Match')).toBe('"v2"');
    expect(reads()).toHaveLength(1);
  });

  // Break caught: the suspension taking the version of the first read and not the one the last answer gave (the first act of a visit cannot tell: it is sent on the version read either way).
  it('takes the version of the answer for a suspension that follows a reactivation', async () => {
    const { view } = await openAct(REACTIVATE_BUTTON, recordOf('SUSPENDED'), {
      [REACTIVATE]: () => json(200, recordOf('ACTIVE'), etag('v2')),
      [SUSPEND]: () => json(200, recordOf('SUSPENDED'), etag('v3')),
    });
    await view.user.type(reasonOf(await dialog()), 'Retrained');
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Reactivate' }));
    await screen.findByText(/^Kofi Boateng is active again\./);

    await view.user.click(within(await panel()).getByRole('button', { name: SUSPEND_BUTTON }));
    await ACTS[0].fill(view, await dialog());
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
    await screen.findByText(/^Kofi Boateng is suspended\./);

    expect(sent('suspend')[0]?.headers.get('If-Match')).toBe('"v2"');
  });

  // Break caught: the answer written under the identifier of the answer and not the address's, so that an address typed in capitals shows the profile as it was read. (An identifier with letters:
  // the one of the fixture is all digits, and its capitals are itself.)
  it('writes the answer where the page reads the profile, whatever the case of the address', async () => {
    const upper = OTHER_STAFF_ID.toUpperCase();
    expect(upper).not.toBe(OTHER_STAFF_ID);
    const view = openFor(upper, ALL, recordOf('ACTIVE', { id: OTHER_STAFF_ID }), {
      [`POST /staff-identities/${upper}/offboard`]: () =>
        json(200, recordOf('OFFBOARDED', { id: OTHER_STAFF_ID }), etag('v2')),
    });
    await view.user.click(within(await panel()).getByRole('button', { name: OFFBOARD_BUTTON }));
    await view.user.type(within(await dialog()).getByRole('textbox', { name: /Reason/ }), 'Left');
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Offboard' }));

    await screen.findByText(/^Kofi Boateng is offboarded, for good\./);
    expect(factIn(await panel(), 'Status')).toBe('Offboarded');
    expect(
      api.requests.filter((request) => request.url.endsWith(`/staff-identities/${upper}`)),
    ).toHaveLength(1);
  });
});

/** Opens the dialog of an act on a person in a status, fills what it needs and presses its confirmation. */
const ACTS = [
  {
    act: 'suspend',
    path: SUSPEND,
    status: 'ACTIVE',
    button: SUSPEND_BUTTON,
    confirm: 'Suspend',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.selectOptions(
        within(confirm).getByRole('combobox', { name: /Grounds/ }),
        'SAFETY_VIOLATION',
      );
      await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'No helmet');
    },
    chosen: (confirm: HTMLElement) =>
      within(confirm).getByRole<HTMLSelectElement>('combobox', { name: /Grounds/ }).value !== '',
    words: 'No helmet',
    changed: CHANGED,
    higher: 'This person holds a role that needs a higher authority than yours to suspend them.',
  },
  {
    act: 'reactivate',
    path: REACTIVATE,
    status: 'SUSPENDED',
    button: REACTIVATE_BUTTON,
    confirm: 'Reactivate',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Retrained');
    },
    chosen: () => false,
    words: 'Retrained',
    changed: CHANGED,
    higher: 'This person holds a role that needs a higher authority than yours to reactivate them.',
  },
  {
    act: 'offboard',
    path: OFFBOARD,
    status: 'ACTIVE',
    button: OFFBOARD_BUTTON,
    confirm: 'Offboard',
    fill: async (view: ReturnType<typeof open>, confirm: HTMLElement) => {
      await view.user.type(within(confirm).getByRole('textbox', { name: /Reason/ }), 'Left');
    },
    chosen: () => false,
    words: 'Left',
    changed: OFFBOARD_NOT_COMPLETED,
    higher: 'This person holds a role that needs a higher authority than yours to offboard them.',
  },
] as const;

const reasonOf = (confirm: HTMLElement) => within(confirm).getByRole('textbox', { name: /Reason/ });

describe('the refusals of authority of a standing act, none naming a role or a key', () => {
  // Break caught (surfaces/ops-portal.md, the staff record): the refusals told as one, in another act's words, or with a diagnostic, a role or a key.
  it.each(
    ACTS.flatMap((each) => [
      [each, 'PERMISSION_DENIED', 403, 'Your account can’t do this.'] as const,
      [each, 'INSUFFICIENT_AUTHORITY', 403, each.higher] as const,
      [each, 'HUB_SCOPE_VIOLATION', 403, OTHER_HUB] as const,
      [
        each,
        'NOT_FOUND',
        404,
        'This profile could not be found. It may have been removed.',
      ] as const,
    ]),
  )(
    'tells %j refused as %s, in plain words, and keeps what was typed and the dialog',
    async (each, code, status, words) => {
      const { view, confirm } = await openAct(each.button, recordOf(each.status), {
        [each.path]: () => refusal(status, code),
      });
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      expect(await within(confirm).findByText(words)).toBeVisible();
      expect(screen.getByRole('alertdialog')).toBe(confirm);
      expect(reasonOf(confirm)).toHaveValue(each.words);
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
      // The refusal names the capability or the hub, in plain words: never a role and never a key (a key of the catalogue drawn anywhere fails the render itself).
      expect(confirm.textContent).not.toMatch(
        /Ops Staff|Senior Ops|Platform Admin|permission|\.suspension\.|identity\.offboard/,
      );
      // Nothing changed, and nothing says the profile did: the page is as it was read, and the act can be tried again or left.
      expect(sent(each.act)).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
      expect(screen.queryByText(CHANGED)).toBeNull();
    },
  );

  // Break caught: a refusal of authority told as a stale record (the officer would reload a page that cannot be made to work), or the banner raised for it.
  it('does not mark the page out of date for a refusal of authority: the acts are offered again once the dialog is left', async () => {
    const { view, confirm } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'), {
      [SUSPEND]: () => refusal(403, 'INSUFFICIENT_AUTHORITY'),
    });
    await ACTS[0].fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));
    await within(confirm).findByText(ACTS[0].higher);
    await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(buttonsOf(await panel())).toEqual([SUSPEND_BUTTON, OFFBOARD_BUTTON]);
  });
});

describe('the refusals of the platform, by the rule each declares', () => {
  const rule = (name: string) => refusal(409, 'STATE_CONFLICT', { rule: name });
  const ACT_ON_ONESELF = 'You can’t do this to your own account.';
  const LAST =
    'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is suspended or offboarded.';
  const SUCCESSION = [
    [
      'bootstrap_successor_not_approved',
      'Retiring a bootstrap administrator needs two other administrators made through the normal approval and approved. Nothing was changed.',
    ],
    [
      'bootstrap_successor_no_credential',
      'Retiring a bootstrap administrator needs two other administrators who have set their password. Nothing was changed.',
    ],
    [
      'bootstrap_successor_no_active_factor',
      'Retiring a bootstrap administrator needs two other administrators who have set up their authenticator. Nothing was changed.',
    ],
    [
      'bootstrap_successor_not_ready',
      'Retiring a bootstrap administrator needs two other administrators who are active and able to sign in now. Nothing was changed.',
    ],
    [
      'bootstrap_successor_no_sign_in',
      'Retiring a bootstrap administrator needs two other administrators who have signed in with their current password and authenticator. Nothing was changed.',
    ],
  ] as const;

  // Break caught (D-09-08): a platform refusal told as a stale version, so that the officer is sent to reload a profile that did not change, or the banner raised and the choice cleared for it.
  it.each([
    [ACTS[0], 'act_on_oneself', ACT_ON_ONESELF],
    [ACTS[0], 'last_platform_admin', LAST],
    [ACTS[2], 'act_on_oneself', ACT_ON_ONESELF],
    [ACTS[2], 'last_platform_admin', LAST],
  ] as const)(
    'tells %j refused for the rule %s in its own words, in the dialog, and changes nothing on the page',
    async (each, name, words) => {
      const { view, confirm } = await openAct(each.button, recordOf(each.status), {
        [each.path]: () => rule(name),
      });
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      expect(await within(confirm).findByText(words)).toBeVisible();
      expect(screen.getByRole('alertdialog')).toBe(confirm);
      // The profile did not change, so nothing is cleared: the choice and the words stay in the dialog, and the page is not told it is out of date.
      expect(reasonOf(confirm)).toHaveValue(each.words);
      expect(each.chosen(confirm)).toBe(each.act === 'suspend');
      expect(screen.queryByText(CHANGED)).toBeNull();
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
      expect(confirm.textContent).not.toContain(name);
      expect(sent(each.act)).toHaveLength(1);

      // Left, the page is as it was read: no banner and no Reload, and the acts are offered again, because nothing about the profile changed.
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
      expect(buttonsOf(await panel())).toEqual([SUSPEND_BUTTON, OFFBOARD_BUTTON]);
    },
  );

  // Break caught (state-machines.md section 13.3, the succession): one sentence for the five conditions, or a condition told as another, or the sentence that does not say nothing was changed.
  it.each(SUCCESSION)(
    'tells an offboarding refused for %s by the condition fewer than two administrators meet, and that nothing was changed',
    async (name, words) => {
      const { view, confirm } = await openAct(OFFBOARD_BUTTON, recordOf('ACTIVE'), {
        [OFFBOARD]: () => rule(name),
      });
      await ACTS[2].fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

      expect(await within(confirm).findByText(words)).toBeVisible();
      expect(confirm.textContent).not.toContain(name);
      expect(confirm.textContent).not.toMatch(/Platform Admin|Senior Ops|Ops Staff/);
      expect(screen.queryByText(CHANGED)).toBeNull();
      expect(reasonOf(confirm)).toHaveValue('Left');

      // Left, the page is as it was read, and the acts are offered again.
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
      expect(buttonsOf(await panel())).toEqual([SUSPEND_BUTTON, OFFBOARD_BUTTON]);
    },
  );

  it('tells five different sentences for the five conditions', () => {
    expect(new Set(SUCCESSION.map(([, words]) => words)).size).toBe(5);
  });

  // Break caught: a rule the table has no words for hiding the conflict, or showing the rule itself. It is told as the profile having changed, with the way to read it again, and the rule is never drawn.
  it('tells a rule it has no words for as the conflict it is, offers to read the profile again, and never shows the rule', async () => {
    const { view, confirm } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'), {
      [SUSPEND]: () => rule('some_new_rule'),
    });
    await ACTS[0].fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: 'Suspend' }));

    expect(await within(confirm).findByText(CHANGED)).toBeVisible();
    expect(within(confirm).getByRole('button', { name: 'Reload the record' })).toBeVisible();
    expect(confirm.textContent).not.toContain('some_new_rule');
  });

  it('does not word a rule of one act by the words of an act that has none', async () => {
    // A reactivation declares no rule of the platform: a rule it is refused with is told as the general conflict.
    const { view, confirm } = await openAct(REACTIVATE_BUTTON, recordOf('SUSPENDED'), {
      [REACTIVATE]: () => rule('last_platform_admin'),
    });
    await ACTS[1].fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: 'Reactivate' }));

    expect(await within(confirm).findByText(CHANGED)).toBeVisible();
    expect(confirm.textContent).not.toContain('last administrator who can sign in');
  });
});

describe('a profile that changed', () => {
  // Break caught (surfaces/ops-portal.md, `stale/conflict`): a standing act kept after the profile moved, so that it is sent again on what was not read again, or the words typed lost with it.
  it.each(ACTS)(
    'says so with Reload for %j, clears the choice and keeps the words, and reads the profile again on Reload',
    async (each) => {
      let reading = 0;
      const { view, confirm } = await openAct(each.button, recordOf(each.status), {
        [RECORD]: () => {
          reading += 1;
          return json(200, recordOf(each.status), etag(`v${String(reading)}`));
        },
        [each.path]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      // The dialog says the profile changed, and offers to read it again.
      expect(await within(confirm).findByText(each.changed)).toBeVisible();
      expect(within(confirm).getByRole('button', { name: 'Reload the record' })).toBeVisible();
      await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));

      // The page says so too, in a banner with Reload. Nothing is done on what was not read again: no act is offered, and the version read once is sent once.
      expect(await screen.findByText(each.changed)).toBeVisible();
      const region = await panel();
      expect(buttonsOf(region)).toEqual([]);
      expect(sent(each.act)).toHaveLength(1);

      await view.user.click(screen.getByRole('button', { name: 'Reload' }));
      await waitFor(() => {
        expect(reading).toBe(2);
      });
      expect(screen.queryByText(each.changed)).toBeNull();

      // After the reload the act is offered again: the choice is gone and the words typed stay.
      await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
      const again = await dialog();
      expect(each.chosen(again)).toBe(false);
      expect(reasonOf(again)).toHaveValue(each.words);
    },
  );

  /** The reads of a profile in the order the cases below need them: the first as the page was opened, the second that fails, and every one after it as the profile now is. */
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

  // Break caught: the warning that the profile changed cleared when a reload was merely started, so that after one that fails the acts are offered again on the record the server has refused (with its old version); or the words typed lost with a reload that failed; or a reload that mends sending
  // the act again by itself.
  it.each(ACTS)(
    'keeps every act unavailable through a reload that fails, and the words typed: %j',
    async (each) => {
      const read = readsThat(recordOf(each.status), recordOf(each.status));
      const { view, confirm } = await openAct(each.button, recordOf(each.status), {
        [RECORD]: read.handler,
        [each.path]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
      await view.user.click(
        await within(confirm).findByRole('button', { name: 'Reload the record' }),
      );

      // The reload failed: the page says so, and it still says the profile changed. The record it draws is the one the server refused, so nothing is offered on it.
      await waitFor(() => {
        expect(read.count()).toBe(2);
      });
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
      expect(await screen.findByText(each.changed)).toBeVisible();
      expect(buttonsOf(await panel())).toEqual([]);
      expect(sent(each.act)).toHaveLength(1);

      // The way to read it again is still offered, and it is the one that lifts the warning: a read that failed is no fresh read.
      expect(screen.getByRole('button', { name: 'Reload' })).toBeVisible();
    },
  );

  // Break caught: the same, then the reload that mends: the acts offered are the ones the profile as it is now allows and nothing else, the words typed are there to be read, and nothing is sent until the officer confirms again, on the version of the fresh read.
  it('offers only what the fresh profile allows after a reload that mends, keeps the words, and sends nothing until the officer confirms again on the new version', async () => {
    const each = ACTS[2];
    // Another officer suspended the person meanwhile.
    const read = readsThat(recordOf('ACTIVE'), recordOf('SUSPENDED'));
    const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'), {
      [RECORD]: read.handler,
      [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    expect(await within(confirm).findByText(OFFBOARD_NOT_COMPLETED)).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(read.count()).toBe(2);
    });
    expect(buttonsOf(await panel())).toEqual([]);

    // The reload that mends: the profile as it is now, and only the acts it still allows.
    await view.user.click(await screen.findByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(read.count()).toBe(3);
    });
    await waitFor(() => {
      expect(screen.queryByText(OFFBOARD_NOT_COMPLETED)).toBeNull();
    });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Suspended');
    expect(buttonsOf(region)).toEqual([REACTIVATE_BUTTON, OFFBOARD_BUTTON]);
    expect(sent('offboard')).toHaveLength(1);

    // The words typed are there to be read, and the officer confirms again on purpose, on the version of the fresh read.
    await view.user.click(within(region).getByRole('button', { name: OFFBOARD_BUTTON }));
    const again = await dialog();
    expect(reasonOf(again)).toHaveValue('Left');
    expect(sent('offboard')).toHaveLength(1);
  });

  // Break caught: the offered acts of a person another officer has already offboarded, or the same act sent again to one who has left.
  it('shows the person offboarded and offers no act after a reload that mends, when another officer completed the offboarding first', async () => {
    const each = ACTS[2];
    const read = readsThat(recordOf('ACTIVE'), recordOf('OFFBOARDED'));
    const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'), {
      [RECORD]: read.handler,
      [OFFBOARD]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));
    expect(await within(confirm).findByText(OFFBOARD_NOT_COMPLETED)).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Reload the record' }));
    await waitFor(() => {
      expect(read.count()).toBe(2);
    });
    expect(buttonsOf(await panel())).toEqual([]);

    await view.user.click(await screen.findByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(read.count()).toBe(3);
    });
    await waitFor(() => {
      expect(screen.queryByText(OFFBOARD_NOT_COMPLETED)).toBeNull();
    });
    const region = await panel();
    expect(factIn(region, 'Status')).toBe('Offboarded');
    expect(buttonsOf(region)).toEqual([]);
    expect(sent('offboard')).toHaveLength(1);
  });

  it('reads the profile again from the dialog, closes it, and keeps the words typed', async () => {
    let reading = 0;
    const each = ACTS[0];
    const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'), {
      [RECORD]: () => {
        reading += 1;
        return json(200, recordOf('ACTIVE'), etag(`v${String(reading)}`));
      },
      [SUSPEND]: () => refusal(409, 'STATE_CONFLICT'),
    });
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
    expect(reasonOf(await dialog())).toHaveValue(each.words);
  });

  // Break caught: a plain cancel that keeps what was typed for the next time the act is opened, so that words written for one person's act are offered for another's.
  it('forgets what was typed when the dialog is cancelled and the profile has not changed', async () => {
    const each = ACTS[0];
    const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'));
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await view.user.click(within(await panel()).getByRole('button', { name: each.button }));
    const again = await dialog();
    expect(reasonOf(again)).toHaveValue('');
    expect(each.chosen(again)).toBe(false);
  });

  // Break caught: the words typed for one act offered for another's.
  it('keeps the words of each act apart', async () => {
    const view = open(ALL, recordOf('SUSPENDED'));
    await view.user.click(within(await panel()).getByRole('button', { name: OFFBOARD_BUTTON }));
    await view.user.type(reasonOf(await dialog()), 'Left');
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));

    await view.user.click(within(await panel()).getByRole('button', { name: REACTIVATE_BUTTON }));
    expect(reasonOf(await dialog())).toHaveValue('');
  });
});

describe('the version a confirmation is bound to', () => {
  /** What a later read of the profile has that the first had not, so that the page can be seen to hold it. */
  const MOVED_PHONE = '+233200000042';

  // Break caught (the external review, finding 3): a confirmation built from the version the page holds when it is pressed and not the one the officer reviewed, so that a profile read again beneath an open dialog is acted on, an offboarding included, on a version nobody saw.
  it.each(ACTS)(
    'sends the version that was on screen when the dialog of %j was opened, and never the one the page read beneath it',
    async (each) => {
      let reading = 0;
      const { view, confirm } = await openAct(each.button, recordOf(each.status), {
        [RECORD]: () => {
          reading += 1;
          return reading === 1
            ? json(200, recordOf(each.status), etag('v1'))
            : json(200, recordOf(each.status, { phone: MOVED_PHONE }), etag('v2'));
        },
        // The server is at "v2" by then: it does what it is asked on that version, and refuses any other as the conflict it is.
        [each.path]: (request) =>
          request.headers.get('If-Match') === '"v2"'
            ? json(200, recordOf(each.status), etag('v3'))
            : refusal(409, 'STATE_CONFLICT'),
      });
      await each.fill(view, confirm);

      // The profile is read again beneath the open dialog, and the page now holds "v2".
      await view.queryClient.refetchQueries({ queryKey: ['staff', 'identity', STAFF_ID] });
      expect(await screen.findByText(MOVED_PHONE)).toBeVisible();
      expect(reading).toBe(2);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      // What went out is what the officer reviewed, and nothing else was sent: the server says the profile changed, as it does for any act on a version that moved, and the dialog offers the record.
      await waitFor(() => {
        expect(sent(each.act)).toHaveLength(1);
      });
      expect(sent(each.act)[0]?.headers.get('If-Match')).toBe('"v1"');
      expect(await within(confirm).findByText(each.changed)).toBeVisible();
      expect(within(confirm).getByRole('button', { name: 'Reload the record' })).toBeVisible();
      expect(sent(each.act)).toHaveLength(1);
    },
  );

  // Break caught: the same at the panel, apart from the page that reads for it: a panel that is given another version while a confirmation is open must still send the one it was opened on.
  it('is held by the panel itself: given another version while the offboarding is open, it still sends the one it was opened on', async () => {
    api = installFakeApi(
      staffApi(sessionWith(ALL, { principal_id: ME }), {
        [OFFBOARD]: () => json(200, recordOf('OFFBOARDED'), etag('v3')),
      }),
    );
    const panelOf = (version: string) => (
      <StaffStandingPanel
        id={STAFF_ID}
        identity={recordOf('ACTIVE')}
        version={version}
        outOfDate={false}
        onChanged={() => undefined}
        onReload={() => undefined}
      />
    );
    const view = renderWithProviders(panelOf('"v1"'), {
      signedIn: sessionWith(ALL, { principal_id: ME }),
    });
    await view.user.click(await screen.findByRole('button', { name: OFFBOARD_BUTTON }));
    const confirm = await dialog();
    await view.user.type(reasonOf(confirm), 'Left');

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
    const each = ACTS[0];
    const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'), {
      [SUSPEND]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/reason', rule: 'screening' }],
        }),
    });
    await each.fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

    const reason = reasonOf(confirm);
    await waitFor(() => {
      expect(reason).toHaveAttribute('aria-invalid', 'true');
    });
    expect(within(confirm).getAllByText(/The reason was not accepted\./).length).toBeGreaterThan(0);
    expect(reason).toHaveValue('No helmet');
    expect(reason).toHaveFocus();
  });

  it('marks the grounds when the server refuses them', async () => {
    const { view, confirm } = await openAct(SUSPEND_BUTTON, recordOf('ACTIVE'), {
      [SUSPEND]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/grounds', rule: 'enum' }],
        }),
    });
    await ACTS[0].fill(view, confirm);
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
    const { view, confirm } = await openAct(OFFBOARD_BUTTON, recordOf('SUSPENDED'), {
      [OFFBOARD]: () => refusal(422, 'REASON_REQUIRED'),
    });
    await view.user.type(reasonOf(confirm), 'Left');
    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    await waitFor(() => {
      expect(reasonOf(confirm)).toHaveAttribute('aria-invalid', 'true');
    });
    expect(
      within(confirm).getAllByText('Say why this person is offboarded.').length,
    ).toBeGreaterThan(0);
  });

  it('tells a request that was not accepted, with no field named, in general words', async () => {
    const { view, confirm } = await openAct(OFFBOARD_BUTTON, recordOf('ACTIVE'), {
      [OFFBOARD]: () => refusal(400, 'VALIDATION_FAILED'),
    });
    await ACTS[2].fill(view, confirm);
    await view.user.click(within(confirm).getByRole('button', { name: 'Offboard' }));

    expect(
      await within(confirm).findByText(
        'The change was not accepted. Check what is marked and try again.',
      ),
    ).toBeVisible();
  });

  // Break caught: an answer that never arrived told as a refusal, or with a retry for an act that takes no key (sent again after it was done, it would meet a record that has moved).
  it('says it is not known whether the act was done, offers the record and no retry, and reads the profile on Check the record', async () => {
    let reading = 0;
    const each = ACTS[2];
    const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'), {
      [RECORD]: () => {
        reading += 1;
        return json(200, recordOf('ACTIVE'), etag(`v${String(reading)}`));
      },
      [OFFBOARD]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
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
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught: an answer that is not the act's (another person, no version, the status the person already had) believed as the act done, and the page drawn as if it were.
  it.each([
    ['a person that is not as the act makes them', () => json(200, recordOf('ACTIVE'), etag('v2'))],
    [
      'another person',
      () =>
        json(
          200,
          recordOf('OFFBOARDED', { id: '99999999-2222-4333-8444-555555555555' }),
          etag('v2'),
        ),
    ],
    ['a record with no version', () => json(200, recordOf('OFFBOARDED'))],
  ])(
    'does not believe an answer that is %s, and says the outcome is not known',
    async (_label, answer) => {
      const each = ACTS[2];
      const { view, confirm } = await openAct(each.button, recordOf('ACTIVE'), {
        [OFFBOARD]: answer,
      });
      await each.fill(view, confirm);
      await view.user.click(within(confirm).getByRole('button', { name: each.confirm }));

      expect(
        await within(confirm).findByText(/We could not confirm whether this was done/),
      ).toBeVisible();
      // The page is as it was read: nothing was written into the record.
      expect(factIn(await panel(), 'Status')).toBe('Active');
    },
  );
});

describe('the staff list after an act', () => {
  // Break caught: a list read before the act (its status views) shown as it was, so that a person suspended is still listed as active when the officer goes back to it.
  it('is marked out of date by an act that was done, and the profile’s record is the answer’s', async () => {
    const view = open(ALL, recordOf('ACTIVE'), {
      [SUSPEND]: () => json(200, recordOf('SUSPENDED'), etag('v2')),
    });
    view.queryClient.setQueryData(['staff', 'list', 'ACTIVE', null, '', null], {
      items: [],
      nextPageToken: null,
    });
    await view.user.click(within(await panel()).getByRole('button', { name: SUSPEND_BUTTON }));
    await ACTS[0].fill(view, await dialog());
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
    await screen.findByText(/^Kofi Boateng is suspended\./);

    const list = view.queryClient
      .getQueryCache()
      .find({ queryKey: ['staff', 'list', 'ACTIVE', null, '', null] });
    expect(list?.state.isInvalidated).toBe(true);
    const record = view.queryClient.getQueryData<{ readonly etag: string }>([
      'staff',
      'identity',
      STAFF_ID,
    ]);
    expect(record?.etag).toBe('"v2"');
  });

  // Break caught: a list marked out of date by an act that was refused, which reads it again for nothing and hides that nothing was changed.
  it('is left alone by an act that was refused', async () => {
    const view = open(ALL, recordOf('ACTIVE'), {
      [SUSPEND]: () => refusal(403, 'PERMISSION_DENIED'),
    });
    view.queryClient.setQueryData(['staff', 'list', 'ACTIVE', null, '', null], {
      items: [],
      nextPageToken: null,
    });
    await view.user.click(within(await panel()).getByRole('button', { name: SUSPEND_BUTTON }));
    await ACTS[0].fill(view, await dialog());
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
    await within(await dialog()).findByText('Your account can’t do this.');

    const list = view.queryClient
      .getQueryCache()
      .find({ queryKey: ['staff', 'list', 'ACTIVE', null, '', null] });
    expect(list?.state.isInvalidated).toBe(false);
  });
});

describeInterfaceStates('A person’s standing', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      open(ALL, recordOf('ACTIVE'), { [RECORD]: () => gate });
      expect(await screen.findByText('Loading the profile…')).toBeInTheDocument();
      // Nothing of the standing is drawn while the profile is read: not the status, and not an act.
      expect(screen.queryByRole('region', { name: 'Standing' })).toBeNull();
      release(json(200, recordOf('ACTIVE'), etag('v1')));
      expect(await panel()).toBeVisible();
    },
  },
  empty: {
    inapplicable:
      'A person always has a status, so the panel always has something to say: a standing that is empty is a record that could not be read, which is the error state.',
  },
  'validation error': {
    test: async () => {
      const view = open(ALL, recordOf('ACTIVE'));
      await view.user.click(within(await panel()).getByRole('button', { name: SUSPEND_BUTTON }));
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
      expect(await screen.findByText('Choose the grounds of the suspension.')).toBeVisible();
      expect(sent('suspend')).toEqual([]);
    },
  },
  error: {
    test: async () => {
      open(ALL, recordOf('ACTIVE'), { [RECORD]: () => refusal(500, 'INTERNAL') });
      expect(await screen.findByText('This profile could not be loaded.')).toBeVisible();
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
      await view.user.click(within(await panel()).getByRole('button', { name: OFFBOARD_BUTTON }));
      await view.user.type(reasonOf(await dialog()), 'Left');
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Offboard' }));
      expect(await within(await dialog()).findByText(OFFBOARD_NOT_COMPLETED)).toBeVisible();
      expect(
        within(await dialog()).getByRole('button', { name: 'Reload the record' }),
      ).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const view = open(ALL, recordOf('ACTIVE'), {
        [SUSPEND]: () => json(200, recordOf('SUSPENDED'), etag('v2')),
      });
      await view.user.click(within(await panel()).getByRole('button', { name: SUSPEND_BUTTON }));
      await ACTS[0].fill(view, await dialog());
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Suspend' }));
      expect(await screen.findByText(/Kofi Boateng is suspended/)).toBeVisible();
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
