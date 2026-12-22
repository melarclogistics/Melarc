import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { builtBefore, type Built } from './support/history-before.js';
import { HUB_A } from './support/rls-fixture.js';

/**
 * The upgrade to migration 0229 (SLICE-002, the Batch 6 review repairs): a database at 0228 holding a granted extension and an agreement of before takes it, keeps them as they were (their new facts unknown,
 * never invented) and gets the holding clock's one row and the new clock.
 */
let built: Built;
const order = randomUUID();

beforeAll(async () => {
  built = await builtBefore(229);
  await built.admin.query('begin');
  await built.admin.query('set local session_replication_role = replica');
  await built.admin.query(
    `insert into recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval)
     values ($1, $2, 'Away', 'Agreed', $3, now(), date '2027-01-01', date '2027-01-08', false)`,
    [order, HUB_A, randomUUID()],
  );
  await built.admin.query(
    `insert into recipient_agreement (id, order_id, responsible_hub_id, attempt_id, agreed_by, service_date, destination, base_version_id)
     values ($1, $2, $3, $4, 'RECIPIENT', date '2027-01-01', '{"address": "1 Old Street"}'::jsonb, $5)`,
    [randomUUID(), order, HUB_A, randomUUID(), randomUUID()],
  );
  await built.admin.query('commit');
  await runMigrations({ url: built.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });
}, 300_000);

afterAll(async () => {
  await built.done();
});

const one = async <T extends object>(text: string): Promise<T | undefined> =>
  (await built.admin.query<T>(text)).rows[0];

describe('the upgrade to 0229', () => {
  // Break caught: a migration that rewrites what was granted or agreed before, or invents the facts it did not record.
  it('keeps an earlier grant and agreement as they were', async () => {
    expect(
      await one(
        `select original_deadline::text as deadline, expires_on::text as expires, date_relief, delivery_date_limit from recipient_hold_extension`,
      ),
    ).toEqual({
      deadline: '2027-01-01',
      expires: '2027-01-08',
      date_relief: null,
      delivery_date_limit: null,
    });
    expect(
      await one(`select recipient_amount_minor, amount_in_force_minor from recipient_agreement`),
    ).toEqual({
      recipient_amount_minor: null,
      amount_in_force_minor: null,
    });
  });

  // Break caught: the old clock left callable beside the new one, or the clock starting without its place.
  it('gives the clock its one row and replaces the old one', async () => {
    expect(
      await one(`select id, after_order_id, retry_order_ids from recipient_hold_clock`),
    ).toEqual({
      id: 1,
      after_order_id: null,
      retry_order_ids: [],
    });
    expect(
      (
        await built.admin.query<{ args: string }>(
          `select pg_get_function_identity_arguments(p.oid) as args from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'melarc' and p.proname = 'hold_clock_run'`,
        )
      ).rows,
    ).toEqual([{ args: 'p_limit integer' }]);
  });
});

/**
 * The upgrade from 0229 (the second review of Batch 6): a database holding a refused parcel that an extension had already returned to an ordinary call takes 0230, and nothing lets that call confirm it.
 */
describe('the upgrade from 0229 to 0230', () => {
  let earlier: Built;
  const parcel = randomUUID();

  beforeAll(async () => {
    earlier = await builtBefore(230);
    await earlier.admin.query('begin');
    await earlier.admin.query('set local session_replication_role = replica');
    await earlier.admin.query(
      `insert into recipient_confirmation (id, order_id, responsible_hub_id, state) values ($1, $2, $3, 'AWAITING_ATTEMPT')`,
      [randomUUID(), parcel, HUB_A],
    );
    await earlier.admin.query(
      `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome, reason_snapshot,
                                              contact_number_used, contact_version_id)
       values ($1, $2, $3, 'PRE_DISPATCH', 'OPS', $4, 'UNSUCCESSFUL', 'unreachable', '{"reason_code": "RECIPIENT_DECLINED", "attribution": "CUSTOMER"}'::jsonb, '+233240000009', $5)`,
      [randomUUID(), parcel, HUB_A, randomUUID(), randomUUID()],
    );
    await earlier.admin.query('commit');
    await runMigrations({ url: earlier.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });
  }, 300_000);

  afterAll(async () => {
    await earlier.done();
  });

  // Break caught: the upgraded database still letting the call confirm a parcel whose refusal stands.
  it('lets nothing confirm a refused parcel that an extension had returned to a call', async () => {
    await expect(
      earlier.admin.query(
        `update recipient_confirmation set state = 'CONFIRMED' where order_id = $1`,
        [parcel],
      ),
    ).rejects.toThrow('a refusal is lifted');
    expect(
      (await earlier.admin.query(`select melarc.hold_reason_state($1) as state`, [parcel])).rows,
    ).toEqual([{ state: 'REFUSED' }]);
  });
});
