import { act, screen, waitFor, within } from '@testing-library/react';
import type { RouteObject } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { groupedKey } from '../../../platform/secrets/otpauth';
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
import { NeverReady } from '../../../test-support/never-ready';
import { decodeRenderedSvg } from '../../../test-support/qr-decode';
import { renderApp } from '../../../test-support/render-app';

/**
 * `/setup/mfa` (`completeMfaEnrolment`, `beginMfaReenrolment`; AC-SLICE-000-92, -94, -126). A privileged employee enrols an authenticator and
 * proves a code. The QR code and the key to type by hand are shown together, once, and are transient credentials (OB-23): in memory only, never
 * a link, never a copy button, and gone when the screen is left, finished, hidden or timed out. A re-enrolment link is checked when the page opens
 * (`checkMfaReenrolmentLink`, AC-SLICE-000-141; the Product Owner's order of 6 December 2026) before the button that begins is drawn.
 */

const GRANT = 'kJ3x9Qm2-Zt7_VbN4wYc8LdR1pHs5GfXaUe6OiTjA0E';
const PASSWORD = 'a long enough passphrase';
const SEED = 'SENTINELSEED234567ABCDEFGH';
const URI = `otpauth://totp/Melarc:synthetic.officer?secret=${SEED}&issuer=Melarc&period=30`;
const CONTINUATION = 'synthetic-continuation-grant';
const SETUP = 'POST /auth/staff/setup/credential';
/** The heading of a person who comes back after the code has gone (run 7, Stage 2.4). */
const NOT_SET_UP = 'Your authenticator is not set up yet';
const BEGIN = 'POST /auth/staff/setup/mfa/begin';
const BEGIN_CHECK = 'POST /auth/staff/setup/mfa/begin/check';
const BEGIN_PATH = '/auth/staff/setup/mfa/begin';
const CREDENTIAL_CHECK = 'POST /auth/staff/setup/credential/check';
const ENROL = 'POST /auth/staff/setup/mfa';
const PRIVILEGED = {
  authentication_ready: false,
  mfa_enrolment_required: true,
  mfa_provisioning: { otpauth_uri: URI },
  mfa_setup_token: CONTINUATION,
};
const BEGUN = { mfa_provisioning: { otpauth_uri: URI }, mfa_setup_token: CONTINUATION };
const CODE = '123456';
const THE_ONE_ERROR =
  'This link cannot be used. Open the original email again. If it still doesn’t work, ask the administrator who arranged your setup for a new link.';
const SECOND = 'Zz9yY8xX7wW6vV5uU4tT3sS2rR1qQ0pPoOnNmMlLkKj';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  vi.useRealTimers();
});

type View = ReturnType<typeof renderApp>;

/** The way in for a new privileged employee: the first password, answered with the material of an authenticator. */
async function viaCredential(
  handlers: Record<string, Handler> = {},
  routes: RouteObject[] = [],
): Promise<View> {
  api = installFakeApi({
    [CREDENTIAL_CHECK]: linkCanBeUsed,
    [SETUP]: () => json(200, PRIVILEGED),
    ...handlers,
  });
  const view = renderApp(`/setup/credential#token=${GRANT}`, routes);
  await view.user.type(await screen.findByLabelText('New password (required)'), PASSWORD);
  await view.user.click(screen.getByRole('button', { name: 'Set password' }));
  await screen.findByRole('region', { name: 'Authenticator set-up' });
  return view;
}

/** The way in after a reset: a link that carries a re-enrolment grant, which is good unless a test says the check answers otherwise. */
function viaLink(handlers: Record<string, Handler> = {}): View {
  api = installFakeApi({ [BEGIN_CHECK]: linkCanBeUsed, ...handlers });
  return renderApp(`/setup/mfa#token=${GRANT}`);
}

/** The requests that begin a re-enrolment (the act), leaving out the check the page makes when it opens. */
const begins = (): Request[] => requestsTo(api, BEGIN_PATH);

async function finish(view: View, code = CODE) {
  await view.user.type(screen.getByLabelText('Authenticator code (required)'), code);
  await view.user.click(screen.getByRole('button', { name: 'Finish set-up' }));
}

const enrolBody = async (): Promise<unknown> =>
  api.requests
    .find((request) => request.url.endsWith('/setup/mfa'))
    ?.clone()
    .json();

const SEED_FORMS = [SEED, groupedKey(SEED), URI, encodeURIComponent(URI)];

function whereIsTheSeed(): string[] {
  const places: string[] = [];
  const holds = (text: string | null | undefined): boolean =>
    SEED_FORMS.some((form) => (text ?? '').includes(form));
  if (holds(JSON.stringify(Object.entries(localStorage)))) places.push('localStorage');
  if (holds(JSON.stringify(Object.entries(sessionStorage)))) places.push('sessionStorage');
  if (holds(document.cookie)) places.push('cookie');
  if (holds(window.location.href)) places.push('address');
  if (holds(JSON.stringify(window.history.state ?? null))) places.push('history state');
  if (holds(document.title)) places.push('title');
  const live = [...document.querySelectorAll<HTMLInputElement>('input')].some((input) =>
    holds(input.value),
  );
  if (holds(document.documentElement.outerHTML) || live) places.push('page');
  return places;
}

