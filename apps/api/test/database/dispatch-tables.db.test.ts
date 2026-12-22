import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { insertRider, riderRow } from './support/riders.js';
import { HUB_A, HUB_B, startStaffRoutes, type StaffRoutes } from './support/staff-routes.js';

/**
 * SLICE-002, task A2 (migration 0172): the four tables of delivery dispatch as the database holds them for **every** writer (domain-model.md
 * section 6.10; state-machines.md sections 9, 11, 12 and 12.1; data-scope-registry.md `DeliveryRun`, `DeliveryStop`, `RecipientConfirmation`,
 * `RecipientContactAttempt`; the Product Owner's rulings of 6 December 2026):
 *
 * - **One order, one path** (section 35.7.5): an order is held by at most one stop whose claim is not released, and a release is one-way.
 *   A stop can name neither another hub than its run's nor another hub than its order's.
 * - **Nothing changes state yet.** Each move (confirm, dispatch, start, take off, cancel) arrives with the operation that makes it, in its own
 *   migration, with its grant, its policy and its branch of the guard; until then the guards refuse every move, for every writer.
 * - **A contact attempt is a record of what happened**: never changed or removed, its moment the database's, and its reason one the
 *   recipient-contact catalogue holds active for its checkpoint, worded as the catalogue words it.
 * - **Who reads what**: staff by hub under a key of the dispatch domain; a rider a run only once it is dispatched to it, and the calls of a
 *   run assigned to it, a draft included, never the draft itself; a vendor nothing. The runtime login holds SELECT and nothing else.
 *
 * The fixtures are written as the cluster administrator (the orders with the triggers off, as no writer can make an order outside the intake);
 * the reads run as the application's login under each context, as the application's do.
 */
let routes: StaffRoutes;
let riderOne: string;
let riderTwo: string;

beforeAll(async () => {
  routes = await startStaffRoutes();
  riderOne = (await insertRider(routes.admin, riderRow())).id;
  riderTwo = (await insertRider(routes.admin, riderRow())).id;
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const TABLES = [
  'delivery_run',
  'delivery_stop',
  'recipient_confirmation',
  'recipient_contact_attempt',
] as const;
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const codeOf = (type: string): string =>
  `ACC-${type}-${Array.from({ length: 6 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)] ?? 'A').join('')}`;

/** An order as the intake leaves it, written with the triggers off (only the intake makes one): the target of the keys of a stop and a confirmation. */
async function fixtureOrder(
  hub: string = HUB_A,
  lane: 'DOORSTEP' | 'THIRD_PARTY_HANDOFF' = 'DOORSTEP',
): Promise<string> {
  const id = randomUUID();
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, vendor_organization_id, recipient, origin_zone_snapshot, destination_zone_snapshot,
                            destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, commercial_mode,
                            price_components_snapshot, initial_commitment_id, created_by)
       values ($1, $2, $3, $4, $5, $6, '{}', '{}', 'SERVER_RESOLVED', '2026-12-10', 'SMALL', $7, false, $8, $9, '{}', $10, $11)`,
      [
        id,
        codeOf('OR'),
        randomUUID(),
        hub,
        randomUUID(),
        JSON.stringify({
          name: 'Ama Mensah',
          phone: '+233200000001',
          location: { address: '12 Madina Estate' },
        }),
        randomUUID(),
        lane,
        lane === 'DOORSTEP' ? null : 'STATION_DROP',
        randomUUID(),
        randomUUID(),
      ],
    );
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback');
    throw error;
  }
  return id;
}

async function confirmationFor(order: string, hub: string = HUB_A): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into recipient_confirmation (id, order_id, responsible_hub_id) values ($1, $2, $3)`,
    [id, order, hub],
  );
  return id;
}

