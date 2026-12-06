import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  errorResponse,
  installFakeApi,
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
 * `/recovery/complete` (`completeCredentialRecovery`; AC-SLICE-000-22, -36, -87, -103). A staff member sets a new password from the recovery link
 * a message carries in its fragment. A link is not a session: no shell, no session asked for, and the answer gives none. The page checks the link
 * when it opens (`checkCredentialRecoveryLink`, AC-SLICE-000-142; the Product Owner's order of 6 December 2026) before any form is drawn.
 */

const TOKEN = 'Rq7x9Qm2-Zt7_VbN4wYc8LdR1pHs5GfXaUe6OiTjA0E';
const PASSWORD = 'a long enough passphrase';
const COMPLETE = 'POST /auth/recovery/complete';
const CHECK = 'POST /auth/recovery/complete/check';
const COMPLETE_PATH = '/auth/recovery/complete';
const SECOND = 'Zz9yY8xX7wW6vV5uU4tT3sS2rR1qQ0pPoOnNmMlLkKj';
const THE_ONE_ERROR =
  'This link cannot be used. It may have expired, it may already have been used, or a newer recovery may have replaced it.';
const done = (): Response =>
  new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

/** The link is good unless a test says the check answers otherwise. */
function open(entry = `/recovery/complete#token=${TOKEN}`, handler?: Handler, check?: Handler) {
  api = installFakeApi({
    [CHECK]: check ?? linkCanBeUsed,
    ...(handler === undefined ? {} : { [COMPLETE]: handler }),
  });
  return renderApp(entry);
}

/** The requests that change a password (the completion), leaving out the check the page makes when it opens. */
const acts = (): Request[] => requestsTo(api, COMPLETE_PATH);

type View = ReturnType<typeof open>;

async function setPassword(view: View, password = PASSWORD) {
  await view.user.type(await screen.findByLabelText('New password (required)'), password);
  await view.user.click(screen.getByRole('button', { name: 'Set new password' }));
}

describe('the recovery completion screen', () => {
  it('is a page of its own: a title, one heading, a labelled new password stating the rule, and no session asked for', async () => {
    open();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set a new password' }),
    ).toBeVisible();
    expect(document.title).toBe('Set a new password · Melarc Ops Portal');
    expect(screen.getByLabelText('New password (required)')).toHaveAccessibleDescription(
      '12 to 128 characters. Spaces are allowed. Nothing else is required.',
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    // The one request is the check of the link: no session is read, and none is asked for.
    expect(routesOf(api.requests)).toEqual([CHECK]);
  });

  // Break caught (GBT-W16): a page that redeems the link by being opened, or keeps the token in the address or sends it anywhere but the body.
  it('redeems nothing by being opened, removes the token from the address, and sends it in the body alone', async () => {
    const view = open(undefined, done);
    await screen.findByRole('heading', { name: 'Set a new password' });
    expect(view.router.state.location.hash).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
    // The check changes nothing; the completion waits for the person.
    expect(routesOf(api.requests)).toEqual([CHECK]);
    expect(acts()).toHaveLength(0);

    await setPassword(view);

    await screen.findByRole('heading', { name: 'Your password is changed' });
    expect(acts()).toHaveLength(1);
    expect(acts()[0]?.url).not.toContain(TOKEN);
    expect(await acts()[0]?.clone().json()).toEqual({
      token: TOKEN,
      new_credential: PASSWORD,
    });
    // Nor does the check carry the token anywhere but its body, or a password at all.
    const [check] = requestsTo(api, `${COMPLETE_PATH}/check`);
    expect(check?.url).not.toContain(TOKEN);
    expect([...(check?.headers.values() ?? [])].join('\n')).not.toContain(TOKEN);
    expect(await check?.clone().json()).toEqual({ token: TOKEN });
  });

  describe('the check of the link when the page opens (AC-SLICE-000-142)', () => {
    // Break caught: the page that asks for a new password drawn before anybody has said the link can be used.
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
      expect(screen.queryByRole('heading', { name: 'Set a new password' })).toBeNull();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(routesOf(api.requests)).toEqual([CHECK]);

      await act(async () => {
        release(new Response(null, { status: 204 }));
        await gate;
      });
      expect(await screen.findByRole('heading', { name: 'Set a new password' })).toBeVisible();
    });

    // Break caught (the owner's order of 6 December 2026): a recovery link that is expired, used or replaced still drawing the form that asks
    // for a new password.
    it('shows the one error for a link the check says cannot be used, with a way to ask for a new one, and never draws the form', async () => {
      const seen: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) seen.push(node.textContent ?? '');
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      open(undefined, undefined, () => errorResponse(422, 'RECOVERY_TOKEN_INVALID'));

      const heading = await screen.findByRole('heading', {
        level: 1,
        name: 'This link cannot be used',
      });
      observer.disconnect();

      expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
      expect(
        seen.some((text) => text.includes('Set a new password') || text.includes('New password')),
      ).toBe(false);
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute(
        'href',
        '/recovery',
      );
      await waitFor(() => {
        expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
      });
      expect(routesOf(api.requests)).toEqual([CHECK]);
      expect(window.location.href).not.toContain(TOKEN);
    });

    // Break caught: a check that did not come to an answer taken for a verdict, one way or the other.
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

      const heading = await screen.findByRole('heading', { name: 'Set a new password' });
      expect(heading).toBeVisible();
      // The button the person pressed is gone: focus goes to the page that took its place (the review of 6 December 2026).
      await waitFor(() => {
        expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
      });
      await view.user.tab();
      expect(screen.getByLabelText('New password (required)')).toHaveFocus();
      const checks = requestsTo(api, `${COMPLETE_PATH}/check`);
      expect(checks).toHaveLength(2);
      for (const check of checks) expect(await check.clone().json()).toEqual({ token: TOKEN });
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

    // Break caught: a link that was good when the page opened and was used elsewhere before the password was sent: the completion still judges it.
    it('still shows the one error when the completion refuses a link the check had allowed', async () => {
      const view = open(undefined, () => errorResponse(422, 'RECOVERY_TOKEN_INVALID'));

      await setPassword(view);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(routesOf(api.requests)).toEqual([CHECK, COMPLETE]);
    });
  });

  // Break caught: a success that does not say every session ended, claims a session, or leaves the password on the screen.
  it('says the password is changed, every session has ended and the next step is to sign in', async () => {
    const view = open(undefined, done);

    await setPassword(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your password is changed' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Every session that was signed in with your account has ended, on this browser and on any other.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to sign-in' })).toHaveAttribute('href', '/sign-in');
    expect(document.querySelectorAll('input')).toHaveLength(0);
    expect(document.body.textContent).not.toContain(PASSWORD);
    const heading = screen.getByRole('heading', { name: 'Your password is changed' });
    await waitFor(() => {
      expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
    });
  });

  // Break caught (AC-SLICE-000-103): an error that says which way the link was dead, or re-opens the form.
  it('shows the one error for a link the server refuses, without the form, and offers a new link', async () => {
    const view = open(undefined, () => errorResponse(422, 'RECOVERY_TOKEN_INVALID'));

    await setPassword(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();
    expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
    expect(screen.queryByLabelText('New password (required)')).toBeNull();
    expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute(
      'href',
      '/recovery',
    );
    expect(document.body.textContent).not.toMatch(
      /Diagnostic text|RECOVERY_TOKEN_INVALID|expired\b.*used\b.*which/,
    );
  });

  it.each([
    ['no fragment', '/recovery/complete'],
    ['an empty token', '/recovery/complete#token='],
    ['two tokens', '/recovery/complete#token=a&token=b'],
  ])('shows the same error for a link with %s, and sends nothing', async (_name, entry) => {
    open(entry);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();
    expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
    // A link that carries no token has nothing to ask about: not even the check is sent.
    expect(api.requests).toHaveLength(0);
  });

  // Break caught (AC-SLICE-000-87): a password outside 12 to 128 sent, or the value echoed.
  it.each([
    ['11 characters', 'a'.repeat(11)],
    ['129 characters', 'a'.repeat(129)],
    ['four ligatures that normalise to twelve', 'ﬃ'.repeat(4)],
  ])('does not send %s, states the rule and does not echo the value', async (_name, password) => {
    const view = open();

    await setPassword(view, password);

    const field = screen.getByLabelText('New password (required)');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(
      /Use 12 to 128 characters\. Spaces are allowed, and nothing else is required\./,
    );
    expect(acts()).toHaveLength(0);
    expect(document.body.textContent).not.toContain(password);
  });
});

