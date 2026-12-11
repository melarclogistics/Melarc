import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  errorResponse,
  installFakeApi,
  json,
  linkCanBeUsed,
  requestsTo,
  routesOf,
  type FakeApi,
  type Handler,
} from '../../../test-support/fake-api';
import { renderApp } from '../../../test-support/render-app';
import { containing } from '../../../test-support/containing';

/**
 * `/setup/authenticator` (`checkMfaFirstEnrolmentLink`, `beginMfaFirstEnrolment`; D-09-22, AC-STAFFADM-27). A staff member whose role signs in without an authenticator opens the link an
 * officer had sent to their work email and **proves it is them with their current password**; the material of a first authenticator is then handed over, in memory, to the
 * page that sets authenticators up (`/setup/mfa`), which proves a code as it always has. The words were approved by the Product Owner on 8 December 2026.
 */

const GRANT = 'kJ3x9Qm2-Zt7_VbN4wYc8LdR1pHs5GfXaUe6OiTjA0E';
const PASSWORD = 'the person’s current passphrase';
const SEED = 'SENTINELSEED234567ABCDEFGH';
const URI = `otpauth://totp/Melarc:synthetic.officer?secret=${SEED}&issuer=Melarc&period=30`;
const CONTINUATION = 'synthetic-continuation-grant';
const CHECK = 'POST /auth/staff/setup/authenticator/check';
const BEGIN = 'POST /auth/staff/setup/authenticator/begin';
const BEGIN_PATH = '/auth/staff/setup/authenticator/begin';
const CHECK_PATH = '/auth/staff/setup/authenticator/check';
const ENROL = 'POST /auth/staff/setup/mfa';
const BEGUN = { mfa_provisioning: { otpauth_uri: URI }, mfa_setup_token: CONTINUATION };
const CODE = '123456';
const THE_ONE_ERROR =
  'This link cannot be used. Open the original email again. If it still doesn’t work, ask the administrator who arranged your setup for a new link.';
const NOT_CORRECT = 'The password is not correct.';
/** What a person told they sign in as they do now is told, after the code. */
const SIGN_IN_AS_NOW =
  'You sign in as you do now, with your email and password. A code from your authenticator is asked for once you are given a role that needs one.';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

type View = ReturnType<typeof renderApp>;

/** The link to a first authenticator, good unless a test says the check answers otherwise. */
function viaLink(handlers: Record<string, Handler> = {}): View {
  api = installFakeApi({ [CHECK]: linkCanBeUsed, ...handlers });
  return renderApp(`/setup/authenticator#token=${GRANT}`);
}

const begins = (): Request[] => requestsTo(api, BEGIN_PATH);
const passwordField = () => screen.findByLabelText('Password (required)');

async function begin(view: View, password = PASSWORD) {
  if (password !== '') await view.user.type(await passwordField(), password);
  await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));
}

describe('the link to a first authenticator, when it opens', () => {
  // Break caught (GBT-W16): a page that redeems the link by being opened, or leaves it in the address.
  it('checks the link, redeems nothing, takes the link out of the address and asks for the current password', async () => {
    const { router } = viaLink();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set up your authenticator' }),
    ).toBeVisible();
    expect(document.title).toBe('Set up your authenticator · Melarc Ops Portal');
    expect(
      screen.getByText(
        'You have been asked to set up an authenticator. Enter your password to begin. Nothing starts until you do.',
      ),
    ).toBeVisible();
    expect(await passwordField()).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByRole('link', { name: 'Forgot your password?' })).toHaveAttribute(
      'href',
      '/recovery',
    );
    expect(routesOf(api.requests)).toEqual([CHECK]);
    expect(await requestsTo(api, CHECK_PATH)[0]?.clone().json()).toEqual({ setup_token: GRANT });
    expect(router.state.location.hash).toBe('');
    expect(window.location.href).not.toContain(GRANT);
    // A grant is not a session: the page draws no shell and asks for none.
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(api.requests.filter((request) => request.method === 'GET')).toHaveLength(0);
  });

  // Break caught (the owner's order of 6 December 2026): a link that is expired, used or replaced drawing the form, and failing only when it is sent.
  it('shows the one error for a link the check says cannot be used, and never asks for the password', async () => {
    viaLink({ [CHECK]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();
    expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
    expect(
      screen.getByText('If you have already set up your authenticator, sign in.'),
    ).toBeVisible();
    expect(screen.queryByLabelText('Password (required)')).toBeNull();
  });

  it('says it is checking, and asks for nothing, until the check has answered', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    viaLink({ [CHECK]: () => gate });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Checking your link' }),
    ).toBeVisible();
    expect(screen.queryByLabelText('Password (required)')).toBeNull();

    await act(async () => {
      release(new Response(null, { status: 204 }));
      await gate;
    });
    expect(await passwordField()).toBeVisible();
  });
});