interface RunFacts {
  readonly hub?: string;
  readonly state?: 'DRAFT' | 'DISPATCHED';
  readonly rider?: string | null;
  /** Released for calls (task C1's gate): without it the rider holds no call of the draft. */
  readonly released?: boolean;
}
/** A run opened as the guards of migration 0203 hold it: a draft, its rider set on it, and moved to DISPATCHED with the triggers off, because no operation makes that move yet. */
async function run(facts: RunFacts = {}): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into delivery_run (id, code, responsible_hub_id, service_date, created_by)
     values ($1, $2, $3, (clock_timestamp() at time zone 'Africa/Accra')::date + 2, $4)`,
    [id, codeOf('DR'), facts.hub ?? HUB_A, randomUUID()],
  );
  if (facts.rider !== undefined && facts.rider !== null) {
    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [id, facts.rider],
    );
  }
  if (facts.released === true) {
    await routes.admin.query(
      `update delivery_run set released_for_confirmation_at = now(), released_for_confirmation_by = $2 where id = $1`,
      [id, randomUUID()],
    );
  }
  if (facts.state === 'DISPATCHED') await dispatch(id);
  return id;
}

/** A run moved to DISPATCHED with the triggers off: no operation makes that move yet (task D2). */
async function dispatch(id: string): Promise<void> {
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `update delivery_run set state = 'DISPATCHED', dispatched_at = now() where id = $1`,
      [id],
    );
  } finally {
    await routes.admin.query(`reset session_replication_role`);
  }
}

async function stop(
  runId: string,
  order: string,
  sequence: number,
  hub: string = HUB_A,
): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, $5)`,
    [id, runId, order, hub, sequence],
  );
  return id;
}

interface AttemptFacts {
  readonly hub?: string;
  readonly checkpoint?: 'PRE_DISPATCH' | 'NEXT_STOP' | 'DOORSTEP';
  readonly outcome?: 'SUCCESSFUL' | 'UNSUCCESSFUL';
  readonly preDispatch?: 'confirmed' | 'reschedule' | 'address_correction' | 'unreachable' | null;
  readonly reason?: Record<string, unknown> | null;
  readonly note?: string | null;
  readonly performedAt?: string;
}
const attemptText = `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome,
                                                       pre_dispatch_outcome, reason_snapshot, note, performed_at)
                     values ($1, $2, $3, $4, 'RIDER', $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))`;
const attemptValues = (order: string, facts: AttemptFacts): unknown[] => [
  randomUUID(),
  order,
  facts.hub ?? HUB_A,
  facts.checkpoint ?? 'PRE_DISPATCH',
  riderOne,
  facts.outcome ?? 'UNSUCCESSFUL',
  facts.preDispatch === undefined ? 'unreachable' : facts.preDispatch,
  facts.reason === undefined
    ? JSON.stringify(NO_ANSWER)
    : facts.reason === null
      ? null
      : JSON.stringify(facts.reason),
  facts.note ?? null,
  facts.performedAt ?? null,
];
async function attempt(order: string, facts: AttemptFacts = {}): Promise<string> {
  const values = attemptValues(order, facts);
  await routes.admin.query(attemptText, values);
  return String(values[0]);
}

const NO_ANSWER = { reason_code: 'NO_ANSWER', label: 'No answer', attribution: 'CUSTOMER' };

interface Refusal {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly detail: string | undefined;
  readonly message: string;
}
/** The error the database raised for a statement of the administrator: its SQLSTATE, the constraint it names, its DETAIL and its message. */
async function refusal(text: string, values: unknown[] = []): Promise<Refusal> {
  try {
    await routes.admin.query(text, values);
  } catch (error) {
    const found = error as { code?: string; constraint?: string; detail?: string; message: string };
    return {
      code: found.code,
      constraint: found.constraint,
      detail: found.detail,
      message: found.message,
    };
  }
  throw new Error('the statement was not refused');
}
/** The same, for statements that one transaction holds to its end (a deferred constraint is judged at the commit). */
async function refusalAtCommit(statements: readonly [string, unknown[]][]): Promise<Refusal> {
  await routes.admin.query('begin');
  try {
    for (const [text, values] of statements) await routes.admin.query(text, values);
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback').catch(() => undefined);
    const found = error as { code?: string; constraint?: string; detail?: string; message: string };
    return {
      code: found.code,
      constraint: found.constraint,
      detail: found.detail,
      message: found.message,
    };
  }
  throw new Error('the transaction was not refused');
}