describe('the authenticator screen, reached from the first password', () => {
  it('shows the QR code and the key together, with the field for the code that proves them', async () => {
    await viaCredential();

    expect(
      screen.getByRole('heading', { level: 1, name: 'Set up your authenticator' }),
    ).toBeVisible();
    expect(document.title).toBe('Set up your authenticator · Melarc Ops Portal');
    const region = screen.getByRole('region', { name: 'Authenticator set-up' });
    const picture = within(region).getByRole('img', { name: 'QR code for your authenticator app' });
    expect(decodeRenderedSvg(picture as unknown as SVGSVGElement)).toBe(URI);
    expect(within(region).getByRole('textbox', { name: 'Setup key' })).toHaveValue(
      groupedKey(SEED),
    );
    expect(screen.getByLabelText('Authenticator code (required)')).toHaveAttribute(
      'autocomplete',
      'one-time-code',
    );
  });

  // Break caught (S0.39c, OB-23): the credential offered as a link, a button that copies it, or a form field that would submit it.
  it('offers the key to read and type: no link, no copy button, no field that a form would send', async () => {
    await viaCredential();

    expect(document.querySelector('a[href^="otpauth"]')).toBeNull();
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull();
    const key = screen.getByRole('textbox', { name: 'Setup key' });
    expect(key).toHaveAttribute('readonly');
    expect(key).not.toHaveAttribute('name');
    expect(key).toHaveAttribute('autocomplete', 'off');
  });

  // Break caught (OB-23): the seed anywhere but the screen that shows it.
  it('keeps the seed on the screen and nowhere else: no storage, cookie, address, history state or title', async () => {
    await viaCredential();

    expect(whereIsTheSeed()).toEqual(['page']);
  });

  // Break caught (ops-portal.md section 7: setup pages carry no shell; a grant is not a session).
  it('draws no navigation or sign-out, and asks for no session', async () => {
    await viaCredential();

    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(api.requests.filter((request) => request.method === 'GET')).toHaveLength(0);
  });

  it('says the key is shown once and that the authenticator is not set up until a code is proven', async () => {
    await viaCredential();

    expect(screen.getByText(/shown once/i)).toBeVisible();
    expect(screen.getByText(/not set up until/i)).toBeVisible();
  });
});

