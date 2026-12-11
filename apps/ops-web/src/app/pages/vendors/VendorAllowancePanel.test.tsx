import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import { renderApp } from '../../../test-support/render-app';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import type { VendorOrganizationStatus } from '../../../platform/vendor/vendor-shape';
import {
  pendingOrganizationFixture,
  vendorAccountFixture,
  vendorEligibilityFixture,
  vendorOrganizationFixture,
  VENDOR_ACCOUNT_ID,
  VENDOR_HUB_ID,
  VENDOR_ORGANIZATION_ID,
} from '../../../test-support/vendor-fixture';

/**
 * The account allowance on a vendor's record (`getVendorAllowance`, `enableVendorAllowance`, `disableVendorAllowance`; SLICE-008, Milestone C; the Product Owner's decision of 30 November 2026, D-08-10 option (b)):
 * a Platform Admin records the decision with a reason in either direction, on the version read, and **the screen says what it changes and what it does not**: goods do not leave unpaid, and no order, price or
 * amount owed changes. The eligibility beneath it says the vendor still pays before dispatch.
 */
const RECORD = `GET /ops/vendors/${VENDOR_ACCOUNT_ID}`;
const APPLICATION = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}`;
const ELIGIBILITY = `GET /vendors/${VENDOR_ORGANIZATION_ID}/operational-eligibility`;
const ALLOWANCE = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}/allowance`;
const ENABLE = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/allowance/enable`;
const DISABLE = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/allowance/disable`;
const ADMIN_KEYS = [
  'vendor.read',
  'vendor.allowance.enable',
  'vendor.allowance.disable',
  'vendor.pickup_location.manage',
];

const allowance = (over: Record<string, unknown> = {}) => ({
  id: '9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
  vendor_organization_id: VENDOR_ORGANIZATION_ID,
  state: 'DISABLED_PREPAYMENT_ONLY',
  decided_by: null,
  decided_at: null,
  reason: null,
  version: '"a1"',
  ...over,
});

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = ADMIN_KEYS,
  handlers: Record<string, Handler> = {},
  standing: VendorOrganizationStatus = 'ACTIVE',
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: VENDOR_HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [RECORD]: () =>
          json(
            200,
            {
              account: vendorAccountFixture(
                standing === 'ACTIVE' ? {} : { operational_status: standing },
              ),
              devices: [],
            },
            etag('v1'),
          ),
        [APPLICATION]: () =>
          json(
            200,
            standing === 'PENDING_SENIOR_OPS_REVIEW'
              ? pendingOrganizationFixture()
              : vendorOrganizationFixture(
                  standing === 'ACTIVE' ? {} : { operational_status: standing },
                ),
            etag('o1'),
          ),
        [`GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}/pickup-locations`]: () =>
          json(200, { items: [] }),
        [ELIGIBILITY]: () => json(200, vendorEligibilityFixture()),
        [ALLOWANCE]: () => json(200, allowance(), etag('a1')),
        ...handlers,
      },
    ),
  );
  return renderApp(`/admin/vendors/${VENDOR_ACCOUNT_ID}`);
}

const writes = () => api.requests.filter((request) => request.method === 'POST');

