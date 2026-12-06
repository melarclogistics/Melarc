import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_HOLD_MS } from '../../../platform/secrets/use-transient-secret';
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
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { renderApp } from '../../../test-support/render-app';

/**
 * `/setup/credential` (`completeStaffCredentialSetup`; AC-SLICE-000-87, -88, -92, -33). An employee sets their own first password from the grant a
 * message carries in the fragment of its link. A grant is not a session: no shell, no navigation. Opening the page redeems nothing, and checks the
 * link (`checkStaffCredentialSetupLink`, AC-SLICE-000-140; the Product Owner's order of 6 December 2026) before any form is drawn.
 */

const GRANT = 'kJ3x9Qm2-Zt7_VbN4wYc8LdR1pHs5GfXaUe6OiTjA0E';
const PASSWORD = 'a long enough passphrase';
const SETUP = 'POST /auth/staff/setup/credential';
const CHECK = 'POST /auth/staff/setup/credential/check';
const SETUP_PATH = '/auth/staff/setup/credential';
const URI = 'otpauth://totp/Melarc:synthetic.officer?secret=ABCDEFGHIJKLMNOP234567&issuer=Melarc';
const PRIVILEGED = {
  authentication_ready: false,
  mfa_enrolment_required: true,
  mfa_provisioning: { otpauth_uri: URI },
  mfa_setup_token: 'synthetic-continuation-grant',
};
const THE_ONE_ERROR =
  'This link cannot be used. Open the original email again. If it still doesn’t work, ask the administrator who arranged your setup for a new link.';
const SECOND = 'Zz9yY8xX7wW6vV5uU4tT3sS2rR1qQ0pPoOnNmMlLkKj';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  vi.useRealTimers();
});

/** The link is good unless a test says the check answers otherwise. */
function open(entry = `/setup/credential#token=${GRANT}`, handler?: Handler, check?: Handler) {
  api = installFakeApi({
    [CHECK]: check ?? linkCanBeUsed,
    ...(handler === undefined ? {} : { [SETUP]: handler }),
  });
  return renderApp(entry);
}

type View = ReturnType<typeof renderApp>;

async function setPassword(view: View, password = PASSWORD) {
  await view.user.type(await screen.findByLabelText('New password (required)'), password);
  await view.user.click(screen.getByRole('button', { name: 'Set password' }));
}

/** The requests that set a password (the act), leaving out the check the page makes when it opens. */
const acts = (): Request[] => requestsTo(api, SETUP_PATH);
const bodyOf = async (): Promise<unknown> => acts()[0]?.clone().json();