describe('the authenticator screen, reached from a re-enrolment link', () => {
  // Break caught (GBT-W16): a page that redeems the re-enrolment grant by being opened.
  it('redeems nothing by being opened, and offers to begin', async () => {
    const { router } = viaLink();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Set up your authenticator' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Begin set-up' })).toBeVisible();
    expect(screen.queryByRole('img', { name: 'QR code for your authenticator app' })).toBeNull();
    // The one request is the check of the link, which changes nothing and provisions nothing; beginning waits for the person.
    expect(routesOf(api.requests)).toEqual([BEGIN_CHECK]);
    expect(router.state.location.hash).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('sends the grant once, in the body, when the person begins, and then shows the material', async () => {
    const view = viaLink({ [BEGIN]: () => json(200, BEGUN) });

    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

    const region = await screen.findByRole('region', { name: 'Authenticator set-up' });
    expect(
      within(region).getByRole('img', { name: 'QR code for your authenticator app' }),
    ).toBeVisible();
    expect(begins()).toHaveLength(1);
    expect(begins()[0]?.url).not.toContain(GRANT);
    expect(await begins()[0]?.clone().json()).toEqual({ setup_token: GRANT });
    expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
  });

  // Break caught: a grant that has done its work kept for another begin.
  it('forgets the re-enrolment grant once it has been exchanged', async () => {
    const view = viaLink({ [BEGIN]: () => json(200, BEGUN) });
    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));
    await screen.findByRole('region', { name: 'Authenticator set-up' });

    expect(document.body.textContent).not.toContain(GRANT);
    expect(window.location.href).not.toContain(GRANT);
  });

  it('sends only one begin however many times it is pressed', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const view = viaLink({ [BEGIN]: () => gate });
    const button = await screen.findByRole('button', { name: 'Begin set-up' });

    await view.user.click(button);
    await view.user.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');

    expect(begins()).toHaveLength(1);
    await act(async () => {
      release(json(200, BEGUN));
      await gate;
    });
    await screen.findByRole('region', { name: 'Authenticator set-up' });
  });

  describe('a refusal to begin', () => {
    it('shows the one error for a grant that cannot be used', async () => {
      const view = viaLink({ [BEGIN]: () => errorResponse(401, 'SETUP_GRANT_INVALID') });

      await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

      expect(
        await screen.findByRole('heading', { name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
    });

    it('says only to wait, for a rate limit, and lets the person begin again', async () => {
      let attempts = 0;
      const view = viaLink({
        [BEGIN]: () => {
          attempts += 1;
          return attempts === 1 ? errorResponse(429, 'RATE_LIMITED') : json(200, BEGUN);
        },
      });
      await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Too many attempts. Wait a minute, then try again.',
      );
      await view.user.click(screen.getByRole('button', { name: 'Begin set-up' }));
      expect(await screen.findByRole('region', { name: 'Authenticator set-up' })).toBeVisible();
    });

    it('says it could not confirm whether it started, when no answer came', async () => {
      const view = viaLink({
        [BEGIN]: () => {
          throw new TypeError('Failed to fetch');
        },
      });

      await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'We could not confirm whether this started. Try again. If the link is then refused, ask for a new one.',
      );
    });

    // Break caught: material the page cannot use being drawn.
    it.each([
      ['an empty object', {}],
      [
        'an address that is not a TOTP one',
        { ...BEGUN, mfa_provisioning: { otpauth_uri: 'https://x.test' } },
      ],
      ['no continuation grant', { mfa_provisioning: { otpauth_uri: URI } }],
    ])('does not draw %s', async (_name, body) => {
      const view = viaLink({ [BEGIN]: () => json(200, body) });

      await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'We could not confirm whether this started.',
      );
      expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    });
  });

  // Break caught (U02 of 23 October 2026; the late-answer test on the real enrolment screen): the material of an authenticator asked for on
  // this screen appearing after the person has left it, or being kept anywhere.
  describe('an answer that arrives late', () => {
    async function waiting() {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const view = viaLink({ [BEGIN]: () => gate });
      await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));
      await waitFor(() => {
        expect(begins()).toHaveLength(1);
      });
      return {
        view,
        gate,
        answer: () => {
          release(json(200, BEGUN));
        },
      };
    }

    const nothingShown = async (gate: Promise<Response>) => {
      await act(async () => {
        await gate;
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
      expect(whereIsTheSeed()).toEqual([]);
    };

    it('is shown and kept nowhere when the person has gone to another page', async () => {
      const { view, gate, answer } = await waiting();
      await act(async () => {
        await view.router.navigate('/sign-in');
      });
      expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();

      answer();

      await nothingShown(gate);
    });

    it('is shown and kept nowhere when the page is hidden before it arrives', async () => {
      const { gate, answer } = await waiting();
      act(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      });

      answer();

      await nothingShown(gate);
    });

    it('is shown when nothing happened in between', async () => {
      const { answer } = await waiting();

      answer();

      expect(await screen.findByRole('region', { name: 'Authenticator set-up' })).toBeVisible();
    });
  });
});

