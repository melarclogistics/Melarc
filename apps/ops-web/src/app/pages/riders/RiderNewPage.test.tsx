import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { renderApp } from '../../../test-support/render-app';
import {
  pendingRider,
  riderApplicationFixture,
  riderDetailFixture,
  RIDER_HUB_ID,
  RIDER_ID,
} from '../../../test-support/rider-fixture';
import { refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import { wcagViolations } from '../../../test-support/wcag';
import { cannotText } from '../../../platform/problem/capability-words';

/**
 * `/admin/riders/new` (`createRiderIdentity`; SLICE-009, S9.9; the task form template, adapted from *New vendor*): the maker's half of a rider's approval. A full name, a phone and a hub,
 * and nothing else: **no PIN, no handset, no status and no approver**. The rider is made waiting for approval, and a retry under the same key makes one rider. The words were approved on 6 December 2026 (D-09-17).
 */
const CREATE = 'POST /ops/riders';
const MAKER = ['dispatch.read', 'staff.identity.create'];
const SECOND_HUB = '6c7d8e9f-0a12-4b3c-9d4e-5f6a7b8c9d0e';
const DIAGNOSTIC = /Diagnostic text that must never reach a screen/;

const made = riderDetailFixture(pendingRider(), []);

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = MAKER,
  handlers: Record<string, Handler> = {},
  hubs = [{ id: RIDER_HUB_ID, display_name: 'Accra Central' }],
) {
  api = installFakeApi(
    staffApi(sessionWith(keys, { authorized_hubs: hubs }), {
      [CREATE]: () => json(200, made, { ETag: '"r1"' }),
      ...handlers,
    }),
  );
  return renderApp('/admin/riders/new');
}

const textbox = (name: string | RegExp) => screen.findByRole('textbox', { name });
const review = () => screen.getByRole('button', { name: 'Review' });
const submit = () => screen.findByRole('button', { name: 'Add the rider' });
const sends = () => api.requests.filter((request) => request.method === 'POST');

/** The rider as an officer types them. A value of `''` leaves the field empty. */
async function fill(view: { user: UserEvent }, overrides: Record<string, string> = {}) {
  const values = { name: 'Kwame Mensah', phone: '+233 20 123 4567', ...overrides };
  if (values.name !== '') await view.user.type(await textbox(/Full name/), values.name);
  if (values.phone !== '') await view.user.type(await textbox(/Phone/), values.phone);
}

async function reviewAndSend(view: { user: UserEvent }) {
  await view.user.click(review());
  await view.user.click(await submit());
}

describe('the new rider form: what it asks for', () => {
  it('names the page, offers the way up to the riders, and says what it is for', async () => {
    open();

    expect(await screen.findByRole('heading', { level: 1, name: 'New rider' })).toBeVisible();
    expect(document.title).toBe('New rider · Melarc Ops Portal');
    expect(
      within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', {
        name: 'Riders',
      }),
    ).toHaveAttribute('href', '/admin/riders');
    expect(
      screen.getByText(
        'The rider waits for another officer’s approval before they can be bound to a handset.',
      ),
    ).toBeVisible();
  });

  // Break caught (AC-RIDER-02): a form with a PIN, a handset, a status or an approver field, which the schema would refuse and the maker must never set.
  it('asks for the rider and the hub, and for no PIN, handset, status or approver', async () => {
    open();
    await textbox(/Full name/);

    const rider = screen.getByRole('region', { name: 'The rider' });
    expect(within(rider).getByRole('textbox', { name: /Full name/ })).toBeVisible();
    expect(within(rider).getByRole('textbox', { name: /Phone/ })).toBeVisible();
    expect(within(rider).getByText(/with the country code/)).toBeVisible();
    const hub = screen.getByRole('region', { name: 'The hub' });
    expect(within(hub).getByRole('combobox', { name: /Hub/ })).toBeVisible();
    expect(screen.queryByLabelText(/pin|handset|device|status|approver|maker/i)).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    // Exactly three fields: the name, the phone and the hub.
    const form = screen.getByRole('textbox', { name: /Full name/ }).closest('form');
    expect(form?.querySelectorAll('input, select, textarea')).toHaveLength(3);
  });

  it('preselects the hub when the session has one, and asks for a choice when it has several', async () => {
    const one = open();
    expect(await screen.findByRole('combobox', { name: /Hub/ })).toHaveValue(RIDER_HUB_ID);
    one.unmount();
    api.restore();

    open(MAKER, {}, [
      { id: RIDER_HUB_ID, display_name: 'Accra Central' },
      { id: SECOND_HUB, display_name: 'Kumasi' },
    ]);
    const hub = await screen.findByRole('combobox', { name: /Hub/ });
    expect(hub).toHaveValue('');
    expect(within(hub).getByRole('option', { name: 'Kumasi' })).toBeInTheDocument();
  });

  it('offers no way up to a roster the session cannot read', async () => {
    open(['staff.identity.create']);
    await textbox(/Full name/);

    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  });
});

