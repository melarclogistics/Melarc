import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import { renderApp } from '../../../test-support/render-app';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import {
  vendorAccountFixture,
  vendorEligibilityFixture,
  vendorOrganizationFixture,
  VENDOR_ACCOUNT_ID,
  VENDOR_HUB_ID,
  VENDOR_ORGANIZATION_ID,
} from '../../../test-support/vendor-fixture';

/**
 * The standing of a vendor on its record (SLICE-008, Milestone D, S8.27): the acts that suspend it, lift the suspension and end the relationship, and a Platform Admin's security holds. Each is for the holders of its
 * keys alone, asks for a reason, is sent on the version read, and **says next to the act that a suspension changes no order, price or amount owed**.
 */
const RECORD = `GET /ops/vendors/${VENDOR_ACCOUNT_ID}`;
const APPLICATION = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}`;
const ELIGIBILITY = `GET /vendors/${VENDOR_ORGANIZATION_ID}/operational-eligibility`;
const SUSPEND = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/suspension`;
const LIFT = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/suspension/lift`;
const TERMINATE = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/termination`;
const HOLDS = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}/security-holds`;
const OPEN = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/security-holds`;
const HOLD_ID = '4c5d6e7f-8091-4a2b-8c3d-4e5f6a7b8c9d';
const ADMIN = [
  'vendor.read',
  'vendor.suspension.create',
  'vendor.suspension.lift',
  'vendor.organization.terminate',
  'vendor.security_hold.manage',
];

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

const hold = (over: Record<string, unknown> = {}) => ({
  id: HOLD_ID,
  vendor_organization_id: VENDOR_ORGANIZATION_ID,
  state: 'OPEN',
  opened_by: '5d6e7f80-91a2-4b3c-8d4e-5f6a7b8c9d0e',
  opened_at: '2026-12-01T09:00:00Z',
  open_reason: 'A forged waybill',
  cleared_by: null,
  cleared_at: null,
  clear_reason: null,
  ...over,
});

function open(keys: readonly string[], status = 'ACTIVE', handlers: Record<string, Handler> = {}) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: VENDOR_HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [RECORD]: () => json(200, { account: vendorAccountFixture(), devices: [] }, etag('v1')),
        [APPLICATION]: () =>
          json(
            200,
            vendorOrganizationFixture({ operational_status: status as 'ACTIVE' }),
            etag('o1'),
          ),
        [ELIGIBILITY]: () => json(200, vendorEligibilityFixture()),
        ...(keys.includes('vendor.security_hold.manage')
          ? { [HOLDS]: () => json(200, { items: [], next_page_token: null }) }
          : {}),
        ...handlers,
      },
    ),
  );
  return renderApp(`/admin/vendors/${VENDOR_ACCOUNT_ID}`);
}
const writes = () => api.requests.filter((request) => request.method === 'POST');