describe('the account allowance: what the record shows', () => {
  it('says plainly what turning it on does and does not do, and where it stands', async () => {
    open();

    const panel = (await screen.findByRole('heading', { name: 'Account allowance' })).closest(
      '.ui-panel',
    );
    expect(panel).not.toBeNull();
    const inside = within(panel as HTMLElement);
    expect(
      await inside.findByText(/Turning the allowance on does not let goods leave unpaid\./),
    ).toBeVisible();
    expect(
      inside.getByText(
        /Whatever part of a delivery charge the vendor owes is still paid before dispatch/,
      ),
    ).toBeVisible();
    expect(
      inside.getByText(
        /changes no existing order, price or amount owed\. Credit, billing and statements come later/,
      ),
    ).toBeVisible();
    expect(await inside.findByText('The allowance is off.')).toBeVisible();
    expect(inside.getByText(/It has never been changed\./)).toBeVisible();
    expect(inside.getByRole('button', { name: 'Turn the allowance on' })).toBeVisible();
  });

  it('makes no promise of credit: no amount, no limit, no word that credit can be used', async () => {
    open();

    const panel = (await screen.findByRole('heading', { name: 'Account allowance' })).closest(
      '.ui-panel',
    );
    await within(panel as HTMLElement).findByText('The allowance is off.');
    const text = (panel as HTMLElement).textContent;
    expect(text).not.toMatch(/GH₵|limit|exposure|on credit|credit (is|will|can)/i);
  });

  it('shows what the platform says of booking and payment: the vendor may book, and pays before dispatch', async () => {
    open();

    expect(await screen.findByText('This vendor may book pickups.')).toBeVisible();
    expect(
      screen.getByText('What this vendor owes on an order is paid before dispatch.'),
    ).toBeVisible();
  });

  it('shows no allowance to a session without the two keys, asks for none, and still tells booking and payment', async () => {
    open(['vendor.read', 'vendor.pickup_location.manage']);

    expect(await screen.findByText('This vendor may book pickups.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Account allowance' })).toBeNull();
    expect(api.requests.some((request) => request.url.includes('/allowance'))).toBe(false);
  });

  it('offers no act while the application is not approved, and says why', async () => {
    open(ADMIN_KEYS, {}, 'PENDING_SENIOR_OPS_REVIEW');

    expect(
      await screen.findByText(
        'The allowance can be decided once the vendor’s application is approved.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /Turn the allowance/ })).toBeNull();
  });

  // Break caught: a rejected or terminated vendor told that its application is still to be approved, when both are final.
  it.each([
    ['REJECTED', 'A rejected vendor’s allowance cannot be changed.'],
    ['TERMINATED', 'A terminated vendor’s allowance cannot be changed.'],
  ] as const)(
    'offers no act for a %s vendor, and says the allowance cannot be changed',
    async (standing, words) => {
      open(ADMIN_KEYS, {}, standing);

      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.queryByRole('button', { name: /Turn the allowance/ })).toBeNull();
      expect(
        screen.queryByText(
          'The allowance can be decided once the vendor’s application is approved.',
        ),
      ).toBeNull();
    },
  );

  it('offers only the act the session holds the key of: the one that turns it off, once it is on', async () => {
    open(['vendor.read', 'vendor.allowance.enable'], {
      [ALLOWANCE]: () =>
        json(
          200,
          allowance({
            state: 'ENABLED',
            version: '"a2"',
            decided_at: '2026-11-30T09:00:00Z',
            reason: 'Checked',
          }),
          etag('a2'),
        ),
    });

    expect(await screen.findByText('The allowance is on.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Turn the allowance off' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn the allowance on' })).toBeNull();
  });
});

describe('the account allowance: turning it on and off', () => {
  it('asks for a reason before it asks to confirm, and sends nothing without one', async () => {
    const view = open();
    await view.user.click(await screen.findByRole('button', { name: 'Turn the allowance on' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn the allowance on?' });

    await view.user.click(within(dialog).getByRole('button', { name: 'Turn on' }));

    expect(
      within(dialog).getByText('Say why. A reason is needed to turn the allowance on or off.'),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  });

  it('says in the dialog what it changes and what it does not, then sends the reason on the version read', async () => {
    let on = false;
    const view = open(ADMIN_KEYS, {
      [ALLOWANCE]: () =>
        on
          ? json(
              200,
              allowance({
                state: 'ENABLED',
                version: '"a2"',
                decided_at: '2026-11-30T09:00:00Z',
                reason: 'Checked in person',
              }),
              etag('a2'),
            )
          : json(200, allowance(), etag('a1')),
      [ENABLE]: () => {
        on = true;
        return json(
          200,
          allowance({
            state: 'ENABLED',
            version: '"a2"',
            decided_at: '2026-11-30T09:00:00Z',
            reason: 'Checked in person',
          }),
          etag('a2'),
        );
      },
    });
    await view.user.click(await screen.findByRole('button', { name: 'Turn the allowance on' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn the allowance on?' });
    expect(within(dialog).getByText(/does not let goods leave unpaid/)).toBeVisible();
    expect(
      within(dialog).getByText(/changes no existing order, price or amount owed/),
    ).toBeVisible();
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'Checked in person',
    );

    await view.user.click(within(dialog).getByRole('button', { name: 'Turn on' }));

    expect(
      await screen.findByText(
        'The allowance is on. Every amount the vendor owes is still paid before dispatch.',
      ),
    ).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('If-Match')).toBe('"a1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ reason: 'Checked in person' });
    expect(await screen.findByRole('button', { name: 'Turn the allowance off' })).toBeVisible();
    // Still prepayment: the screen draws what the platform says, and the platform says the vendor pays before dispatch.
    expect(
      screen.getByText('What this vendor owes on an order is paid before dispatch.'),
    ).toBeVisible();
  });

  it('turns it off with a reason too, on the version it was read at', async () => {
    const view = open(ADMIN_KEYS, {
      [ALLOWANCE]: () =>
        json(
          200,
          allowance({
            state: 'ENABLED',
            version: '"a2"',
            decided_at: '2026-11-30T09:00:00Z',
            reason: 'Checked',
          }),
          etag('a2'),
        ),
      [DISABLE]: () => json(200, allowance({ version: '"a3"', reason: 'Back' }), etag('a3')),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Turn the allowance off' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn the allowance off?' });
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'Back to prepayment',
    );

    await view.user.click(within(dialog).getByRole('button', { name: 'Turn off' }));

    expect(await screen.findByText('The allowance is off.', { selector: 'p' })).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('If-Match')).toBe('"a2"');
    expect(await request?.json()).toEqual({ reason: 'Back to prepayment' });
  });

  // D-08-03, the Product Owner's correction of 6 December 2026: a suspension does not move the allowance, and a Platform Admin may turn it off while the vendor is suspended, and not on.
  it('turns it off while the vendor is suspended, on the version it was read at, and says nothing of an application', async () => {
    const view = open(
      ADMIN_KEYS,
      {
        [ALLOWANCE]: () =>
          json(
            200,
            allowance({
              state: 'ENABLED',
              version: '"a2"',
              decided_at: '2026-11-30T09:00:00Z',
              reason: 'Checked',
            }),
            etag('a2'),
          ),
        [DISABLE]: () => json(200, allowance({ version: '"a3"', reason: 'Off' }), etag('a3')),
      },
      'SUSPENDED',
    );
    await view.user.click(await screen.findByRole('button', { name: 'Turn the allowance off' }));
    expect(
      screen.queryByText('The allowance can be decided once the vendor’s application is approved.'),
    ).toBeNull();
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn the allowance off?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Off');

    await view.user.click(within(dialog).getByRole('button', { name: 'Turn off' }));

    expect(await screen.findByText('The allowance is off.', { selector: 'p' })).toBeVisible();
    const [request] = writes();
    expect(request?.url).toContain('/allowance/disable');
    expect(request?.headers.get('If-Match')).toBe('"a2"');
  });

  it('offers no way to turn it on while the vendor is suspended, and says when it can be', async () => {
    open(ADMIN_KEYS, {}, 'SUSPENDED');

    expect(await screen.findByText('The allowance is off.')).toBeVisible();
    expect(
      screen.getByText('The allowance can be turned on once the suspension is lifted.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /Turn the allowance/ })).toBeNull();
    expect(
      screen.queryByText('The allowance can be decided once the vendor’s application is approved.'),
    ).toBeNull();
  });

  it('says the allowance changed after it was opened, changes nothing, and offers the record again', async () => {
    const view = open(ADMIN_KEYS, { [ENABLE]: () => refusal(409, 'STATE_CONFLICT') });
    await view.user.click(await screen.findByRole('button', { name: 'Turn the allowance on' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn the allowance on?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Because');

    await view.user.click(within(dialog).getByRole('button', { name: 'Turn on' }));

    expect(
      await within(dialog).findByText(
        'The allowance changed after you opened it, so nothing was changed. Read the record again, then try again.',
      ),
    ).toBeVisible();
  });
});
