import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { reasonFixture } from '../../../test-support/reason-fixture';
import { renderApp } from '../../../test-support/render-app';
import { etag, KEYS, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import { HUB_ID, STAFF_ID, staffIdentityFixture } from '../../../test-support/staff-fixture';
import { wcagViolations } from '../../../test-support/wcag';
import { cannotText } from '../../../platform/problem/capability-words';
import { NOT_ELIGIBLE } from './StaffMfaEnrolPage';

/**
 * Sending the link to a first authenticator (D-09-22, AC-STAFFADM-26): the page of the act, as the reset of an authenticator is tested (the reference it adapts). Its words were approved by the Product Owner on 8
 * December 2026; the tests pin them so that a change to them is a change someone makes on purpose.
 */
let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

const PATH = `/admin/staff/${STAFF_ID}/mfa/enrol`;
const RECORD = `GET /staff-identities/${STAFF_ID}`;
const ENROL = `POST /ops/staff/${STAFF_ID}/mfa/enrol`;
const REASONS = 'GET /reason-definitions';
const DIAGNOSTIC = /Diagnostic text that must never reach a screen/;
const ME = '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d';
const TITLE = 'Send Kofi Boateng a link to set up an authenticator?';

const eligible = staffIdentityFixture({ status: 'ACTIVE', mfa_first_enrolment_state: 'ELIGIBLE' });
const ineligible = staffIdentityFixture({
  status: 'ACTIVE',
  mfa_first_enrolment_state: 'NOT_ELIGIBLE',
});
const sent = (overrides: Record<string, unknown> = {}) =>
  json(200, {
    enrolment_grant_issued: true,
    coalesced: false,
    grant_expires_at: '2026-10-23T08:30:00Z',
    ...overrides,
  });

const reasons = () =>
  json(200, [
    reasonFixture({
      code: 'MFA_ROLE_NEEDS_AUTHENTICATOR',
      label: 'A role that needs an authenticator is planned',
      permittedOperations: [{ operationId: 'enrolStaffMfa', branch: null }],
    }),
  ]);

function open(
  keys: readonly string[] = KEYS.everything,
  handlers: Record<string, () => Response | Promise<Response>> = {},
  path = PATH,
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        principal_id: ME,
        authorized_hubs: [{ id: HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [RECORD]: () => json(200, eligible, etag('v1')),
        [REASONS]: reasons,
        ...handlers,
      },
    ),
  );
  return renderApp(path);
}

const posts = () => api.requests.filter((request) => request.method === 'POST');
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const reasonRequests = () =>
  api.requests.filter((request) => request.url.includes('/reason-definitions'));

/** Opens the question of the act and chooses the reason. */
async function ask(view: ReturnType<typeof open>) {
  await view.user.click(await screen.findByRole('button', { name: 'Send link' }));
  const dialog = await screen.findByRole('alertdialog', { name: TITLE });
  await view.user.selectOptions(
    await within(dialog).findByRole('combobox', { name: 'Reason (required)' }),
    'MFA_ROLE_NEEDS_AUTHENTICATOR',
  );
  return dialog;
}

async function enrol(view: ReturnType<typeof open>) {
  const dialog = await ask(view);
  await view.user.click(within(dialog).getByRole('button', { name: 'Send link' }));
}