describe('the new rider form: what it refuses before anything is sent', () => {
  // Break caught: a form that sends a rider with no name, a national number or no hub, and fills the screen with the server's answer.
  it('marks a missing name, a number without its country code and a missing hub, and sends nothing', async () => {
    const view = open(MAKER, {}, [
      { id: RIDER_HUB_ID, display_name: 'Accra Central' },
      { id: SECOND_HUB, display_name: 'Kumasi' },
    ]);
    await fill(view, { name: '', phone: '0201234567' });

    await view.user.click(review());

    expect(screen.getByRole('textbox', { name: /Full name/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(
      screen.getByText('Enter the phone with its country code, for example +233 24 000 0000.'),
    ).toBeVisible();
    expect(screen.getByRole('combobox', { name: /Hub/ })).toHaveAttribute('aria-invalid', 'true');
    expect(sends()).toEqual([]);
  });
});

describe('the new rider form: the review and what is sent', () => {
  // Break caught (surfaces/ops-portal.md, `/admin/riders/new`): a send before the officer has seen what will be made and what approval does and does not do.
  it('shows a review first, says what waits for approval and who approves, and sends nothing', async () => {
    const view = open();
    await fill(view);

    await view.user.click(review());

    const heading = await screen.findByRole('heading', { name: 'Check before you add the rider' });
    const section = heading.closest<HTMLElement>('section');
    if (section === null) throw new Error('no review section');
    expect(within(section).getByText('Kwame Mensah')).toBeVisible();
    expect(within(section).getByText('+233201234567')).toBeVisible();
    expect(within(section).getByText('Accra Central')).toBeVisible();
    expect(
      within(section).getByText(
        /cannot sign in, cannot be bound to a handset and cannot be given a run/,
      ),
    ).toBeVisible();
    expect(
      within(section).getByText(/A different approver is needed, unless you are a Platform Admin/),
    ).toBeVisible();
    expect(sends()).toEqual([]);
  });

  it('goes back to the form with everything that was typed', async () => {
    const view = open();
    await fill(view);
    await view.user.click(review());

    await view.user.click(await screen.findByRole('button', { name: 'Go back and change' }));

    expect(await textbox(/Full name/)).toHaveValue('Kwame Mensah');
    expect(screen.getByRole('textbox', { name: /Phone/ })).toHaveValue('+233 20 123 4567');
  });

  // Break caught (AC-RIDER-02, AC-RIDER-11): a request with no key, with a version, or with a field the schema refuses (a PIN, a status, an approver).
  it('sends the rider with a key and exactly the fields the contract has', async () => {
    const view = open();
    await fill(view);

    await reviewAndSend(view);

    await waitFor(() => {
      expect(sends()).toHaveLength(1);
    });
    const [request] = sends();
    expect(new URL(request?.url ?? 'http://x').pathname).toBe('/api/v1/ops/riders');
    expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.headers.has('If-Match')).toBe(false);
    expect(await request?.json()).toEqual({
      full_name: 'Kwame Mensah',
      phone: '+233201234567',
      primary_hub_id: RIDER_HUB_ID,
    });
  });

  // Break caught: a success that leaves the form full (so a second press makes a second rider), or that says the rider can work now.
  it('says the rider is waiting for approval, offers Open and Add another, and clears the form', async () => {
    const view = open();
    await fill(view);

    await reviewAndSend(view);

    expect(
      await screen.findByText('Kwame Mensah was added and is waiting for approval.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add another' })).toBeVisible();
    expect(await textbox(/Full name/)).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /Phone/ })).toHaveValue('');
  });

  it('opens the rider from the toast', async () => {
    const view = open(MAKER, {
      [`GET /ops/riders/${RIDER_ID}`]: () =>
        json(200, riderDetailFixture(pendingRider(), [], riderApplicationFixture()), {
          ETag: '"r1"',
        }),
    });
    await fill(view);
    await reviewAndSend(view);

    await view.user.click(await screen.findByRole('button', { name: 'Open' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Kwame Mensah' })).toBeVisible();
    expect(view.router.state.location.pathname).toBe(`/admin/riders/${RIDER_ID}`);
  });
});

describe('the new rider form: when the send does not go as planned', () => {
  // Break caught (AC-RIDER-11): a lost answer sent again as a new request (a second rider), or a form that lets go of what was typed.
  it('keeps what was typed, sends the same request again under the same key, and makes one rider', async () => {
    let calls = 0;
    const view = open(MAKER, {
      [CREATE]: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(200, made, { ETag: '"r1"' }));
      },
    });
    await fill(view);
    await reviewAndSend(view);

    expect(await screen.findByText(/it is not known whether the rider was added/)).toBeVisible();
    const name = screen.getByRole('textbox', { name: /Full name/, hidden: true });
    expect(name).toHaveValue('Kwame Mensah');
    expect(name).toHaveAttribute('readonly');
    expect(
      screen.getByRole('link', { name: 'Look at the riders awaiting approval' }),
    ).toHaveAttribute('href', '/admin/riders?status=PENDING_APPROVAL');

    await view.user.click(screen.getByRole('button', { name: 'Try again' }));

    await screen.findByText(/was added and is waiting for approval/);
    expect(sends()).toHaveLength(2);
    expect(sends()[1]?.headers.get('Idempotency-Key')).toBe(
      sends()[0]?.headers.get('Idempotency-Key'),
    );
    expect(await sends()[1]?.json()).toEqual(await sends()[0]?.json());
  });

  // Break caught (AC-RIDER-09): a phone already held told by whom, or anywhere but at the phone, or a refusal that empties the form.
  it('tells a phone already in use at the phone, and no more, and keeps every entry', async () => {
    const view = open(MAKER, {
      [CREATE]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/phone', rule: 'duplicate' }],
        }),
    });
    await fill(view);

    await reviewAndSend(view);

    const phone = await screen.findByRole('textbox', { name: /Phone/ });
    await waitFor(() => {
      expect(phone).toHaveAttribute('aria-invalid', 'true');
    });
    expect(screen.getByText('That number is already in use.')).toBeVisible();
    expect(phone).toHaveValue('+233 20 123 4567');
    expect(screen.getByRole('textbox', { name: /Full name/ })).toHaveValue('Kwame Mensah');
    expect(screen.queryByRole('alert', { name: /sender|rider/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/held by|sender|another rider/i);
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });

  it.each([
    ['reserved', 'That number cannot be given to a rider. Enter the rider’s own phone.'],
    ['format', 'Enter the phone with its country code, for example +233 24 000 0000.'],
  ])('tells a phone refused as %s at the phone', async (rule, words) => {
    const view = open(MAKER, {
      [CREATE]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/phone', rule }],
        }),
    });
    await fill(view);

    await reviewAndSend(view);

    expect(await screen.findByText(words)).toBeVisible();
    expect(screen.getByRole('textbox', { name: /Phone/ })).toHaveAttribute('aria-invalid', 'true');
  });

  it('tells a name the server refused at the name', async () => {
    const view = open(MAKER, {
      [CREATE]: () =>
        refusal(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/full_name', rule: 'format' }],
        }),
    });
    await fill(view);

    await reviewAndSend(view);

    expect(await screen.findByText('Enter the rider’s full name, on one line.')).toBeVisible();
  });

  it('tells a hub the officer cannot place a rider in, at the hub field', async () => {
    const view = open(MAKER, { [CREATE]: () => refusal(403, 'HUB_SCOPE_VIOLATION') });
    await fill(view);

    await reviewAndSend(view);

    expect(await screen.findByText('You cannot place a rider in that hub.')).toBeVisible();
    expect(screen.getByRole('combobox', { name: /Hub/ })).toHaveAttribute('aria-invalid', 'true');
  });

  // Break caught: a changed form sent under the key of the first, which the server refuses as a clash.
  it('sends a changed form as a new request under a new key', async () => {
    let calls = 0;
    const view = open(MAKER, {
      [CREATE]: () => {
        calls += 1;
        return calls === 1
          ? refusal(400, 'VALIDATION_FAILED', {
              violations: [{ in: 'body', pointer: '/phone', rule: 'duplicate' }],
            })
          : json(200, made, { ETag: '"r1"' });
      },
    });
    await fill(view);
    await reviewAndSend(view);
    await screen.findByText('That number is already in use.');

    const phone = screen.getByRole('textbox', { name: /Phone/ });
    await view.user.clear(phone);
    await view.user.type(phone, '+233 20 765 4321');
    await reviewAndSend(view);

    await screen.findByText(/was added and is waiting for approval/);
    expect(sends()[1]?.headers.get('Idempotency-Key')).not.toBe(
      sends()[0]?.headers.get('Idempotency-Key'),
    );
  });
});

