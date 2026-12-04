import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { renderApp } from '../../../test-support/render-app';
import { refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import {
  pendingOrganizationFixture,
  VENDOR_HUB_ID,
  VENDOR_ORGANIZATION_ID,
} from '../../../test-support/vendor-fixture';
import { cannotText } from '../../../platform/problem/capability-words';
import { wcagViolations } from '../../../test-support/wcag';

/**
 * `/admin/vendors/new` (`createVendorOrganization`; SLICE-008, Milestone A): the maker's half of a vendor's approval. A legal name, a hub, a business contact (a phone or an email) and,
 * separately, where the setup link goes (a phone or an email). No secret, no status, no link. The setup-link pair is typed here once and read back by nothing.
 */
const CREATE = 'POST /vendor-organizations';
const MAKER = ['vendor.read', 'vendor.organization.create'];
const SECOND_HUB = '6c7d8e9f-0a12-4b3c-9d4e-5f6a7b8c9d0e';
const DIAGNOSTIC = /Diagnostic text that must never reach a screen/;

const created = pendingOrganizationFixture({ legal_name: 'Asante Fabrics Ltd' });

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = MAKER,
  handlers: Record<string, Handler> = {},
  hubs = [{ id: VENDOR_HUB_ID, display_name: 'Accra Central' }],
) {
  api = installFakeApi(
    staffApi(sessionWith(keys, { authorized_hubs: hubs }), {
      [CREATE]: () => json(200, created, { ETag: '"o1"' }),
      ...handlers,
    }),
  );
  return renderApp('/admin/vendors/new');
}

const textbox = (name: string | RegExp) => screen.findByRole('textbox', { name });
const review = () => screen.getByRole('button', { name: 'Review' });
const sends = () => api.requests.filter((request) => request.method === 'POST');

/** The business, its contact and its setup-link pair, as an officer types them. A value of `''` leaves the field empty. */
async function fill(view: { user: UserEvent }, overrides: Record<string, string> = {}) {
  const values = {
    legal: 'Asante Fabrics Ltd',
    trading: 'Asante Fabrics',
    contactPhone: '+233 24 000 0000',
    contactEmail: '',
    setupPhone: '+233 20 111 2222',
    setupEmail: 'setup@asante.example',
    ...overrides,
  };
  await view.user.type(await textbox(/Legal name/), values.legal);
  if (values.trading !== '') await view.user.type(await textbox(/Trading name/), values.trading);
  if (values.contactPhone !== '') {
    await view.user.type(await textbox(/Business phone/), values.contactPhone);
  }
  if (values.contactEmail !== '') {
    await view.user.type(await textbox(/Business email/), values.contactEmail);
  }
  if (values.setupPhone !== '') {
    await view.user.type(await textbox(/Setup link phone/), values.setupPhone);
  }
  if (values.setupEmail !== '') {
    await view.user.type(await textbox(/Setup link email/), values.setupEmail);
  }
}