describe('the credential setup screen', () => {
  it('is a page of its own: a title, one level-one heading, a labelled new password stating the rule, one button', async () => {
    open();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set your password' }),
    ).toBeVisible();
    expect(document.title).toBe('Set your password · Melarc Ops Portal');
    const field = screen.getByLabelText('New password (required)');
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    expect(field).toHaveAccessibleDescription(
      '12 to 128 characters. Spaces are allowed. Nothing else is required.',
    );
    expect(screen.getByRole('button', { name: 'Show password' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Set password' })).toBeVisible();
  });

  // Break caught (GBT-W16): the page sending the grant to a remote origin or keeping a referrer.
  it('asks the browser to send no referrer while it is open, and not afterwards', async () => {
    const { unmount } = open();
    await screen.findByRole('heading', { name: 'Set your password' });

    expect(document.head.querySelector('meta[name="referrer"]')).toHaveAttribute(
      'content',
      'no-referrer',
    );

    unmount();
    await waitFor(() => {
      expect(document.head.querySelector('meta[name="referrer"]')).toBeNull();
    });
  });

  // Break caught (ops-portal.md section 7: no application shell; a grant is not a session): a shell, a navigation or a session read around a
  // page that is reached by a grant.
  it('draws no navigation or sign-out and asks for no session', async () => {
    open();
    await screen.findByRole('heading', { name: 'Set your password' });

    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    // The one request is the check of the link: no session is read, and none is asked for.
    expect(routesOf(api.requests)).toEqual([CHECK]);
  });

  describe('the link (GBT-W16)', () => {
    // Break caught: a page that redeems the grant by being opened, which a mail scanner or a preview would do for the person.
    it('redeems nothing by being opened: the one request is the check, which changes nothing, and the act waits for the person', async () => {
      open();
      await screen.findByRole('heading', { name: 'Set your password' });

      expect(routesOf(api.requests)).toEqual([CHECK]);
      expect(acts()).toHaveLength(0);
    });

    // Break caught: the grant left in the address after it was read.
    it('removes the fragment from the address, replacing the entry', async () => {
      const { router } = open();
      await screen.findByRole('heading', { name: 'Set your password' });

      expect(router.state.location.hash).toBe('');
      expect(router.state.historyAction).toBe('REPLACE');
      expect(window.location.href).not.toContain(GRANT);
    });

    // Break caught: the grant carried in the body of one request and nowhere else: not the address, a header or a query.
    it('sends the grant in the body of the one request, and not in its address or headers', async () => {
      const view = open(undefined, () => json(200, { authentication_ready: true }));

      await setPassword(view);

      await screen.findByText('Your password is set');
      expect(acts()).toHaveLength(1);
      const request = acts()[0];
      expect(request?.method).toBe('POST');
      expect(request?.url).not.toContain(GRANT);
      expect([...(request?.headers.values() ?? [])].join('\n')).not.toContain(GRANT);
      expect(await bodyOf()).toEqual({ setup_token: GRANT, password: PASSWORD });
    });

    // Break caught: the grant carried to the check in its address or a header (a log of addresses, or of headers, would then hold a live grant).
    it('sends the grant in the body of the check, and not in its address or headers', async () => {
      open();
      await screen.findByRole('heading', { name: 'Set your password' });

      const [check] = requestsTo(api, `${SETUP_PATH}/check`);
      expect(check?.method).toBe('POST');
      expect(check?.url).not.toContain(GRANT);
      expect([...(check?.headers.values() ?? [])].join('\n')).not.toContain(GRANT);
      expect(await check?.clone().json()).toEqual({ setup_token: GRANT });
    });

    // Break caught: a reload keeping the grant because it was kept for convenience.
    it('finds no grant on a reload, and says the link cannot be used', async () => {
      const first = open();
      await screen.findByRole('heading', { name: 'Set your password' });
      const address = first.router.state.location.pathname + first.router.state.location.hash;
      first.unmount();
      api.restore();

      open(address);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
    });
  });

  describe('a link that carries no usable grant', () => {
    // Break caught: a form shown for a link that has nothing to redeem, or an error that says which way the link failed.
    it.each([
      ['no fragment', '/setup/credential'],
      ['an empty token', '/setup/credential#token='],
      ['another name', '/setup/credential#id=abc'],
      ['two tokens', '/setup/credential#token=a&token=b'],
      ['a token with a control character', '/setup/credential#token=%00'],
    ])('shows the one error for %s, no form, and sends nothing', async (_name, entry) => {
      const { router } = open(entry);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(screen.getByRole('link', { name: 'Go to sign-in' })).toHaveAttribute(
        'href',
        '/sign-in',
      );
      expect(api.requests).toHaveLength(0);
      expect(router.state.location.hash).toBe('');
    });

    // Break caught: the instant before the fragment is taken being drawn as the error.
    it('does not flash the error while a good link is being read', async () => {
      const seen: string[] = [];
      const { container } = open();
      const observer = new MutationObserver(() => {
        seen.push(container.textContent);
      });
      observer.observe(container, { childList: true, subtree: true, characterData: true });

      await screen.findByRole('heading', { name: 'Set your password' });
      observer.disconnect();

      expect(seen.some((text) => text.includes('This link cannot be used'))).toBe(false);
    });

    // Break caught: a grant held longer than a page may hold a secret.
    it('drops the grant when the time a page may hold a secret is up, and shows the one error', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      open();
      await screen.findByRole('heading', { name: 'Set your password' });

      act(() => {
        vi.advanceTimersByTime(MAX_HOLD_MS);
      });

      expect(
        await screen.findByRole('heading', { name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
    });
  });

  describe('the check of the link when the page opens (AC-SLICE-000-140)', () => {
    // Break caught: the page that sets a password drawn before anybody has said the link can be used (the form that fails only when it is sent).
    it('says it is checking, and draws no form, until the API has answered', async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      open(undefined, undefined, () => gate);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Checking your link' }),
      ).toBeVisible();
      expect(screen.getByText('Checking your link…')).toBeVisible();
      expect(document.title).toBe('Checking your link · Melarc Ops Portal');
      expect(screen.queryByRole('heading', { name: 'Set your password' })).toBeNull();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(routesOf(api.requests)).toEqual([CHECK]);

      await act(async () => {
        release(new Response(null, { status: 204 }));
        await gate;
      });
      expect(await screen.findByRole('heading', { name: 'Set your password' })).toBeVisible();
      expect(screen.queryByText('Checking your link')).toBeNull();
    });

    // Break caught (the owner's order of 6 December 2026): a link that is expired, used or replaced still drawing the page that asks for a
    // password, and failing only when the password is sent.
    it('shows the one error for a link the check says cannot be used, and never draws the form', async () => {
      // What was ever added to the page, from before the first render: the records of the changes keep a removed form, where the page
      // afterwards shows only where it ended, and the application is drawn (and its first questions asked) inside `open`.
      const seen: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) seen.push(node.textContent ?? '');
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      open(undefined, undefined, () => errorResponse(422, 'SETUP_GRANT_INVALID'));

      const heading = await screen.findByRole('heading', {
        level: 1,
        name: 'This link cannot be used',
      });
      observer.disconnect();

      expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
      expect(document.title).toBe('Link cannot be used · Melarc Ops Portal');
      expect(
        seen.some((text) => text.includes('Set your password') || text.includes('New password')),
      ).toBe(false);
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(screen.getByRole('link', { name: 'Go to sign-in' })).toHaveAttribute(
        'href',
        '/sign-in',
      );
      await waitFor(() => {
        expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
      });
      expect(document.body.textContent).not.toMatch(/consumed|superseded|unknown|Diagnostic text/i);
    });

    // Break caught: a refused link kept in memory and asked about again and again, or an act sent for a link that is known to be dead.
    it('forgets the link the check refused, and sends nothing more', async () => {
      open(undefined, undefined, () => errorResponse(422, 'SETUP_GRANT_INVALID'));
      await screen.findByRole('heading', { name: 'This link cannot be used' });

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      expect(routesOf(api.requests)).toEqual([CHECK]);
      expect(window.location.href).not.toContain(GRANT);
    });

    // Break caught: a check that did not come to an answer taken for a verdict, one way or the other: the person sent away from a good link
    // because the network blinked, or shown a form for a link nobody judged.
    it('says it could not check the link, does not call it bad, keeps it, and asks again when the person says so', async () => {
      let asks = 0;
      const view = open(undefined, undefined, (request) => {
        asks += 1;
        if (asks === 1) throw new TypeError('Failed to fetch');
        return linkCanBeUsed(request);
      });

      expect(
        await screen.findByRole('heading', { level: 1, name: 'We couldn’t check your link' }),
      ).toBeVisible();
      expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t check your link.');
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(screen.queryByText('This link cannot be used')).toBeNull();

      await view.user.click(screen.getByRole('button', { name: 'Try again' }));

      const heading = await screen.findByRole('heading', { name: 'Set your password' });
      expect(heading).toBeVisible();
      // The button the person pressed is gone: focus goes to the page that took its place (the review of 6 December 2026), and a keyboard user's next Tab
      // reaches the first field.
      await waitFor(() => {
        expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
      });
      await view.user.tab();
      expect(screen.getByLabelText('New password (required)')).toHaveFocus();
      const checks = requestsTo(api, `${SETUP_PATH}/check`);
      expect(checks).toHaveLength(2);
      for (const check of checks)
        expect(await check.clone().json()).toEqual({ setup_token: GRANT });
      expect(acts()).toHaveLength(0);
    });

    it('says only to wait when the check was too fast, and offers to ask again', async () => {
      open(undefined, undefined, () => errorResponse(429, 'RATE_LIMITED'));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Too many attempts. Wait a minute, then try again.',
      );
      expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
    });

    // Break caught: a check asked again whenever the page is drawn again (a keystroke, a notice): a request for every render.
    it('asks once for the link however the page is drawn afterwards', async () => {
      const view = open();
      await screen.findByRole('heading', { name: 'Set your password' });

      await view.user.type(screen.getByLabelText('New password (required)'), 'abc');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      expect(requestsTo(api, `${SETUP_PATH}/check`)).toHaveLength(1);
    });

    // Break caught: a link that was good when the page opened and was used elsewhere before the password was sent: the act still judges it, and
    // says the one error as before.
    it('still shows the one error when the act refuses a link the check had allowed', async () => {
      const view = open(undefined, () => errorResponse(422, 'SETUP_GRANT_INVALID'));

      await setPassword(view);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(routesOf(api.requests)).toEqual([CHECK, SETUP]);
    });
  });

  describe('what the page checks before it asks (AC-SLICE-000-87)', () => {
    // Break caught: a password outside 12 to 128 sent to the server, or an error that echoes it.
    it.each([
      ['11 characters', 'a'.repeat(11)],
      ['129 characters', 'a'.repeat(129)],
      ['four ligatures that normalise to twelve', 'ﬃ'.repeat(4)],
    ])('does not send %s, states the rule and does not echo the value', async (_name, password) => {
      const view = open();

      await setPassword(view, password);

      const field = screen.getByLabelText('New password (required)');
      expect(field).toHaveAccessibleDescription(
        /Use 12 to 128 characters\. Spaces are allowed, and nothing else is required\./,
      );
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveFocus();
      expect(acts()).toHaveLength(0);
      expect(document.body.textContent).not.toContain(password);
    });

    it('sends a password of twelve lower-case letters, and one of 128 characters with spaces', async () => {
      for (const password of ['abcdefghijkl', `${'word '.repeat(25)}abc`]) {
        expect(Array.from(password).length).toBeGreaterThanOrEqual(12);
        expect(Array.from(password).length).toBeLessThanOrEqual(128);
        const view = open(undefined, () => json(200, { authentication_ready: true }));
        await setPassword(view, password);
        await screen.findByText('Your password is set');
        expect(await bodyOf()).toEqual({ setup_token: GRANT, password });
        view.unmount();
        api.restore();
      }
      api = installFakeApi();
    });

    // Break caught: a password trimmed or changed by the page.
    it('sends the password exactly as it was typed, spaces included', async () => {
      const view = open(undefined, () => json(200, { authentication_ready: true }));

      await setPassword(view, `  ${PASSWORD}  `);

      await screen.findByText('Your password is set');
      expect(await bodyOf()).toEqual({ setup_token: GRANT, password: `  ${PASSWORD}  ` });
    });
  });

  describe('an ordinary employee (authentication_ready)', () => {
    // Break caught: success claiming a session, or not saying what comes next.
    it('says the password is set and that the next step is to sign in, with no session', async () => {
      const view = open(undefined, () => json(200, { authentication_ready: true }));

      await setPassword(view);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Your password is set' }),
      ).toBeVisible();
      expect(screen.getByText('The next step is to sign in.')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Go to sign-in' })).toHaveAttribute(
        'href',
        '/sign-in',
      );
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(document.body.textContent).not.toContain(PASSWORD);
    });

    // Break caught: the form left on the screen with the password in it after the grant has been used.
    it('removes the form and the password with it, and moves focus to the outcome', async () => {
      const view = open(undefined, () => json(200, { authentication_ready: true }));

      await setPassword(view);

      const heading = await screen.findByRole('heading', { name: 'Your password is set' });
      await waitFor(() => {
        expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
      });
      expect(document.querySelectorAll('input')).toHaveLength(0);
    });

    // Break caught: a used grant kept in memory after it has done its work.
    it('forgets the grant: a second submit is not possible, and the address holds nothing', async () => {
      const view = open(undefined, () => json(200, { authentication_ready: true }));

      await setPassword(view);
      await screen.findByText('Your password is set');

      expect(screen.queryByRole('button', { name: 'Set password' })).toBeNull();
      expect(window.location.href).not.toContain(GRANT);
    });
  });

  describe('a privileged employee', () => {
    // Break caught: success claimed for someone who is not ready, or the authenticator step not reached.
    it('goes on to set up an authenticator, which is not yet done', async () => {
      const view = open(undefined, () => json(200, PRIVILEGED));

      await setPassword(view);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Set up your authenticator' }),
      ).toBeVisible();
      expect(view.router.state.location.pathname).toBe('/setup/mfa');
      expect(view.router.state.historyAction).toBe('REPLACE');
      expect(screen.queryByText('Your password is set')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
    });

    // Break caught: using the grant up emptying it, and the page calling the link bad for the instant before the route changes.
    it('does not say the link cannot be used on its way to the authenticator', async () => {
      const seen: string[] = [];
      const view = open(undefined, () => json(200, PRIVILEGED));
      const observer = new MutationObserver(() => {
        seen.push(view.container.textContent);
      });
      observer.observe(view.container, { childList: true, subtree: true, characterData: true });

      await setPassword(view);
      await screen.findByRole('heading', { name: 'Set up your authenticator' });
      observer.disconnect();

      expect(seen.length).toBeGreaterThan(0);
      expect(seen.some((text) => text.includes('This link cannot be used'))).toBe(false);
    });

    // Break caught: an answer that says "not ready" without what is needed to go on being turned into a picture of nothing.
    it.each([
      ['no provisioning', { ...PRIVILEGED, mfa_provisioning: undefined }],
      ['no continuation grant', { ...PRIVILEGED, mfa_setup_token: null }],
      ['not enrolment-required', { ...PRIVILEGED, mfa_enrolment_required: false }],
    ])('does not go on with %s, and says it could not confirm', async (_name, body) => {
      const view = open(undefined, () => json(200, body));

      await setPassword(view);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'We could not confirm whether your password was set.',
      );
      expect(view.router.state.location.pathname).toBe('/setup/credential');
    });
  });

  describe('a refusal', () => {
    // Break caught (ops-portal.md section 7): a refusal that says which of the ways a grant can be bad, or that re-opens the form.
    it('shows the one error for a grant that cannot be used, removes the form and forgets the grant', async () => {
      const view = open(undefined, () => errorResponse(401, 'SETUP_GRANT_INVALID'));

      await setPassword(view);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(document.body.textContent).not.toContain(PASSWORD);
      expect(document.body.textContent).not.toMatch(/consumed|superseded|unknown|Diagnostic text/i);
    });

    it('moves focus to the error when the form is replaced by it', async () => {
      const view = open(undefined, () => errorResponse(401, 'SETUP_GRANT_INVALID'));

      await setPassword(view);

      const heading = await screen.findByRole('heading', { name: 'This link cannot be used' });
      await waitFor(() => {
        expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
      });
    });

    // Break caught: a refused password echoed, or left in the field for the next try.
    it('shows a refusal of the password on the password in the rule’s words, and leaves the grant to try again', async () => {
      let attempts = 0;
      const view = open(undefined, () => {
        attempts += 1;
        return attempts === 1
          ? errorResponse(400, 'VALIDATION_FAILED', {
              violations: [{ in: 'body', pointer: '/password', rule: 'minLength' }],
            })
          : json(200, { authentication_ready: true });
      });

      await setPassword(view);

      const field = await screen.findByLabelText('New password (required)');
      await waitFor(() => {
        expect(field).toHaveAccessibleDescription(/Use 12 to 128 characters\./);
      });
      expect(field).toHaveFocus();
      expect(document.body.textContent).not.toContain(PASSWORD);

      await view.user.type(field, PASSWORD);
      await view.user.click(screen.getByRole('button', { name: 'Set password' }));
      expect(await screen.findByText('Your password is set')).toBeVisible();
      expect(attempts).toBe(2);
      expect(await acts()[1]?.clone().json()).toEqual({
        setup_token: GRANT,
        password: PASSWORD,
      });
    });

    it('says only to wait, for a rate limit, and keeps the form', async () => {
      const view = open(undefined, () => errorResponse(429, 'RATE_LIMITED'));

      await setPassword(view);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Too many attempts. Wait a minute, then try again.',
      );
      expect(screen.getByLabelText('New password (required)')).toBeVisible();
    });

    it('says the request could not be verified when the Origin was refused', async () => {
      const view = open(undefined, () => errorResponse(403, 'CSRF_VALIDATION_FAILED'));

      await setPassword(view);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The request could not be verified. Reload the page and try again.',
      );
    });

    // Break caught: a lost answer worded as a failure or as a success, when the single-use grant may have been used.
    it('says it could not confirm whether the password was set, keeps the grant, and the same grant can be sent again', async () => {
      let attempts = 0;
      const view = open(undefined, () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError('Failed to fetch');
        return json(200, { authentication_ready: true });
      });

      await setPassword(view);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'We could not confirm whether your password was set. Try again. If the link is then refused, try signing in.',
      );
      expect(screen.getByLabelText('New password (required)')).toHaveValue('');
      await view.user.type(screen.getByLabelText('New password (required)'), PASSWORD);
      await view.user.click(screen.getByRole('button', { name: 'Set password' }));
      expect(await screen.findByText('Your password is set')).toBeVisible();
      expect(await acts()[1]?.clone().json()).toEqual({
        setup_token: GRANT,
        password: PASSWORD,
      });
    });

    // Break caught: a second submit while the first is under way: two completions of one single-use grant.
    it('sends once however many times it is pressed', async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const view = open(undefined, () => gate);
      await view.user.type(await screen.findByLabelText('New password (required)'), PASSWORD);
      const button = screen.getByRole('button', { name: 'Set password' });

      await view.user.click(button);
      await view.user.click(button);
      await view.user.keyboard('{Enter}');

      expect(acts()).toHaveLength(1);
      await act(async () => {
        release(json(200, { authentication_ready: true }));
        await gate;
      });
      await screen.findByText('Your password is set');
    });

    // Break caught: an unexpected body taken for success.
    it.each([
      ['an empty object', {}],
      ['a session', { id: 'x', principal_type: 'STAFF' }],
    ])('does not say the password is set for %s', async (_name, body) => {
      const view = open(undefined, () => json(200, body));

      await setPassword(view);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'We could not confirm whether your password was set.',
      );
      expect(screen.queryByText('Your password is set')).toBeNull();
    });
  });

  // Break caught: the password or the grant anywhere but the field and the one request body.
  it('puts the password and the grant in no storage, cookie or title, and no log', async () => {
    const consoleOutput: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleOutput.push(args.map((arg) => JSON.stringify(arg)).join(' '));
      });
    }
    const view = open(undefined, () => errorResponse(401, 'SETUP_GRANT_INVALID'));

    await setPassword(view);
    await screen.findByRole('heading', { name: 'This link cannot be used' });

    const everywhere = [
      JSON.stringify(Object.entries(localStorage)),
      JSON.stringify(Object.entries(sessionStorage)),
      document.cookie,
      document.title,
      window.location.href,
      JSON.stringify(window.history.state ?? null),
      consoleOutput.join('\n'),
    ].join('\n');
    expect(everywhere).not.toContain(PASSWORD);
    expect(everywhere).not.toContain(GRANT);
    vi.restoreAllMocks();
  });
});