/**
 * A second link opened in a tab that already has one (the review of 6 December 2026): the tab keeps the page, because the path is the same and only the
 * fragment differs, so each link is a fresh attempt, and what the page kept for the first (a refusal, the success screen, a field, a request on its
 * way) is not the second's.
 */
describe('a second recovery link opened in the tab of a first', () => {
  /** A check that answers by the link it is asked about. */
  const answeringBy =
    (good: readonly string[]): Handler =>
    async (request) => {
      const { token } = (await request.clone().json()) as { token: string };
      return good.includes(token)
        ? new Response(null, { status: 204 })
        : errorResponse(422, 'RECOVERY_TOKEN_INVALID');
    };

  const openSecond = (view: ReturnType<typeof open>, fragment = `#token=${SECOND}`) =>
    act(async () => {
      await view.router.navigate(`/recovery/complete${fragment}`);
    });

  // Break caught (the review's finding 1): a link that cannot be read leaving the page with the first link's token, so that its form is drawn again.
  it.each([
    ['an empty token', '#token='],
    ['two tokens', '#token=a&token=b'],
  ])(
    'shows the one error, and no form, for %s opened over a good link',
    async (_name, fragment) => {
      const view = open();
      await screen.findByRole('heading', { name: 'Set a new password' });

      await openSecond(view, fragment);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.queryByLabelText('New password (required)')).toBeNull();
      expect(acts()).toHaveLength(0);
    },
  );

  // Break caught (finding 3): a refusal kept for the next link, so that a replacement the API would accept still shows the error.
  it('asks about the second link and draws its form, after the first was refused', async () => {
    const view = open(undefined, undefined, answeringBy([SECOND]));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();

    await openSecond(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set a new password' }),
    ).toBeVisible();
    const checks = requestsTo(api, `${COMPLETE_PATH}/check`);
    expect(await Promise.all(checks.map((check) => check.clone().json()))).toEqual([
      { token: TOKEN },
      { token: SECOND },
    ]);
    expect(screen.queryByText(THE_ONE_ERROR)).toBeNull();
  });

  // Break caught (finding 3): the success screen of the first link shown for the second.
  it('draws the form again for the second link, after the first one’s success screen, and sends the second link’s token', async () => {
    const view = open(undefined, done);
    await setPassword(view);
    await screen.findByRole('heading', { name: 'Your password is changed' });

    await openSecond(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set a new password' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your password is changed' })).toBeNull();
    expect(screen.getByLabelText('New password (required)')).toHaveValue('');
    await setPassword(view);
    await screen.findByRole('heading', { name: 'Your password is changed' });
    expect(await acts()[1]?.clone().json()).toEqual({ token: SECOND, new_credential: PASSWORD });
  });

  // Break caught (finding 3): the late answer of the first link's request letting go of the second link or showing the first link's success.
  it('is not touched by the late answer of the first link’s request: its token and its form stay', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const view = open(undefined, () => {
      calls += 1;
      return calls === 1 ? gate : done();
    });
    await setPassword(view);
    await waitFor(() => {
      expect(acts()).toHaveLength(1);
    });
    await openSecond(view);
    await screen.findByRole('heading', { level: 1, name: 'Set a new password' });

    await act(async () => {
      release(done());
      await gate;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(screen.getByRole('heading', { level: 1, name: 'Set a new password' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your password is changed' })).toBeNull();
    await setPassword(view);
    await screen.findByRole('heading', { name: 'Your password is changed' });
    expect(await acts()[1]?.clone().json()).toEqual({ token: SECOND, new_credential: PASSWORD });
  });
});

describeInterfaceStates('The recovery completion screen', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const view = open(undefined, () => gate);
      await setPassword(view);

      expect(screen.getByRole('button', { name: 'Set new password' })).toHaveAttribute(
        'aria-busy',
        'true',
      );
      await act(async () => {
        release(done());
        await gate;
      });
      await screen.findByRole('heading', { name: 'Your password is changed' });
    },
  },
  empty: {
    inapplicable:
      'The screen lists nothing, so there is no collection that could be empty; a link with no token is the error state.',
  },
  'validation error': {
    test: async () => {
      const view = open(undefined, () =>
        errorResponse(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/new_credential', rule: 'minLength' }],
        }),
      );
      await setPassword(view, 'é'.repeat(6));

      expect(await screen.findByLabelText('New password (required)')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    },
  },
  error: {
    test: async () => {
      const view = open(undefined, () => errorResponse(422, 'RECOVERY_TOKEN_INVALID'));
      await setPassword(view);

      expect(await screen.findByText(THE_ONE_ERROR)).toBeVisible();
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const view = open(undefined, () => {
        attempts += 1;
        return attempts === 1 ? errorResponse(503, 'SETTING_MISSING') : done();
      });
      await setPassword(view);
      await screen.findByRole('alert');

      await setPassword(view);

      expect(
        await screen.findByRole('heading', { name: 'Your password is changed' }),
      ).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'A recovery link carries no version of a record; a link that was used or replaced is the one error of an unusable link.',
  },
  success: {
    test: async () => {
      const view = open(undefined, done);
      await setPassword(view);

      expect(
        await screen.findByText('The next step is to sign in with your new password.', {
          exact: false,
        }),
      ).toBeVisible();
    },
  },
  'permission-restricted': {
    inapplicable:
      'The screen is reached by a link and not by a permission; the link is the whole of the authority and the server judges it.',
  },
});