describe('the check of a re-enrolment link when the page opens (AC-SLICE-000-141)', () => {
  // Break caught: the page that begins a re-enrolment drawn before anybody has said the link can be used.
  it('says it is checking, and offers no button, until the API has answered', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    viaLink({ [BEGIN_CHECK]: () => gate });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Checking your link' }),
    ).toBeVisible();
    expect(screen.getByText('Checking your link…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Set up your authenticator' })).toBeNull();
    expect(routesOf(api.requests)).toEqual([BEGIN_CHECK]);

    await act(async () => {
      release(new Response(null, { status: 204 }));
      await gate;
    });
    expect(await screen.findByRole('button', { name: 'Begin set-up' })).toBeVisible();
  });

  // Break caught (the owner's order of 6 December 2026): a re-enrolment link that is expired, used or replaced still drawing the page that
  // offers to begin, and failing only when the button is pressed.
  it('shows the one error for a link the check says cannot be used, and never draws the button', async () => {
    const seen: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) seen.push(node.textContent ?? '');
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    viaLink({ [BEGIN_CHECK]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    const heading = await screen.findByRole('heading', {
      level: 1,
      name: 'This link cannot be used',
    });
    observer.disconnect();

    expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
    expect(
      seen.some(
        (text) => text.includes('Begin set-up') || text.includes('Set up your authenticator'),
      ),
    ).toBe(false);
    expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
    await waitFor(() => {
      expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
    });
    expect(routesOf(api.requests)).toEqual([BEGIN_CHECK]);
    expect(window.location.href).not.toContain(GRANT);
  });

  // Break caught (GBT-W16): the grant carried to the check in its address or a header.
  it('sends the grant in the body of the check, and not in its address or headers', async () => {
    viaLink();
    await screen.findByRole('button', { name: 'Begin set-up' });

    const [check] = requestsTo(api, `${BEGIN_PATH}/check`);
    expect(check?.url).not.toContain(GRANT);
    expect([...(check?.headers.values() ?? [])].join('\n')).not.toContain(GRANT);
    expect(await check?.clone().json()).toEqual({ setup_token: GRANT });
  });

  // Break caught: a check that did not come to an answer taken for a verdict, one way or the other.
  it('says it could not check the link, does not call it bad, keeps it, and asks again when the person says so', async () => {
    let asks = 0;
    const view = viaLink({
      [BEGIN_CHECK]: (request) => {
        asks += 1;
        if (asks === 1) throw new TypeError('Failed to fetch');
        return linkCanBeUsed(request);
      },
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'We couldn’t check your link' }),
    ).toBeVisible();
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t check your link.');
    expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
    expect(screen.queryByText('This link cannot be used')).toBeNull();

    await view.user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('button', { name: 'Begin set-up' })).toBeVisible();
    // The button the person pressed is gone: focus goes to the page that took its place (the review of 6 December 2026), and the next Tab reaches the button.
    const heading = screen.getByRole('heading', { name: 'Set up your authenticator' });
    await waitFor(() => {
      expect(heading.closest('div[tabindex="-1"]')).toHaveFocus();
    });
    await view.user.tab();
    expect(screen.getByRole('button', { name: 'Begin set-up' })).toHaveFocus();
    const checks = requestsTo(api, `${BEGIN_PATH}/check`);
    expect(checks).toHaveLength(2);
    for (const check of checks) expect(await check.clone().json()).toEqual({ setup_token: GRANT });
    expect(begins()).toHaveLength(0);
  });

  it('says only to wait when the check was too fast, and offers to ask again', async () => {
    viaLink({ [BEGIN_CHECK]: () => errorResponse(429, 'RATE_LIMITED') });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a minute, then try again.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
  });

  // Break caught: a person who comes from the first password (no link, the material in memory) asked about a link they do not hold.
  it('asks nothing about a link for a person who comes from the first password', async () => {
    await viaCredential();

    expect(routesOf(api.requests)).toEqual([CREDENTIAL_CHECK, SETUP]);
  });

  // Break caught: a check asked again once the link has been exchanged for the material.
  it('asks nothing more once the link has been exchanged', async () => {
    const view = viaLink({ [BEGIN]: () => json(200, BEGUN) });
    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));
    await screen.findByRole('region', { name: 'Authenticator set-up' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(routesOf(api.requests)).toEqual([BEGIN_CHECK, BEGIN]);
  });

  // Break caught: a link that was good when the page opened and was used elsewhere before the button was pressed: the act still judges it.
  it('still shows the one error when beginning refuses a link the check had allowed', async () => {
    const view = viaLink({ [BEGIN]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();
    expect(routesOf(api.requests)).toEqual([BEGIN_CHECK, BEGIN]);
  });
});

/**
 * A link opened in a tab that already has one, or has the material of an authenticator (the review of 6 December 2026): the tab keeps the page, because the
 * path is the same and only the fragment differs. **An incoming email link takes precedence over what the tab held**: the material of an authenticator that
 * was shown for the first password is let go of, the link is checked before anything is drawn for it, and what the first link left is not the second's.
 */