/**
 * A second link opened in a tab that already has one (the review of 6 December 2026): the tab keeps the page, because the path is the same and only the
 * fragment differs, so each link is a fresh attempt. What the page kept for the first (the token, a refusal, a success screen, an error beside the field,
 * a request on its way) is not the second's.
 */
/**
 * The one error of a link, for a person who has already finished (the Product Owner, 6 December 2026): someone who opens the same email after finishing
 * setup has a clear next step. On this page the step they finished is setting the password.
 */
describe('the one error of a link, for a person who has already set their password', () => {
  const FINISHED = 'If you have already set your password, sign in.';
  const expectTheNextStep = () => {
    expect(screen.getByText(FINISHED)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to sign-in' })).toHaveAttribute('href', '/sign-in');
    // The words of the other page, which is about another step, are not here.
    expect(screen.queryByText(/already set up your authenticator/)).toBeNull();
  };

  it('is said for a link that carries no grant', async () => {
    open('/setup/credential');

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });

    expectTheNextStep();
  });

  it('is said for a link the check says cannot be used', async () => {
    open(undefined, undefined, () => errorResponse(422, 'SETUP_GRANT_INVALID'));

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });

    expectTheNextStep();
  });

  it('is said for a link the act refuses', async () => {
    const view = open(undefined, () => errorResponse(422, 'SETUP_GRANT_INVALID'));

    await setPassword(view);

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });
    expectTheNextStep();
  });
});