describe('the new vendor form: what it asks for', () => {
  it('names the page, offers the way up to the vendors, and says what it is for', async () => {
    open();

    expect(await screen.findByRole('heading', { level: 1, name: 'New vendor' })).toBeVisible();
    expect(document.title).toBe('New vendor · Melarc Ops Portal');
    expect(
      within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', {
        name: 'Vendors',
      }),
    ).toHaveAttribute('href', '/admin/vendors');
    expect(
      screen.getByText('The application waits for an approver before the vendor can sign in.'),
    ).toBeVisible();
  });

  // Break caught: a form with a password, a secret, a status or a link field, which the schema would refuse and the maker must never set. The vendor sets its own secret.
  it('asks for the business, the business contact and the setup link, and for nothing about a secret', async () => {
    open();
    await textbox(/Legal name/);

    const business = screen.getByRole('region', { name: 'The business' });
    expect(within(business).getByRole('textbox', { name: /Trading name/ })).toBeVisible();
    expect(within(business).getByRole('combobox', { name: /Hub/ })).toBeVisible();
    const contact = screen.getByRole('region', { name: 'Business contact' });
    expect(within(contact).getByRole('textbox', { name: /Business phone/ })).toBeVisible();
    expect(within(contact).getByRole('textbox', { name: /Business email/ })).toBeVisible();
    const link = screen.getByRole('region', { name: 'Setup link' });
    expect(within(link).getByRole('textbox', { name: /Setup link phone/ })).toBeVisible();
    expect(within(link).getByRole('textbox', { name: /Setup link email/ })).toBeVisible();
    expect(screen.queryByLabelText(/password|secret|status/i)).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    // The setup link says what it is for, and that it is not a business contact and is not shown again.
    expect(
      within(link).getByText(/not a business contact, and it is not shown again/),
    ).toBeVisible();
  });

  it('preselects the hub when the session has one, and asks for a choice when it has several', async () => {
    const one = open();
    expect(await screen.findByRole('combobox', { name: /Hub/ })).toHaveValue(VENDOR_HUB_ID);
    one.unmount();
    api.restore();

    open(MAKER, {}, [
      { id: VENDOR_HUB_ID, display_name: 'Accra Central' },
      { id: SECOND_HUB, display_name: 'Kumasi' },
    ]);
    expect(await screen.findByRole('combobox', { name: /Hub/ })).toHaveValue('');
  });
});

describe('the new vendor form: what it refuses before anything is sent', () => {
  // Break caught: a form that sends a vendor with no way to reach the business, or with nowhere to send the setup link, and so fills the screen with the server's answer.
  it('names each pair that is missing, as a pair, and sends nothing', async () => {
    const view = open(MAKER, {}, [
      { id: VENDOR_HUB_ID, display_name: 'Accra Central' },
      { id: SECOND_HUB, display_name: 'Kumasi' },
    ]);
    await textbox(/Legal name/);

    await view.user.click(review());

    expect(screen.getByRole('textbox', { name: /Legal name/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('combobox', { name: /Hub/ })).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByText('Give a business phone or an email, so that Ops can reach the business.'),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Give a phone or an email for the setup link. It is the one place the link is sent.',
      ),
    ).toBeVisible();
    expect(sends()).toEqual([]);
  });

  it('asks for a phone as an international number and an address as an address', async () => {
    const view = open();
    await fill(view, {
      contactPhone: '0240000000',
      contactEmail: 'not-an-address',
      setupPhone: '12',
      setupEmail: '',
    });

    await view.user.click(review());

    expect(
      screen.getByText(
        'Enter the business phone with its country code, for example +233 24 000 0000.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Enter an email address for the business, for example name@business.example.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Enter the phone for the setup link with its country code, for example +233 24 000 0000.',
      ),
    ).toBeVisible();
    expect(sends()).toEqual([]);
  });

  it('accepts a business email alone and a setup-link phone alone', async () => {
    const view = open();
    await fill(view, { contactPhone: '', contactEmail: 'orders@asante.example', setupEmail: '' });

    await view.user.click(review());

    expect(
      await screen.findByRole('heading', { name: 'Check before you add the vendor' }),
    ).toBeVisible();
  });
});