const staff = (key: string, hubs: readonly string[] | 'ALL' = [HUB_A]): SecurityContext => ({
  principalType: 'STAFF',
  principalId: randomUUID(),
  sessionId: randomUUID(),
  surface: 'OPS_PORTAL',
  authorizationKey: key,
  hubScopeMode: hubs === 'ALL' ? 'ALL' : 'SET',
  authorizedHubIds: hubs === 'ALL' ? [] : [...hubs],
  correlationId: 'dispatch-tables',
});
const rider = (riderId: string, key = 'dispatch.read'): SecurityContext => ({
  principalType: 'RIDER',
  principalId: riderId,
  sessionId: randomUUID(),
  surface: 'RIDER_ANDROID',
  riderId,
  authorizationKey: key,
  hubScopeMode: 'SET',
  authorizedHubIds: [],
  correlationId: 'dispatch-tables',
});
const vendor = (): SecurityContext => ({
  principalType: 'VENDOR',
  principalId: randomUUID(),
  sessionId: randomUUID(),
  surface: 'VENDOR_PWA',
  authorizationKey: 'dispatch.read',
  vendorOrganizationId: randomUUID(),
  correlationId: 'dispatch-tables',
});

/** The ids a statement returns as the application's login under a context. */
async function idsAs(context: SecurityContext, text: string): Promise<string[]> {
  const rows = await routes.built.service.transactionWithContext(
    context,
    async (tx) => (await tx.execute(sql.raw(text))).rows,
  );
  return (rows as { id: string }[]).map((row) => row.id).toSorted();
}
const sorted = (...ids: string[]): string[] => ids.toSorted();

describe('the four tables and what the runtime login may do (data-scope-registry.md section 4.2)', () => {
  // Break caught: a table created without its owner or with row-level security not forced, which the owner's own statements would step around.
  it('are owned by melarc_owner, with row-level security enabled and forced', async () => {
    const rows = await routes.rows<{
      relname: string;
      owner: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `select c.relname, pg_get_userbyid(c.relowner) as owner, c.relrowsecurity, c.relforcerowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1) order by c.relname`,
      [[...TABLES]],
    );
    expect(rows).toEqual(
      [...TABLES].toSorted().map((relname) => ({
        relname,
        owner: 'melarc_owner',
        relrowsecurity: true,
        relforcerowsecurity: true,
      })),
    );
  });

  // Break caught: a write granted before the operation that makes it, so that a move no guard branch was written for is a statement away.
  it('are read by the runtime login and written by no grant of it', async () => {
    for (const table of TABLES) {
      const [row] = await routes.rows<Record<string, boolean>>(
        `select has_table_privilege('melarc_api_runtime', $1, 'SELECT') as can_select,
                has_table_privilege('melarc_api_runtime', $1, 'INSERT') as can_insert,
                has_any_column_privilege('melarc_api_runtime', $1, 'UPDATE') as can_update,
                has_table_privilege('melarc_api_runtime', $1, 'DELETE') as can_delete,
                has_table_privilege('melarc_api_runtime', $1, 'TRUNCATE') as can_truncate`,
        [table],
      );
      expect({ table, ...row }).toEqual({
        table,
        can_select: true,
        can_insert: false,
        can_update: false,
        can_delete: false,
        can_truncate: false,
      });
    }
  });
});