describe('a link opened in a tab that already holds something', () => {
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
      await view.router.navigate(`/setup/mfa${fragment}`);
    });

  // Break caught (the review's finding 2): the page skipping the check because the material of an earlier authenticator is in memory, and drawing that
  // material (the QR code and the setup key of the first password's account) for a link nobody has judged.
  it('lets go of the authenticator shown for the first password, and checks the link before it draws anything for it', async () => {
    const view = await viaCredential({ [BEGIN_CHECK]: linkCanBeUsed });
    expect(whereIsTheSeed()).toEqual(['page']);

    await openSecond(view);

    // At once, and for good: no picture, no key, and nothing of the earlier account on the page.
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
    expect(await screen.findByRole('button', { name: 'Begin set-up' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
    const checks = requestsTo(api, `${BEGIN_PATH}/check`);
    expect(await Promise.all(checks.map((check) => check.clone().json()))).toEqual([
      { setup_token: SECOND },
    ]);
  });

  it('says it is checking, and not the authenticator that was shown, while the new link is asked about', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const view = await viaCredential({ [BEGIN_CHECK]: () => gate });

    await openSecond(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Checking your link' }),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
    await act(async () => {
      release(new Response(null, { status: 204 }));
      await gate;
    });
    expect(await screen.findByRole('button', { name: 'Begin set-up' })).toBeVisible();
  });

  it('shows the one error for a link the check refuses, over the authenticator that was shown, and none of the material', async () => {
    const view = await viaCredential({
      [BEGIN_CHECK]: () => errorResponse(422, 'SETUP_GRANT_INVALID'),
    });

    await openSecond(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
  });

  // Break caught: the password-to-authenticator handoff lost to the rule above: with no link arriving, the material stays and is shown, and nothing is asked.
  it('keeps the authenticator of the first password when no link arrives, and asks about no link', async () => {
    await viaCredential();

    expect(screen.getByRole('region', { name: 'Authenticator set-up' })).toBeVisible();
    expect(whereIsTheSeed()).toEqual(['page']);
    expect(routesOf(api.requests)).toEqual([CREDENTIAL_CHECK, SETUP]);
  });

  // Break caught (finding 1): a link that cannot be read leaving the page with the first link's token, so that its button is offered again.
  it.each([
    ['an empty token', '#token='],
    ['two tokens', '#token=a&token=b'],
  ])(
    'shows the one error, and no button, for %s opened over a good re-enrolment link',
    async (_name, fragment) => {
      const view = viaLink();
      await screen.findByRole('button', { name: 'Begin set-up' });

      await openSecond(view, fragment);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Begin set-up' })).toBeNull();
      expect(begins()).toHaveLength(0);
    },
  );

  // Break caught (finding 3): a refusal kept for the next link.
  it('asks about the second link and offers its button, after the first was refused', async () => {
    const view = viaLink({ [BEGIN_CHECK]: answeringBy([SECOND]) });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();

    await openSecond(view);

    expect(await screen.findByRole('button', { name: 'Begin set-up' })).toBeVisible();
    expect(screen.queryByText(THE_ONE_ERROR)).toBeNull();
    const checks = requestsTo(api, `${BEGIN_PATH}/check`);
    expect(await Promise.all(checks.map((check) => check.clone().json()))).toEqual([
      { setup_token: GRANT },
      { setup_token: SECOND },
    ]);
  });

  // Break caught (finding 3): the late answer of the first link's begin holding the material of the first link's authenticator, drawing it, or letting go
  // of the second link.
  it('is not touched by the late answer of the first link’s begin: no material, and the second link’s button stays', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const view = viaLink({
      [BEGIN]: () => {
        calls += 1;
        return calls === 1 ? gate : json(200, BEGUN);
      },
    });
    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));
    await waitFor(() => {
      expect(begins()).toHaveLength(1);
    });
    await openSecond(view);
    expect(await screen.findByRole('button', { name: 'Begin set-up' })).toBeVisible();

    await act(async () => {
      release(json(200, BEGUN));
      await gate;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Begin set-up' })).toBeVisible();
    // The second link is still held, and is the one that begins.
    await view.user.click(screen.getByRole('button', { name: 'Begin set-up' }));
    expect(await screen.findByRole('region', { name: 'Authenticator set-up' })).toBeVisible();
    expect(await begins()[1]?.clone().json()).toEqual({ setup_token: SECOND });
  });
});

/**
 * The one error of a link, for a person who has already finished (the Product Owner, 6 December 2026): someone who opens the same email after finishing
 * has a clear next step. On this page the step they finished is setting up the authenticator, and having a password alone does not say whether they have.
 */
describe('the one error of a link, for a person who has already set up their authenticator', () => {
  const FINISHED = 'If you have already set up your authenticator, sign in.';
  const expectTheNextStep = () => {
    expect(screen.getByText(FINISHED)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to sign-in' })).toHaveAttribute('href', '/sign-in');
    // The words of the first-password page, which is about another step, are not here.
    expect(screen.queryByText(/already set your password/)).toBeNull();
  };

  it('is said for a visit with neither a link nor material', async () => {
    api = installFakeApi();
    renderApp('/setup/mfa');

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });

    expectTheNextStep();
  });

  it('is said for a link the check says cannot be used', async () => {
    viaLink({ [BEGIN_CHECK]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });

    expectTheNextStep();
  });

  it('is said for a link that beginning refuses', async () => {
    const view = viaLink({ [BEGIN]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });
    expectTheNextStep();
  });

  it('is said for a grant that proving the code refuses', async () => {
    const view = await viaCredential({ [ENROL]: () => errorResponse(422, 'SETUP_GRANT_INVALID') });

    await finish(view);

    await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' });
    expectTheNextStep();
  });
});

describe('a visit that has nothing to set up', () => {
  // Break caught: an enrolment screen with no material to enrol, reached by typing its address.
  it('shows the one error, and no form, when there is neither a link nor material', async () => {
    api = installFakeApi();
    renderApp('/setup/mfa');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(api.requests).toHaveLength(0);
  });

  // Break caught: a reload bringing the seed back, which was shown once.
  it('shows the one error after a reload, and the seed is not back', async () => {
    const first = await viaCredential();
    const address = first.router.state.location.pathname + first.router.state.location.hash;
    first.unmount();
    api.restore();
    api = installFakeApi();

    renderApp(address);

    expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeVisible();
    expect(whereIsTheSeed()).toEqual([]);
  });
});

