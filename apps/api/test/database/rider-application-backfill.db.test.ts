import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { RESERVED_SYSTEM_ACTOR_ID } from '../../src/staff/reserved-system-actor.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { builtBefore } from './support/history-before.js';
import { HUB_A } from './support/rls-fixture.js';

/**
 * The upgrade path of the rider application (SLICE-009 Milestone A, S9.5; migration 0157), against a database that held riders **before** the migration, which a clean install proves nothing about. The riders that exist before it
 * are the non-production fixture's alone (no operation made a rider, and the fixture is refused in production): each is `ACTIVE`, and takes the reserved system actor as both its maker and its checker and the moment of the
 * migration as the moment of the decision, **with no `UPDATE` of a table whose rows row-level security forces** (the columns are added with a default that gives the rows their values, and the default is dropped in the same
 * migration, so that every writer after it says who it is). The rule that a phone belongs to one kind of person is held from the migration on, for the writes after it; a pair that already collided is not repaired by it and
 * does not fail it.
 */
const DECISION_COLUMNS =
  'status, created_by, approved_by, decided_at, decision_reason_code, pin_hash';

describe('the riders that exist before the migration of the rider application', () => {
  it('take the reserved system actor as both actors and a moment of decision, keep their status and their PIN, and the writers after the migration must say who they are', async () => {
    const before = await builtBefore(157);
    try {
      const ids = { active: randomUUID(), suspended: randomUUID(), pin: randomUUID() };
      await before.admin.query(
        `insert into rider_identity (id, phone, full_name, status, primary_hub_id) values
           ($1, '+99900000501', 'Fixture Active', 'ACTIVE', $3),
           ($2, '+99900000502', 'Fixture Suspended', 'SUSPENDED', $3)`,
        [ids.active, ids.suspended, HUB_A],
      );
      await before.admin.query(
        `insert into rider_identity (id, phone, full_name, status, primary_hub_id, pin_hash, pin_established_at, credential_generation)
         values ($1, '+99900000503', 'Fixture With PIN', 'ACTIVE', $2, '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$aGFzaA', now(), 1)`,
        [ids.pin, HUB_A],
      );

      await runMigrations({ url: before.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });

      const rows = (
        await before.admin.query<{
          id: string;
          status: string;
          created_by: string;
          approved_by: string;
          decided_at: Date;
          decision_reason_code: string | null;
          pin_hash: string | null;
        }>(`select id, ${DECISION_COLUMNS} from rider_identity order by phone`)
      ).rows;
      expect(rows.map((row) => [row.id, row.status])).toEqual([
        [ids.active, 'ACTIVE'],
        [ids.suspended, 'SUSPENDED'],
        [ids.pin, 'ACTIVE'],
      ]);
      for (const row of rows) {
        expect(row.created_by).toBe(RESERVED_SYSTEM_ACTOR_ID);
        expect(row.approved_by).toBe(RESERVED_SYSTEM_ACTOR_ID);
        expect(row.decided_at).toBeInstanceOf(Date);
        expect(row.decision_reason_code).toBeNull();
      }
      // The PIN a rider had set is as it was.
      expect(rows.find((row) => row.id === ids.pin)?.pin_hash).toBe(
        '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$aGFzaA',
      );

      // The defaults are gone: a writer that does not say who it is, is refused.
      await expect(
        before.admin.query(
          `insert into rider_identity (id, phone, full_name, status, primary_hub_id) values ($1, '+99900000504', 'No Maker', 'ACTIVE', $2)`,
          [randomUUID(), HUB_A],
        ),
      ).rejects.toMatchObject({ code: '23502' });
      for (const column of ['created_by', 'approved_by', 'decided_at']) {
        const [shape] = (
          await before.admin.query<{ column_default: string | null }>(
            `select column_default from information_schema.columns where table_name = 'rider_identity' and column_name = $1`,
            [column],
          )
        ).rows;
        expect(shape?.column_default, column).toBeNull();
      }

      // The number is held by one rider that is not rejected: the index covers every status but the one that releases it.
      const index = (
        await before.admin.query<{ indexdef: string }>(
          `select indexdef from pg_indexes where indexname = 'rider_identity_phone_key'`,
        )
      ).rows[0]?.indexdef;
      expect(index).toMatch(/UNIQUE/);
      expect(index).toMatch(/WHERE .*status.* <> 'REJECTED'/);
    } finally {
      await before.done();
    }
  });

  // Break caught: a migration that fails on a database that already holds a rider and a sender with one number (the rule was written and not built before it), or one that quietly rewrites either.
  it('leaves a rider and a sender that already shared a number as they were, and does not fail', async () => {
    const before = await builtBefore(157);
    try {
      const riderId = randomUUID();
      const senderId = randomUUID();
      await before.admin.query(
        `insert into rider_identity (id, phone, full_name, status, primary_hub_id) values ($1, '+99900000601', 'Shared Number Rider', 'ACTIVE', $2)`,
        [riderId, HUB_A],
      );
      await before.admin.query(
        `insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by) values ($1, 'Shared Number Sender', '+99900000601', '+99900000601', $2)`,
        [senderId, randomUUID()],
      );

      await runMigrations({ url: before.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });

      expect(
        (await before.admin.query(`select id from rider_identity where phone = '+99900000601'`))
          .rows,
      ).toEqual([{ id: riderId }]);
      expect(
        (await before.admin.query(`select id from ad_hoc_sender where phone = '+99900000601'`))
          .rows,
      ).toEqual([{ id: senderId }]);
      // The rule holds from the migration on, for the writes after it: a third holder is refused whichever kind it is.
      await expect(
        before.admin.query(
          `insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by) values ($1, 'Another', '+99900000699', '+99900000699', $2)`,
          [randomUUID(), randomUUID()],
        ),
      ).resolves.toBeDefined();
      await expect(
        before.admin.query(`update rider_identity set phone = '+99900000699' where id = $1`, [
          riderId,
        ]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'identity_phone_one_holder' });
    } finally {
      await before.done();
    }
  });
});