describe('a second link opened in the tab of a first', () => {
  /** A check that answers by the link it is asked about. */
  const answeringBy =
    (good: readonly string[]): Handler =>
    async (request) => {
      const { setup_token: token } = (await request.clone().json()) as { setup_token: string };
      return good.includes(token)
        ? new Response(null, { status: 204 })
        : errorResponse(422, 'SETUP_GRANT_INVALID');
    };

  const openSecond = (view: View, fragment = `#token=${SECOND}`) =>
    act(async () => {
      await view.router.navigate(`/setup/credential${fragment}`);
    });

  // Break caught (the review's finding 1): a link that cannot be read leaving the page with the first link's token, so that the form of the first link
  // is drawn again for what looks like the second, and sends the first person's grant.
  it.each([
    ['an empty token', '#token='],
    ['two tokens', '#token=a&token=b'],
    ['a token with a control character', '#token=%00'],
  ])(
    'shows the one error, and no form, for %s opened over a good link',
    async (_name, fragment) => {
      const view = open();
      await screen.findByRole('heading', { name: 'Set your password' });

      await openSecond(view, fragment);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(acts()).toHaveLength(0);
    },
  );

  // Break caught (finding 3): a refusal kept for the next link, so that a replacement the API would accept still shows "This link cannot be used".
  it('asks about the second link and draws its form, after the first was refused', async () => {
    const view = open(undefined, undefined, answeringBy([SECOND]));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();

    await openSecond(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set your password' }),
    ).toBeVisible();
    const checks = requestsTo(api, `${SETUP_PATH}/check`);
    expect(await Promise.all(checks.map((check) => check.clone().json()))).toEqual([
      { setup_token: GRANT },
      { setup_token: SECOND },
    ]);
    expect(screen.queryByText(THE_ONE_ERROR)).toBeNull();
  });

  // Break caught (finding 3): the success screen of the first link shown for the second.
  it('draws the form again for the second link, after the first one’s success screen, and sends the second link’s grant', async () => {
    const view = open(undefined, () => json(200, { authentication_ready: true }));
    await setPassword(view);
    await screen.findByRole('heading', { name: 'Your password is set' });

    await openSecond(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set your password' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your password is set' })).toBeNull();
    expect(screen.getByLabelText('New password (required)')).toHaveValue('');
    await setPassword(view);
    await screen.findByRole('heading', { name: 'Your password is set' });
    expect(await acts()[1]?.clone().json()).toEqual({ setup_token: SECOND, password: PASSWORD });
  });

  // Break caught (finding 3): an error beside the field, from the first link's attempt, kept for the second.
  it('does not carry the first link’s refusal of a password to the second', async () => {
    const view = open();
    await setPassword(view, 'short');
    expect(screen.getByLabelText('New password (required)')).toHaveAttribute(
      'aria-invalid',
      'true',
    );

    await openSecond(view);

    await screen.findByRole('heading', { name: 'Set your password' });
    expect(screen.getByLabelText('New password (required)')).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByLabelText('New password (required)')).toHaveValue('');
  });

  // Break caught (finding 3): the late answer of the first link's submission letting go of the second link, showing the first link's success, or
  // taking the person to an authenticator that was set up for the first link's account.
  it('is not touched by the late answer of the first link’s request: its token, its form and its place stay', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const view = open(undefined, () => {
      calls += 1;
      return calls === 1 ? gate : json(200, { authentication_ready: true });
    });
    await setPassword(view);
    await waitFor(() => {
      expect(acts()).toHaveLength(1);
    });
    await openSecond(view);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set your password' }),
    ).toBeVisible();

    await act(async () => {
      release(json(200, PRIVILEGED));
      await gate;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(view.router.state.location.pathname).toBe('/setup/credential');
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Set your password' })).toBeVisible();
    // The second link is still held, and is the one that is sent.
    await setPassword(view);
    expect(await screen.findByRole('heading', { name: 'Your password is set' })).toBeVisible();
    expect(await acts()[1]?.clone().json()).toEqual({ setup_token: SECOND, password: PASSWORD });
  });

  it('is not touched by the late success of the first link’s request either', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const view = open(undefined, () => {
      calls += 1;
      return calls === 1 ? gate : json(200, { authentication_ready: true });
    });
    await setPassword(view);
    await waitFor(() => {
      expect(acts()).toHaveLength(1);
    });
    await openSecond(view);
    await screen.findByRole('heading', { level: 1, name: 'Set your password' });

    await act(async () => {
      release(json(200, { authentication_ready: true }));
      await gate;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(screen.getByRole('heading', { level: 1, name: 'Set your password' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your password is set' })).toBeNull();
    await setPassword(view);
    await screen.findByRole('heading', { name: 'Your password is set' });
    expect(await acts()[1]?.clone().json()).toEqual({ setup_token: SECOND, password: PASSWORD });
  });
});

describeInterfaceStates('The credential setup screen', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const view = open(undefined, () => gate);
      await setPassword(view);

      expect(screen.getByRole('button', { name: 'Set password' })).toHaveAttribute(
        'aria-busy',
        'true',
      );
      await act(async () => {
        release(json(200, { authentication_ready: true }));
        await gate;
      });
      await screen.findByText('Your password is set');
    },
  },
  empty: {
    inapplicable:
      'The screen lists nothing, so there is no collection that could be empty; a link with no grant is the error state.',
  },
  'validation error': {
    test: async () => {
      const view = open();
      await setPassword(view, 'short');

      expect(screen.getByLabelText('New password (required)')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(screen.getByLabelText('New password (required)')).toHaveFocus();
    },
  },
  error: {
    test: async () => {
      const view = open(undefined, () => errorResponse(401, 'SETUP_GRANT_INVALID'));
      await setPassword(view);

      expect(await screen.findByText(THE_ONE_ERROR)).toBeVisible();
      expect(document.body.textContent).not.toMatch(/Diagnostic text|SETUP_GRANT_INVALID/);
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const view = open(undefined, () => {
        attempts += 1;
        return attempts === 1
          ? errorResponse(503, 'SETTING_MISSING')
          : json(200, { authentication_ready: true });
      });
      await setPassword(view);
      await screen.findByRole('alert');

      await view.user.type(screen.getByLabelText('New password (required)'), PASSWORD);
      await view.user.click(screen.getByRole('button', { name: 'Set password' }));

      expect(await screen.findByText('Your password is set')).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'Setting a first password carries no version of a record; a grant that was used or replaced is the one error of an unusable link.',
  },
  success: {
    test: async () => {
      const view = open(undefined, () => json(200, { authentication_ready: true }));
      await setPassword(view);

      expect(await screen.findByText('The next step is to sign in.')).toBeVisible();
    },
  },
  'permission-restricted': {
    inapplicable:
      'The screen is reached by a grant and not by a permission; the grant is the whole of the authority and the server judges it.',
  },
});