describe('proving the code (AC-SLICE-000-92, -94, -126)', () => {
  it('sends the continuation grant and the code, and goes to the confirmation, which is not a sign-in', async () => {
    const view = await viaCredential({ [ENROL]: () => json(200, { authentication_ready: true }) });

    await finish(view);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your authenticator is set up' }),
    ).toBeVisible();
    expect(await enrolBody()).toEqual({ setup_token: CONTINUATION, totp_code: CODE });
    expect(view.router.state.location.pathname).toBe('/setup/mfa/complete');
    expect(view.router.state.historyAction).toBe('REPLACE');
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  // Break caught (G05 of the audit of 26 October 2026): the answer of a proof whose flow was called off taking the person, who has gone to
  // another page, to the confirmation. A navigation started after the screen has gone still happens, so it must not be started. The stand-in
  // network ignores the request's signal, as a request that loses the race with its cancellation does.
  it('does not take the person to the confirmation when they have gone elsewhere before the answer arrives', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const view = await viaCredential({ [ENROL]: () => gate });
    await finish(view);
    await waitFor(() => {
      expect(api.requests.filter((request) => request.url.endsWith('/setup/mfa'))).toHaveLength(1);
    });
    await act(async () => {
      await view.router.navigate('/no-such-page');
    });
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();

    release(json(200, { authentication_ready: true }));
    await act(async () => {
      await gate;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(view.router.state.location.pathname).toBe('/no-such-page');
    expect(screen.queryByRole('heading', { name: 'Your authenticator is set up' })).toBeNull();
  });

  // Break caught (OB-23): the seed still on the screen, in memory or in the page, once the person has finished.
  it('lets go of the seed and the grant at completion', async () => {
    const view = await viaCredential({ [ENROL]: () => json(200, { authentication_ready: true }) });

    await finish(view);
    await screen.findByRole('heading', { name: 'Your authenticator is set up' });

    expect(whereIsTheSeed()).toEqual([]);
    expect(document.body.textContent).not.toContain(CONTINUATION);
  });

  // Break caught (AC-SLICE-000-94): a wrong code ending the setup, or presented as done, or taking the picture away so the person must start again.
  it('says a wrong code left the authenticator not set up, keeps the picture and the key, and empties the field', async () => {
    const view = await viaCredential({ [ENROL]: () => errorResponse(401, 'MFA_PROOF_INVALID') });

    await finish(view);

    const field = await screen.findByLabelText('Authenticator code (required)');
    await waitFor(() => {
      expect(field).toHaveAccessibleDescription(
        /That code was not accepted\. Your authenticator is not set up yet\. Try the next code it shows\./,
      );
    });
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Setup key' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Your authenticator is set up' })).toBeNull();
  });

  // Break caught (AC-SLICE-000-92): a grant that cannot be used leaving the picture on the screen.
  it('shows the one error and removes the seed when the grant cannot be used', async () => {
    const view = await viaCredential({ [ENROL]: () => errorResponse(401, 'SETUP_GRANT_INVALID') });

    await finish(view);

    expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeVisible();
    expect(screen.getByText(THE_ONE_ERROR)).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
  });

  // Break caught: a grant that cannot be used leaving the material in memory, so that visiting the setup pages again shows the picture.
  it('does not bring the picture back when the person visits the page again after a grant was refused', async () => {
    const view = await viaCredential({ [ENROL]: () => errorResponse(401, 'SETUP_GRANT_INVALID') });
    await finish(view);
    await screen.findByRole('heading', { name: 'This link cannot be used' });

    await act(async () => {
      await view.router.navigate('/setup/credential');
    });
    await act(async () => {
      await view.router.navigate('/setup/mfa');
    });

    expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
  });

  // Break caught: proving the code emptying the material, and the page calling the link bad for the instant before the route changes.
  it('does not say the link cannot be used on its way to the confirmation', async () => {
    const seen: string[] = [];
    const view = await viaCredential({ [ENROL]: () => json(200, { authentication_ready: true }) });
    const observer = new MutationObserver(() => {
      seen.push(view.container.textContent);
    });
    observer.observe(view.container, { childList: true, subtree: true, characterData: true });

    await finish(view);
    await screen.findByRole('heading', { name: 'Your authenticator is set up' });
    observer.disconnect();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((text) => text.includes('This link cannot be used'))).toBe(false);
  });

  // Break caught (AC-SLICE-000-126): a value that is not six digits sent.
  it.each(['', '12345'])('does not send %j, and asks for six digits', async (code) => {
    const view = await viaCredential();
    const before = api.requests.length;

    if (code !== '')
      await view.user.type(screen.getByLabelText('Authenticator code (required)'), code);
    await view.user.click(screen.getByRole('button', { name: 'Finish set-up' }));

    expect(screen.getByLabelText('Authenticator code (required)')).toHaveAccessibleDescription(
      /Enter the six digits shown in your authenticator app\./,
    );
    expect(screen.getByLabelText('Authenticator code (required)')).toHaveFocus();
    expect(api.requests).toHaveLength(before);
  });

  it('says only to wait, for a rate limit, and keeps the picture', async () => {
    const view = await viaCredential({ [ENROL]: () => errorResponse(429, 'RATE_LIMITED') });

    await finish(view);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a minute, then try again.',
    );
    expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  });

  it('says the request could not be verified when the Origin was refused', async () => {
    const view = await viaCredential({
      [ENROL]: () => errorResponse(403, 'CSRF_VALIDATION_FAILED'),
    });

    await finish(view);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The request could not be verified. Reload the page and try again.',
    );
  });

  // Break caught: a lost answer worded as a wrong code, when the code may have been spent and the factor activated.
  it('says it could not confirm whether the authenticator was set up, and asks for a new code', async () => {
    let attempts = 0;
    const view = await viaCredential({
      [ENROL]: () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError('Failed to fetch');
        return json(200, { authentication_ready: true });
      },
    });

    await finish(view);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not confirm whether your authenticator was set up. Try a new code.',
    );
    expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
    await finish(view, '654321');
    expect(
      await screen.findByRole('heading', { name: 'Your authenticator is set up' }),
    ).toBeVisible();
  });

  // Break caught: an answer that does not say the identity is ready shown as "set up".
  it.each([
    ['not ready', { authentication_ready: false }],
    ['an empty object', {}],
  ])('does not say the authenticator is set up for %s', async (_name, body) => {
    const view = await viaCredential({ [ENROL]: () => json(200, body) });

    await finish(view);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not confirm whether your authenticator was set up.',
    );
    expect(screen.queryByRole('heading', { name: 'Your authenticator is set up' })).toBeNull();
  });

  it('sends once however many times it is pressed', async () => {
    let release: (response: Response) => void = () => undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const view = await viaCredential({ [ENROL]: () => gate });
    await view.user.type(screen.getByLabelText('Authenticator code (required)'), CODE);
    const button = screen.getByRole('button', { name: 'Finish set-up' });

    await view.user.click(button);
    await view.user.click(button);
    await view.user.keyboard('{Enter}');

    expect(api.requests.filter((request) => request.url.endsWith('/setup/mfa'))).toHaveLength(1);
    await act(async () => {
      release(json(200, { authentication_ready: true }));
      await gate;
    });
    await screen.findByRole('heading', { name: 'Your authenticator is set up' });
  });
});