describeInterfaceStates('The new rider form', {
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
      await textbox(/Full name/);

      await view.user.click(review());

      expect(screen.getByRole('textbox', { name: /Full name/ })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    },
  },
  error: {
    test: async () => {
      const view = open(MAKER, { [CREATE]: () => refusal(403, 'PERMISSION_DENIED') });
      await fill(view);

      await reviewAndSend(view);

      expect(await screen.findByRole('alert')).toHaveTextContent('can’t add a rider');
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  },
  retry: {
    test: async () => {
      const view = open(MAKER, {
        [CREATE]: () => Promise.reject(new TypeError('Failed to fetch')),
      });
      await fill(view);

      await reviewAndSend(view);

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'Adding a rider changes no record that was read, so it sends no version; a repeated send is the same request under the same key.',
  },
  success: {
    test: async () => {
      const view = open();
      await fill(view);

      await reviewAndSend(view);

      expect(await screen.findByText(/was added and is waiting for approval/)).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(['dispatch.read']);

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: 'You do not have access to this page',
        }),
      ).toBeVisible();
      expect(screen.getByText(cannotText('staff.identity.create', 'add a rider'))).toBeVisible();
    },
  },
});

describe('the new rider form: accessibility', () => {
  it('has no WCAG violations that can be checked without a layout engine, in its states', async () => {
    const form = open();
    await textbox(/Full name/);
    expect(await wcagViolations(form.container)).toEqual([]);
    await form.user.click(review());
    expect(await wcagViolations(form.container)).toEqual([]);
    await fill(form);
    await form.user.click(review());
    await screen.findByRole('heading', { name: 'Check before you add the rider' });
    expect(await wcagViolations(form.container)).toEqual([]);
  });
});