describe('one order, one path (section 35.7.5): a stop is the claim on its order', () => {
  // Break caught: two stops holding one order, which would put one parcel on two runs.
  it('holds an order on one unreleased stop at a time, and lets it go only by the release, once and for good', async () => {
    const order = await fixtureOrder();
    const first = await stop(await run(), order, 1);
    expect(
      await refusal(
        `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 1)`,
        [randomUUID(), await run(), order, HUB_A],
      ),
    ).toMatchObject({ code: '23505', constraint: 'delivery_stop_order_claim' });

    await routes.admin.query(`update delivery_stop set released_at = now() where id = $1`, [first]);
    await stop(await run(), order, 1);

    expect(
      await refusal(`update delivery_stop set released_at = null where id = $1`, [first]),
    ).toMatchObject({
      code: '23514',
      message: 'the release of the claim of a delivery stop is never changed or cleared',
    });
  });

  // Break caught: a stop of another hub than its run's or its order's, which would let a run carry another hub's parcel.
  it('names its run’s hub and its order’s hub, and no other', async () => {
    const orderA = await fixtureOrder(HUB_A);
    const orderB = await fixtureOrder(HUB_B);
    const runA = await run({ hub: HUB_A });
    const runB = await run({ hub: HUB_B });
    const insert = `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 1)`;

    expect(await refusal(insert, [randomUUID(), runB, orderA, HUB_A])).toMatchObject({
      code: '23503',
      constraint: 'delivery_stop_run_fkey',
    });
    expect(await refusal(insert, [randomUUID(), runA, orderB, HUB_A])).toMatchObject({
      code: '23503',
      constraint: 'delivery_stop_order_fkey',
    });
  });

  // Break caught: two stops of one run on one place at the end of a transaction, or a reordering refused half-way through.
  it('gives the stops of a run distinct places, judged at the end of the transaction', async () => {
    const runId = await run();
    const insert = `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, $5)`;
    expect(
      await refusalAtCommit([
        [insert, [randomUUID(), runId, await fixtureOrder(), HUB_A, 1]],
        [insert, [randomUUID(), runId, await fixtureOrder(), HUB_A, 1]],
      ]),
    ).toMatchObject({ code: '23505', constraint: 'delivery_stop_sequence_key' });

    const one = await stop(runId, await fixtureOrder(), 1);
    const two = await stop(runId, await fixtureOrder(), 2);
    await routes.admin.query('begin');
    await routes.admin.query(`update delivery_stop set sequence = 2 where id = $1`, [one]);
    await routes.admin.query(`update delivery_stop set sequence = 1 where id = $1`, [two]);
    await routes.admin.query('commit');
  });
});

describe('the run, its code and its facts', () => {
  // Break caught: a code outside the format of MSC-DEC-202, or a draft or a cancelled draft that says it was dispatched.
  it('takes a code of the run family and the facts of its state', async () => {
    // The checks of the table itself, with the triggers off: the insert guard of migration 0203 would refuse these rows first.
    await routes.admin.query(`set session_replication_role = replica`);
    const insert = `insert into delivery_run (id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, dispatched_at, created_by,
                                             cancelled_at, cancellation_snapshot)
                    values ($1, $2, $3, '2026-12-10', $4, $5, $6, $7, $8, case when $4 = 'CANCELLED' then now() end,
                            case when $4 = 'CANCELLED' then '{"reason_code":"X"}'::jsonb end)`;
    expect(
      await refusal(insert, [
        randomUUID(),
        'ACC-MF-23456A',
        HUB_A,
        'DRAFT',
        null,
        null,
        null,
        randomUUID(),
      ]),
    ).toMatchObject({ code: '23514', constraint: 'delivery_run_code_format' });
    for (const state of ['DRAFT', 'CANCELLED']) {
      expect(
        await refusal(insert, [
          randomUUID(),
          codeOf('DR'),
          HUB_A,
          state,
          riderOne,
          new Date(),
          new Date(),
          randomUUID(),
        ]),
      ).toMatchObject({ code: '23514', constraint: 'delivery_run_dispatch_facts' });
    }
    expect(
      await refusal(insert, [
        randomUUID(),
        codeOf('DR'),
        HUB_A,
        'DISPATCHED',
        null,
        null,
        new Date(),
        randomUUID(),
      ]),
    ).toMatchObject({ code: '23514', constraint: 'delivery_run_dispatch_facts' });
    expect(
      await refusal(insert, [
        randomUUID(),
        codeOf('DR'),
        HUB_A,
        'DRAFT',
        riderOne,
        null,
        null,
        randomUUID(),
      ]),
    ).toMatchObject({ code: '23514', constraint: 'delivery_run_assignment_pair' });
    await routes.admin.query(`reset session_replication_role`);
  });
});