describe('the seed is transient (OB-23)', () => {
  // Break caught: the seed still in memory or on the page after the person has gone elsewhere, or back with the back button.
  it('is gone when the person leaves, and does not return with the back button', async () => {
    const view = await viaCredential();

    await act(async () => {
      await view.router.navigate('/sign-in');
    });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(whereIsTheSeed()).toEqual([]);

    await act(async () => {
      await view.router.navigate(-1);
    });

    // Back at the page the person was on: the code is gone, and the page says what happened and what to do, and not that the link cannot be used (the password is set, the link was used).
    expect(await screen.findByRole('heading', { name: NOT_SET_UP })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'This link cannot be used' })).toBeNull();
    expect(whereIsTheSeed()).toEqual([]);
  });

  // Break caught (the review of f6cf02b): the authenticator's material, a bearer secret, still drawn while the page the person went to is awaited (it is let go of when the page that held it is
  // replaced, which a slow page delays), and the page, once it was let go of, telling a person who navigated that the link cannot be used in the picture's place.
  it('is gone the moment the router moves, before the next page is drawn, and the page draws nothing in its place', async () => {
    const view = await viaCredential({}, [{ path: 'later', element: <NeverReady /> }]);
    expect(whereIsTheSeed()).toEqual(['page']);

    await act(async () => {
      void view.router.navigate('/later');
      await Promise.resolve();
    });

    // The router is at the new page; what is drawn is still the page the person left, with nothing of the seed on it, and not the link's error either.
    expect(view.router.state.location.pathname).toBe('/later');
    expect(whereIsTheSeed()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'This link cannot be used' })).toBeNull();
  });

  // Break caught: the picture back when the person presses Back, or Forward, in the moment the page they went to has not appeared (the WebKit run of 9 November 2026).
  it('does not come back with Back, or with Forward, while the next page is awaited', async () => {
    const view = await viaCredential({}, [{ path: 'later', element: <NeverReady /> }]);
    await act(async () => {
      void view.router.navigate('/later');
      await Promise.resolve();
    });

    await act(async () => {
      await view.router.navigate(-1);
    });
    // Back at the page, which has nothing left to show: what happened, and no picture.
    expect(await screen.findByRole('heading', { name: NOT_SET_UP })).toBeVisible();
    expect(whereIsTheSeed()).toEqual([]);

    await act(async () => {
      await view.router.navigate(1);
    });
    expect(view.router.state.location.pathname).toBe('/later');
    expect(whereIsTheSeed()).toEqual([]);
  });

  it('is gone when the page is hidden', async () => {
    await viaCredential();

    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    });

    await waitFor(() => {
      expect(whereIsTheSeed()).toEqual([]);
    });
    expect(screen.queryByRole('region', { name: 'Authenticator set-up' })).toBeNull();
  });

  it('is gone, and the person told, when the time a page may hold a secret is up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await viaCredential();

    act(() => {
      vi.advanceTimersByTime(15 * 60 * 1000);
    });

    expect(await screen.findByRole('heading', { name: NOT_SET_UP })).toBeVisible();
    expect(whereIsTheSeed()).toEqual([]);
  });

  // Break caught (run 7, Stage 2.4; the Product Owner's review of 198e5be): a person who comes back to /setup/mfa after the code has gone was told "This link cannot be used", though the link was
  // used and the password is set, and sent to sign in, which asks for the set-up link they were sent. The page says what happened and what to do next, from re-enrolment as well.
  it('tells a person who comes back after a re-enrolment what happened, and to ask for a reset', async () => {
    const view = viaLink({ [BEGIN]: () => json(200, BEGUN) });
    await view.user.click(await screen.findByRole('button', { name: 'Begin set-up' }));
    await screen.findByRole('region', { name: 'Authenticator set-up' });

    await act(async () => {
      await view.router.navigate('/sign-in');
    });
    await screen.findByRole('heading', { name: 'Sign in' });
    await act(async () => {
      await view.router.navigate(-1);
    });

    expect(await screen.findByRole('heading', { name: NOT_SET_UP })).toBeVisible();
    expect(screen.getByText(/ask an administrator to reset your authenticator/i)).toBeVisible();
    expect(whereIsTheSeed()).toEqual([]);
  });

  // Break caught: the new words shown to everyone who has no material, which would tell a stranger something about an account that the link's one error never does: only a tab that was
  // taken through the flow (the history entry says so, and says nothing of anybody) is told.
  it('says it only to a tab that was taken through the set-up, and the link’s one error to anyone else', async () => {
    api = installFakeApi();
    renderApp('/setup/mfa');

    expect(await screen.findByRole('heading', { name: 'This link cannot be used' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: NOT_SET_UP })).toBeNull();
  });

  // Break caught: the seed, the code or the grant written to the console by a diagnostic.
  it('is in no log line of the whole run', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => JSON.stringify(arg)).join(' '));
      });
    }
    const view = await viaCredential({ [ENROL]: () => errorResponse(401, 'MFA_PROOF_INVALID') });
    await finish(view);
    await screen.findByLabelText('Authenticator code (required)');

    for (const secret of [...SEED_FORMS, CONTINUATION, GRANT, PASSWORD, CODE]) {
      expect(lines.join('\n')).not.toContain(secret);
    }
    vi.restoreAllMocks();
  });
});

