import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import {
  OTHER_RIDER_ID,
  pendingRider,
  riderApplicationFixture,
  RIDER_DECIDER_ID,
  RIDER_HUB_ID,
  RIDER_ID,
  RIDER_MAKER_ID,
  riderDetailFixture,
  riderDeviceFixture,
  riderFixture,
  riderRejectionReasons,
  riderStandingFixture,
  unboundRider,
} from '../../../test-support/rider-fixture';
import { narrowRoom, restoreRoom } from '../../../test-support/narrow-room';
import { renderApp } from '../../../test-support/render-app';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import { cannotText } from '../../../platform/problem/capability-words';

/**
 * `/admin/riders/{id}` (`getRider`; S0.60a; AC-SLICE-000-113). One rider: status, whether a PIN is set and a device is active, and every device the rider has held.
 * The page offers the act that fits (the first binding for a rider who has held no device, revoking or replacing for one who has) to the key that
 * act needs, and shows no PIN, hash, key or attestation.
 */
const RECORD = `GET /ops/riders/${RIDER_ID}`;
const READER = ['dispatch.read'];
const REGISTERER = [...READER, 'staff.device.register'];
const REVOKER = [...READER, 'staff.device.revoke', 'staff.device.reregister'];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  restoreRoom();
});

function open(
  keys: readonly string[] = READER,
  handlers: Record<string, Handler> = {},
  id = RIDER_ID,
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: RIDER_HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [RECORD]: () => json(200, riderDetailFixture(), etag('v1')),
        ...handlers,
      },
    ),
  );
  return renderApp(`/admin/riders/${id}`);
}

const reads = () =>
  api.requests.filter((request) => request.url.endsWith(`/ops/riders/${RIDER_ID}`));

/** The text of a fact of the record, by its label. */
function factOf(label: string): string | null {
  const term = [...document.querySelectorAll('dt')].find(
    (candidate) => candidate.textContent === label,
  );
  return term?.nextElementSibling?.textContent ?? null;
}