describe('nothing changes state yet, for any writer (each move arrives with its operation)', () => {
  // Break caught: a move of a run, a stop or a confirmation that no operation makes yet, which a later grant would expose at once.
  it('refuses every move of a run, a stop and a confirmation, and every change of their identity', async () => {
    const order = await fixtureOrder();
    const runId = await run({ rider: riderOne });
    const stopId = await stop(runId, order, 1);
    const confirmation = await confirmationFor(order);

    expect(
      await refusal(
        `update delivery_run set state = 'DISPATCHED', dispatched_at = now() where id = $1`,
        [runId],
      ),
    ).toMatchObject({
      code: '23514',
      // Since task D2 (migration 0213) a run is dispatched, and only by the receipt of its approved load: the guard says so.
      message:
        'a delivery run is dispatched by the receipt of its approved load and by nothing else',
    });
    expect(
      await refusal(`update delivery_run set code = $2 where id = $1`, [runId, codeOf('DR')]),
    ).toMatchObject({
      code: '23514',
      message: 'a delivery run keeps its identity, its hub and its service date',
    });
    expect(
      await refusal(`update delivery_stop set state = 'ARRIVED' where id = $1`, [stopId]),
    ).toMatchObject({
      code: '23514',
      message:
        'a delivery stop does not change its state yet: each move arrives with the operation that makes it',
    });
    // The one move built (task C2) keeps its rule: a stop is skipped only with the release of its claim.
    expect(
      await refusal(
        `update delivery_stop set state = 'SKIPPED', skip_snapshot = '{}' where id = $1`,
        [stopId],
      ),
    ).toMatchObject({
      code: '23514',
      message: 'a delivery stop taken off releases its claim in the same change',
    });
    expect(
      await refusal(`update delivery_stop set order_id = $2 where id = $1`, [
        stopId,
        await fixtureOrder(),
      ]),
    ).toMatchObject({
      code: '23514',
      message: 'a delivery stop keeps its run, its order and its hub',
    });
    // Since task B1 (migration 0194) a confirmation moves, but only with a call of its own transaction (recipient-calls.db.test.ts proves the moves).
    expect(
      await refusal(`update recipient_confirmation set state = 'CONFIRMED' where id = $1`, [
        confirmation,
      ]),
    ).toMatchObject({
      code: '23514',
      message:
        'a recipient confirmation moves only with the call that moves it, recorded in the same transaction',
    });
    expect(
      await refusal(`update recipient_confirmation set order_id = $2 where id = $1`, [
        confirmation,
        await fixtureOrder(),
      ]),
    ).toMatchObject({
      code: '23514',
      message: 'a recipient confirmation keeps its order and its hub',
    });
  });

  // Break caught: a version a writer sets, or one that stands still when the row changed, which would let a stale read pass its If-Match.
  it('moves the version of a run, a stop and a confirmation with every change, whatever the update says', async () => {
    const order = await fixtureOrder();
    const runId = await run();
    const stopId = await stop(runId, order, 1);
    const confirmation = await confirmationFor(order);

    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now(), version = 41 where id = $1`,
      [runId, riderOne],
    );
    // Since task B1 (migration 0194) the landmark of a confirmation changes only with a call of the same transaction, and a stop carries its
    // order's: so the call, the confirmation and the stop are written together.
    await routes.admin.query('begin');
    try {
      await attempt(order);
      await routes.admin.query(
        `update recipient_confirmation set state = 'ATTEMPTED_NO_ANSWER', refined_location_note = 'Blue gate', version = 41 where id = $1`,
        [confirmation],
      );
      await routes.admin.query(
        `update delivery_stop set refined_location_note = 'Blue gate', version = 41 where id = $1`,
        [stopId],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    await routes.admin.query(`update recipient_confirmation set version = 41 where id = $1`, [
      confirmation,
    ]);

    const versions = await routes.rows<{ table: string; version: number }>(
      `select 'run' as table, version from delivery_run where id = $1
       union all select 'stop', version from delivery_stop where id = $2
       union all select 'confirmation', version from recipient_confirmation where id = $3`,
      [runId, stopId, confirmation],
    );
    expect(versions).toEqual([
      { table: 'run', version: 2 },
      { table: 'stop', version: 2 },
      { table: 'confirmation', version: 2 },
    ]);
  });
});

describe('a contact attempt is a record of what happened (section 24.2, MSC-DEC-409)', () => {
  // Break caught: an attempt that a writer edits or removes after the call, which would rewrite the history a dispute reads.
  it('is never changed or removed, and its moment is the database’s', async () => {
    const order = await fixtureOrder();
    await confirmationFor(order);
    const id = await attempt(order, { performedAt: '2020-01-01T00:00:00Z' });

    const [row] = await routes.rows<{ late: boolean }>(
      `select performed_at > now() - interval '1 minute' as late from recipient_contact_attempt where id = $1`,
      [id],
    );
    expect(row).toEqual({ late: true });
    for (const text of [
      `update recipient_contact_attempt set note = 'later' where id = $1`,
      `delete from recipient_contact_attempt where id = $1`,
    ]) {
      expect(await refusal(text, [id])).toMatchObject({
        code: '23514',
        message:
          'a recipient contact attempt is a record of what happened, and is never changed or removed',
      });
    }
  });

  // Break caught: a failed call with no reason, a reason on a call that reached the person, or a reason of another checkpoint, another domain or other words.
  it('carries a reason exactly when the call failed: an active recipient-contact reason of its checkpoint, worded as the catalogue words it', async () => {
    const order = await fixtureOrder();
    await confirmationFor(order);

    expect(await refusal(attemptText, attemptValues(order, { reason: null }))).toMatchObject({
      code: '23514',
      constraint: 'recipient_contact_attempt_reason_on_unreachable',
    });
    expect(
      await refusal(
        attemptText,
        attemptValues(order, {
          outcome: 'SUCCESSFUL',
          preDispatch: 'confirmed',
          reason: NO_ANSWER,
        }),
      ),
    ).toMatchObject({ code: '23514', constraint: 'recipient_contact_attempt_reason_facts' });
    expect(
      await refusal(
        attemptText,
        attemptValues(order, { outcome: 'UNSUCCESSFUL', preDispatch: 'confirmed', reason: null }),
      ),
    ).toMatchObject({ code: '23514', constraint: 'recipient_contact_attempt_outcome_agrees' });
    expect(
      await refusal(
        attemptText,
        attemptValues(order, {
          reason: {
            reason_code: 'RECIPIENT_NOT_AT_LOCATION',
            label: 'Recipient not at location',
            attribution: 'CUSTOMER',
          },
        }),
      ),
    ).toMatchObject({ code: '23514', detail: 'reason=REASON_NOT_VALID_FOR_CHECKPOINT' });
    expect(
      await refusal(
        attemptText,
        attemptValues(order, {
          reason: { reason_code: 'VENDOR_NOT_AT_LOCATION', label: 'x', attribution: 'CUSTOMER' },
        }),
      ),
    ).toMatchObject({ code: '23514', detail: 'reason=REASON_NOT_ACTIVE' });
    expect(
      await refusal(
        attemptText,
        attemptValues(order, { reason: { ...NO_ANSWER, label: 'Nobody picked up' } }),
      ),
    ).toMatchObject({ code: '23514', detail: 'reason=VALIDATION_FAILED' });
    const declined = {
      reason_code: 'RECIPIENT_DECLINED',
      label: 'Recipient declined',
      attribution: 'CUSTOMER',
    };
    expect(
      await refusal(attemptText, attemptValues(order, { reason: declined, note: '   ' })),
    ).toMatchObject({ code: '23514', detail: 'reason=REASON_REQUIRED' });

    await attempt(order);
    await attempt(order, { reason: declined, note: 'Says she ordered nothing' });
    await attempt(order, { outcome: 'SUCCESSFUL', preDispatch: 'confirmed', reason: null });
    await attempt(order, {
      checkpoint: 'DOORSTEP',
      preDispatch: null,
      reason: {
        reason_code: 'RECIPIENT_NOT_AT_LOCATION',
        label: 'Recipient not at location',
        attribution: 'CUSTOMER',
      },
    });
  });

  // Break caught: an attempt for an order with no confirmation record, or of another hub than its order's.
  it('belongs to its order’s confirmation and to its order’s hub', async () => {
    const lone = await fixtureOrder();
    expect(await refusal(attemptText, attemptValues(lone, {}))).toMatchObject({
      code: '23503',
      constraint: 'recipient_contact_attempt_confirmation_fkey',
    });
    const order = await fixtureOrder(HUB_A);
    await confirmationFor(order);
    expect(await refusal(attemptText, attemptValues(order, { hub: HUB_B }))).toMatchObject({
      code: '23503',
      constraint: 'recipient_contact_attempt_order_fkey',
    });
  });
});

describe('the reasons a rider may give for a call (the attempt’s guard reads the catalogue as the writer reads it)', () => {
  const read = async (context: SecurityContext): Promise<{ code: string; domain: string }[]> =>
    (await routes.built.service.transactionWithContext(
      context,
      async (tx) =>
        (await tx.execute(sql.raw(`select code, domain from reason_code order by code`))).rows,
    )) as { code: string; domain: string }[];

  // Break caught: a rider who records a call and cannot read the reason it chose (its attempt refused as REASON_NOT_ACTIVE), or who reads
  // another domain's reasons under that key, or the reasons under a key it does not record calls with.
  it('lets a rider read the recipient-contact reasons under the key it records a call with, and no other reason', async () => {
    const recording = await read(rider(riderOne, 'dispatch.recipient_confirmation.work'));
    expect([...new Set(recording.map((row) => row.domain))]).toEqual(['RECIPIENT_CONTACT']);
    expect(recording.map((row) => row.code)).toEqual(
      expect.arrayContaining([
        'CONTACT_NOT_POSSIBLE_MELARC',
        'NOT_REACHABLE',
        'NO_ANSWER',
        'NUMBER_INCORRECT',
        'PHONE_SWITCHED_OFF',
        'RECIPIENT_DECLINED',
        'RECIPIENT_NOT_AT_LOCATION',
        'WENT_TO_VOICEMAIL',
      ]),
    );
    expect(await read(rider(riderOne, 'dispatch.read'))).toEqual([]);
  });
});

describe('who reads what (data-scope-registry.md: the Product Owner’s ruling A of 6 December 2026)', () => {
  // One world for the reads: a draft of hub A assigned to rider one with three orders, one dispatched run of hub A, and an order of hub B.
  let draft: string;
  let dispatched: string;
  let orders: {
    readonly one: string;
    readonly two: string;
    readonly three: string;
    readonly late: string;
    readonly b: string;
  };
  let stops: {
    readonly one: string;
    readonly two: string;
    readonly three: string;
    readonly late: string;
  };
  let confirmations: Record<'one' | 'two' | 'three' | 'late' | 'b', string>;
  let attempts: { readonly one: string; readonly b: string };

  beforeAll(async () => {
    orders = {
      one: await fixtureOrder(),
      two: await fixtureOrder(),
      three: await fixtureOrder(),
      late: await fixtureOrder(),
      b: await fixtureOrder(HUB_B),
    };
    confirmations = {
      one: await confirmationFor(orders.one),
      two: await confirmationFor(orders.two),
      three: await confirmationFor(orders.three),
      late: await confirmationFor(orders.late),
      b: await confirmationFor(orders.b, HUB_B),
    };
    draft = await run({ rider: riderOne, released: true });
    dispatched = await run({ rider: riderOne });
    stops = {
      one: await stop(draft, orders.one, 1),
      two: await stop(draft, orders.two, 2),
      three: await stop(draft, orders.three, 3),
      late: await stop(dispatched, orders.late, 1),
    };
    await dispatch(dispatched);
    attempts = { one: await attempt(orders.one), b: await attempt(orders.b, { hub: HUB_B }) };
  });

  const ofRuns = `select id from delivery_run where id in`;
  const runsOf = (): string => `${ofRuns} ('${draft}', '${dispatched}')`;
  const stopsText = (): string =>
    `select id from delivery_stop where id in ('${stops.one}', '${stops.two}', '${stops.three}', '${stops.late}')`;
  const confirmationsText = (): string =>
    `select id from recipient_confirmation where id in (${Object.values(confirmations)
      .map((id) => `'${id}'`)
      .join(', ')})`;
  const attemptsText = (): string =>
    `select id from recipient_contact_attempt where id in ('${attempts.one}', '${attempts.b}')`;

  // Break caught: a staff read beyond the hubs of the grant, or under a key of another domain.
  it('lets staff read the rows of the hubs of the grant under a key of the dispatch domain, and nothing under another domain', async () => {
    const hubA = staff('dispatch.read');
    expect(await idsAs(hubA, runsOf())).toEqual(sorted(draft, dispatched));
    expect(await idsAs(hubA, stopsText())).toEqual(
      sorted(stops.one, stops.two, stops.three, stops.late),
    );
    expect(await idsAs(hubA, confirmationsText())).toEqual(
      sorted(confirmations.one, confirmations.two, confirmations.three, confirmations.late),
    );
    expect(await idsAs(hubA, attemptsText())).toEqual([attempts.one]);
    expect(await idsAs(staff('dispatch.read', [HUB_B]), confirmationsText())).toEqual([
      confirmations.b,
    ]);
    expect(
      await idsAs(staff('dispatch.recipient_confirmation.work', 'ALL'), attemptsText()),
    ).toEqual(sorted(attempts.one, attempts.b));
    for (const text of [runsOf(), stopsText(), confirmationsText(), attemptsText()]) {
      expect(await idsAs(staff('pickup.read'), text)).toEqual([]);
    }
  });

  // Break caught: a draft shown to its rider, the calls of a draft hidden from it, or another rider's calls shown.
  it('lets a rider read a run once it is dispatched to it, and the calls of a run assigned to it, a draft included, never the draft itself', async () => {
    const one = rider(riderOne);
    expect(await idsAs(one, runsOf())).toEqual([dispatched]);
    expect(await idsAs(one, stopsText())).toEqual([stops.late]);
    expect(await idsAs(one, confirmationsText())).toEqual(
      sorted(confirmations.one, confirmations.two, confirmations.three, confirmations.late),
    );
    expect(await idsAs(one, attemptsText())).toEqual([attempts.one]);
    expect(
      await idsAs(rider(riderOne, 'dispatch.recipient_confirmation.work'), confirmationsText()),
    ).toEqual(
      sorted(confirmations.one, confirmations.two, confirmations.three, confirmations.late),
    );

    const two = rider(riderTwo);
    for (const text of [runsOf(), stopsText(), confirmationsText(), attemptsText()]) {
      expect(await idsAs(two, text)).toEqual([]);
      expect(await idsAs(rider(riderOne, 'pickup.read'), text)).toEqual([]);
      expect(await idsAs(vendor(), text)).toEqual([]);
    }
  });

  // Break caught: a call that stays with the rider after its stop is taken off or its run is given to another rider.
  it('takes a call from the rider when its stop is released, and the calls of a run from a rider who is replaced, at once', async () => {
    await routes.admin.query(`update delivery_stop set released_at = now() where id = $1`, [
      stops.one,
    ]);
    expect(await idsAs(rider(riderOne), confirmationsText())).toEqual(
      sorted(confirmations.two, confirmations.three, confirmations.late),
    );

    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [draft, riderTwo],
    );
    expect(await idsAs(rider(riderOne), confirmationsText())).toEqual([confirmations.late]);
    expect(await idsAs(rider(riderTwo), confirmationsText())).toEqual(
      sorted(confirmations.two, confirmations.three),
    );
    expect(await idsAs(rider(riderTwo), runsOf())).toEqual([]);
  });

  // Break caught: the rider's helper answering for another principal than the rider whose calls it judges.
  it('answers the rider’s question for a rider alone', async () => {
    const asked = `select melarc.rider_holds_call('${orders.late}') as held`;
    const answer = async (context: SecurityContext): Promise<unknown> =>
      (
        await routes.built.service.transactionWithContext(
          context,
          async (tx) => (await tx.execute(sql.raw(asked))).rows,
        )
      )[0];
    expect(await answer(rider(riderOne))).toEqual({ held: true });
    expect(await answer(rider(riderTwo))).toEqual({ held: false });
    expect(await answer(staff('dispatch.read', 'ALL'))).toEqual({ held: false });
  });
});
