import type { Page, Route } from '@playwright/test';

import {
  ORDER_A,
  VERSION_A,
  VERSION_B,
  attempt,
  deliveryDay,
  fullCard,
  record,
} from '../../../src/test-support/confirmation-data';
import {
  APPROVAL_ID,
  OFFICER_ID,
  ORDER,
  RUN_ID,
  STOP,
  approvalOf,
  blockerFixture,
  editAnswerOf,
  fixtureId,
  receiptFixture,
  recallFixture,
  reasonsAnswer,
  runFixture,
  stopFixture,
} from '../../../src/test-support/run-data';
import { listBody, promise } from '../../../src/test-support/commitment-data';
import { captured } from '../../../src/test-support/orders-fixture';
import {
  decidedAnswer,
  locationList,
  type LocationChangeBody,
} from '../../../src/test-support/location-data';
import type { DispatchApi } from './dispatch-api';

/**
 * **A stateful stand-in for the acts of the dispatch screens** (SLICE-002, Batch 10, B9-09): the changed-place call, the edit of a run that moves its review and the approval of it, and the assisted
 * receipt and its recall. It is registered **after** `stubDispatchApi` and answers only what an act changes; every other request goes on to the stand-in of the reads (`route.fallback()`), which also
 * lists any request nobody answers.
 *
 * **What it is and is not.** It is a stand-in of the API written for these journeys from the contract's own shapes (the synthetic answers of `src/test-support/*-data.ts`, typed to the contract) and it keeps
 * what the API keeps for each act, so that a page that sends the wrong thing is caught: the `Idempotency-Key` an act declares, the `If-Match` of the version it last gave, the `review_token` of the load it
 * last gave, one answer for a key sent twice and **no second act for it**. It does NOT decide what the real server decides: whether a place is accepted by rule is a **scenario** the test chooses
 * (`callAnswer`), and the real rule is proved by the API's own database tests (`place-agreement.db.test.ts`). It is evidence of what the pages send and draw, never of the API's judgement. The authority of the
 * officer (including the key of the approval, which no real bundle holds) is the session the test gives the page: fixture authority only.
 */
type Json = Record<string, unknown>;

/** What a page sent in a write, as the API received it. */
export interface ActRequest {
  readonly method: string;
  readonly path: string;
  readonly idempotencyKey: string | undefined;
  readonly ifMatch: string | undefined;
  readonly body: unknown;
}

/** How the call is answered: the place is accepted by rule and the one call confirms it, or it waits for Ops. A choice of the test, not the stand-in's judgement. */
export type CallAnswer = 'confirms-the-place' | 'waits-for-ops';

/** Where the run starts: a draft with a parcel that blocks its approval, or a draft whose load is approved. */
export type RunStart = 'blocked-draft' | 'approved-draft';

export interface ActsOptions {
  readonly callAnswer?: CallAnswer;
  readonly runStart?: RunStart;
  /** The first answer to the call is lost on its way back (the act is done and the connection fails), so that a page that sends it again is seen to send the same key. */
  readonly loseTheFirstAnswerOfTheCall?: boolean;
  /** The same for another act: the first answer to the decision of a changed place, or to the moving of a day, is lost on its way back. */
  readonly loseTheFirstAnswerOf?: 'decision' | 'revision';
  /** The requests to change the place of one order (E5, R7), and how the stand-in answers an acceptance: a choice of the test, never the API's judgement (the rule is the API's own). */
  readonly locations?: {
    readonly orderId: string;
    readonly requests: readonly LocationChangeBody[];
    readonly accept?: 'accepts' | 'needs-terms-change';
  };
  /** The promises of one order (E5, R8), and how the stand-in answers a revision. When the order is the first parcel of the run and the answer is 'applies', the parcel leaves the draft of the old day with the system's reason, as migration 0220 does. */
  readonly commitments?: {
    readonly orderId: string;
    readonly promises: readonly Json[];
    readonly answer?: 'applies' | 'price-would-change' | 'beyond-window';
    readonly leavesTheDraft?: boolean;
    /** The reads of the history that fail, by their place among the reads of it (1 is the first): a read that is lost on its way, so that a page that must read the history again is seen to offer a read and nothing else. */
    readonly historyReadsThatFail?: readonly number[];
  };
  /**
   * The orders the pages name and ask the request of a day on (E5, B10-02 and B10-08): each is read at `GET /orders/{id}` with the code given, and the version `"order-v1"` that a request for a day is made on
   * (a request on another version is refused as stale, as the API does). **By default the order of each page of the options is there, under a code of its own.**
   */
  readonly orders?: readonly { readonly id: string; readonly code: string }[];
}