describe('the rider: what it shows', () => {
  it('names the rider and the facts about readiness, in words', async () => {
    open();

    const heading = await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' });
    expect(heading).toBeVisible();
    expect(document.title).toBe('Kwame Mensah · Melarc Ops Portal');
    // A rider is named, not coded: the heading is the name in the heading face.
    expect(heading.querySelector('.ui-code')).toBeNull();
    // The record's header: the name, the administrative status as a badge beside it and one sentence of what that status means.
    const header = heading.closest('.ui-record-header');
    expect(header).not.toBeNull();
    expect(within(header as HTMLElement).getByText('Active')).toBeVisible();
    expect(within(header as HTMLElement).getByText('This rider is active.')).toBeVisible();
    expect(factOf('Phone')).toBe('+233201234567');
    expect(factOf('Hub')).toBe('Accra Central');
    expect(factOf('PIN')).toBe('Set');
    expect(factOf('Device')).toBe('One active device');
    expect(factOf('Readiness')).toBe('Ready to sign in.');
    // A record page has one way back, a link to the roster (Stage 4.5), and no breadcrumb: the trail is for the tasks on the rider.
    expect(screen.getByRole('link', { name: 'Back to riders' })).toHaveAttribute(
      'href',
      '/admin/riders',
    );
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  });

  // Break caught (PRODUCT_DESIGN_DIRECTION section 6.2): the administrative status and the readiness told as one, in one badge. The status is the header's; the PIN, the device and the
  // readiness are facts, apart from it.
  it('tells the status apart from the readiness: the status in the header, the readiness as facts', async () => {
    open(READER, {
      [RECORD]: () =>
        json(200, riderDetailFixture(unboundRider({ status: 'SUSPENDED' }), []), etag('v1')),
    });
    const heading = await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' });

    const header = heading.closest<HTMLElement>('.ui-record-header');
    if (header === null) throw new Error('The heading is not in a record header');
    expect(within(header).getByText('Suspended')).toBeVisible();
    // The identity of the record (its name, its status, its sentence) says nothing of the readiness. The line under the acts is another thing: it is about the act (here: a device cannot be
    // registered while the access has ended), and it is not part of what the header says of the rider.
    const identity = header.querySelector<HTMLElement>('.ui-record-header__identity');
    if (identity === null) throw new Error('The header has no identity');
    expect(within(identity).queryByText(/PIN|device|ready/i)).toBeNull();
    for (const label of ['PIN', 'Device', 'Readiness']) {
      const term = screen.getByText(label, { selector: 'dt' });
      expect(term.closest('.ui-record-header'), label).toBeNull();
    }
  });

  // Break caught (the PO's decision of 9 November 2026): paragraphs of rules above the content. What the device pages do is told on those pages.
  it('has no paragraph that explains the device acts', async () => {
    open(REVOKER);
    await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' });

    expect(screen.queryByText(/If the handset is lost or stolen/)).toBeNull();
    expect(screen.queryByText(/Register their first one in person/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'What you can do' })).toBeNull();
  });

  // Break caught: a readiness that says "ready" for a rider who cannot sign in, or does not say what is missing.
  it.each([
    [
      riderFixture({ status: 'SUSPENDED' }),
      'Not ready: the rider is not active.',
      'This rider is suspended and cannot sign in.',
    ],
    [
      riderFixture({ status: 'OFFBOARDED' }),
      'Not ready: the rider is not active.',
      'This rider has left and cannot sign in.',
    ],
    [
      riderFixture({ status: 'INACTIVE' }),
      'Not ready: the rider is not active.',
      'This rider cannot sign in while they are inactive.',
    ],
    [
      riderFixture({ status: 'TEMPORARILY_UNAVAILABLE' }),
      'Not ready: the rider is not active.',
      'This rider cannot sign in while they are temporarily unavailable.',
    ],
    [
      unboundRider(),
      'Not ready: the rider has no device yet and has not set a PIN. Both come with the first device.',
      'This rider is active.',
    ],
    [
      riderFixture({ has_active_device: false }),
      'Not ready: the rider has no active device.',
      'This rider is active.',
    ],
    [
      riderFixture({ pin_established: false }),
      'Not ready: the rider has not set a PIN.',
      'This rider is active.',
    ],
  ])('says what stands between %# and a sign-in', async (rider, readiness, status) => {
    open(READER, { [RECORD]: () => json(200, riderDetailFixture(rider, []), etag('v1')) });

    await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' });

    expect(factOf('Readiness')).toBe(readiness);
    expect(screen.getByText(status)).toBeVisible();
  });

  it('lists every device the rider has held, newest first, and who registered each, never by an id', async () => {
    open(READER, {
      [RECORD]: () =>
        json(
          200,
          riderDetailFixture(riderFixture(), [
            riderDeviceFixture(),
            riderDeviceFixture({
              id: '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
              status: 'REVOKED',
              registered_at: '2026-09-01T09:00:00Z',
              registered_by: null,
            }),
            riderDeviceFixture({
              id: '0d1e2f3a-4b5c-4d6e-9f7a-8b9c0d1e2f3a',
              status: 'REPLACED',
            }),
          ]),
          etag('v1'),
        ),
    });

    const table = await screen.findByRole('table', { name: 'Devices of the rider' });
    const rows = within(table).getAllByRole('row').slice(1);

    expect(rows.map((row) => within(row).getByRole('rowheader').textContent)).toEqual([
      'Active',
      'Revoked',
      'Replaced',
    ]);
    const [active, revoked] = rows;
    if (active === undefined || revoked === undefined) throw new Error('The devices have no rows');
    expect(within(active).getByText('A Melarc officer, in person')).toBeVisible();
    expect(within(revoked).getByText('Not recorded')).toBeVisible();
    expect(document.body.textContent).not.toContain('8b9c0d1e');
  });

  it('draws the devices as cards with the same facts in a room too narrow for the columns', async () => {
    narrowRoom();
    open(READER, {
      [RECORD]: () =>
        json(
          200,
          riderDetailFixture(riderFixture(), [
            riderDeviceFixture(),
            riderDeviceFixture({
              id: '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
              status: 'REVOKED',
              registered_at: '2026-09-01T09:00:00Z',
              registered_by: null,
            }),
          ]),
          etag('v1'),
        ),
    });

    const cards = await screen.findByRole('list', { name: 'Devices of the rider' });
    const [active, revoked] = within(cards).getAllByRole('listitem');
    if (active === undefined || revoked === undefined) throw new Error('The devices have no cards');
    expect(within(active).getByText('Active')).toBeVisible();
    expect(within(active).getByText('A Melarc officer, in person')).toBeVisible();
    expect(within(active).getByText('20 Oct, 09:00')).toBeVisible();
    expect(within(revoked).getByText('Revoked')).toBeVisible();
    expect(within(revoked).getByText('Not recorded', { selector: 'dd' })).toBeVisible();
    expect(document.body.textContent).not.toContain('8b9c0d1e');
  });

  // Break caught: a PIN, a hash, a key or an attestation that a server should never send drawn on the record.
  it('draws nothing of a PIN, a hash, a key or an attestation, even when an answer carries one', async () => {
    open(READER, {
      [RECORD]: () =>
        json(
          200,
          {
            rider: { ...riderFixture(), pin: '482913', pin_hash: '$argon2id$HASH' },
            devices: [
              {
                ...riderDeviceFixture(),
                public_key: 'MFkwKEY',
                attestation: { chain: ['ATTESTATION'] },
              },
            ],
            standing: riderStandingFixture(),
          },
          etag('v1'),
        ),
    });

    await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' });

    expect(document.body.textContent).not.toMatch(/482913|HASH|KEY|ATTESTATION/);
  });

  // Break caught: the record of another rider than the one in the address being shown as this one's, with its acts.
  it('refuses the record of another rider than the one asked for', async () => {
    open(REVOKER, {
      [RECORD]: () =>
        json(200, riderDetailFixture(riderFixture({ id: OTHER_RIDER_ID })), etag('v1')),
    });

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('heading', { level: 1, name: 'Kwame Mensah' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Revoke or replace/ })).toBeNull();
  });

  // Break caught: a record with no version offered for acts that need one.
  it('refuses a record that comes without its version', async () => {
    open(REVOKER, { [RECORD]: () => json(200, riderDetailFixture()) });

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('link', { name: /Revoke or replace/ })).toBeNull();
  });
});

