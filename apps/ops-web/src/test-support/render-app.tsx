import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RouteObject } from 'react-router';
import { createMemoryRouter } from 'react-router';

import { App } from '../app/App';
import type { SignedInRoute } from '../app/navigation/route-registry';
import { createAppRoutes } from '../app/routes';
import { createQueryClient } from '../platform/query/query-client';
import { failWhenAPermissionKeyIsDrawn } from './permission-keys';

/**
 * How long a test waits for **the page that a screen moves to** (its Cancel, or an act that brings the officer to another page) to be drawn.
 * The router moves in a transition: the next page is rendered in full behind the one still shown, and only then replaces it and sends its reads.
 * In jsdom that render took about 0.2 s on a quiet machine and 0.5 to 1.7 s with three test runs side by side (measured on 6 December 2026,
 * from a decision to the vendor's record), past the 1 s that Testing Library waits by default, and a test that waited the default failed on a
 * busy runner (`DecisionPage.test.tsx`, in the hosted run of pull request #97). It is a bound and not a delay: the test goes on as soon as the page is there.
 */
export const PAGE_CHANGE_WAIT = { timeout: 5000 } as const;

/**
 * Renders the real application: the real route tree, providers and error handling, with an in-memory
 * history instead of the browser's. `extraRoutes` adds routes that exist only in a test, inside the
 * same frame and error handling the real routes get, and `signedIn` gives the tree a registry of signed-in routes of its own.
 * The test fails if a permission key of the catalogue is drawn, as text or in an attribute, at any moment of it (`permission-keys.ts`).
 * A page that a screen hands something to through the history state is opened with `{ pathname, state }`.
 */
export function renderApp(
  initialPath: string | { readonly pathname: string; readonly state: unknown } = '/',
  extraRoutes: RouteObject[] = [],
  signedIn?: readonly SignedInRoute[],
) {
  failWhenAPermissionKeyIsDrawn();
  const router = createMemoryRouter(createAppRoutes(extraRoutes, signedIn), {
    initialEntries: [initialPath],
  });
  // The application's own kind of client, kept here so that a test can make a read ask again (a page's reads are idle: only an act of its own reads one again).
  const queryClient = createQueryClient();
  const view = render(<App router={router} queryClient={queryClient} />);
  return { ...view, router, queryClient, user: userEvent.setup() };
}
