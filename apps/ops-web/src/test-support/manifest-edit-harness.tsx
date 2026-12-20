import { screen, within } from '@testing-library/react';

import { installFakeApi, json, type FakeApi, type Handler } from './fake-api';
import {
  manifestFixture,
  MANIFEST_ID,
  REQUEST_ONE_ID,
  REQUEST_THREE_ID,
  REQUEST_TWO_ID,
  stopFixture,
  STOP_THREE_ID,
  STOP_TWO_ID,
} from './manifest-fixture';
import { cancellationReasonFixture, PICKUP_HUB_ID, pickupRequestFixture } from './pickup-fixture';
import { renderApp } from './render-app';
import { RIDER_ID, riderDetailFixture, riderFixture } from './rider-fixture';
import { etag, sessionWith, staffApi } from './staff-api';
import { todayText } from '../platform/time/format-time';

/**
 * What the tests of adding requests to a draft pickup run and of taking a stop off it share (R14; `AC-SLICE-002-30`, `-31`): a draft worked today (so that a day that has passed is the
 * clock's and never the test's), its three stops, the pool, the reasons of the catalogue, and the answers of the reads a page makes. A test gives the handler of the act it is about.
 */
export const PATH = `/manifests/${MANIFEST_ID}`;
export const READ = `GET /pickup-manifests/${MANIFEST_ID}`;
export const POOL = 'GET /pickup-requests';
export const ADD = `POST /pickup-manifests/${MANIFEST_ID}/add-stops`;
export const REMOVE = `POST /pickup-manifests/${MANIFEST_ID}/remove-stop`;
export const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const EDITOR = ['pickup.read', 'pickup.manifest.create', 'settings.reason.read'];

const dayAfter = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** The day the draft is worked: today in Accra, so that it has not passed. */
export const DAY = todayText();
export const YESTERDAY = dayAfter(DAY, -1);
export const TOMORROW = dayAfter(DAY, 1);

export const FOUR_ID = 'e46e7f8a-9b0c-4d1e-8f2a-3b4c5d6e7f80';
export const FIVE_ID = 'f57f8a9b-0c1d-4e2f-8a3b-4c5d6e7f8091';
export const OVERDUE_ID = 'a68a9b0c-1d2e-4f3a-8b4c-5d6e7f8091a2';
export const LATER_ID = 'b79b0c1d-2e3f-4a4b-8c5d-6e7f8091a2b3';
export const STOP_FOUR_ID = 'c8ac1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4';
export const STOP_FIVE_ID = 'd9bd2e3f-4a5b-4c6d-8e7f-8091a2b3c4d5';
export const STOP_OVERDUE_ID = 'eace3f4a-5b6c-4d7e-8f80-91a2b3c4d5e6';
export {
  MANIFEST_ID,
  PICKUP_HUB_ID,
  REQUEST_ONE_ID,
  REQUEST_THREE_ID,
  REQUEST_TWO_ID,
  STOP_THREE_ID,
  STOP_TWO_ID,
};
export { RIDER_ID, stopFixture };

const request = (
  id: string,
  code: string,
  sender: string,
  address: string,
  promised: string,
  overrides: Parameters<typeof pickupRequestFixture>[0] = {},
) =>
  pickupRequestFixture({
    id,
    code,
    state: 'CONFIRMED',
    sender_name: sender,
    resolved_pickup_location: { address },
    scheduled_service_date: promised,
    ...overrides,
  });

/** The three requests the draft's stops hold. */
export const ONE = request(
  REQUEST_ONE_ID,
  'ACC-PR-7KQ2MZ',
  'Demo Fabrics Ltd',
  '14 Demo Lane, Osu',
  DAY,
);
export const TWO = request(
  REQUEST_TWO_ID,
  'ACC-PR-9WXH4T',
  'Overdue Bakes',
  '2 Demo Close, Labone',
  DAY,
);
export const THREE = request(
  REQUEST_THREE_ID,
  'ACC-PR-ZYU26H',
  'Third Sender',
  '5 Demo Road, Tema',
  DAY,
);
/** What the pool offers: two for the day, one promised for an earlier day (it is carried over) and one for a later day than the draft's. */
export const FOUR = request(
  FOUR_ID,
  'ACC-PR-4VA9B7',
  'Fourth Sender',
  '8 Demo Street, Spintex',
  DAY,
);
export const FIVE = request(FIVE_ID, 'ACC-PR-5WB8C6', 'Fifth Sender', '9 Demo Avenue, Kasoa', DAY);
export const OVERDUE = request(
  OVERDUE_ID,
  'ACC-PR-6XC7D5',
  'Late Sender',
  '1 Demo Row, Madina',
  YESTERDAY,
);
export const LATER = request(
  LATER_ID,
  'ACC-PR-7YD6E4',
  'Early Sender',
  '3 Demo Walk, Dzorwulu',
  TOMORROW,
);

/** A draft of three pending stops worked today, with no rider. */
export const draft = (overrides: Parameters<typeof manifestFixture>[0] = {}) =>
  manifestFixture({ service_date: DAY, ...overrides });