describe('the password that proves it is the person', () => {
  it('sends the link and the password once, in the body, and hands the authenticator over to the page that sets it up', async () => {
    const view = viaLink({ [BEGIN]: () => json(200, BEGUN) });

    await begin(view);

    expect(await screen.findByRole('region', { name: 'Authenticator set-up' })).toBeVisible();
    expect(view.router.state.location.pathname).toBe('/setup/mfa');
    expect(view.router.state.historyAction).toBe('REPLACE');
    expect(begins()).toHaveLength(1);
    expect(begins()[0]?.url).not.toContain(GRANT);
    expect(await begins()[0]?.clone().json()).toEqual({ setup_token: GRANT, password: PASSWORD });
    // The link has done its work, and the password with it.
    expect(document.body.textContent).not.toContain(GRANT);
    expect(window.location.href).not.toContain(GRANT);
    expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
  });

  // Break caught: a wrong password told as a dead link (the person would ask for a new one they do not need), or kept in the field.
  it('keeps the person on the form when the password is not correct, empties it and says so on the field', async () => {
    const view = viaLink({ [BEGIN]: () => errorResponse(422, 'INVALID_CREDENTIALS') });

    await begin(view);

    const field = await passwordField();
    await waitFor(() => {
      expect(field).toHaveAccessibleDescription(containing(NOT_CORRECT));
    });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Begin set-up' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'This link cannot be used' })).toBeNull();
    expect(view.router.state.location.pathname).toBe('/setup/authenticator');
  });

  it('asks for the password when none was entered, and sends nothing', async () => {
    const view = viaLink();

    await begin(view, '');

    expect(await passwordField()).toHaveAccessibleDescription(containing('Enter your password.'));
    expect(begins()).toHaveLength(0);
  });

  it('shows the one error when the link turns out not to be usable as it is sent', async () => {
    const view = viaLink({ [BEGIN]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    await begin(view);

    expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeVisible();
    expect(screen.queryByLabelText('Password (required)')).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
  });

  it('says it could not confirm whether it started, when no answer came', async () => {
    const view = viaLink({
      [BEGIN]: () => {
        throw new TypeError('Failed to fetch');
      },
    });

    await begin(view);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not confirm whether this started. Try again. If the link is then refused, ask for a new one.',
    );
  });
});

describe('after the code, for a person whose role signs in without one', () => {
  // Break caught (D-09-22): a person whose role does not ask for a code told to sign in with one, who then finds no code asked and thinks the set-up failed.
  it('says the authenticator is set up and that they sign in as they do now', async () => {
    const view = viaLink({
      [BEGIN]: () => json(200, BEGUN),
      [ENROL]: () => json(200, { authentication_ready: true }),
    });
    await begin(view);
    await screen.findByRole('region', { name: 'Authenticator set-up' });

    await view.user.type(screen.getByLabelText('Authenticator code (required)'), CODE);
    await view.user.click(screen.getByRole('button', { name: 'Finish set-up' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your authenticator is set up' }),
    ).toBeVisible();
    expect(screen.getByText(SIGN_IN_AS_NOW)).toBeVisible();
    expect(screen.queryByText(/a code from your authenticator\.$/)).toBeNull();
    expect(view.router.state.location.pathname).toBe('/setup/mfa/complete');
  });

  // Break caught (D-09-22): a person who came back after the code had gone told they cannot sign in and to ask for a reset, which their role does not have.
  it('tells a person who comes back after the code has gone that they still sign in as they do now', async () => {
    const view = viaLink({ [BEGIN]: () => json(200, BEGUN) });
    await begin(view);
    await screen.findByRole('region', { name: 'Authenticator set-up' });

    await act(async () => {
      await view.router.navigate('/sign-in');
    });
    await screen.findByRole('heading', { name: 'Sign in' });
    await act(async () => {
      await view.router.navigate(-1);
    });

    expect(
      await screen.findByRole('heading', { name: 'Your authenticator is not set up yet' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'You can still sign in as you do now. To set up an authenticator, ask the person who manages your account to send you a new link.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/reset your authenticator/i)).toBeNull();
    expect(screen.queryByText(/You cannot sign in/)).toBeNull();
  });
});