describeInterfaceStates('The authenticator screen', {
  loading: {
    test: async () => {
      let release: (response: Response) => void = () => undefined;
      const gate = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const view = await viaCredential({ [ENROL]: () => gate });
      await finish(view);

      expect(screen.getByRole('button', { name: 'Finish set-up' })).toHaveAttribute(
        'aria-busy',
        'true',
      );
      await act(async () => {
        release(json(200, { authentication_ready: true }));
        await gate;
      });
      await screen.findByRole('heading', { name: 'Your authenticator is set up' });
    },
  },
  empty: {
    inapplicable:
      'The screen lists nothing; a visit with nothing to set up is the one error of an unusable link, not an empty list.',
  },
  'validation error': {
    test: async () => {
      const view = await viaCredential();
      await view.user.click(screen.getByRole('button', { name: 'Finish set-up' }));

      expect(screen.getByLabelText('Authenticator code (required)')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(screen.getByLabelText('Authenticator code (required)')).toHaveFocus();
    },
  },
  error: {
    test: async () => {
      const view = await viaCredential({
        [ENROL]: () => errorResponse(401, 'SETUP_GRANT_INVALID'),
      });
      await finish(view);

      expect(await screen.findByText(THE_ONE_ERROR)).toBeVisible();
      expect(document.body.textContent).not.toMatch(/Diagnostic text|SETUP_GRANT_INVALID/);
    },
  },
  retry: {
    test: async () => {
      let attempts = 0;
      const view = await viaCredential({
        [ENROL]: () => {
          attempts += 1;
          return attempts === 1
            ? errorResponse(503, 'SETTING_MISSING')
            : json(200, { authentication_ready: true });
        },
      });
      await finish(view);
      await screen.findByRole('alert');

      await finish(view, '654321');

      expect(
        await screen.findByRole('heading', { name: 'Your authenticator is set up' }),
      ).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'Enrolment carries no version of a record; a grant that was used or replaced is the one error of an unusable link.',
  },
  success: {
    test: async () => {
      const view = await viaCredential({
        [ENROL]: () => json(200, { authentication_ready: true }),
      });
      await finish(view);

      expect(
        await screen.findByRole('heading', { name: 'Your authenticator is set up' }),
      ).toBeVisible();
    },
  },
  'permission-restricted': {
    inapplicable:
      'The screen is reached by a grant and not by a permission; the grant is the whole of the authority and the server judges it.',
  },
});