export interface ActsApi {
  /** Every write a page made, in order, with the headers and the body it sent. */
  readonly writes: ActRequest[];
  /** What the stand-in refused because a request broke a rule the API enforces; a test asserts it is empty. */
  readonly breaches: string[];
  /** The reads of the run, the record and the lists, in order, so that a test says what was read again after an act. */
  readonly reads: string[];
  /** How many times each key was sent: a key sent twice is answered again and the act is not done again. */
  readonly keysSeen: Map<string, number>;
  /** The acts the stand-in actually did, one entry each: a key sent again adds none. */
  readonly applied: string[];
  /** The run as the stand-in holds it now, for a test that checks what it kept. */
  readonly run: () => Json;
  /** The version of the run the stand-in last gave. */
  readonly version: () => string;
  /** The promises of the order as the stand-in holds them now (the first is the oldest). */
  readonly promises: () => readonly Json[];
  /**
   * **Another officer moves the order's day** (B10-04): a promise is appended and the one in force is replaced, as the API does for any officer. It is one act of the stand-in, listed in `applied` as any
   * move is, so that a test counts the acts and sees that a retry of the first adds none.
   */
  readonly anotherOfficerMoves: (day: string) => void;
  /** The requests for a day that changes the price the stand-in took (E5, B10-02): what was asked for, as the stand-in kept it. */
  readonly termsChanges: () => readonly Json[];
}

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const REMOVAL_REASON = { code: 'PARCEL_NOT_READY', label: 'The parcel is not ready' };

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, headers: { ...JSON_HEADERS, ...headers }, json: body });

const conflict = (route: Route, rule: string) =>
  json(route, 409, {
    code: 'STATE_CONFLICT',
    message: 'The record is not as it was read',
    details: { rule },
    request_id: 'stand-in-request',
  });

/** The record of the call the stand-in holds, and how the next call changes it. */
function callRecord(answer: CallAnswer, body: Json | undefined, taken: Json[]): Json {
  const placed = answer === 'confirms-the-place';
  const asked = body?.corrected_address as { address?: string } | undefined;
  const made = attempt({
    outcome: body?.outcome ?? 'address_correction',
    reason_code: null,
    reason_label: null,
    attempt_id: fixtureId(700 + taken.length),
    attempted_at: '2026-12-19T09:05:00.000Z',
  });
  taken.push(made);
  return record({
    contact_version: placed ? VERSION_B : VERSION_A,
    state: placed ? 'CONFIRMED' : 'DETAILS_CORRECTION_REQUIRED',
    card: fullCard({
      order_id: ORDER_A,
      destination: {
        address: placed && asked?.address !== undefined ? asked.address : '12 Palm Road, Accra',
      },
    }),
    confirmation_attempts: [made, attempt()],
    delivery_day: deliveryDay({
      call_required: !placed,
      confirmed_by_ops: placed,
    }),
  });
}

/** The request for a day as the API answers it: captured from the API (a corridor order asked for its off-day), given the order, its code and the day asked for. */
const termsChangeFixture = (orderId: string, code: string, day: string): Json => ({
  ...captured('terms-change-reprice-moves-day'),
  order_id: orderId,
  order_code: code,
  new_committed_date: day,
});

const stopSkipped = (stop: keyof typeof STOP): Json =>
  stopFixture(stop, { state: 'SKIPPED', skip_reason_code: 'STOP_REMOVED' });

/** The run at its start: two parcels, the second still owing its call, so that the approval is blocked until it is taken off. */
function startingRun(start: RunStart): Json {
  const released = '2026-12-19T07:00:00.000Z';
  if (start === 'approved-draft') {
    return runFixture({
      released_for_confirmation_at: released,
      stops: [stopFixture('a'), stopSkipped('b')],
      parcel_count: 1,
      visit_count: 1,
      possible_collection_minor: 3500,
      review_token: 'token-2',
      blockers: [],
      approval: approvalOf(['a'], { id: APPROVAL_ID }),
    });
  }
  return runFixture({
    released_for_confirmation_at: released,
    stops: [stopFixture('a'), stopFixture('b', { confirmation_state: 'ATTEMPTED_NO_ANSWER' })],
    review_token: 'token-1',
    blockers: [
      blockerFixture({
        stop_id: STOP.b,
        order_id: ORDER.b,
        rule: 'not_called',
        next_action: 'CALL_RECIPIENT',
      }),
    ],
  });
}

