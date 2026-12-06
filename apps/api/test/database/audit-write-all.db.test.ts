import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PostgresAuditWriter } from '../../src/platform/audit/postgres.audit-writer.adapter.js';
import {
  writesInBatches,
  type AuditEventInput,
} from '../../src/platform/auth/ports/audit-writer.port.js';
import { TransactionRolledBackError } from '../../src/platform/database/database-failures.js';
import { ManualClock } from '../../src/test-support/manual-clock.js';
import { withHandle } from './support/handle.js';
import { observe, type Observer } from './support/observe.js';
import {
  HUB_A,
  PRINCIPAL_1,
  applyContextFixture,
  applyFixture,
  staffContext,
} from './support/rls-fixture.js';
import { buildService, type BuiltService } from './support/service.js';
import { createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * `AuditBatchWriter.writeAll` (SLICE-009, the review of 5 December 2026) against a real PostgreSQL, as `melarc_api_runtime` in a staff context: **many events in one statement for each hundred**, for the act whose events are as many as the rows it changes (a suspension ends every
 * session a person holds, and a staff member's sessions have no cap). The claims: every event is stored **exactly as `write` stores it** (the same columns, the actor, surface and hub of the transaction); **an event that is refused refuses the whole batch and nothing is written**;
 * and an empty batch is nothing. What makes it worth having is measured in the suspension's own tests (`staff-suspension-routes.db.test.ts`: three hundred sessions in one act).
 */
const clock = new ManualClock(new Date('2026-12-05T08:00:00.000Z'));
const writer = new PostgresAuditWriter(clock);

let database: TestDatabase;
let built: BuiltService;
let observer: Observer;

beforeAll(async () => {
  database = await createTestDatabase();
  await applyFixture(database);
  await applyContextFixture(database);
  built = buildService(database);
  observer = await observe(database);
});

afterAll(async () => {
  await observer.close();
  await built.close();
  await database.drop();
});

const ENDED: Omit<AuditEventInput, 'object'> = {
  code: 'auth.session.terminated',
  enhanced: false,
  enhancedBasis: 'ROUTINE_TERMINATION',
  outcome: 'SUCCEEDED',
  responsibleHubId: HUB_A,
  reason: { code: 'SUSPENDED', label: 'The person was suspended' },
  relatedIds: { principal_id: PRINCIPAL_1 },
};
const ended = (id: string): AuditEventInput => ({ ...ENDED, object: { type: 'Session', id } });
const idsOf = (count: number): string[] => Array.from({ length: count }, () => randomUUID());

async function countOf(ids: readonly string[]): Promise<number> {
  const rows = await observer.rows<{ n: string }>(
    `select count(*)::text as n from audit_event where object_id = any($1::uuid[])`,
    [ids],
  );
  return Number(rows[0]?.n ?? 0);
}

describe('writeAll', () => {
  // Break caught: a real writer that cannot write in batches (the act would fall back to a statement for each event and run past the transaction's time), or a double with only `write` taken for one that can.
  it('is what the real writer is, and what a writer with only write is not', () => {
    expect(writesInBatches(writer)).toBe(true);
    expect(writesInBatches({ write: () => Promise.resolve() })).toBe(false);
  });

  // Break caught: a batch that stores more or fewer events than it was given, or that breaks on a batch of more rows than one statement carries.
  it('stores every event of a batch larger than one statement', async () => {
    const ids = idsOf(250);
    await withHandle(built.service, staffContext([HUB_A]), (handle) =>
      writer.writeAll(handle, ids.map(ended)),
    );
    expect(await countOf(ids)).toBe(250);
    const stored = await observer.rows<{ object_id: string }>(
      `select object_id::text from audit_event where object_id = any($1::uuid[])`,
      [ids],
    );
    expect(stored.map((row) => row.object_id).toSorted()).toEqual(ids.toSorted());
  });

  // Break caught: a batch that stores an event differently from the one-by-one writer (another actor, surface, hub, reason or detail), which would make the record of an act depend on how many events it had.
  it('stores an event exactly as write stores it', async () => {
    const [single, batched] = idsOf(2) as [string, string];
    await withHandle(built.service, staffContext([HUB_A]), async (handle) => {
      await writer.write(handle, ended(single));
      await writer.writeAll(handle, [ended(batched)]);
    });
    const shape = (id: string) =>
      observer.rows(
        `select event_code, enhanced, outcome, actor_type, actor_id, actor_bundle, surface_context, device_context, vendor_organization_id, responsible_hub_id,
                object_type, correlation_id, previous_state, resulting_state, reason_code, reason_label, note, approval_id, before_after, related_ids, detail, serialisation_version
           from audit_event where object_id = $1`,
        [id],
      );
    const first = await shape(single);
    expect(first).toHaveLength(1);
    expect(await shape(batched)).toEqual(first);
  });

  // Break caught: an event that is refused written all the same, or the events before it kept (a batch that is half written), or a transaction that can still commit: the batch is refused whole, and the refusal aborts the transaction as one event's does.
  it('refuses the whole batch when one event is refused, and writes nothing', async () => {
    const ids = idsOf(4);
    const batch = [
      ended(ids[0] ?? ''),
      ended(ids[1] ?? ''),
      { ...ended(ids[2] ?? ''), code: 'not.a.code.of.the.catalogue' },
      ended(ids[3] ?? ''),
    ];
    await expect(
      withHandle(built.service, staffContext([HUB_A]), (handle) => writer.writeAll(handle, batch)),
    ).rejects.toThrow();
    expect(await countOf(ids)).toBe(0);
  });

  // Break caught: a refused batch that leaves the transaction healthy, so that a caller that catches the refusal and carries on commits the act with no record of what it did to its sessions: the refusal aborts the transaction, as one refused event's does.
  it('aborts the transaction on a refusal, so that a caller that carries on still cannot commit', async () => {
    const ids = idsOf(2);
    const batch = [
      ended(ids[0] ?? ''),
      { ...ended(ids[1] ?? ''), code: 'not.a.code.of.the.catalogue' },
    ];
    await expect(
      withHandle(built.service, staffContext([HUB_A]), async (handle) => {
        await writer.writeAll(handle, batch).catch(() => undefined);
      }),
    ).rejects.toBeInstanceOf(TransactionRolledBackError);
    expect(await countOf(ids)).toBe(0);
  });

  // Break caught: a statement sent for nothing.
  it('is nothing for an empty batch', async () => {
    await withHandle(built.service, staffContext([HUB_A]), (handle) => writer.writeAll(handle, []));
  });
});
