import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { pickupIntake } from './pickup-intake.schema.js';

/**
 * One reopen of a closed intake (SLICE-001, Stage 5, item 2; D-CL9, OB-S1-151; the Product Owner's decisions of 5 and 9 December 2026; permissions.md `hub.intake.reopen`;
 * state-machines.md section 7, `CLOSED → ITEMIZING`): **who reopened it, when by the database's clock, why in words, and the close it undid, kept whole.** The intake's own close facts (`closed_at`,
 * `closed_by`, the parity exception) are written once and cleared by the reopen, so this row is where the original close stays: the first close, and every later one, can be told afterwards. The
 * intake's `reopen_count` is the number of rows here, and the vendor's summary is version `reopen_count + 1`.
 *
 * - **Appended and never changed or removed, for every writer** (the guard of the table, migration `0191`).
 * - **Written only by `melarc.reopen_intake`**, in the transaction that moves the intake back to `ITEMIZING`; the guard of the intake's close facts refuses that move without the row, the row's
 *   `sequence` being the intake's new `reopen_count`, and the close facts it holds being the ones the move clears. The application's login holds `SELECT` alone, for the officers who hold the key.
 * - **Not foreign keys:** `reopened_by` and `closed_by` name staff, the table of another domain (as `closed_by` of the intake does not).
 *
 * This file is the *shape*. The migration adds by hand, in the same change: the owner, `ENABLE` and `FORCE ROW LEVEL SECURITY`, the policies, the grant, the guard and the operation.
 */
export const pickupIntakeReopen = pgTable(
  'pickup_intake_reopen',
  {
    id: uuid('id').primaryKey().notNull(),
    pickupIntakeId: uuid('pickup_intake_id').notNull(),
    /** The intake's hub, carried by the composite key below so that a reopen can never name another hub than its intake's. */
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** 1 for the first reopen of the intake, 2 for the second, and so on. */
    sequence: integer('sequence').notNull(),
    /** The database's moment. */
    reopenedAt: timestamp('reopened_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    /** The officer who reopened it. */
    reopenedBy: uuid('reopened_by').notNull(),
    /** The reason in words: the ledger's screened note, never blank. */
    reason: text('reason').notNull(),
    /** The close that was undone: its moment, its officer and, for a close without parity, the exception and its reason. */
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull(),
    closedBy: uuid('closed_by').notNull(),
    parityExceptionId: uuid('parity_exception_id'),
    parityExceptionNote: text('parity_exception_note'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'pickup_intake_reopen_intake_fkey',
      columns: [table.pickupIntakeId, table.responsibleHubId],
      foreignColumns: [pickupIntake.id, pickupIntake.responsibleHubId],
    }).onDelete('restrict'),
    uniqueIndex('pickup_intake_reopen_sequence_key').on(table.pickupIntakeId, table.sequence),
    check('pickup_intake_reopen_sequence_positive', sql`${table.sequence} >= 1`),
    check('pickup_intake_reopen_reason_not_blank', sql`length(btrim(${table.reason})) > 0`),
    check(
      'pickup_intake_reopen_parity_whole',
      sql`(${table.parityExceptionId} IS NULL) = (${table.parityExceptionNote} IS NULL)`,
    ),
  ],
);