/** The same draft after the requests were added: a stop for each, after the last, in the order given. */
export const withAdded = (
  added: readonly { request: string; stop: string }[],
  overrides: Parameters<typeof manifestFixture>[0] = {},
) =>
  draft({
    stops: [
      stopFixture(),
      stopFixture({ id: STOP_TWO_ID, pickup_request_id: REQUEST_TWO_ID, sequence: 2 }),
      stopFixture({ id: STOP_THREE_ID, pickup_request_id: REQUEST_THREE_ID, sequence: 3 }),
      ...added.map((each, at) =>
        stopFixture({ id: each.stop, pickup_request_id: each.request, sequence: 4 + at }),
      ),
    ],
    ...overrides,
  });

/** The second stop taken off: kept as history, with the officer's note and its claim released. */
export const withSecondTakenOff = (
  note = 'The shop asked for another day',
  overrides: Parameters<typeof manifestFixture>[0] = {},
) =>
  draft({
    stops: [
      stopFixture(),
      stopFixture({
        id: STOP_TWO_ID,
        pickup_request_id: REQUEST_TWO_ID,
        sequence: 2,
        state: 'SKIPPED',
        skipped: { reason_code: 'STOP_REMOVED', note, skipped_at: '2026-11-03T09:00:00Z' },
        claim_released: true,
      }),
      stopFixture({ id: STOP_THREE_ID, pickup_request_id: REQUEST_THREE_ID, sequence: 3 }),
    ],
    ...overrides,
  });

export const answer = (body: unknown, version = 'v1'): Response => json(200, body, etag(version));
export const page = (items: unknown[], next: string | null = null): Response =>
  json(200, { items, next_page_token: next });

let current: FakeApi | undefined;
/** The API of the test that is open: the requests it was sent, and those no handler answered. */
export const api = (): FakeApi => {
  if (current === undefined) throw new Error('no page is open');
  return current;
};

export interface OpenOptions {
  /** The answer to the read of the draft; a draft worked today by default. */
  readonly read?: Handler;
  readonly keys?: readonly string[];
  readonly handlers?: Record<string, Handler>;
}

/** Opens the draft's page as a session that holds `keys` (an editor's by default), with the pool and the reasons answered. */
export function open(options: OpenOptions = {}) {
  const everyRead = [ONE, TWO, THREE, FOUR, FIVE, OVERDUE, LATER];
  current = installFakeApi(
    staffApi(
      sessionWith(options.keys ?? EDITOR, {
        authorized_hubs: [{ id: PICKUP_HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [READ]: options.read ?? (() => answer(draft())),
        [POOL]: () => page([FOUR, FIVE, OVERDUE, LATER]),
        'GET /reason-definitions': () =>
          json(200, [
            cancellationReasonFixture({
              code: 'DEMO_RUN_FULL',
              domain: 'PICKUP_CARRYOVER',
              label: 'Demo: the run was full yesterday',
              attribution: 'MELARC',
            }),
            cancellationReasonFixture({
              code: 'DEMO_NOTE_ME',
              domain: 'PICKUP_CARRYOVER',
              label: 'Demo: needs a note',
              attribution: 'MELARC',
              requiresNote: true,
            }),
          ]),
        // The rider the facts of a draft with a rider name.
        [`GET /ops/riders/${RIDER_ID}`]: () =>
          answer(riderDetailFixture(riderFixture(), []), 'rd1'),
        ...Object.fromEntries(
          everyRead.map((each): [string, Handler] => [
            `GET /pickup-requests/${each.id}`,
            () => answer(each, 'r1'),
          ]),
        ),
        ...options.handlers,
      },
    ),
  );
  return renderApp(PATH);
}

/** What was sent to a route, in order (`METHOD /path` after `/api/v1`). */
export const sent = (route: string): Request[] =>
  api().requests.filter(
    (candidate) =>
      `${candidate.method} ${new URL(candidate.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
export const bodyOf = async (route: string, index = -1): Promise<unknown> =>
  sent(route).at(index)?.clone().json();
/** The reads of the pool, as the query each carried. */
export const poolReads = (): URLSearchParams[] =>
  api()
    .requests.filter(
      (candidate) =>
        candidate.method === 'GET' && new URL(candidate.url).pathname === '/api/v1/pickup-requests',
    )
    .map((candidate) => new URL(candidate.url).searchParams);

export const ready = async (): Promise<void> => {
  await screen.findByRole('heading', { level: 1, name: 'ACC-MF-Q92422' });
  await screen.findByRole('table', { name: 'Stops' });
};
export const stopsTable = (): Promise<HTMLElement> => screen.findByRole('table', { name: 'Stops' });
export const poolTable = async (): Promise<HTMLElement> =>
  screen.findByRole('table', { name: 'Confirmed pickups waiting for a pickup run' });
/** A request's box in the pool, waited for until the rows are in. */
export const box = async (code: string): Promise<HTMLElement> =>
  within(await poolTable()).findByRole('checkbox', { name: `Choose ${code}` });
export const rowOf = async (code: string): Promise<HTMLElement> => {
  const row = (await within(await stopsTable()).findByText(code)).closest('tr');
  if (row === null) throw new Error(`no row for ${code}`);
  return row;
};
export const addSection = (): Promise<HTMLElement> =>
  screen.findByRole('region', { name: 'Add requests' });