describe('the new vendor form: the review and what is sent', () => {
  // Break caught: a send before the officer has seen what will be made, or a review that shows the setup-link pair.
  it('shows a review first, says nothing is sent yet, tells the setup link by its kind and sends nothing', async () => {
    const view = open();
    await fill(view);

    await view.user.click(review());

    const heading = await screen.findByRole('heading', { name: 'Check before you add the vendor' });
    const section = heading.closest<HTMLElement>('section');
    if (section === null) throw new Error('no review section');
    expect(within(section).getByText('Asante Fabrics Ltd')).toBeVisible();
    expect(within(section).getByText('+233240000000')).toBeVisible();
    expect(within(section).getByText('A phone and an email')).toBeVisible();
    expect(within(section).getByText(/Nothing is sent yet/)).toBeVisible();
    expect(section.textContent).not.toMatch(/setup@asante|\+233201112222/);
    expect(sends()).toEqual([]);
  });

  it('goes back to the form with everything that was typed', async () => {
    const view = open();
    await fill(view);
    await view.user.click(review());

    await view.user.click(await screen.findByRole('button', { name: 'Go back and change' }));

    expect(await textbox(/Legal name/)).toHaveValue('Asante Fabrics Ltd');
    expect(screen.getByRole('textbox', { name: /Setup link email/ })).toHaveValue(
      'setup@asante.example',
    );
  });

  it('sends the vendor with a key and exactly the fields the contract has', async () => {
    const view = open();
    await fill(view);
    await view.user.click(review());

    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    await waitFor(() => {
      expect(sends()).toHaveLength(1);
    });
    const [request] = sends();
    expect(new URL(request?.url ?? 'http://x').pathname).toBe('/api/v1/vendor-organizations');
    expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.headers.has('If-Match')).toBe(false);
    const body: unknown = await request?.json();
    expect(body).toEqual({
      responsible_hub_id: VENDOR_HUB_ID,
      legal_name: 'Asante Fabrics Ltd',
      trading_name: 'Asante Fabrics',
      contact_phone: '+233240000000',
      recovery_phone: '+233201112222',
      recovery_email: 'setup@asante.example',
    });
  });

  // Break caught: a success that echoes the setup-link pair, or leaves the form full so that it can be sent twice by a second press.
  it('says the application is waiting, echoes nothing of the setup link, and clears the form', async () => {
    const view = open();
    await fill(view);
    await view.user.click(review());

    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    expect(
      await screen.findByText(
        'Asante Fabrics Ltd was added. Its application is waiting for an approver.',
      ),
    ).toBeVisible();
    expect(await textbox(/Legal name/)).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /Setup link email/ })).toHaveValue('');
    expect(document.body.textContent).not.toMatch(/setup@asante|\+233201112222|\+233 20 111/);
    expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add another' })).toBeVisible();
  });

  it('opens the application from the toast', async () => {
    const view = open(MAKER, {
      [`GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}`]: () =>
        json(200, created, { ETag: '"o1"' }),
    });
    await fill(view);
    await view.user.click(review());
    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    await view.user.click(await screen.findByRole('button', { name: 'Open' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Asante Fabrics Ltd' }),
    ).toBeVisible();
  });
});

