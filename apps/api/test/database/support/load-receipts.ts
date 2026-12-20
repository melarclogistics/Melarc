import { randomUUID } from 'node:crypto';

import { expect, onTestFinished } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import type { Ready, Caller } from './load-approvals.js';
import type { VendorRoutes } from './vendor-routes.js';
import type { ArrangedRider } from './runs.js';
import { API, OPS, type Actor } from './staff-routes.js';

/**
 * What the tests of a load's receipt, its recovery and its start arrange (SLICE-002, task D2 and D3): an approved load, the rider's read of it and the three
 * acts that follow (the rider's acknowledgement, an officer's record and the rider's start), each as the real route takes it. The fixture bundle that may
 * approve and record is `bundleThatApproves` of `load-approvals.ts`: **no seeded bundle holds `dispatch.run.dispatch`**.
 */

/** A load Ops approved: the run, the approval and the digest of the facts it judged. */
export interface Approved {
  readonly ready: Ready;
  readonly approval: string;
  readonly token: string;
}

export interface ReceiptFacts {
  readonly id: string;
  readonly approval_id: string;
  readonly state: string;
  readonly method: string;
  readonly recorded_by_type: string;
  readonly recorded_by: string | null;
  readonly recorded_by_display?: string | null;
  readonly confirmation_method: string | null;
  readonly assisted_reason: string | null;
  readonly parcel_count: number;
  readonly expectations?: {
    order_id: string;
    expected_minor: number;
    conditional: boolean;
    state: string;
  }[];
}

export interface StopFacts {
  readonly id: string;
  readonly order_id: string;
  readonly state: string;
  /** The rider's card carries the number to dial; the staff form (Batch 12, finding E) carries `recipient_phone_hint` and no number. */
  readonly card?: {
    amount_due_minor: number;
    recipient_name: string;
    recipient_phone?: string;
    recipient_phone_hint?: string;
    destination: { address: string };
  };
  readonly refined_location_note?: string | null;
  /** What was written on the parcel: with the number for the rider, with no number for staff (the `differences` says where it differs). */
  readonly original?: {
    recipient_name: string;
    recipient_phone?: string;
    destination: { address: string };
  };
  readonly differences?: string[];
  readonly recipient_parcel_count?: number;
}

export interface RunFacts {
  readonly id: string;
  readonly state: string;
  readonly dispatched_at: string | null;
  readonly started_at: string | null;
  readonly stops?: StopFacts[];
  readonly receipt?: ReceiptFacts | null;
  readonly receipt_history?: ReceiptFacts[];
  readonly requested_receipt?: ReceiptFacts;
  readonly discrepancies_open_count?: number;
  readonly discrepancies_next_page_token?: string | null;
  readonly approved_load?: {
    approval_id: string;
    approved_at: string;
    parcel_count: number;
    review_token: string;
  } | null;
  readonly review_token?: string | null;
  readonly possible_collection_minor?: number;
  readonly amount_due_total_minor?: number;
  readonly discrepancies?: DiscrepancyFacts[];
  readonly recall?: RecallFacts | null;
}

export interface RecallFacts {
  readonly id: string;
  readonly state: string;
  readonly escalated_at: string | null;
  readonly completed_at: string | null;
  readonly parcels: { order_id: string; outcome: string; reference: string | null }[];
}

export interface Read {
  readonly run: RunFacts;
  readonly etag: string;
}

/**
 * A staff answer that holds the stops of a run holds no number to dial (Batch 12, finding E): the card is the staff form and what was written on the parcel has no number. Every staff read and every staff command these
 * helpers make is held to it, so that each test that uses one proves it for its own answers.
 */
function withoutANumberToDial(response: TestResponse): TestResponse {
  if (response.status === 200) {
    expect(response.text, 'a staff answer of a run holds no number to dial').not.toContain(
      '"recipient_phone":',
    );
  }
  return response;
}

/** The run as an officer reads it. */
export async function staffReads(officer: Actor, runId: string): Promise<Read> {
  const response = withoutANumberToDial(await officer.client.get(`${API}/delivery-runs/${runId}`));
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as RunFacts, etag: response.header('etag') ?? '' };
}