describe('the standing of a vendor', () => {
  it('shows an active vendor with the one act its keys allow, and says what a suspension does not change', async () => {
    open(ADMIN);

    const panel = (await screen.findByRole('heading', { name: 'Standing' })).closest('.ui-panel');
    const inside = within(panel as HTMLElement);
    expect(await inside.findByText('This vendor is active.')).toBeVisible();
    expect(inside.getByText(/It changes no order, price or amount owed/)).toBeVisible();
    expect(inside.getByRole('button', { name: 'Suspend this vendor' })).toBeVisible();
    expect(inside.queryByRole('button', { name: 'Lift the suspension' })).toBeNull();
    expect(inside.queryByRole('button', { name: 'End the relationship' })).toBeNull();
  });

  it('shows nothing of it to a session that holds none of the keys, and asks for nothing', async () => {
    open(['vendor.read']);

    expect(await screen.findByText('This vendor may book pickups.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Standing' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Security holds' })).toBeNull();
    expect(api.requests.some((request) => request.url.includes('security-holds'))).toBe(false);
  });

  it('asks for the grounds and a reason before it asks to confirm, then suspends on the version read', async () => {
    const view = open(ADMIN, 'ACTIVE', {
      [SUSPEND]: () =>
        json(200, vendorOrganizationFixture({ operational_status: 'SUSPENDED' }), etag('o2')),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Suspend this vendor' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Suspend this vendor?' });

    await view.user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    expect(within(dialog).getByText('Choose one of the four grounds.')).toBeVisible();
    expect(within(dialog).getByText('Say why. A reason is needed for this.')).toBeVisible();
    expect(writes()).toEqual([]);

    await view.user.selectOptions(
      within(dialog).getByRole('combobox', { name: /Grounds/ }),
      'Non-payment, overdue beyond policy',
    );
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'Six weeks unpaid',
    );
    await view.user.click(within(dialog).getByRole('button', { name: 'Suspend' }));

    expect(
      await screen.findByText(
        'The vendor is suspended. Nothing it owes or has ordered was changed.',
      ),
    ).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('If-Match')).toBe('"o1"');
    expect(await request?.json()).toEqual({
      grounds: 'NON_PAYMENT_OVERDUE',
      reason: 'Six weeks unpaid',
    });
  });

  it('offers to lift and to end a suspended vendor, says what each does, and lifts with a reason', async () => {
    const view = open(ADMIN, 'SUSPENDED', {
      [LIFT]: () => json(200, vendorOrganizationFixture(), etag('o3')),
    });
    const panel = (await screen.findByRole('heading', { name: 'Standing' })).closest('.ui-panel');
    const inside = within(panel as HTMLElement);
    expect(await inside.findByText('This vendor is suspended.')).toBeVisible();
    expect(inside.getByText(/does not turn the allowance back on/)).toBeVisible();
    expect(inside.getByText(/What the vendor owes stays owed and payable/)).toBeVisible();
    expect(inside.getByRole('button', { name: 'End the relationship' })).toBeVisible();

    await view.user.click(inside.getByRole('button', { name: 'Lift the suspension' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Lift the suspension?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'They paid');
    await view.user.click(within(dialog).getByRole('button', { name: 'Lift the suspension' }));

    expect(
      await screen.findByText('The suspension is lifted and every held item is resumed.'),
    ).toBeVisible();
    expect(await writes()[0]?.json()).toEqual({ reason: 'They paid' });
  });

  it('tells a suspension made by a higher authority in plain words, and a stale version as one', async () => {
    const view = open(['vendor.read', 'vendor.suspension.lift'], 'SUSPENDED', {
      [LIFT]: () => refusal(403, 'INSUFFICIENT_AUTHORITY'),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Lift the suspension' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Lift the suspension?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'They paid');
    await view.user.click(within(dialog).getByRole('button', { name: 'Lift the suspension' }));

    expect(
      await within(dialog).findByText(
        'This suspension was made by a higher authority, so only that authority can lift it.',
      ),
    ).toBeVisible();
    // No act of ending is offered to a session without the key.
    expect(screen.queryByRole('button', { name: 'End the relationship' })).toBeNull();
  });

  it('ends the relationship with a reason, and says it cannot be undone', async () => {
    const view = open(ADMIN, 'SUSPENDED', {
      [TERMINATE]: () =>
        json(200, vendorOrganizationFixture({ operational_status: 'TERMINATED' }), etag('o4')),
    });
    await view.user.click(await screen.findByRole('button', { name: 'End the relationship' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End the relationship?' });
    expect(within(dialog).getByText(/This cannot be undone/)).toBeVisible();
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Contract ended');
    await view.user.click(within(dialog).getByRole('button', { name: 'End the relationship' }));

    expect(await screen.findByText('The relationship has ended.')).toBeVisible();
    expect(writes()[0]?.headers.get('If-Match')).toBe('"o1"');
  });
});

describe('the security holds of a vendor', () => {
  it('says what a hold does and does not, lists the holds and opens one with a reason under a key', async () => {
    let opened = false;
    const view = open(ADMIN, 'ACTIVE', {
      [HOLDS]: () => json(200, { items: opened ? [hold()] : [], next_page_token: null }),
      [OPEN]: () => {
        opened = true;
        return json(201, hold());
      },
    });
    const panel = (await screen.findByRole('heading', { name: 'Security holds' })).closest(
      '.ui-panel',
    );
    const inside = within(panel as HTMLElement);
    expect(
      inside.getByText(/Work already moving continues and the vendor can still sign in/),
    ).toBeVisible();
    expect(await inside.findByText('This vendor has no security hold.')).toBeVisible();

    await view.user.click(inside.getByRole('button', { name: 'Open a security hold' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Open a security hold?' });
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'A forged waybill',
    );
    await view.user.click(within(dialog).getByRole('button', { name: 'Open the hold' }));

    expect(await screen.findByText('The security hold is open.')).toBeVisible();
    expect(writes()[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await writes()[0]?.json()).toEqual({ reason: 'A forged waybill' });
    expect(await within(panel as HTMLElement).findByText(/A forged waybill/)).toBeVisible();
  });

  it('clears an open hold with a reason, and shows a cleared one with who cleared it and why', async () => {
    const clear = `POST /security-holds/${HOLD_ID}/clear`;
    let cleared = false;
    const view = open(ADMIN, 'ACTIVE', {
      [HOLDS]: () =>
        json(200, {
          items: [
            cleared
              ? hold({
                  state: 'CLEARED',
                  cleared_at: '2026-12-02T09:00:00Z',
                  cleared_by: '6e7f8091-a2b3-4c4d-8e5f-6a7b8c9d0e1f',
                  clear_reason: 'Looked into',
                })
              : hold(),
          ],
          next_page_token: null,
        }),
      [clear]: () => {
        cleared = true;
        return json(
          200,
          hold({
            state: 'CLEARED',
            cleared_at: '2026-12-02T09:00:00Z',
            cleared_by: '6e7f8091-a2b3-4c4d-8e5f-6a7b8c9d0e1f',
            clear_reason: 'Looked into',
          }),
        );
      },
    });
    await view.user.click(await screen.findByRole('button', { name: /Clear the hold opened/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Clear this security hold?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Looked into');
    await view.user.click(within(dialog).getByRole('button', { name: 'Clear the hold' }));

    expect(await screen.findByText('The security hold is cleared.')).toBeVisible();
    expect(await screen.findByText(/Cleared .*: Looked into/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Clear the hold opened/ })).toBeNull();
  });
});