describe('the new vendor form: when the send does not go as planned', () => {
  // Break caught: a lost answer sent again as a new request (a second vendor), or a form that lets go of what was typed.
  it('keeps what was typed, sends the same request again under the same key, and makes one vendor', async () => {
    let calls = 0;
    const view = open(MAKER, {
      [CREATE]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(200, created, { ETag: '"o1"' }));
      },
    });
    await fill(view);
    await view.user.click(review());
    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    expect(await screen.findByText(/it is not known whether the vendor was added/)).toBeVisible();
    // The review stays in front, over the form that is kept behind it with what was typed, which cannot change while the outcome is not known.
    const legal = screen.getByRole('textbox', { name: /Legal name/, hidden: true });
    expect(legal).toHaveValue('Asante Fabrics Ltd');
    expect(legal).toHaveAttribute('readonly');
    expect(screen.getByRole('link', { name: 'Look at the applications' })).toBeVisible();
    // A new form could add the vendor twice: there is no way to start again from here.
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();

    await view.user.click(screen.getByRole('button', { name: 'Try again' }));

    await screen.findByText(/was added/);
    expect(sends()).toHaveLength(2);
    expect(sends()[1]?.headers.get('Idempotency-Key')).toBe(
      sends()[0]?.headers.get('Idempotency-Key'),
    );
    expect(await sends()[1]?.json()).toEqual(await sends()[0]?.json());
  });

  // Break caught: a refusal that empties the form, or that is told as a banner when it names a field.
  it('shows the server’s refusal at the field it names and keeps every entry', async () => {
    const view = open(MAKER, {
      [CREATE]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/recovery_email', rule: 'format' }],
        }),
    });
    await fill(view);
    await view.user.click(review());

    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    const field = await screen.findByRole('textbox', { name: /Setup link email/ });
    await waitFor(() => {
      expect(field).toHaveAttribute('aria-invalid', 'true');
    });
    expect(
      screen.getByText(
        'Enter an email address for the setup link, for example name@business.example.',
      ),
    ).toBeVisible();
    expect(field).toHaveValue('setup@asante.example');
    expect(screen.getByRole('textbox', { name: /Legal name/ })).toHaveValue('Asante Fabrics Ltd');
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });

  it('tells a hub the officer cannot place a vendor in, at the hub field', async () => {
    const view = open(MAKER, { [CREATE]: () => refusal(403, 'HUB_SCOPE_VIOLATION') });
    await fill(view);
    await view.user.click(review());

    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    expect(await screen.findByText('You cannot place a vendor in that hub.')).toBeVisible();
    expect(screen.getByRole('combobox', { name: /Hub/ })).toHaveAttribute('aria-invalid', 'true');
  });

  it('sends a changed form as a new request under a new key', async () => {
    let calls = 0;
    const view = open(MAKER, {
      [CREATE]: () => {
        calls += 1;
        return calls === 1
          ? refusal(403, 'PERMISSION_DENIED')
          : json(200, created, { ETag: '"o1"' });
      },
    });
    await fill(view);
    await view.user.click(review());
    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));
    await screen.findByRole('alert');

    await view.user.type(await textbox(/Trading name/), ' Group');
    await view.user.click(review());
    await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

    await screen.findByText(/was added/);
    expect(sends()[1]?.headers.get('Idempotency-Key')).not.toBe(
      sends()[0]?.headers.get('Idempotency-Key'),
    );
  });
});

describeInterfaceStates('The new vendor form', {
  loading: {
    inapplicable:
      'The form reads nothing before it is drawn: the hubs are the session’s, which the shell has already read.',
  },
  empty: {
    inapplicable:
      'A form to make something has no list that can be empty; a session with no hub is told so at the hub field.',
  },
  'validation error': {
    test: async () => {
      const view = open();
      await textbox(/Legal name/);

      await view.user.click(review());

      expect(screen.getByRole('textbox', { name: /Legal name/ })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    },
  },
  error: {
    test: async () => {
      const view = open(MAKER, { [CREATE]: () => refusal(403, 'PERMISSION_DENIED') });
      await fill(view);
      await view.user.click(review());

      await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('can’t add a vendor');
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  },
  retry: {
    test: async () => {
      const view = open(MAKER, {
        [CREATE]: () => Promise.reject(new TypeError('Failed to fetch')),
      });
      await fill(view);
      await view.user.click(review());

      await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'Adding a vendor changes no record that was read, so it sends no version; a repeated send is the same request under the same key.',
  },
  success: {
    test: async () => {
      const view = open();
      await fill(view);
      await view.user.click(review());

      await view.user.click(await screen.findByRole('button', { name: 'Add the vendor' }));

      expect(await screen.findByText(/was added/)).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(['vendor.read']);

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: 'You do not have access to this page',
        }),
      ).toBeVisible();
      expect(screen.getByText(cannotText('vendor.organization.create'))).toBeVisible();
    },
  },
});

describe('the new vendor form: accessibility', () => {
  it('has no WCAG violations that can be checked without a layout engine, in its states', async () => {
    const form = open();
    await textbox(/Legal name/);
    expect(await wcagViolations(form.container)).toEqual([]);
    await form.user.click(review());
    expect(await wcagViolations(form.container)).toEqual([]);
    await fill(form);
    await form.user.click(review());
    await screen.findByRole('heading', { name: 'Check before you add the vendor' });
    expect(await wcagViolations(form.container)).toEqual([]);
  });
});