/** The run as its rider reads it (a draft through the plan's reader, a dispatched run through its own policy). */
export async function riderReads(rider: ArrangedRider, runId: string): Promise<Read> {
  const response = await rider.client.get(`${API}/delivery-runs/${runId}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as RunFacts, etag: response.header('etag') ?? '' };
}

/** Approves a released run whose parcels its rider confirmed: the officer's read gives the digest, the approver's act the approval. */
export async function approvedLoad(
  ready: Ready,
  approver: Actor,
  reader: Actor = approver,
  kept: readonly { stop_id: string; reason: string }[] = [],
): Promise<Approved> {
  const shown = await staffReads(reader, ready.run.id);
  const token = shown.run.review_token ?? '';
  expect(token).not.toBe('');
  const response = withoutANumberToDial(
    await approver.client.post(
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      { review_token: token, ...(kept.length === 0 ? {} : { kept }) },
      { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
    ),
  );
  expect(response.status, response.text).toBe(200);
  const approval = (response.json() as { approval: { id: string } | null }).approval?.id ?? '';
  expect(approval).not.toBe('');
  return { ready, approval, token };
}

/** The rider's acknowledgement, with the `ETag` of the rider's own read unless one is given. */
export async function acknowledges(
  rider: ArrangedRider,
  runId: string,
  body: { approval_id: string; review_token: string },
  etag?: string,
): Promise<TestResponse> {
  const ifMatch = etag ?? (await riderReads(rider, runId)).etag;
  return rider.client.post(`${API}/delivery-runs/${runId}/acknowledge-load`, body, {
    headers: { 'If-Match': ifMatch },
  });
}

/** An acknowledgement of the approved load as it stands. */
export async function acknowledged(
  rider: ArrangedRider,
  approved: Approved,
): Promise<TestResponse> {
  return acknowledges(rider, approved.ready.run.id, {
    approval_id: approved.approval,
    review_token: approved.token,
  });
}

export const ASSISTED = {
  confirmation_method: 'PHONE_CALL',
  reason: 'CONNECTIVITY_LOSS',
} as const;

/** An officer's record of the receipt on the rider's own word, with the officer's read of the run for the `If-Match` unless one is given. */
export async function records(
  officer: Actor,
  runId: string,
  body: Record<string, unknown>,
  options: { etag?: string; key?: string } = {},
): Promise<TestResponse> {
  const etag = options.etag ?? (await staffReads(officer, runId)).etag;
  return withoutANumberToDial(
    await officer.client.post(`${API}/delivery-runs/${runId}/record-receipt`, body, {
      origin: OPS,
      headers: { 'If-Match': etag, 'Idempotency-Key': options.key ?? randomUUID() },
    }),
  );
}

/** A record of the receipt of the approved load as it stands, on the rider's word by telephone for a connectivity loss. */
export async function recorded(
  officer: Actor,
  approved: Approved,
  more: Record<string, unknown> = {},
  options: { etag?: string; key?: string } = {},
): Promise<TestResponse> {
  return records(
    officer,
    approved.ready.run.id,
    { approval_id: approved.approval, review_token: approved.token, ...ASSISTED, ...more },
    options,
  );
}

/**
 * Makes an unanswered parcel carry-eligible (D-02-35): the rider's and an officer's attempts, the hub's carry gap apart and of today, whenever the test runs. `called` is the
 * arrangement's call helper.
 */
export async function unreachedTwice(
  routes: VendorRoutes,
  called: (
    caller: Caller,
    order: string,
    body: Record<string, unknown>,
  ) => Promise<{ confirmation_attempts: { attempt_id: string }[] }>,
  officer: Actor,
  ready: Ready,
  order: string,
): Promise<void> {
  await called(ready.rider, order, { outcome: 'unreachable', reason_code: 'NO_ANSWER' });
  const both = await called(officer, order, {
    outcome: 'unreachable',
    reason_code: 'NOT_REACHABLE',
  });
  const [first, second] = both.confirmation_attempts.map((attempt) => attempt.attempt_id);
  await pastToday(routes.admin, first ?? '', second ?? '');
}

/**
 * The instants, in seconds after Accra's midnight, of two calls of today the hub's carry gap apart (D-02-35): the later a second before `secondsToday` and the earlier the gap before it; in the first
 * minutes of the day, where the gap does not fit before now, the start of the day and the gap after it. No clock is waited for and no setting is changed.
 */
export const carryInstants = (secondsToday: number, gapMinutes: number): [number, number] => {
  const gap = gapMinutes * 60;
  const second = secondsToday - 1;
  return second >= gap ? [second - gap, second] : [0, gap];
};

/** The trigger that keeps one parcel's later calls the latest while instants of its fixture are still to come. */
export const laterCallTrigger = (orderId: string): string =>
  `test_call_latest_${orderId.replaceAll('-', '')}`;

/**
 * Makes two calls of today (Accra) stand the carry gap apart, **whatever the time of day**, at the instants `carryInstants` gives for the database's time of day. The rule reads the calls' day and the
 * time between them, never the clock. **Where an instant here is still to come** (the first minutes of a day) a call of the same parcel recorded afterwards would sort before them, so **that parcel's**
 * later calls are stamped after its latest: a trigger for that parcel alone, taken away when the test ends, passed or failed. `at` names the time of day a test asks about (`secondsToday`) and the time of
 * day it is judged against (`nowSeconds`); without them both are the database's.
 */
export async function pastToday(
  admin: VendorRoutes['admin'],
  first: string,
  second: string,
  at: { readonly secondsToday?: number; readonly nowSeconds?: number } = {},
): Promise<void> {
  const found = await admin.query<{ today: string; seconds: number; gap: number }>(
    `select to_char((clock_timestamp() at time zone 'Africa/Accra')::date, 'YYYY-MM-DD') as today,
            floor(extract(epoch from (clock_timestamp() at time zone 'Africa/Accra')::time))::int as seconds,
            (select (value #>> '{}')::int from setting where key = 'delivery_carry_attempt_gap_minutes') as gap`,
  );
  const clock = found.rows[0];
  if (clock === undefined) throw new Error('the database gave no time');
  const [earlier, later] = carryInstants(at.secondsToday ?? clock.seconds, clock.gap);
  let order: string | undefined;
  await admin.query('set session_replication_role = replica');
  try {
    for (const [attempt, seconds] of [
      [first, earlier],
      [second, later],
    ] as const) {
      const moved = await admin.query<{ order_id: string }>(
        `update recipient_contact_attempt set performed_at = ($2::date + make_interval(secs => $3)) at time zone 'Africa/Accra' where id = $1 returning order_id`,
        [attempt, clock.today, seconds],
      );
      order = moved.rows[0]?.order_id ?? order;
    }
  } finally {
    await admin.query('reset session_replication_role');
  }
  if (order === undefined || later < (at.nowSeconds ?? clock.seconds)) return;
  const trigger = laterCallTrigger(order);
  await admin.query(`
    create or replace function public.test_call_after_the_latest() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
    begin
      new.performed_at := greatest(new.performed_at, coalesce((select max(a.performed_at) + interval '1 microsecond' from public.recipient_contact_attempt as a where a.order_id = new.order_id), new.performed_at));
      return new;
    end $$;
    revoke all on function public.test_call_after_the_latest() from public;
    create or replace trigger ${trigger} before insert on public.recipient_contact_attempt for each row when (new.order_id = '${order}'::uuid) execute function public.test_call_after_the_latest()`);
  onTestFinished(async () => {
    await admin.query(`drop trigger if exists ${trigger} on public.recipient_contact_attempt`);
  });
}

/**
 * `count` stored photographs of a parcel's condition, captured by a rider (a fixture): the records a damage report cites. They are written by one statement with the guards put
 * aside, because declaring evidence for an order is the evidence service's act of a later slice (the report asks only that the records are stored, the rider's and the parcel's).
 */
export async function conditionPhotos(
  routes: VendorRoutes,
  riderId: string,
  orderId: string,
  count = 1,
  options: { readonly owner?: string; readonly state?: string; readonly purpose?: string } = {},
): Promise<string[]> {
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    const made = await routes.admin.query<{ id: string }>(
      `insert into evidence (id, owner_type, owner_id, purpose, captured_at, captured_by_actor, captured_by_principal_type, storage_ref, responsible_hub_id, vendor_organization_id,
                             access_rule, retention_policy, state, content_type, byte_size, checksum_sha256, upload_ttl_seconds, upload_expires_at, uploaded_at, validated_signature,
                             scanner, scanner_signature_version, scanned_at)
       select gen_random_uuid(), 'ORDER', coalesce($4::uuid, o.id), $5, now() - interval '1 minute', $2::uuid, 'RIDER',
              'ev/' || md5(random()::text || clock_timestamp()::text || n::text), o.responsible_hub_id, o.vendor_organization_id,
              'SUBJECT_READERS', 'PICKUP_STOP_EVIDENCE', $6, 'image/jpeg', 12, repeat('a', 64), 900, now() + interval '15 minutes',
              case when $6 = 'STORED' then now() end, case when $6 = 'STORED' then 'JPEG' end,
              case when $6 = 'STORED' then 'test' end, case when $6 = 'STORED' then '1' end, case when $6 = 'STORED' then now() end
         from "order" as o cross join generate_series(1, $3::int) as n
        where o.id = $1
       returning id`,
      [
        orderId,
        riderId,
        count,
        options.owner ?? null,
        options.purpose ?? 'CONDITION',
        options.state ?? 'STORED',
      ],
    );
    await routes.admin.query('commit');
    return made.rows.map((row) => row.id);
  } catch (error) {
    await routes.admin.query('rollback').catch(() => undefined);
    throw error;
  }
}

export interface DiscrepancyFacts {
  readonly id: string;
  readonly kind: string;
  readonly order_id: string | null;
  readonly state: string;
  readonly approval_id?: string | null;
  readonly receipt_id: string | null;
  readonly pending_action?: string | null;
  readonly verification_reference?: string | null;
  readonly resolution: string | null;
  readonly resolution_note: string | null;
  readonly parcel_reference: string | null;
  readonly identified_order_id: string | null;
}

/**
 * The load a rider's own read shows it: the receipt it holds once the run is received, the approval it was shown before. A report names the load it is about
 * (never "the latest"), so a test that does not care which names the one in force and a test of the naming gives the ids itself.
 */
export async function loadOf(
  rider: ArrangedRider,
  runId: string,
): Promise<{ approval_id?: string; receipt_id?: string }> {
  const response = await rider.client.get(`${API}/delivery-runs/${runId}`);
  if (response.status !== 200) return {};
  const run = response.json() as RunFacts;
  if (run.receipt?.state === 'ACTIVE') return { receipt_id: run.receipt.id };
  if (run.approved_load !== undefined && run.approved_load !== null) {
    return { approval_id: run.approved_load.approval_id };
  }
  return {};
}

/** The rider's report against its load: the load it is shown unless the body names one. */
export async function reports(
  rider: ArrangedRider,
  runId: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
): Promise<TestResponse> {
  const named =
    'approval_id' in body || 'receipt_id' in body
      ? body
      : { ...(await loadOf(rider, runId)), ...body };
  return rider.client.post(`${API}/delivery-runs/${runId}/load-discrepancies`, named, {
    headers: { 'Idempotency-Key': key },
  });
}

/** Ops's resolution of a report. */
export async function resolves(
  officer: Actor,
  runId: string,
  discrepancyId: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
): Promise<TestResponse> {
  return withoutANumberToDial(
    await officer.client.post(
      `${API}/delivery-runs/${runId}/load-discrepancies/${discrepancyId}/resolve`,
      body,
      { origin: OPS, headers: { 'Idempotency-Key': key } },
    ),
  );
}

/** One request of the recall, with the officer's own read of the run for the `If-Match` unless one is given. */
export async function recalls(
  officer: Actor,
  runId: string,
  body: Record<string, unknown> = {},
  etag?: string,
): Promise<TestResponse> {
  const ifMatch = etag ?? (await staffReads(officer, runId)).etag;
  return withoutANumberToDial(
    await officer.client.post(`${API}/delivery-runs/${runId}/recall-load`, body, {
      origin: OPS,
      headers: { 'If-Match': ifMatch },
    }),
  );
}

/** The rider's start of its run, with the `ETag` of the rider's own read unless one is given. */
export async function starts(
  rider: ArrangedRider,
  runId: string,
  etag?: string,
): Promise<TestResponse> {
  const ifMatch = etag ?? (await riderReads(rider, runId)).etag;
  return rider.client.post(`${API}/delivery-runs/${runId}/start`, undefined, {
    headers: { 'If-Match': ifMatch },
  });
}