describe('the link to a first authenticator: what it shows', () => {
  it('names the page and the person, and its one way back to the profile is the trail of its parents', async () => {
    open();

    expect(await heading('Send authenticator link')).toBeVisible();
    expect(await screen.findByText('Kofi Boateng', { selector: 'p' })).toBeVisible();
    expect(document.title).toBe('Send authenticator link · Melarc Ops Portal');
    const trail = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(trail.getByRole('link', { name: 'Staff' })).toHaveAttribute('href', '/admin/staff');
    expect(trail.getByRole('link', { name: 'Kofi Boateng' })).toHaveAttribute(
      'href',
      `/admin/staff/${STAFF_ID}`,
    );
    expect(screen.queryByRole('link', { name: 'Back to profile' })).toBeNull();
  });

  it('is a task form: what happens in a section of its own, and the act with a way out as the form’s actions', async () => {
    open();

    const section = await screen.findByRole('region', { name: 'What happens' });
    expect(within(section).queryByRole('button')).toBeNull();
    const act = screen.getByRole('button', { name: 'Send link' });
    expect(act.closest('form')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute(
      'href',
      `/admin/staff/${STAFF_ID}`,
    );
  });

  it('says plainly where the link goes, what the person does with it, and that nothing else changes', async () => {
    open();

    expect(
      await screen.findByText(
        'A link to set up an authenticator is sent to kofi.boateng@example.test. Kofi Boateng opens it, enters their password and sets up the authenticator. Nothing else changes: their role, their sessions and the way they sign in stay as they are until they are given a role that needs one. You will not see the link.',
      ),
    ).toBeVisible();
  });

  // Break caught (ops-portal.md section 7): the action offered for a profile it cannot be done to.
  it('hides the action for a profile that may not be sent the link, says why, and asks for no reasons', async () => {
    open(KEYS.everything, { [RECORD]: () => json(200, ineligible, etag('v1')) });

    expect(await screen.findByText(NOT_ELIGIBLE)).toBeVisible();
    expect(NOT_ELIGIBLE).toBe(
      'A link to set up an authenticator can be sent only to an active person in a role that signs in without one, who has a password and no authenticator.',
    );
    expect(screen.queryByRole('button', { name: 'Send link' })).toBeNull();
    expect(reasonRequests()).toHaveLength(0);
  });
});

describe('the link to a first authenticator: the act', () => {
  it('asks for the reasons of the act, with no branch, once the dialog is opened and not before', async () => {
    const view = open();
    await screen.findByRole('button', { name: 'Send link' });
    expect(reasonRequests()).toHaveLength(0);

    await ask(view);

    const url = new URL(reasonRequests()[0]?.url ?? 'http://x');
    expect(url.searchParams.get('operation')).toBe('enrolStaffMfa');
    expect(url.searchParams.has('branch')).toBe(false);
  });

  // Break caught (COMPONENT_PATTERNS section 20.4): an act that does no harm drawn in the colour that warns of harm, which teaches people to ignore it.
  it('asks in the dialog, says where the link goes and that nothing else changes, and does not warn of harm', async () => {
    const view = open();
    await view.user.click(await screen.findByRole('button', { name: 'Send link' }));

    const dialog = screen.getByRole('alertdialog', { name: TITLE });
    expect(dialog).toHaveAccessibleDescription(
      /A link that works once is sent to kofi\.boateng@example\.test\. Nothing else about Kofi Boateng changes\./,
    );
    const confirm = within(dialog).getByRole('button', { name: 'Send link' });
    expect(confirm).toHaveClass('ui-button--primary');
    expect(confirm).not.toHaveClass('ui-button--danger');
  });

  it('sends the reason with the version it read, and no key, because the version is the guard', async () => {
    const view = open(KEYS.everything, { [ENROL]: () => sent() });

    await enrol(view);

    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
    const [request] = posts();
    expect(request?.headers.get('If-Match')).toBe('"v1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ reason_code: 'MFA_ROLE_NEEDS_AUTHENTICATOR' });
  });

  it('sends the note as it was typed', async () => {
    const view = open(KEYS.everything, { [ENROL]: () => sent() });
    const dialog = await ask(view);
    await view.user.click(within(dialog).getByRole('textbox', { name: 'Note' }));
    await view.user.paste('Moving to Senior Ops next week.');
    await view.user.click(within(dialog).getByRole('button', { name: 'Send link' }));

    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
    expect(await posts()[0]?.json()).toEqual({
      reason_code: 'MFA_ROLE_NEEDS_AUTHENTICATOR',
      note: 'Moving to Senior Ops next week.',
    });
  });

  it('says the link is sent, where to and until when, and that the person needs their password to use it', async () => {
    const view = open(KEYS.everything, { [ENROL]: () => sent() });

    await enrol(view);

    expect(await screen.findByRole('heading', { name: 'Link sent' })).toBeVisible();
    expect(
      screen.getByText(
        'A link to set up an authenticator is on its way to kofi.boateng@example.test. It works until 23 Oct, 08:30.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Kofi Boateng needs their password to use it, and sets up the authenticator themselves. You will not see the link.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send link' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to profile' })).toHaveAttribute(
      'href',
      `/admin/staff/${STAFF_ID}`,
    );
  });

  // Break caught: a repeated request, answered by the link already on its way, told as "a new link was sent".
  it('says nothing new was sent when a link was already on its way', async () => {
    const view = open(KEYS.everything, {
      [ENROL]: () => sent({ enrolment_grant_issued: false, coalesced: true }),
    });

    await enrol(view);

    expect(
      await screen.findByText(
        'Nothing new was sent. A link to set up an authenticator was already on its way to kofi.boateng@example.test. It works until 23 Oct, 08:30.',
      ),
    ).toBeVisible();
  });

  // Break caught (ops-portal.md section 7): the link shown to the officer who sent it, who could then begin another person's enrolment. Whatever the server sends, the screen has nowhere to put it.
  it('shows no grant, token or link, even if the server sent one', async () => {
    const view = open(KEYS.everything, {
      [ENROL]: () =>
        sent({
          setup_token: 'SECRET-TOKEN',
          link: 'https://example.test/setup/authenticator#token=SECRET-TOKEN',
        }),
    });

    await enrol(view);
    await screen.findByRole('heading', { name: 'Link sent' });

    expect(document.body.textContent).not.toContain('SECRET');
    expect(document.querySelector('input, textarea, [contenteditable="true"], code')).toBeNull();
    expect(document.querySelector('a[href*="SECRET"], a[href*="token"]')).toBeNull();
  });
});

describe('the link to a first authenticator: a refusal', () => {
  it.each([
    [
      'PERMISSION_DENIED',
      403,
      undefined,
      'Your account can’t send authenticator links. Ask an administrator for access.',
    ],
    [
      'CREDENTIAL_DELIVERY_FAILED',
      422,
      undefined,
      'Nothing was changed. The message channel is not available yet, so the link could not be sent. You can try again once it is.',
    ],
    ['STATE_CONFLICT', 409, 'act_on_oneself', 'You cannot send yourself an authenticator link.'],
  ])('tells %s in its own words and keeps the dialog', async (code, status, rule, message) => {
    const view = open(KEYS.everything, {
      [ENROL]: () => refusal(status, code, rule === undefined ? undefined : { rule }),
    });
    await enrol(view);

    expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toHaveTextContent(
      message,
    );
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });

  // Break caught (ops-portal.md section 7, stale/conflict): the act on a record that moved, or a conflict that leaves the old state on screen.
  it('says the record changed or cannot be sent the link as it stands, and reads it again', async () => {
    let count = 0;
    const view = open(KEYS.everything, {
      [RECORD]: () => {
        count += 1;
        return count === 1 ? json(200, eligible, etag('v1')) : json(200, ineligible, etag('v3'));
      },
      [ENROL]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await enrol(view);

    expect(
      await screen.findByText(
        /changed after you opened it, or this person cannot be sent an authenticator link as they stand/,
      ),
    ).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Reload the record' }));

    expect(await screen.findByText(NOT_ELIGIBLE)).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says the outcome is not known when the answer is lost, and offers the record and not a second link', async () => {
    const view = open(KEYS.everything, {
      [ENROL]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    await enrol(view);

    expect(await screen.findByText(/could not confirm whether this was done/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Check the record' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  // Break caught: an answer that is not the act's taken for it, which would tell an officer a link is on its way when it may not be.
  it('does not say it is done for an answer that is not the act’s', async () => {
    const view = open(KEYS.everything, { [ENROL]: () => json(200, { surprise: true }) });
    await enrol(view);

    expect(await screen.findByText(/could not confirm whether this was done/i)).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Link sent' })).toBeNull();
  });
});

describe('the link to a first authenticator: when it cannot be had', () => {
  it('names staff.mfa.enrol for a session that does not hold it, and reads nothing', async () => {
    open(KEYS.reader);

    expect(await heading('You do not have access to this page')).toBeVisible();
    expect(screen.getByText(cannotText('staff.mfa.enrol'))).toBeVisible();
    expect(api.requests.filter((request) => request.url.includes('staff-identities'))).toHaveLength(
      0,
    );
  });

  it('is open to a Senior Ops, who holds the key for the people of their own hub', async () => {
    open(KEYS.approver);

    expect(await screen.findByRole('button', { name: 'Send link' })).toBeVisible();
  });

  it('says a profile that does not exist is not there, and one in another hub is outside its hubs', async () => {
    const gone = open(KEYS.everything, { [RECORD]: () => refusal(404, 'NOT_FOUND') });
    expect(await heading('Profile not found')).toBeVisible();
    gone.unmount();
    api.restore();

    open(KEYS.everything, { [RECORD]: () => refusal(403, 'HUB_SCOPE_VIOLATION') });
    expect(await heading('This is outside your hubs')).toBeVisible();
  });

  it('says a profile whose address is not an id is not there, without asking the server', async () => {
    open(KEYS.everything, {}, '/admin/staff/nope/mfa/enrol');

    expect(await heading('Profile not found')).toBeVisible();
    expect(api.requests.filter((request) => request.url.includes('staff-identities'))).toHaveLength(
      0,
    );
  });
});

describe('the link to a first authenticator: the session', () => {
  // Break caught: an act reported as done, or an error shown, to a person whose session has ended: the boundary has taken them away.
  it('goes to sign-in, and says nothing about the act, when the session ended during it', async () => {
    const view = open(KEYS.everything, { [ENROL]: () => refusal(401, 'SESSION_INVALID') });

    await enrol(view);

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Link sent' })).toBeNull();
    expect(document.body.textContent).not.toContain('Kofi Boateng');
  });
});

describe('the link to a first authenticator: leaving it while its question is open', () => {
  const leaving = async (view: ReturnType<typeof open>) => {
    await act(async () => {
      await view.router.navigate('/');
    });
  };

  // Break caught: the reason an officer has chosen lost to a link or the browser's Back, without a word; or the guard left on once the act is done.
  it('asks before leaving while the question is open, and asks nothing once the link is sent', async () => {
    const asking = open();
    await ask(asking);
    await leaving(asking);
    const question = await screen.findByRole('alertdialog', { name: 'Leave this page?' });
    await asking.user.click(within(question).getByRole('button', { name: 'Stay here' }));
    const dialog = await screen.findByRole('alertdialog', { name: TITLE });
    expect(within(dialog).getByRole('combobox', { name: 'Reason (required)' })).toHaveValue(
      'MFA_ROLE_NEEDS_AUTHENTICATOR',
    );
    expect(posts()).toHaveLength(0);
    asking.unmount();
    api.restore();

    const done = open(KEYS.everything, { [ENROL]: () => sent() });
    await enrol(done);
    await screen.findByRole('heading', { name: 'Link sent' });
    await leaving(done);
    expect(screen.queryByRole('alertdialog', { name: 'Leave this page?' })).toBeNull();
    expect(done.router.state.location.pathname).toBe('/');
  });
});

describeInterfaceStates('The link to a first authenticator', {
  loading: {
    test: async () => {
      open(KEYS.everything, { [RECORD]: () => new Promise<Response>(() => undefined) });

      expect(await heading('Send authenticator link')).toBeVisible();
      expect(await screen.findByText('Loading the profile…')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Send link' })).toBeNull();
      const trail = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
      expect(trail.getByRole('link', { name: 'The profile' })).toHaveAttribute(
        'href',
        `/admin/staff/${STAFF_ID}`,
      );
    },
  },
  empty: {
    inapplicable:
      'The page is one act on one record, not a list: a profile that may not be sent the link is its own state, tested above.',
  },
  'validation error': {
    test: async () => {
      const view = open();
      await view.user.click(await screen.findByRole('button', { name: 'Send link' }));
      const dialog = screen.getByRole('alertdialog');
      await within(dialog).findByRole('combobox', { name: 'Reason (required)' });

      await view.user.click(within(dialog).getByRole('button', { name: 'Send link' }));

      expect(within(dialog).getByRole('combobox', { name: 'Reason (required)' })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(posts()).toHaveLength(0);
    },
  },
  error: {
    test: async () => {
      open(KEYS.everything, { [RECORD]: () => refusal(500, 'INTERNAL_ERROR') });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This profile could not be loaded.',
      );
    },
  },
  retry: {
    test: async () => {
      let answers = 0;
      const view = open(KEYS.everything, {
        [RECORD]: () => {
          answers += 1;
          return answers === 1 ? refusal(500, 'INTERNAL_ERROR') : json(200, eligible, etag('v1'));
        },
      });

      await view.user.click(await screen.findByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('button', { name: 'Send link' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const view = open(KEYS.everything, { [ENROL]: () => refusal(409, 'STATE_CONFLICT') });
      await enrol(view);

      expect(await screen.findByRole('button', { name: 'Reload the record' })).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const view = open(KEYS.everything, { [ENROL]: () => sent() });
      await enrol(view);

      expect(await screen.findByRole('heading', { name: 'Link sent' })).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(KEYS.reader);

      expect(await heading('You do not have access to this page')).toBeVisible();
    },
  },
});

describe('the link to a first authenticator: accessibility', () => {
  it('has no WCAG violations that can be checked without a layout engine, in its states', async () => {
    const view = open();
    await screen.findByRole('button', { name: 'Send link' });
    expect(await wcagViolations(view.container)).toEqual([]);
    await view.user.click(screen.getByRole('button', { name: 'Send link' }));
    expect(await wcagViolations(view.container)).toEqual([]);
    view.unmount();
    api.restore();

    const done = open(KEYS.everything, { [ENROL]: () => sent() });
    await enrol(done);
    await screen.findByRole('heading', { name: 'Link sent' });
    expect(await wcagViolations(done.container)).toEqual([]);
  });
});
