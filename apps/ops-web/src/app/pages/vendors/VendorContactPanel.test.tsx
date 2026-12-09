import { screen, waitFor, within } from '@testing-library/react';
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
 * The business contact on a vendor's record (`correctVendorContact`; SLICE-008, D-08-15 (4); the Product Owner's approval of the design on 9 December 2026): a Senior Ops at the vendor's hub or a Platform Admin
 * corrects the phone and the email Ops reaches the vendor by, with a reason, on the version read. **The panel is for the holders of the key** (Ops Staff are shown none of it), the act is offered while the vendor
 * is active or suspended and never otherwise, and the screen says what the contact is for and that it is not where the vendor's setup and recovery links go. What the form refuses it refuses before it sends.
 */
const RECORD = `GET /ops/vendors/${VENDOR_ACCOUNT_ID}`;
const APPLICATION = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}`;
const CORRECT = `PATCH /vendor-organizations/${VENDOR_ORGANIZATION_ID}/contact`;
const KEYS = ['vendor.read', 'vendor.contact.correct'];

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = KEYS,
  handlers: Record<string, Handler> = {},
  standing: VendorOrganizationStatus = 'ACTIVE',
  contact: { contact_phone?: string | null; contact_email?: string | null } = {},
) {
  const organization = (): Record<string, unknown> =>
    standing === 'PENDING_SENIOR_OPS_REVIEW'
      ? pendingOrganizationFixture(contact)
      : vendorOrganizationFixture({
          ...(standing === 'ACTIVE' ? {} : { operational_status: standing }),
          ...contact,
        });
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
        [APPLICATION]: () => json(200, organization(), etag('o1')),
        [`GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}/pickup-locations`]: () =>
          json(200, { items: [] }),
        [`GET /vendors/${VENDOR_ORGANIZATION_ID}/operational-eligibility`]: () =>
          json(200, vendorEligibilityFixture()),
        ...handlers,
      },
    ),
  );
  return renderApp(`/admin/vendors/${VENDOR_ACCOUNT_ID}`);
}

const writes = () => api.requests.filter((request) => request.method === 'PATCH');
const panelOf = async () => {
  const heading = await screen.findByRole('heading', { name: 'Business contact' });
  const panel = heading.closest<HTMLElement>('.ui-panel');
  if (panel === null) throw new Error('The heading of the business contact is in no panel');
  return within(panel);
};

/** Opens the dialog of the correction, as a holder of the key does. */
async function openDialog(view: ReturnType<typeof open>) {
  await view.user.click(
    await screen.findByRole('button', { name: 'Correct the business contact' }),
  );
  return screen.findByRole('alertdialog', { name: 'Correct the business contact?' });
}

describe('the business contact: what the record shows', () => {
  it('shows the phone and the email the server states, and says what they are for and what they are not', async () => {
    open();

    const panel = await panelOf();
    expect(await panel.findByText('+233240000000')).toBeVisible();
    expect(panel.getByText('orders@asante.example')).toBeVisible();
    expect(
      panel.getByText(
        /Ops uses the business phone and email to reach the vendor, and a booking starts from the phone\./,
      ),
    ).toBeVisible();
    expect(
      panel.getByText(/They are not where the vendor’s setup and recovery links go\./),
    ).toBeVisible();
    expect(panel.getByRole('button', { name: 'Correct the business contact' })).toBeVisible();
  });

  // Break caught: a contact the vendor does not have drawn as a blank or a dash that reads as an answer.
  it('says a contact the vendor does not have is not set', async () => {
    open(KEYS, {}, 'ACTIVE', { contact_email: null });

    const panel = await panelOf();
    expect(await panel.findByText('+233240000000')).toBeVisible();
    expect(panel.getByText('Not set')).toBeVisible();
  });

  // Break caught: the panel, and the numbers in it, shown to a session that does not hold the key (Ops Staff, who reach the contact on the application and do not correct it).
  it('shows nothing of it to a session that does not hold the key', async () => {
    open(['vendor.read']);

    expect(await screen.findByRole('heading', { name: 'Application' })).toBeVisible();
    expect(await screen.findByText('Open the application')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Business contact' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correct the business contact' })).toBeNull();
    expect(screen.queryByText('orders@asante.example')).toBeNull();
  });

  // Break caught: the act offered while the application waits (the approver judges it as written), or after a rejection or an ending, when the server refuses it.
  it.each([
    [
      'PENDING_SENIOR_OPS_REVIEW',
      'The business contact can be corrected once the vendor’s application is approved.',
    ],
    ['REJECTED', 'A rejected vendor’s business contact cannot be changed.'],
    ['TERMINATED', 'A terminated vendor’s business contact cannot be changed.'],
  ] as const)('offers no act for a vendor that is %s, and says why', async (standing, words) => {
    open(KEYS, {}, standing);

    const panel = await panelOf();
    expect(await panel.findByText(words)).toBeVisible();
    expect(panel.queryByRole('button', { name: 'Correct the business contact' })).toBeNull();
  });

  // The notices to a suspended vendor still go to its contact: the act is offered.
  it('offers the act for a suspended vendor', async () => {
    open(KEYS, {}, 'SUSPENDED');

    const panel = await panelOf();
    expect(
      await panel.findByRole('button', { name: 'Correct the business contact' }),
    ).toBeVisible();
  });
});

describe('the business contact: correcting it', () => {
  it('says in the dialog what it changes and what it does not, and asks for a reason before it sends anything', async () => {
    const view = open();
    const dialog = await openDialog(view);
    expect(
      within(dialog).getByText(
        /This changes where notices to the vendor are sent and the phone a new booking starts from\./,
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(
        /It does not change where the vendor’s setup and recovery links go, and the vendor is not told\./,
      ),
    ).toBeVisible();
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business phone/ }));
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Business phone/ }),
      '+233 24 111 2222',
    );

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    expect(
      within(dialog).getByText('Say why. A reason is needed to correct the contact.'),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  });

  // Break caught: the whole contact sent when one field changed (the unchanged one rewritten), the number sent as typed with its spaces, or the version of the account's read in place of the organisation's.
  it('sends only the field that changed, in the form the server takes, with the reason, on the version read, and shows the new contact', async () => {
    let corrected = false;
    const view = open(KEYS, {
      [APPLICATION]: () =>
        json(
          200,
          vendorOrganizationFixture(corrected ? { contact_phone: '+233241112222' } : {}),
          etag(corrected ? 'o2' : 'o1'),
        ),
      [CORRECT]: () => {
        corrected = true;
        return json(200, vendorOrganizationFixture({ contact_phone: '+233241112222' }), etag('o2'));
      },
    });
    const dialog = await openDialog(view);
    expect(within(dialog).getByRole('textbox', { name: /Business phone/ })).toHaveValue(
      '+233240000000',
    );
    expect(within(dialog).getByRole('textbox', { name: /Business email/ })).toHaveValue(
      'orders@asante.example',
    );
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business phone/ }));
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Business phone/ }),
      '+233 24 111 2222',
    );
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Moved offices');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    expect(await screen.findByText('The business contact is corrected.')).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('If-Match')).toBe('"o1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({
      contact_phone: '+233241112222',
      reason: 'Moved offices',
    });
    expect(writes()).toHaveLength(1);
    const panel = await panelOf();
    expect(await panel.findByText('+233241112222')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught: a field the person emptied sent as an empty text (which the server refuses) or not sent at all (the contact kept), and the other contact lost with it.
  it('removes a contact when its field is emptied, and keeps the other', async () => {
    const view = open(KEYS, {
      [CORRECT]: () => json(200, vendorOrganizationFixture({ contact_email: null }), etag('o2')),
    });
    const dialog = await openDialog(view);
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business email/ }));
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'No longer used');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    await screen.findByText('The business contact is corrected.');
    expect(await writes()[0]?.json()).toEqual({ contact_email: null, reason: 'No longer used' });
  });

  // Break caught: a vendor left with no contact at all sent to the server, or let through.
  it('refuses, before it sends, to leave the vendor with no contact', async () => {
    const view = open();
    const dialog = await openDialog(view);
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business phone/ }));
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business email/ }));
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Closing');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    expect(
      await within(dialog).findByText(
        'A vendor needs a business phone or an email. Keep at least one.',
      ),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  });

  // Break caught: a correction that changes nothing sent (the server refuses it, and the person is told late).
  it('refuses, before it sends, a correction that changes nothing', async () => {
    const view = open();
    const dialog = await openDialog(view);
    // The same number, written as a person writes it: no change.
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business phone/ }));
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Business phone/ }),
      '+233 24 000 0000',
    );
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Checked');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    expect(
      await within(dialog).findByText(
        'This is what the vendor has now. Change the phone or the email, or cancel.',
      ),
    ).toBeVisible();
    expect(writes()).toEqual([]);
  });

  it('refuses, before it sends, a phone that is not in international form and an address that is not one, each at its field', async () => {
    const view = open();
    const dialog = await openDialog(view);
    const phone = within(dialog).getByRole('textbox', { name: /Business phone/ });
    const email = within(dialog).getByRole('textbox', { name: /Business email/ });
    await view.user.clear(phone);
    await view.user.type(phone, '0240000000');
    await view.user.clear(email);
    await view.user.type(email, 'not an address');
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Typo');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    expect(
      await within(dialog).findByText(
        'Enter the business phone with its country code, for example +233 24 000 0000.',
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(
        'Enter an email address for the business, for example name@business.example.',
      ),
    ).toBeVisible();
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(writes()).toEqual([]);
  });

  // Break caught: a vendor that changed after the dialog opened (or stopped being active) corrected anyway, or told in the general words of a record that changed.
  it('says the vendor changed after it was opened, changes nothing, and offers the record again', async () => {
    const view = open(KEYS, { [CORRECT]: () => refusal(409, 'STATE_CONFLICT') });
    const dialog = await openDialog(view);
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business phone/ }));
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Business phone/ }),
      '+233241112222',
    );
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Because');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    expect(
      await within(dialog).findByText(
        'Nothing was changed: the vendor changed after you opened it, or it is not active or suspended. Read the record again.',
      ),
    ).toBeVisible();
  });

  // Break caught: a refusal that names a field told as a banner, or one that empties the form.
  it('puts the refusal the server names at its field and keeps what was typed', async () => {
    const view = open(KEYS, {
      [CORRECT]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/contact_email', rule: 'format' }],
        }),
    });
    const dialog = await openDialog(view);
    await view.user.clear(within(dialog).getByRole('textbox', { name: /Business email/ }));
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Business email/ }),
      'orders@new.example',
    );
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'New domain');

    await view.user.click(within(dialog).getByRole('button', { name: 'Save the contact' }));

    const field = within(dialog).getByRole('textbox', { name: /Business email/ });
    await waitFor(() => {
      expect(field).toHaveAttribute('aria-invalid', 'true');
    });
    expect(
      within(dialog).getByText(
        'Enter an email address for the business, for example name@business.example.',
      ),
    ).toBeVisible();
    expect(field).toHaveValue('orders@new.example');
    expect(within(dialog).getByRole('textbox', { name: /Reason/ })).toHaveValue('New domain');
  });
});