/**
 * Registers the stand-in for the acts on a page, after the stand-in of the reads. It answers: the attempts of a call and the record that follows, the run's read and the acts that change it (the take-off
 * of a parcel, the approval, the receipt and the recall), and the reasons of a take-off.
 */
export async function stubDispatchActs(
  page: Page,
  reads: DispatchApi,
  options: ActsOptions = {},
): Promise<ActsApi> {
  const callAnswer = options.callAnswer ?? 'confirms-the-place';
  const acts: Omit<
    ActsApi,
    'run' | 'version' | 'promises' | 'anotherOfficerMoves' | 'termsChanges'
  > = {
    writes: [],
    breaches: [],
    reads: [],
    keysSeen: new Map(),
    applied: [],
  };
  const losing =
    options.loseTheFirstAnswerOfTheCall === true
      ? '/confirmation/attempts'
      : options.loseTheFirstAnswerOf === 'decision'
        ? '/delivery-location-change'
        : options.loseTheFirstAnswerOf === 'revision'
          ? '/delivery-commitment'
          : undefined;
  let lostOnce = losing === undefined;
  const attempts: Json[] = [];
  let call: Json | undefined;
  let run = startingRun(options.runStart ?? 'blocked-draft');
  let version = 1;
  let requests: LocationChangeBody[] = [...(options.locations?.requests ?? [])];
  let locationVersion = 1;
  const locationEtag = (): string => `"loc-list-v${String(locationVersion)}"`;
  let promises: Json[] = [...(options.commitments?.promises ?? [])];
  let promiseVersion = 1;
  const promiseEtag = (): string => `"com-list-v${String(promiseVersion)}"`;
  const etag = (): string => `"run-${String(version)}"`;
  /** What each key of a move made, so that a key sent again is answered with that promise **as it stands now**, as the API answers a retry: replaced, if a later move replaced it. */
  const revisions = new Map<string, { readonly commitmentId: string; readonly reset: boolean }>();
  let historyReads = 0;
  const orders = options.orders ?? [
    ...(options.commitments === undefined
      ? []
      : [{ id: options.commitments.orderId, code: 'ACC-OR-7KQ2MZ' }]),
    ...(options.locations === undefined
      ? []
      : [{ id: options.locations.orderId, code: 'ACC-OR-7KQ2MZ' }]),
  ];
  const orderEtag = '"order-v1"';
  const termsChanges: Json[] = [];

  /** The answer of a move for a promise: the promise as it stands now, the day before it, the first day and what the move reset. The first answer and a retry's are this one function. */
  function revisionAsItStands(commitmentId: string, reset: boolean): Json | undefined {
    const found = promises.find((each) => each.id === commitmentId);
    if (found === undefined) return undefined;
    const before = promises.find((each) => each.sequence === Number(found.sequence) - 1);
    const first = promises.find((each) => each.sequence === 1);
    if (before === undefined || first === undefined) return undefined;
    return {
      commitment: found,
      previous_committed_date: String(before.committed_date),
      // The first day is the first promise's own committed day, never the standard service day: a day asked for at intake makes them two.
      original_committed_date: String(first.committed_date),
      confirmation_reset: reset,
    };
  }
  const replies = new Map<
    string,
    { status: number; body: unknown; headers: Record<string, string> }
  >();

  /** An act's headers, held to what the API declares for it: one key and the version last given. */
  function judged(
    route: Route,
    path: string,
    needs: { key: boolean; version: boolean },
  ): { ifMatch: string | undefined; key: string | undefined } {
    const headers = route.request().headers();
    const key = headers['idempotency-key'];
    const ifMatch = headers['if-match'];
    if (needs.key && (key === undefined || key.length < 8))
      acts.breaches.push(`${path}: no Idempotency-Key`);
    if (needs.version && ifMatch !== etag()) {
      acts.breaches.push(
        `${path}: If-Match ${String(ifMatch)} is not the version given (${etag()})`,
      );
    }
    return { ifMatch, key };
  }

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const method = request.method();
    const { pathname, searchParams } = new URL(request.url());
    const path = pathname.replace('/api/v1', '');

    // ------------------------------------------------------------------------------------------- reads
    if (method === 'GET' && path === `/orders/${ORDER_A}/confirmation` && call !== undefined) {
      acts.reads.push(`GET ${path}`);
      reads.calls.push(`GET ${pathname}`);
      return json(route, 200, call);
    }
    if (method === 'GET' && path === `/delivery-runs/${RUN_ID}`) {
      acts.reads.push(`GET ${path}`);
      reads.calls.push(`GET ${pathname}`);
      return json(route, 200, run, { etag: etag() });
    }
    if (
      method === 'GET' &&
      path === '/reason-definitions' &&
      searchParams.get('domain') === 'DELIVERY_STOP_REMOVAL'
    ) {
      acts.reads.push(`GET ${path}?domain=DELIVERY_STOP_REMOVAL`);
      reads.calls.push(`GET ${pathname}`);
      return json(route, 200, reasonsAnswer([REMOVAL_REASON]));
    }
    if (
      method === 'GET' &&
      options.locations !== undefined &&
      path === `/orders/${options.locations.orderId}/delivery-location-change`
    ) {
      acts.reads.push(`GET ${path}`);
      reads.calls.push(`GET ${pathname}`);
      return json(route, 200, locationList(requests), { etag: locationEtag() });
    }
    if (
      method === 'GET' &&
      options.commitments !== undefined &&
      path === `/orders/${options.commitments.orderId}/delivery-commitments`
    ) {
      acts.reads.push(`GET ${path}`);
      reads.calls.push(`GET ${pathname}`);
      historyReads += 1;
      if (options.commitments.historyReadsThatFail?.includes(historyReads) === true) {
        return json(route, 500, {
          code: 'INTERNAL_ERROR',
          message: 'The history could not be read',
          request_id: 'stand-in-request',
        });
      }
      return json(route, 200, listBody(promises), { etag: promiseEtag() });
    }
    // The order that names a page (`getOrder`): the code is the stand-in's, the version one that never moves.
    const read = orders.find((each) => method === 'GET' && path === `/orders/${each.id}`);
    if (read !== undefined) {
      acts.reads.push(`GET ${path}`);
      reads.calls.push(`GET ${pathname}`);
      return json(
        route,
        200,
        { ...captured('order'), id: read.id, code: read.code },
        { etag: orderEtag },
      );
    }
    if (method === 'GET') {
      if (path === `/orders/${ORDER_A}/contacts` || path === '/recipient-confirmations') {
        acts.reads.push(`GET ${path}`);
      }
      return route.fallback();
    }

    // ------------------------------------------------------------------------------------------ writes
    const body =
      request.postData() === null ? undefined : (JSON.parse(request.postData() ?? 'null') as Json);
    const key = request.headers()['idempotency-key'];
    const done: ActRequest = {
      method,
      path,
      idempotencyKey: key,
      ifMatch: request.headers()['if-match'],
      body,
    };

    // A key sent again is the same act: the answer it had, and nothing done twice.
    if (key !== undefined) {
      acts.keysSeen.set(key, (acts.keysSeen.get(key) ?? 0) + 1);
      // A move sent again is answered with the promise **as it stands now** (the API's own account of a retry): replaced, with `superseded_at`, if a later move replaced it, and no second move made.
      const made = revisions.get(key);
      if (
        made !== undefined &&
        method === 'POST' &&
        options.commitments !== undefined &&
        path === `/orders/${options.commitments.orderId}/delivery-commitment`
      ) {
        acts.writes.push(done);
        reads.calls.push(`${method} ${pathname}`);
        return json(route, 201, revisionAsItStands(made.commitmentId, made.reset), {
          etag: promiseEtag(),
        });
      }
      const earlier = replies.get(`${method} ${path} ${key}`);
      if (earlier !== undefined) {
        acts.writes.push(done);
        reads.calls.push(`${method} ${pathname}`);
        return json(route, earlier.status, earlier.body, earlier.headers);
      }
    }
    const answered = (status: number, answer: unknown, headers: Record<string, string> = {}) => {
      acts.applied.push(`${method} ${path}`);
      if (key !== undefined)
        replies.set(`${method} ${path} ${key}`, { status, body: answer, headers });
      if (!lostOnce && losing !== undefined && path.endsWith(losing)) {
        lostOnce = true;
        return route.abort('failed');
      }
      return json(route, status, answer, headers);
    };

    if (method === 'POST' && path === `/orders/${ORDER_A}/confirmation/attempts`) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      judged(route, path, { key: true, version: false });
      call = callRecord(callAnswer, body, attempts);
      return answered(201, call);
    }

    if (method === 'POST' && path === `/delivery-runs/${RUN_ID}/remove-stop`) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      judged(route, path, { key: true, version: true });
      const ids = (body?.stop_ids ?? []) as string[];
      const stops = (run.stops as Json[]).map((stop) =>
        ids.includes(String(stop.id)) ? stopSkipped(stop.id === STOP.b ? 'b' : 'a') : stop,
      );
      const left = stops.filter((stop) => stop.state === 'PENDING');
      version += 1;
      // The parcel that owed its call is off the run: what blocks the approval went with it, and the facts the approval judges moved, so the token did.
      run = {
        ...run,
        stops,
        parcel_count: left.length,
        visit_count: left.length,
        possible_collection_minor: left.length * 3500,
        blockers: [],
        review_token: 'token-2',
      };
      // The answer of an edit is the run without the review: the page must read it again before it offers a decision.
      return answered(200, editAnswerOf(run), { etag: etag() });
    }

    if (method === 'POST' && path === `/delivery-runs/${RUN_ID}/approve-load`) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      judged(route, path, { key: true, version: true });
      if (body?.review_token !== run.review_token) {
        acts.breaches.push(
          `${path}: review_token ${String(body?.review_token)} is not the load's (${String(run.review_token)})`,
        );
        return conflict(route, 'facts_changed');
      }
      version += 1;
      run = { ...run, approval: approvalOf(['a'], { id: APPROVAL_ID }) };
      return answered(200, run, { etag: etag() });
    }

    if (method === 'POST' && path === `/delivery-runs/${RUN_ID}/record-receipt`) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      judged(route, path, { key: true, version: true });
      const approval = run.approval as Json | null;
      const sent = body ?? {};
      if (
        approval === null ||
        sent.approval_id !== approval.id ||
        sent.review_token !== run.review_token
      ) {
        acts.breaches.push(
          `${path}: the receipt names an approval or a token that is not the load's`,
        );
        return conflict(route, 'facts_changed');
      }
      version += 1;
      run = {
        ...run,
        state: 'DISPATCHED',
        dispatched_at: '2026-12-19T09:20:00.000Z',
        approval: { ...approval, state: 'RECEIVED' },
        receipt: receiptFixture({
          approval_id: approval.id,
          method: 'OPS_ASSISTED',
          recorded_by_type: 'STAFF',
          recorded_by: OFFICER_ID,
          recorded_by_display: 'Synthetic Officer',
          confirmation_method: sent.confirmation_method,
          assisted_reason: sent.reason,
          received_at: '2026-12-19T09:20:00.000Z',
          parcel_count: 1,
          expectations: [
            { order_id: ORDER.a, expected_minor: 3500, conditional: false, state: 'EXPECTED' },
          ],
        }),
        blockers: [],
        review_token: null,
      };
      return answered(200, editAnswerOf(run), { etag: etag() });
    }

    if (method === 'POST' && path === `/delivery-runs/${RUN_ID}/recall-load`) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      judged(route, path, { key: false, version: true });
      version += 1;
      const receipt = run.receipt as Json | null;
      run = {
        ...run,
        receipt:
          receipt === null
            ? null
            : { ...receipt, state: 'RECALLED', recalled_at: '2026-12-19T09:40:00.000Z' },
        recall: recallFixture({
          receipt_id: receipt?.id,
          parcels: [{ order_id: ORDER.a, outcome: 'PENDING', reference: null, recorded_at: null }],
        }),
      };
      return answered(200, editAnswerOf(run), { etag: etag() });
    }

    if (
      method === 'PUT' &&
      options.locations !== undefined &&
      path === `/orders/${options.locations.orderId}/delivery-location-change`
    ) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      const sent = body ?? {};
      const headers = route.request().headers();
      if (key === undefined || key.length < 8) acts.breaches.push(`${path}: no Idempotency-Key`);
      if (headers['if-match'] !== locationEtag()) {
        acts.breaches.push(
          `${path}: If-Match ${String(headers['if-match'])} is not the version given (${locationEtag()})`,
        );
        return conflict(route, 'etag_mismatch');
      }
      const waiting = requests.find((request) => request.id === sent.request_id);
      if (waiting?.decision !== null) {
        acts.breaches.push(`${path}: the request is not one that waits`);
        return conflict(route, 'request_decided');
      }
      if (
        sent.decision === 'DECLINE' &&
        (typeof sent.note !== 'string' || sent.note.trim() === '')
      ) {
        acts.breaches.push(`${path}: a decline with no note`);
        return json(route, 400, {
          code: 'VALIDATION_FAILED',
          message: 'A note is needed',
          request_id: 'stand-in-request',
        });
      }
      if (sent.decision === 'ACCEPT' && options.locations.accept === 'needs-terms-change') {
        return json(route, 409, {
          code: 'STATE_CONFLICT',
          message: 'The place cannot be applied here',
          details: { rule: 'needs_terms_change', next_action: 'REQUEST_TERMS_CHANGE' },
          request_id: 'stand-in-request',
        });
      }
      const decided: LocationChangeBody =
        sent.decision === 'ACCEPT'
          ? {
              ...waiting,
              decision: 'ACCEPTED',
              decided_at: '2026-12-19T09:55:00.000Z',
              decided_by_type: 'STAFF',
            }
          : {
              ...waiting,
              decision: 'DECLINED',
              decided_at: '2026-12-19T09:55:00.000Z',
              decided_by_type: 'STAFF',
              decision_note: String(sent.note),
            };
      requests = requests.map((request) => (request.id === waiting.id ? decided : request));
      locationVersion += 1;
      return answered(
        200,
        decidedAnswer(decided, sent.decision === 'ACCEPT' ? 'CONFIRMED' : 'AWAITING_ATTEMPT'),
      );
    }

    if (
      method === 'POST' &&
      options.commitments !== undefined &&
      path === `/orders/${options.commitments.orderId}/delivery-commitment`
    ) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      const sent = body ?? {};
      const headers = route.request().headers();
      if (key === undefined || key.length < 8) acts.breaches.push(`${path}: no Idempotency-Key`);
      if (headers['if-match'] !== promiseEtag()) {
        acts.breaches.push(
          `${path}: If-Match ${String(headers['if-match'])} is not the version given (${promiseEtag()})`,
        );
        return conflict(route, 'etag_mismatch');
      }
      const party = sent.requested_by_party;
      const reason = sent.change_reason_code;
      const belongs: Record<string, string> = {
        CUSTOMER_DEFERRED: 'RECIPIENT',
        SENDER_SCHEDULED: 'SENDER',
        CORRIDOR_SCHEDULE: 'MELARC',
        MELARC_DELAY: 'MELARC',
      };
      if (typeof reason !== 'string' || belongs[reason] !== party) {
        acts.breaches.push(
          `${path}: the reason ${String(reason)} does not belong to the party ${String(party)}`,
        );
        return json(route, 400, {
          code: 'VALIDATION_FAILED',
          message: "The reason is not that party's",
          request_id: 'stand-in-request',
        });
      }
      if (options.commitments.answer === 'price-would-change') {
        return json(route, 409, {
          code: 'STATE_CONFLICT',
          message: 'The day changes the price',
          details: { rule: 'price_would_change', next_action: 'REQUEST_REPRICING' },
          request_id: 'stand-in-request',
        });
      }
      if (options.commitments.answer === 'beyond-window') {
        return json(route, 409, {
          code: 'STATE_CONFLICT',
          message: 'Beyond the window',
          details: { rule: 'beyond_window', next_action: 'VENDOR_AGREEMENT_AND_SENIOR_EXTENSION' },
          request_id: 'stand-in-request',
        });
      }
      const inForce = promises.at(-1);
      if (inForce === undefined) return conflict(route, 'no_commitment');
      const next = promise({
        sequence: promises.length + 1,
        default_date: inForce.default_date,
        requested_date:
          reason === 'CUSTOMER_DEFERRED' || reason === 'SENDER_SCHEDULED'
            ? sent.committed_date
            : null,
        committed_date: sent.committed_date,
        change_reason_code: reason,
        requested_by_party: party,
        approved_by_staff_id: OFFICER_ID,
        created_at: '2026-12-19T09:50:00.000Z',
      });
      promises = [
        ...promises.slice(0, -1),
        { ...inForce, superseded_at: '2026-12-19T09:50:00.000Z' },
        next,
      ];
      promiseVersion += 1;
      if (key !== undefined) revisions.set(key, { commitmentId: next.id, reset: true });
      if (options.commitments.leavesTheDraft === true) {
        // As migration 0220 does: the parcel standing on a draft of another day is taken off it in the same change, kept as history with the system's reason, and a live approval of its load ends.
        version += 1;
        const stops = (run.stops as Json[]).map((stop) =>
          stop.order_id === options.commitments?.orderId
            ? stopFixture(stop.id === STOP.b ? 'b' : 'a', {
                state: 'SKIPPED',
                skip_reason_code: 'RESCHEDULED',
              })
            : stop,
        );
        const left = stops.filter((stop) => stop.state === 'PENDING');
        run = {
          ...run,
          stops,
          parcel_count: left.length,
          visit_count: left.length,
          possible_collection_minor: left.length * 3500,
          approval: null,
          review_token: 'token-3',
        };
      }
      return answered(201, revisionAsItStands(next.id, true), { etag: promiseEtag() });
    }

    // The request for a day that changes the price, as a change of terms (B10-02): on the order's own version, a day with its party and its reason, a note, and never a place.
    const target = orders.find(
      (each) => method === 'POST' && path === `/orders/${each.id}/terms-change`,
    );
    if (target !== undefined) {
      acts.writes.push(done);
      reads.calls.push(`${method} ${pathname}`);
      const headers = route.request().headers();
      const sent = body ?? {};
      if (key === undefined || key.length < 8) acts.breaches.push(`${path}: no Idempotency-Key`);
      if (headers['if-match'] !== orderEtag) {
        acts.breaches.push(
          `${path}: If-Match ${String(headers['if-match'])} is not the order's own version (${orderEtag})`,
        );
        return conflict(route, 'stale');
      }
      if ('location' in sent || 'destination_zone_authorization' in sent) {
        acts.breaches.push(`${path}: a day is asked for together with a place`);
      }
      if (
        typeof sent.committed_date !== 'string' ||
        typeof sent.change_reason_code !== 'string' ||
        typeof sent.requested_by_party !== 'string' ||
        typeof sent.note !== 'string' ||
        sent.note.trim() === ''
      ) {
        acts.breaches.push(`${path}: a request for a day without its day, party, reason or note`);
        return json(route, 400, {
          code: 'VALIDATION_FAILED',
          message: 'The request is not valid',
          request_id: 'stand-in-request',
        });
      }
      const asked = termsChangeFixture(target.id, target.code, sent.committed_date);
      termsChanges.push({ ...asked, note: sent.note });
      return answered(201, asked, { etag: '"terms-v1"' });
    }

    // A write nobody answers is a failure of the test, listed with the other requests that have no answer.
    reads.unexpected.push(`${method} ${pathname}`);
    return route.abort('failed');
  });

  return {
    ...acts,
    run: () => run,
    version: etag,
    promises: () => promises,
    anotherOfficerMoves: (day: string) => {
      const inForce = promises.at(-1);
      if (inForce === undefined) throw new Error('The order holds no promise to move.');
      const stamp = '2026-12-19T10:30:00.000Z';
      const next = promise({
        sequence: promises.length + 1,
        default_date: inForce.default_date,
        requested_date: null,
        committed_date: day,
        change_reason_code: 'MELARC_DELAY',
        requested_by_party: 'MELARC',
        approved_by_staff_id: OFFICER_ID,
        created_at: stamp,
      });
      promises = [...promises.slice(0, -1), { ...inForce, superseded_at: stamp }, next];
      promiseVersion += 1;
      acts.applied.push(`POST /orders/${options.commitments?.orderId ?? ''}/delivery-commitment`);
    },
    termsChanges: () => termsChanges,
  };
}
