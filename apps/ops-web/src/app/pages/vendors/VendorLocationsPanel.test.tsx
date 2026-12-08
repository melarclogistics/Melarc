import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { cannotText } from '../../../platform/problem/capability-words';
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import { savedLocationFixture } from '../../../test-support/pickup-fixture';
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
 * The saved pickup locations on a vendor's record (`listVendorPickupLocations`, `createVendorPickupLocation`, `updateVendorPickupLocation`, `setDefaultVendorPickupLocation`,
 * `deactivateVendorPickupLocation`; SLICE-008, Milestone B): the list, the four acts, each with its own confirmation, on the version read and under its words. A booking already made is never changed.
 */
const RECORD = `GET /ops/vendors/${VENDOR_ACCOUNT_ID}`;
const APPLICATION = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}`;
const LIST = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}/pickup-locations`;
const ELIGIBILITY = `GET /vendors/${VENDOR_ORGANIZATION_ID}/operational-eligibility`;
const CREATE = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/pickup-locations`;
const MAIN = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const SECOND = '2b3c4d5e-6f70-4b8c-9d0e-1f2a3b4c5d6e';
const KEYS = ['vendor.read', 'vendor.pickup_location.manage'];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

const main = (over = {}) =>
  savedLocationFixture({
    id: MAIN,
    vendor_organization_id: VENDOR_ORGANIZATION_ID,
    label: 'Main shop',
    location: { address: '14 Ring Road, Accra', landmark: 'Blue gate' },
    is_default: true,
    version: '"vMain1"',
    ...over,
  });
const second = (over = {}) =>
  savedLocationFixture({
    id: SECOND,
    vendor_organization_id: VENDOR_ORGANIZATION_ID,
    label: 'Warehouse',
    location: { address: '9 Spintex Road, Accra' },
    is_default: false,
    version: '"vSecond1"',
    ...over,
  });

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  items: readonly unknown[] = [main(), second()],
  handlers: Record<string, Handler> = {},
  keys: readonly string[] = KEYS,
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
        [LIST]: () => json(200, { items }),
        [ELIGIBILITY]: () => json(200, vendorEligibilityFixture()),
        ...handlers,
      },
    ),
  );
  return renderApp(`/admin/vendors/${VENDOR_ACCOUNT_ID}`);
}

const rowAt = (rows: readonly HTMLElement[], index: number): HTMLElement => {
  const row = rows[index];
  if (row === undefined) throw new Error(`no row ${String(index)}`);
  return row;
};
const writes = () => api.requests.filter((request) => ['POST', 'PATCH'].includes(request.method));

describe('the saved locations of a vendor: what the record shows', () => {
  it('lists every location with where it stands, the default first, and the acts a holder of the key has', async () => {
    open([
      main(),
      second(),
      second({ id: randomId(3), label: 'Old depot', active: false, version: '"vOld"' }),
    ]);

    const table = await screen.findByRole('table', { name: 'Saved pickup locations' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rowAt(rows, 0)).getByText('Main shop')).toBeVisible();
    expect(within(rowAt(rows, 0)).getByText(/14 Ring Road, Accra \(Blue gate\)/)).toBeVisible();
    expect(within(rowAt(rows, 0)).getByText('Default')).toBeVisible();
    expect(within(rowAt(rows, 1)).getByText('In use')).toBeVisible();
    expect(within(rowAt(rows, 2)).getByText('Retired')).toBeVisible();
    // The default cannot be retired while another is in use, and says so; a retired location offers only a change.
    expect(screen.queryByRole('button', { name: 'Retire Main shop' })).toBeNull();
    expect(screen.getByText('Choose another default to retire it.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retire Warehouse' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Make Warehouse the default' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retire Old depot' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make Old depot the default' })).toBeNull();
  });

  it('tells a session without the key what it cannot do, and asks for nothing', async () => {
    open([], {}, ['vendor.read']);

    expect(
      await screen.findByText(
        cannotText('vendor.pickup_location.manage', 'manage a vendor’s saved locations'),
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a location' })).toBeNull();
  });

  it('tells a vendor with no location that it has none, and that the first becomes the default', async () => {
    open([]);

    expect(
      await screen.findByText(/no saved location yet. The first one you add becomes its default/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add a location' })).toBeVisible();
  });

  // Break caught: an Add offered to a vendor whose application waits, which the server would refuse.
  it('offers no new location while the application is not approved, and says why', async () => {
    open([], {}, KEYS, 'PENDING_SENIOR_OPS_REVIEW');

    expect(
      await screen.findByText('A location can be saved once the vendor’s application is approved.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a location' })).toBeNull();
  });

  // Break caught: a suspended, rejected or terminated vendor told that its application is still to be approved.
  it.each([
    ['SUSPENDED', 'A location can be added once the suspension is lifted.'],
    ['REJECTED', 'No location can be added for a rejected vendor.'],
    ['TERMINATED', 'No location can be added for a terminated vendor.'],
  ] as const)(
    'offers no new location for a %s vendor, and says why in words that fit it',
    async (standing, words) => {
      open([], {}, KEYS, standing);

      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Add a location' })).toBeNull();
      expect(
        screen.queryByText('A location can be saved once the vendor’s application is approved.'),
      ).toBeNull();
    },
  );

  it('tells a failed read as a failure and not as no locations', async () => {
    open([], { [LIST]: () => refusal(500, 'INTERNAL_ERROR') });

    await waitFor(() => {
      expect(screen.getByText('The vendor’s saved locations could not be loaded.')).toBeVisible();
    });
    expect(screen.queryByText(/no saved location yet/)).toBeNull();
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });
});

describe('the saved locations of a vendor: adding one', () => {
  it('asks for a name and an address before it asks to confirm, and sends nothing without them', async () => {
    const view = open([]);
    await view.user.click(await screen.findByRole('button', { name: 'Add a location' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Add a saved location?' });

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the location' }));

    expect(
      within(dialog).getByText(
        'Give the location a short name on one line, for example Main shop.',
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText('Enter the address to collect from, on one line.'),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  });

  it('saves under a key with only the fields the contract has, says it is the default, and reads the list again', async () => {
    let saved = false;
    const view = open([], {
      [LIST]: () => json(200, { items: saved ? [main()] : [] }),
      [CREATE]: () => {
        saved = true;
        return json(200, main(), etag('vMain1'));
      },
    });
    await view.user.click(await screen.findByRole('button', { name: 'Add a location' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Add a saved location?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Main shop');
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Address/ }),
      '14 Ring Road, Accra',
    );
    await view.user.type(within(dialog).getByRole('textbox', { name: /Landmark/ }), 'Blue gate');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the location' }));

    expect(await screen.findByText('Main shop is saved and is the default.')).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.headers.has('If-Match')).toBe(false);
    expect(await request?.json()).toEqual({
      label: 'Main shop',
      location: { address: '14 Ring Road, Accra', landmark: 'Blue gate' },
    });
    expect(await screen.findByRole('table', { name: 'Saved pickup locations' })).toBeVisible();
  });

  // Break caught (the Product Owner's ruling of 7 December 2026 on the wording of SLICE-008's vendor record): *Add a location* is offered for an approved vendor alone, so a refused saving is a
  // vendor suspended while the form was open, or a list that changed; told as an application still to be approved, it said what was not so.
  it('says the vendor is no longer active, or the list changed, when the saving is refused as a conflict', async () => {
    const view = open([], { [CREATE]: () => refusal(409, 'STATE_CONFLICT') });
    await view.user.click(await screen.findByRole('button', { name: 'Add a location' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Add a saved location?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Main shop');
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Address/ }),
      '14 Ring Road, Accra',
    );

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the location' }));

    expect(
      await within(dialog).findByText(
        'Nothing was saved. The vendor is no longer active, or the list changed while you were saving: read the record again.',
      ),
    ).toBeVisible();
    expect(within(dialog).queryByText(/application is approved/)).toBeNull();
  });

  it('sends a lost answer again under the same key and saves one location', async () => {
    let calls = 0;
    const view = open([], {
      [CREATE]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(200, main(), etag('vMain1')));
      },
    });
    await view.user.click(await screen.findByRole('button', { name: 'Add a location' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Add a saved location?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Main shop');
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Address/ }),
      '14 Ring Road, Accra',
    );
    await view.user.click(within(dialog).getByRole('button', { name: 'Save the location' }));

    expect(
      await within(dialog).findByText(/We could not confirm whether this was done/),
    ).toBeVisible();
    await view.user.click(within(dialog).getByRole('button', { name: 'Try again' }));

    await screen.findByText(/is saved/);
    expect(writes()).toHaveLength(2);
    expect(writes()[1]?.headers.get('Idempotency-Key')).toBe(
      writes()[0]?.headers.get('Idempotency-Key'),
    );
  });
});

describe('the saved locations of a vendor: the three acts on one', () => {
  it('changes the name and the address on the version read, and says a booking is not changed', async () => {
    const view = open([main(), second()], {
      [`PATCH /vendor-pickup-locations/${SECOND}`]: () =>
        json(200, second({ label: 'Warehouse 2', version: '"vSecond2"' }), etag('vSecond2')),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Change Warehouse' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Change Warehouse?' });
    expect(
      within(dialog).getByText(/A booking already made keeps the place it was made for/),
    ).toBeVisible();
    const name = within(dialog).getByRole('textbox', { name: /Name/ });
    expect(name).toHaveValue('Warehouse');
    await view.user.clear(name);
    await view.user.type(name, 'Warehouse 2');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the change' }));

    expect(await screen.findByText('Warehouse 2 is changed.')).toBeVisible();
    const [request] = writes();
    expect(request?.method).toBe('PATCH');
    expect(request?.headers.get('If-Match')).toBe('"vSecond1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({
      label: 'Warehouse 2',
      location: { address: '9 Spintex Road, Accra' },
    });
  });

  it('makes a location the default on the version read, in one act', async () => {
    const view = open([main(), second()], {
      [`POST /vendor-pickup-locations/${SECOND}/default`]: () =>
        json(200, second({ is_default: true, version: '"vSecond2"' }), etag('vSecond2')),
    });
    await view.user.click(
      await screen.findByRole('button', { name: 'Make Warehouse the default' }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Make Warehouse the default?' });
    expect(within(dialog).getByText(/A booking already made is not changed/)).toBeVisible();

    await view.user.click(within(dialog).getByRole('button', { name: 'Make default' }));

    expect(await screen.findByText('Warehouse is now the default.')).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('If-Match')).toBe('"vSecond1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
  });

  it('retires a location on the version read, and keeps it in the list', async () => {
    let retired = false;
    const view = open([main(), second()], {
      [LIST]: () =>
        json(200, {
          items: [main(), second(retired ? { active: false, version: '"vSecond2"' } : {})],
        }),
      [`POST /vendor-pickup-locations/${SECOND}/deactivate`]: () => {
        retired = true;
        return json(200, second({ active: false, version: '"vSecond2"' }), etag('vSecond2'));
      },
    });
    await view.user.click(await screen.findByRole('button', { name: 'Retire Warehouse' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Retire Warehouse?' });
    expect(
      within(dialog).getByText(/kept and can no longer be chosen for a booking/),
    ).toBeVisible();

    await view.user.click(within(dialog).getByRole('button', { name: 'Retire' }));

    expect(await screen.findByText('Warehouse is retired.')).toBeVisible();
    expect(writes()[0]?.headers.get('If-Match')).toBe('"vSecond1"');
    const table = await screen.findByRole('table', { name: 'Saved pickup locations' });
    await waitFor(() => {
      expect(within(table).getByText('Retired')).toBeVisible();
    });
  });

  // Break caught: an act made on a location that moved, told as done, or a dialog that loses the officer's place.
  it('says a location changed after it was opened, changes nothing, and offers the list again', async () => {
    let reads = 0;
    const view = open([main(), second()], {
      [LIST]: () => {
        reads += 1;
        return json(200, { items: [main(), second()] });
      },
      [`POST /vendor-pickup-locations/${SECOND}/default`]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(
      await screen.findByRole('button', { name: 'Make Warehouse the default' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Make default' }));

    expect(
      await within(dialog).findByText(/this location changed after you opened it/),
    ).toBeVisible();
    await view.user.click(within(dialog).getByRole('button', { name: /Read|Reload/ }));

    await waitFor(() => {
      expect(reads).toBeGreaterThan(1);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });

  it('tells a refusal for want of the key or the hub in plain words', async () => {
    const view = open([main(), second()], {
      [`POST /vendor-pickup-locations/${SECOND}/deactivate`]: () =>
        refusal(403, 'PERMISSION_DENIED'),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Retire Warehouse' }));
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Retire' }));

    expect(
      await within(dialog).findByText(/Your account can’t change this vendor’s saved locations/),
    ).toBeVisible();
  });
});

const randomId = (n: number): string =>
  `3c4d5e6f-7081-4c9d-8e1f-2a3b4c5d6e${String(n).padStart(2, '0')}`;