describe('the rider: the acts it offers', () => {
  // Break caught (ops-portal.md section 7): the first binding offered to a rider who already has a device, or to a session without its key.
  it('offers the first binding to a rider who has held no device, to a session that holds its key', async () => {
    open(REGISTERER, {
      [RECORD]: () => json(200, riderDetailFixture(unboundRider(), []), etag('v1')),
    });

    const link = await screen.findByRole('link', { name: 'Register the first device' });

    expect(link).toHaveAttribute('href', `/admin/riders/${RIDER_ID}/device/register`);
    expect(screen.queryByRole('link', { name: /Revoke or replace/ })).toBeNull();
    // The act is the header's, where the record says what can be done next.
    expect(link.closest('.ui-record-header')).not.toBeNull();
  });

  it('names the permission a first binding needs, and offers nothing, to a session without it', async () => {
    open(READER, {
      [RECORD]: () => json(200, riderDetailFixture(unboundRider(), []), etag('v1')),
    });

    // One short muted line under the acts, in the header (the Product Owner, 9 November 2026).
    expect(await screen.findByText(cannotText('staff.device.register'))).toHaveClass(
      'ui-record-header__note',
    );
    expect(screen.queryByRole('link', { name: 'Register the first device' })).toBeNull();
  });

  // Break caught: a binding offered to a rider whose access has ended, which the server refuses.
  it.each(['SUSPENDED', 'OFFBOARDED'] as const)(
    'offers no binding to a rider who is %s',
    async (status) => {
      open(REGISTERER, {
        [RECORD]: () => json(200, riderDetailFixture(unboundRider({ status }), []), etag('v1')),
      });

      expect(
        await screen.findByText(
          'A device cannot be registered while this rider’s access has ended.',
        ),
      ).toHaveClass('ui-record-header__note');
      expect(screen.queryByRole('link', { name: 'Register the first device' })).toBeNull();
    },
  );

  it.each(['INACTIVE', 'TEMPORARILY_UNAVAILABLE'] as const)(
    'offers a binding to a rider who is %s',
    async (status) => {
      open(REGISTERER, {
        [RECORD]: () => json(200, riderDetailFixture(unboundRider({ status }), []), etag('v1')),
      });

      expect(await screen.findByRole('link', { name: 'Register the first device' })).toBeVisible();
    },
  );

  // Break caught: revoking offered to a session without its key, or the first binding offered to a rider who has a device.
  it('offers revoking or replacing to a rider who has held a device, to a session that holds the key', async () => {
    open(REVOKER);

    const link = await screen.findByRole('link', { name: 'Revoke or replace the device' });

    expect(link).toHaveAttribute('href', `/admin/riders/${RIDER_ID}/device`);
    expect(screen.queryByRole('link', { name: 'Register the first device' })).toBeNull();
    expect(link.closest('.ui-record-header')).not.toBeNull();
  });

  it('names the permission revoking needs, and offers nothing, to a session without it', async () => {
    open(REGISTERER);

    expect(await screen.findByText(cannotText('staff.device.revoke'))).toHaveClass(
      'ui-record-header__note',
    );
    expect(screen.queryByRole('link', { name: 'Revoke or replace the device' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Register the first device' })).toBeNull();
  });

  // Break caught: a rider whose only device was revoked being offered a "first" binding, which the server refuses as STATE_CONFLICT.
  it('offers revoking or replacing, and not a first binding, to a rider whose devices were all revoked', async () => {
    open([...REVOKER, 'staff.device.register'], {
      [RECORD]: () =>
        json(
          200,
          riderDetailFixture(riderFixture({ has_active_device: false }), [
            riderDeviceFixture({ status: 'REVOKED' }),
          ]),
          etag('v1'),
        ),
    });

    expect(await screen.findByRole('link', { name: 'Revoke or replace the device' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Register the first device' })).toBeNull();
  });

  it('says there is no device yet, in words, when the rider has held none', async () => {
    open(READER, {
      [RECORD]: () => json(200, riderDetailFixture(unboundRider(), []), etag('v1')),
    });

    expect(await screen.findByText('No device has been registered for this rider.')).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Devices of the rider' })).toBeNull();
  });
});

describe('the rider: the version an act takes', () => {
  // Break caught: a record kept after the screen let go of it, so that the next act takes the version of an earlier look and not the one just read.
  it('keeps nothing of the record once the page is left: coming back shows no record until it is read again', async () => {
    let reading = 0;
    let release: (response: Response) => void = () => undefined;
    const second = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const view = open(REVOKER, {
      'GET /ops/riders': () => json(200, { items: [], next_page_token: null }),
      [RECORD]: () => {
        reading += 1;
        return reading === 1 ? json(200, riderDetailFixture(), etag('v1')) : second;
      },
    });
    await screen.findByText('Ready to sign in.');
    expect(reads()).toHaveLength(1);

    await act(async () => {
      await view.router.navigate('/admin/riders');
    });
    await screen.findByRole('heading', { level: 1, name: 'Riders' });
    await act(async () => {
      await view.router.navigate(`/admin/riders/${RIDER_ID}`);
    });

    // The second read is on its way: the earlier look is not on the screen, so no act can take its version.
    expect(await screen.findByText('Loading the rider…')).toBeVisible();
    expect(screen.queryByText('Ready to sign in.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Revoke or replace the device' })).toBeNull();
    await act(async () => {
      release(json(200, riderDetailFixture(), etag('v2')));
      await second;
    });
    expect(await screen.findByText('Ready to sign in.')).toBeVisible();
    expect(reads()).toHaveLength(2);
  });
});

describe('the rider: a record that cannot be shown', () => {
  it('is a page of its own for a rider outside the session’s hubs, and for one that does not exist', async () => {
    const view = open(READER, { [RECORD]: () => refusal(403, 'HUB_SCOPE_VIOLATION') });
    expect(await screen.findByText(/hub your account does not work in/)).toBeVisible();
    view.unmount();
    api.restore();

    open(READER, { [RECORD]: () => refusal(404, 'NOT_FOUND') });
    expect(await screen.findByRole('heading', { level: 1, name: 'Rider not found' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to riders' })).toHaveAttribute(
      'href',
      '/admin/riders',
    );
  });

  it('is a page of its own for a session whose key is refused by the server', async () => {
    open(READER, { [RECORD]: () => refusal(403, 'PERMISSION_DENIED') });

    expect(await screen.findByText(cannotText('dispatch.read'))).toBeVisible();
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });

  // Break caught: an address that is not a rider's being sent to the API.
  it('is not found, with no request, for an address that is not an id', async () => {
    api = installFakeApi(staffApi(sessionWith(READER)));
    renderApp('/admin/riders/not-an-id');

    expect(await screen.findByRole('heading', { level: 1, name: 'Rider not found' })).toBeVisible();
    expect(api.requests.some((request) => request.url.includes('/ops/riders/'))).toBe(false);
  });
});

/* Rider onboarding (SLICE-009, S9.9): the application, for a reader who may see it, and the decision, for a holder of the approve key. The words were approved on 6 December 2026 (D-09-17). */

const DECIDE = `POST /ops/riders/${RIDER_ID}/approve`;
const REASONS = 'GET /reason-definitions';
/** Who decides a rider (a Senior Ops, by its keys): reads riders, decides them and reads the reasons. */
const APPROVER = [...READER, 'staff.identity.approve', 'settings.reason.read'];
/** The principal of the session the tests sign in as (`sessionFixture`). */
const ME = '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';

const waitingRecord = (application = riderApplicationFixture()) =>
  riderDetailFixture(pendingRider(), [], application);

const decidedAs = (status: 'ACTIVE' | 'REJECTED') =>
  riderDetailFixture(
    unboundRider({ status }),
    [],
    riderApplicationFixture({
      outcome: status === 'ACTIVE' ? 'APPROVED' : 'REJECTED',
      decided_by: RIDER_DECIDER_ID,
      decided_by_name: 'Yaw Boateng',
      decided_at: '2026-12-02T10:30:00Z',
      rejection_reason_code: status === 'REJECTED' ? 'RIDER_DETAILS_INCORRECT' : null,
    }),
  );

/** A rider who waits, read by an approver, with the reasons of a rejection and the decision answered as `decide` says. */
function openWaiting(
  keys: readonly string[] = APPROVER,
  decide: Handler = () => json(200, decidedAs('ACTIVE'), etag('v2')),
  record: Handler = () => json(200, waitingRecord(), etag('v1')),
) {
  return open(keys, {
    [RECORD]: record,
    [REASONS]: () => json(200, riderRejectionReasons()),
    [DECIDE]: decide,
  });
}

const decisions = () => api.requests.filter((request) => request.url.endsWith('/approve'));
const decisionPanel = () => screen.findByRole('region', { name: 'Decision' });
const dialog = () => screen.findByRole('alertdialog');

describe('the rider: the application', () => {
  // Break caught (AC-RIDER-12): an officer named to a reader the API gave no application, or the application inferred from the status.
  it('names no officer to a reader whose answer has no application, and shows the status', async () => {
    open(READER, { [RECORD]: () => json(200, riderDetailFixture(pendingRider(), []), etag('v1')) });

    const heading = await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' });
    const header = heading.closest<HTMLElement>('.ui-record-header');
    if (header === null) throw new Error('no record header');
    expect(within(header).getByText('Awaiting approval')).toBeVisible();
    expect(
      within(header).getByText(
        'This rider is waiting for approval and cannot sign in, be bound to a handset or be given a run.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Application' })).toBeNull();
    expect(screen.queryByText('Made by')).toBeNull();
    expect(screen.queryByText('Decided by')).toBeNull();
    // An officer without the key reads the rider and is offered no act, and is told why in plain words.
    expect(screen.queryByRole('button', { name: 'Approve rider' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Decision' })).toBeNull();
    expect(
      screen.getByText(
        new RegExp(cannotText('staff.identity.approve', 'approve or reject a rider')),
      ),
    ).toBeVisible();
    expect(factOf('Readiness')).toBe('Not ready: the rider is waiting for approval.');
  });

  it('shows who made a waiting rider and when, and that it is not decided yet, to a reader who may see it', async () => {
    openWaiting();

    const section = await screen.findByRole('region', { name: 'Application' });
    expect(within(section).getByText('Made by')).toBeVisible();
    expect(factOf('Made by')).toBe('Ama Owusu · 1 Dec, 09:00');
    expect(factOf('Decided by')).toBe('Not decided yet');
    expect(within(section).queryByText('Reason')).toBeNull();
    expect(document.body.textContent).not.toContain(RIDER_MAKER_ID);
  });

  // Break caught (surfaces/ops-portal.md, the rider record): a rejection read as an approval ("Approved by"), or a reason shown as its code.
  it('says Decided by for a rejection, with the reason in the catalogue’s words and never the code', async () => {
    open(APPROVER, {
      [RECORD]: () => json(200, decidedAs('REJECTED'), etag('v3')),
      [REASONS]: () => json(200, riderRejectionReasons()),
    });

    await screen.findByRole('region', { name: 'Application' });
    expect(factOf('Decided by')).toBe('Yaw Boateng · 2 Dec, 10:30');
    expect(await screen.findByText('Rider details require correction')).toBeVisible();
    expect(screen.queryByText(/Approved by|Rejected by/)).toBeNull();
    expect(document.body.textContent).not.toContain('RIDER_DETAILS_INCORRECT');
    // The status is the header's badge (the Standing panel says it in words too, since SLICE-009 Milestone B).
    const header = screen
      .getByRole('heading', { level: 1, name: 'Kwame Mensah' })
      .closest<HTMLElement>('.ui-record-header');
    if (header === null) throw new Error('no record header');
    expect(within(header).getByText('Rejected')).toBeVisible();
    // A decided rider offers no decision.
    expect(screen.queryByRole('region', { name: 'Decision' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve rider' })).toBeNull();
    expect(screen.getByText('A device cannot be registered for a rejected rider.')).toBeVisible();
  });

  it('says Decided by for an approval, and keeps the acts of an active rider as they were', async () => {
    open([...APPROVER, 'staff.device.register'], {
      [RECORD]: () => json(200, decidedAs('ACTIVE'), etag('v3')),
    });

    await screen.findByRole('region', { name: 'Application' });
    expect(factOf('Decided by')).toBe('Yaw Boateng · 2 Dec, 10:30');
    expect(screen.queryByText('Reason')).toBeNull();
    expect(screen.getByRole('link', { name: 'Register the first device' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Decision' })).toBeNull();
  });

  // Break caught: a code drawn where its words could not be read, or the reasons asked of the server by a session that cannot read them.
  it('says the reason was recorded when its words cannot be read, and never draws the code', async () => {
    open([...READER, 'staff.identity.approve'], {
      [RECORD]: () => json(200, decidedAs('REJECTED'), etag('v3')),
    });

    await screen.findByRole('region', { name: 'Application' });
    expect(factOf('Reason')).toBe('Recorded, but its words could not be read.');
    expect(api.requests.some((request) => request.url.includes('/reason-definitions'))).toBe(false);
    expect(document.body.textContent).not.toContain('RIDER_DETAILS_INCORRECT');
  });

  // Break caught: an application with an officer's address or a PIN, planted in the answer, drawn on the page.
  it('draws nothing of the application the guard did not judge', async () => {
    open(APPROVER, {
      [RECORD]: () =>
        json(
          200,
          {
            ...waitingRecord(),
            application: {
              ...riderApplicationFixture(),
              made_by_email: 'ama@example.test',
              pin: '482913',
            },
          },
          etag('v1'),
        ),
      [REASONS]: () => json(200, riderRejectionReasons()),
    });

    await screen.findByRole('region', { name: 'Application' });
    expect(document.body.textContent).not.toMatch(/ama@example|482913/);
  });
});

describe('the rider: the decision', () => {
  // Break caught (AC-RIDER-06): an approval sent with a key, without the version read, or with anything but the decision.
  it('approves from the header with the version read as If-Match, no key, and says what approval did and did not do', async () => {
    let reads = 0;
    const view = openWaiting(
      [...APPROVER, 'staff.device.register'],
      () => json(200, decidedAs('ACTIVE'), etag('v2')),
      () => {
        reads += 1;
        return reads === 1
          ? json(200, waitingRecord(), etag('v1'))
          : json(200, decidedAs('ACTIVE'), etag('v2'));
      },
    );

    await view.user.click(await screen.findByRole('button', { name: 'Approve rider' }));
    const confirm = await dialog();
    expect(within(confirm).getByText('Approve Kwame Mensah?')).toBeVisible();
    expect(
      within(confirm).getByText(/Nothing is issued: no PIN, no handset and no sign-in/),
    ).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Approve' }));

    expect(
      await screen.findByText(
        'Kwame Mensah is approved and active. They have no handset yet: register the first device to bind one.',
      ),
    ).toBeVisible();
    const [request] = decisions();
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ approved: true });
    // The record is read again, and the act of an active rider with no device follows.
    expect(await screen.findByRole('link', { name: 'Register the first device' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Decision' })).toBeNull();
  });

  // Break caught (AC-RIDER-07): a rejection sent without its reason or with a reason that is not the catalogue's.
  it('rejects with a reason of the catalogue and the note typed, after saying the rejection is final', async () => {
    const view = openWaiting(APPROVER, () => json(200, decidedAs('REJECTED'), etag('v2')));
    const panel = await decisionPanel();

    await view.user.click(within(panel).getByRole('radio', { name: /Reject/ }));
    const reason = await within(panel).findByRole('combobox', { name: /Reason/ });
    expect(
      within(reason)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Choose a reason',
      'Rider details require correction',
      'Rider creation not authorised',
    ]);
    await view.user.selectOptions(reason, 'RIDER_DETAILS_INCORRECT');
    await view.user.type(
      within(panel).getByRole('textbox', { name: /Note/ }),
      'Surname spelt wrong',
    );
    await view.user.click(within(panel).getByRole('button', { name: 'Review the decision' }));

    const confirm = await dialog();
    expect(within(confirm).getByText('Reject Kwame Mensah?')).toBeVisible();
    expect(within(confirm).getByText(/The rejection is final/)).toBeVisible();
    expect(within(confirm).getByText('Reason: Rider details require correction')).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Reject' }));

    expect(await screen.findByText('Kwame Mensah is rejected.')).toBeVisible();
    expect(await decisions()[0]?.json()).toEqual({
      approved: false,
      reason_code: 'RIDER_DETAILS_INCORRECT',
      note: 'Surname spelt wrong',
    });
    expect(decisions()[0]?.headers.get('If-Match')).toBe('"v1"');
  });

  it('asks for a choice, and for a reason on a rejection, before anything is sent', async () => {
    const view = openWaiting();
    const panel = await decisionPanel();

    await view.user.click(within(panel).getByRole('button', { name: 'Review the decision' }));
    expect(
      await within(panel).findByText('Choose whether to approve or reject this rider.'),
    ).toBeVisible();

    await view.user.click(within(panel).getByRole('radio', { name: /Reject/ }));
    await within(panel).findByRole('combobox', { name: /Reason/ });
    await view.user.click(within(panel).getByRole('button', { name: 'Review the decision' }));
    expect(await within(panel).findByText('Say why this rider is rejected.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(decisions()).toEqual([]);
  });

  // Break caught (surfaces/ops-portal.md): the maker told they cannot decide when they may (a Platform Admin), or not told that only one who may can.
  it('offers the maker the acts, with the note that only a Platform Admin decides a rider they made', async () => {
    openWaiting(APPROVER, undefined, () =>
      json(200, waitingRecord(riderApplicationFixture({ made_by: ME })), etag('v1')),
    );

    const panel = await decisionPanel();
    expect(
      within(panel).getByText(
        'You made this rider. Only a Platform Admin can approve or reject a rider they made; anyone else needs a different approver.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve rider' })).toBeVisible();
  });

  it.each([
    ['SELF_APPROVAL_FORBIDDEN', 422, 'You made this rider, so a different approver decides it.'],
    [
      'PERMISSION_DENIED',
      403,
      'An approver decides this. Your account can read this rider and cannot decide it.',
    ],
  ])(
    'tells a decision refused as %s in plain words, naming no role or key',
    async (code, status, words) => {
      const view = openWaiting(APPROVER, () => refusal(status, code));

      await view.user.click(await screen.findByRole('button', { name: 'Approve rider' }));
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Approve' }));

      expect(await within(await dialog()).findByText(words)).toBeVisible();
      expect(document.body.textContent).not.toMatch(
        /staff\.identity\.approve|Senior Ops|Ops Staff/,
      );
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  );

  // Break caught (surfaces/ops-portal.md, `stale/conflict`): a decision kept after the record moved, so that it is sent again on what was not read again, or the words typed lost.
  it('tells a rider that changed, clears the choice, keeps the note, and reads it again on Reload', async () => {
    let reads = 0;
    const view = openWaiting(
      APPROVER,
      () => refusal(409, 'STATE_CONFLICT'),
      () => {
        reads += 1;
        return json(200, waitingRecord(), etag(`v${String(reads)}`));
      },
    );
    const panel = await decisionPanel();
    await view.user.click(within(panel).getByRole('radio', { name: /Reject/ }));
    await view.user.selectOptions(
      await within(panel).findByRole('combobox', { name: /Reason/ }),
      'RIDER_DETAILS_INCORRECT',
    );
    await view.user.type(
      within(panel).getByRole('textbox', { name: /Note/ }),
      'Surname spelt wrong',
    );
    await view.user.click(within(panel).getByRole('button', { name: 'Review the decision' }));
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Reject' }));

    const confirm = await dialog();
    expect(await within(confirm).findByText(/This rider changed/)).toBeVisible();
    await view.user.click(within(confirm).getByRole('button', { name: 'Cancel' }));

    // The record says so too, with Reload; the choice is gone and the words typed stay.
    const banner = await screen.findByText(
      'This rider changed after you opened it, so nothing was decided. Read it again, then choose again.',
    );
    expect(banner).toBeVisible();
    expect(within(panel).getByRole('radio', { name: /Reject/ })).not.toBeChecked();
    expect(within(panel).getByRole('radio', { name: /Approve/ })).not.toBeChecked();
    expect(within(panel).getByRole('textbox', { name: /Note/ })).toHaveValue('Surname spelt wrong');
    // Nothing is decided on what was not read again: the header's approval waits for the read, and so does the panel's review, whose line says so (the SLICE-009 findings, item 3, 7 December 2026).
    expect(screen.queryByRole('button', { name: 'Approve rider' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Review the decision' })).toBeNull();
    expect(within(panel).getByText('Read the rider again before you decide.')).toBeVisible();

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    expect(screen.queryByText(/This rider changed/)).toBeNull();
    expect(await screen.findByRole('button', { name: 'Approve rider' })).toBeVisible();
    const again = await decisionPanel();
    expect(within(again).getByRole('button', { name: 'Review the decision' })).toBeVisible();
    expect(within(again).queryByText('Read the rider again before you decide.')).toBeNull();
    expect(within(again).getByRole('textbox', { name: /Note/ })).toHaveValue('Surname spelt wrong');
  });

  /** What the page says when a decision met a conflict, as the banner has it. */
  const CHANGED_WORDS =
    'This rider changed after you opened it, so nothing was decided. Read it again, then choose again.';

  /** A decision refused because the rider moved, and the dialog left for the page's own Reload: the page is out of date, on the version it read first. */
  async function conflictOf(view: ReturnType<typeof open>) {
    await view.user.click(await screen.findByRole('button', { name: 'Approve rider' }));
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Approve' }));
    expect(await within(await dialog()).findByText(/This rider changed/)).toBeVisible();
    return await dialog();
  }

  // Break caught (the external review, finding 3): the warning that the rider changed cleared when the reload was merely started, so that after a read that fails the page offers the approval again on the record the server has refused.
  it.each([
    ['a server fault', () => refusal(500, 'INTERNAL_ERROR')],
    ['no answer at all', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as const)(
    'keeps the warning, and the approval away, through a reload that fails with %s, and lifts both with the reload that mends',
    async (_label, failure) => {
      let reading = 0;
      const view = openWaiting(
        APPROVER,
        () => refusal(409, 'STATE_CONFLICT'),
        () => {
          reading += 1;
          if (reading === 1) return json(200, waitingRecord(), etag('v1'));
          if (reading === 2) return failure();
          // The rider as it is now: another phone number, which the page draws once it has this read.
          return json(
            200,
            riderDetailFixture(
              pendingRider({ phone: '+233200000042' }),
              [],
              riderApplicationFixture(),
            ),
            etag('v3'),
          );
        },
      );
      const confirm = await conflictOf(view);
      await view.user.click(within(confirm).getByRole('button', { name: 'Reload the record' }));

      // The reload failed: the page says so, it still says the rider changed, and the header offers no approval on the record the server refused.
      await waitFor(() => {
        expect(reading).toBe(2);
      });
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
      expect(await screen.findByText(CHANGED_WORDS)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Approve rider' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Review the decision' })).toBeNull();
      expect(factOf('Phone')).toBe('+233201234567');
      expect(decisions()).toHaveLength(1);

      // The way to read it again is still there, and the read that mends lifts the warning and shows the rider as it is now.
      await view.user.click(screen.getByRole('button', { name: 'Reload' }));
      await waitFor(() => {
        expect(reading).toBe(3);
      });
      await waitFor(() => {
        expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
      });
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(await screen.findByRole('button', { name: 'Approve rider' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Review the decision' })).toBeVisible();
      expect(factOf('Phone')).toBe('+233200000042');
      expect(decisions()).toHaveLength(1);
    },
  );

  // Break caught: the warning that goes only with a read that brings another version, so that a decision refused for a rider that did not move (the version read is the one that was refused) leaves the page out of date for good, with no approval offered.
  it('lifts the warning with a read that succeeded even when the version it brings is the one that was refused', async () => {
    let reading = 0;
    const view = openWaiting(
      APPROVER,
      () => refusal(409, 'STATE_CONFLICT'),
      () => {
        reading += 1;
        return json(200, waitingRecord(), etag('v1'));
      },
    );
    const confirm = await conflictOf(view);
    await view.user.click(within(confirm).getByRole('button', { name: 'Reload the record' }));

    await waitFor(() => {
      expect(reading).toBe(2);
    });
    await waitFor(() => {
      expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
    });
    expect(await screen.findByRole('button', { name: 'Approve rider' })).toBeVisible();
    expect(decisions()).toHaveLength(1);
  });

  // Break caught: a rider that is not there any more, told at a reload that follows a conflict, shown as the record the page held, with its acts.
  it('shows a rider that is gone as that, with nothing offered, when the reload after a conflict says so', async () => {
    let reading = 0;
    const view = openWaiting(
      APPROVER,
      () => refusal(409, 'STATE_CONFLICT'),
      () => {
        reading += 1;
        return reading === 1 ? json(200, waitingRecord(), etag('v1')) : refusal(404, 'NOT_FOUND');
      },
    );
    const confirm = await conflictOf(view);
    await view.user.click(within(confirm).getByRole('button', { name: 'Reload the record' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Rider not found' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve rider' })).toBeNull();
    expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
    expect(decisions()).toHaveLength(1);
  });

  // Kept as a lock (no one-line break of today's code turns it red: the rider that is opened in its place is read, and the page of the rider that was left is gone with its state): the warning of one rider is never carried to another.
  it('starts the rider it is moved to without the warning of the one it left', async () => {
    const view = openWaiting();
    api.on(`GET /ops/riders/${OTHER_RIDER_ID}`, () =>
      json(
        200,
        riderDetailFixture(pendingRider({ id: OTHER_RIDER_ID, full_name: 'Esi Owusu' }), []),
        etag('v1'),
      ),
    );
    api.on(DECIDE, () => refusal(409, 'STATE_CONFLICT'));
    await conflictOf(view);
    await view.user.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(CHANGED_WORDS)).toBeVisible();

    await act(async () => {
      await view.router.navigate(`/admin/riders/${OTHER_RIDER_ID}`);
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'Esi Owusu' })).toBeVisible();
    expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
    expect(screen.getByRole('button', { name: 'Approve rider' })).toBeVisible();
  });

  // Break caught: a note of more than one line sent from the header, which the server refuses with nothing marked on the page.
  it('marks a note of more than one line before an approval from the header is confirmed', async () => {
    const view = openWaiting();
    const panel = await decisionPanel();
    await view.user.type(within(panel).getByRole('textbox', { name: /Note/ }), 'one{Enter}two');

    await view.user.click(screen.getByRole('button', { name: 'Approve rider' }));

    expect(within(panel).getByRole('textbox', { name: /Note/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(decisions()).toEqual([]);
  });

  // Break caught (surfaces/ops-portal.md): an application kept in the browser, so that another visit decides on what was read before.
  it('reads the rider from the server on every visit, and keeps nothing of the application', async () => {
    const view = openWaiting();
    await screen.findByRole('region', { name: 'Application' });
    api.on('GET /ops/riders', () => json(200, { items: [], next_page_token: null }));

    await act(async () => {
      await view.router.navigate('/admin/riders');
    });
    await screen.findByRole('heading', { level: 1, name: 'Riders' });
    await act(async () => {
      await view.router.navigate(`/admin/riders/${RIDER_ID}`);
    });

    await screen.findByRole('region', { name: 'Application' });
    expect(reads()).toHaveLength(2);
  });
});

describeInterfaceStates('The rider', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      open(READER, { [RECORD]: () => gate });
      expect(await screen.findByText('Loading the rider…')).toBeInTheDocument();
      // The way back is there while the rider is read, and it is the same link once the page has replaced the loading state: a press on it is not lost to the page replacing it.
      const back = screen.getByRole('link', { name: 'Back to riders' });
      expect(back).toHaveAttribute('href', '/admin/riders');
      await act(async () => {
        release(json(200, riderDetailFixture(), etag('v1')));
        await gate;
      });
      await screen.findByText('This rider is active.');
      expect(screen.getByRole('link', { name: 'Back to riders' })).toBe(back);
    },
  },
  empty: {
    test: async () => {
      open(READER, {
        [RECORD]: () => json(200, riderDetailFixture(unboundRider(), []), etag('v1')),
      });
      expect(
        await screen.findByText('No device has been registered for this rider.'),
      ).toBeVisible();
    },
  },
  'validation error': {
    inapplicable:
      'The page asks the person for nothing and sends no input of theirs; the address is judged as an id before anything is sent (the not-found page).',
  },
  error: {
    test: async () => {
      open(READER, { [RECORD]: () => refusal(500, 'INTERNAL') });
      expect(await screen.findByText('This rider could not be loaded.')).toBeVisible();
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const view = open(READER, {
        [RECORD]: () => {
          attempts += 1;
          return attempts === 1
            ? refusal(503, 'SETTING_MISSING')
            : json(200, riderDetailFixture(), etag('v1'));
        },
      });
      await view.user.click(await screen.findByRole('button', { name: /Try again/ }));
      expect(await screen.findByText('This rider is active.')).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    // The decision on a rider awaiting approval (SLICE-009) is the one act of this page; the device acts are on their own pages, whose tests show theirs.
    test: async () => {
      const view = openWaiting(APPROVER, () => refusal(409, 'STATE_CONFLICT'));
      await view.user.click(await screen.findByRole('button', { name: 'Approve rider' }));
      await view.user.click(within(await dialog()).getByRole('button', { name: 'Approve' }));
      expect(await within(await dialog()).findByText(/This rider changed/)).toBeVisible();
      expect(
        within(await dialog()).getByRole('button', { name: 'Reload the record' }),
      ).toBeVisible();
    },
  },
  success: {
    test: async () => {
      open(REVOKER);
      expect(await screen.findByText('Ready to sign in.')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Revoke or replace the device' })).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(['staff.read']);
      expect(await screen.findByText(cannotText('dispatch.read'))).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Kwame Mensah' })).toBeNull();
    },
  },
});
