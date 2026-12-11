import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { insertAdHocSender } from './support/pickups.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * The record of a block on an ad-hoc sender (SLICE-008, D-08-09; the Product Owner's approval of the design on 9 December 2026; migrations 0189 and 0190; domain-model.md section 6.9, data-scope-registry.md,
 * security-test-matrix.md family R) against a real PostgreSQL, as the API's login (`melarc_api_runtime`) in a STAFF context whose authorization key is the key of the act, and as the cluster administrator where a
 * rule is held for every writer. The claims:
 *
 * - **Reach is a discriminator, never an inference** (`GBT-R7`, `GBT-R8`): a block is `HUB_LOCAL` with its hub or `PLATFORM_WIDE` with none, a missing or unknown scope is refused, and the tier of the maker fixes the
 *   scope (a Senior Ops blocks one hub, a Platform Admin the platform): no writer, the owner included, can write the other pairing.
 * - **The key, the grant and the maker.** `vendor.sender_block.create` writes a block under the caller's own name, a `HUB_LOCAL` one in a hub of the grant and a `PLATFORM_WIDE` one at every hub, and nothing else does.
 * - **Read follows reach.** A `HUB_LOCAL` block is read by the staff of its hub and by an all-hub reader, a `PLATFORM_WIDE` one by any staff reader of vendors, and nobody else reads one.
 * - **The lift** is a staff act under `vendor.sender_block.lift` that writes the four lift columns once and nothing else; a block a Platform Admin made is lifted by one alone; a lifted block is final and is never deleted.
 * - **One block is active for a reach at a time**, and the booking's question (`melarc.ad_hoc_sender_booking_block_open`) answers one boolean for a sender in a hub, to the booking's key alone.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';
const CREATE = 'vendor.sender_block.create';
const LIFT = 'vendor.sender_block.lift';
const BOOK = 'pickup.request.create';
const REASON = 'Collected goods from three vendors and sold them on';

let database: TestDatabase;
let admin: pg.Client;
let built: BuiltService;

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  await admin.query(`insert into hub (id, name) values ($1, 'Kumasi')`, [HUB_B]);
  built = buildService(database, { poolMax: 3 });
});

afterAll(async () => {
  await admin.end();
  await built.close();
  await database.drop();
});

/** A staff member's context for the operation whose key is given, as the guard builds it from the grant that authorizes it. */
function acting(
  key: string,
  hubs: readonly string[] | 'ALL' = [HUB_A],
  principalId: string = randomUUID(),
): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId,
    surface: 'OPS_PORTAL',
    correlationId: 'ad-hoc-sender-block-write-path-test',
    hubScopeMode: hubs === 'ALL' ? 'ALL' : 'SET',
    authorizedHubIds: hubs === 'ALL' ? [] : hubs,
    authorizationKey: key,
  };
}

/** A vendor's and a rider's context for the key given: neither is staff, and no policy of the block names either. */
const vendorContext = (key: string): SecurityContext => ({
  principalType: 'VENDOR',
  principalId: randomUUID(),
  surface: 'VENDOR_PWA',
  correlationId: 'ad-hoc-sender-block-write-path-test',
  authorizationKey: key,
  vendorOrganizationId: randomUUID(),
});
const riderContext = (key: string): SecurityContext => ({
  principalType: 'RIDER',
  principalId: randomUUID(),
  surface: 'RIDER_ANDROID',
  correlationId: 'ad-hoc-sender-block-write-path-test',
  authorizationKey: key,
  riderId: randomUUID(),
});

type Work = Parameters<BuiltService['service']['transactionWithContext']>[1];
type Tx = Parameters<Work>[0];

/** The SQLSTATE and constraint the server refused the work with, or `undefined` when it did not refuse. */
async function refusal(
  context: SecurityContext,
  work: Work,
): Promise<{ readonly code: string; readonly constraint: string | undefined } | undefined> {
  try {
    await built.service.transactionWithContext(context, work);
    return undefined;
  } catch (error) {
    const failure = serverErrorIn(error);
    if (failure?.code === undefined) throw error;
    return { code: failure.code, constraint: failure.constraint };
  }
}

/** The number of rows the statement changed under the context (a row the policies hide is not changed, and is no error). */
async function changed(
  context: SecurityContext,
  statement: ReturnType<typeof sql>,
): Promise<number> {
  let rows = -1;
  await built.service.transactionWithContext(context, async (tx) => {
    const result = await tx.execute(statement);
    rows = result.rowCount ?? -1;
  });
  return rows;
}

/** The ids of the blocks of one sender that the context reads, in no order. */
async function readable(context: SecurityContext, who: string): Promise<string[]> {
  let ids: string[] = [];
  await built.service.transactionWithContext(context, async (tx) => {
    const result = await tx.execute(
      sql`select id from ad_hoc_sender_block where ad_hoc_sender_id = ${who}::uuid`,
    );
    ids = (result.rows as { id: string }[]).map((row) => row.id).toSorted();
  });
  return ids;
}

interface Made {
  readonly scope: 'HUB_LOCAL' | 'PLATFORM_WIDE';
  readonly hub: string | null;
  readonly tier: 'S' | 'P';
}
const LOCAL: Made = { scope: 'HUB_LOCAL', hub: HUB_A, tier: 'S' };
const PLATFORM: Made = { scope: 'PLATFORM_WIDE', hub: null, tier: 'P' };

/** A block written as the cluster administrator (no policy applies; the table's own rules do), for a sender: returns its id. */
async function block(sender: string, made: Made = LOCAL): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
     values ($1, $2, $3, $4, 'SUSPECTED_FRAUD_OR_ABUSE', $5, $6, $7)`,
    [id, sender, made.scope, made.hub, REASON, randomUUID(), made.tier],
  );
  return id;
}

/** The same block as the API's login writes it, in a context: the statement of the act. */
function insertAs(sender: string, made: Made, principal: string, id: string = randomUUID()) {
  return sql`
    insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
    values (${id}::uuid, ${sender}::uuid, ${made.scope}, ${made.hub}::uuid, 'SUSPECTED_FRAUD_OR_ABUSE', ${REASON}, ${principal}::uuid, ${made.tier})`;
}

const liftAs = (id: string, principal: string, tier: 'S' | 'P') => sql`
  update ad_hoc_sender_block
     set lifted_by = ${principal}::uuid, lifted_tier = ${tier}, lifted_at = clock_timestamp(), lift_reason = 'Apologised and paid'
   where id = ${id}::uuid`;

const sender = async (): Promise<string> => (await insertAdHocSender(admin)).id;

describe('reach is a discriminator, never an inference (GBT-R7, GBT-R8)', () => {
  // Break caught: a hub-local block with no hub, which would read as a ban everywhere, or a platform-wide one that names a hub; written by no one, the owner included.
  it('pairs a hub-local block with its hub and a platform-wide one with none', async () => {
    const who = await sender();
    await expect(
      admin.query(
        `insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
         values ($1, $2, 'HUB_LOCAL', null, 'SUSPECTED_FRAUD_OR_ABUSE', 'x', $3, 'S')`,
        [randomUUID(), who, randomUUID()],
      ),
    ).rejects.toMatchObject({ constraint: 'ad_hoc_sender_block_scope_hub' });
    await expect(
      admin.query(
        `insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
         values ($1, $2, 'PLATFORM_WIDE', $3, 'SUSPECTED_FRAUD_OR_ABUSE', 'x', $4, 'P')`,
        [randomUUID(), who, HUB_A, randomUUID()],
      ),
    ).rejects.toMatchObject({ constraint: 'ad_hoc_sender_block_scope_hub' });
  });

  // Break caught: a missing scope accepted as the widest reach, or a third value; the closed list of grounds and of tiers.
  it('refuses a missing scope, a scope that is neither, grounds outside the four and a tier outside the two', async () => {
    const who = await sender();
    const insert = (scope: string | null, grounds: string, tier: string) =>
      admin.query(
        `insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
         values ($1, $2, $3, null, $4, 'x', $5, $6)`,
        [randomUUID(), who, scope, grounds, randomUUID(), tier],
      );
    await expect(insert(null, 'SUSPECTED_FRAUD_OR_ABUSE', 'P')).rejects.toMatchObject({
      code: '23502',
    });
    // A third value is refused by every check that names the scope (the first the server reports is the one that sorts first).
    await expect(insert('EVERYWHERE', 'SUSPECTED_FRAUD_OR_ABUSE', 'P')).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insert('PLATFORM_WIDE', 'DISLIKE', 'P')).rejects.toMatchObject({
      constraint: 'ad_hoc_sender_block_grounds_closed',
    });
    await expect(insert('PLATFORM_WIDE', 'SUSPECTED_FRAUD_OR_ABUSE', 'X')).rejects.toMatchObject({
      code: '23514',
    });
  });

  // Break caught (GBT-R4 at the table): a Senior Ops tier writing a platform-wide block, or a Platform Admin tier a hub-local one, by any writer.
  it('lets a Senior Ops tier write a hub-local block and a Platform Admin tier a platform-wide one, and no other pairing', async () => {
    const who = await sender();
    await expect(
      block(who, { scope: 'PLATFORM_WIDE', hub: null, tier: 'S' }),
    ).rejects.toMatchObject({
      constraint: 'ad_hoc_sender_block_scope_by_tier',
    });
    await expect(block(who, { scope: 'HUB_LOCAL', hub: HUB_A, tier: 'P' })).rejects.toMatchObject({
      constraint: 'ad_hoc_sender_block_scope_by_tier',
    });
  });

  // Break caught: a reason that is only blank.
  it('refuses a blank reason', async () => {
    const who = await sender();
    await expect(
      admin.query(
        `insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
         values ($1, $2, 'PLATFORM_WIDE', null, 'SUSPECTED_FRAUD_OR_ABUSE', '   ', $3, 'P')`,
        [randomUUID(), who, randomUUID()],
      ),
    ).rejects.toMatchObject({ constraint: 'ad_hoc_sender_block_reason_not_blank' });
  });
});

describe('the key, the grant and the maker of a block', () => {
  // Break caught: the act's insert refused where it should be allowed (the act would fail for the officers it is for).
  it('lets a Senior Ops write a hub-local block in a hub of its grant, and a Platform Admin a platform-wide one, under their own names', async () => {
    const who = await sender();
    const senior = randomUUID();
    const platform = randomUUID();

    expect(
      await refusal(acting(CREATE, [HUB_A], senior), (tx) =>
        tx.execute(insertAs(who, LOCAL, senior)),
      ),
    ).toBeUndefined();
    expect(
      await refusal(acting(CREATE, 'ALL', platform), (tx) =>
        tx.execute(insertAs(who, PLATFORM, platform)),
      ),
    ).toBeUndefined();
  });

  // Break caught: a hub-local block written for a hub outside the grant, or a platform-wide one written without the grant of every hub, or in another officer's name.
  it('refuses a hub outside the grant, a platform-wide block without every hub, and a block written in another name', async () => {
    const who = await sender();
    const senior = randomUUID();
    const insertion = (made: Made, principal: string) => (tx: Tx) =>
      tx.execute(insertAs(who, made, principal));

    expect(
      (await refusal(acting(CREATE, [HUB_A], senior), insertion({ ...LOCAL, hub: HUB_B }, senior)))
        ?.code,
    ).toBe('42501');
    expect(
      (await refusal(acting(CREATE, [HUB_A], senior), insertion(PLATFORM, senior)))?.code,
    ).toBe('42501');
    expect(
      (await refusal(acting(CREATE, 'ALL', senior), insertion(PLATFORM, randomUUID())))?.code,
    ).toBe('42501');
  });

  // Break caught: a block written under another key (the lift's, the reads', the booking's), or by something that is not staff, or one that is written already lifted.
  it('writes under no other key, for no other principal, and never already lifted', async () => {
    const who = await sender();
    const senior = randomUUID();
    for (const key of [LIFT, 'vendor.read', BOOK, 'vendor.suspension.create']) {
      expect(
        (
          await refusal(acting(key, [HUB_A], senior), (tx) =>
            tx.execute(insertAs(who, LOCAL, senior)),
          )
        )?.code,
        key,
      ).toBe('42501');
    }
    expect(
      (await refusal(vendorContext(CREATE), (tx) => tx.execute(insertAs(who, LOCAL, senior))))
        ?.code,
    ).toBe('42501');
    expect(
      (
        await refusal(acting(CREATE, [HUB_A], senior), (tx) =>
          tx.execute(sql`
            insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier, lifted_by, lifted_tier, lifted_at, lift_reason)
            values (${randomUUID()}::uuid, ${who}::uuid, 'HUB_LOCAL', ${HUB_A}::uuid, 'SUSPECTED_FRAUD_OR_ABUSE', 'x', ${senior}::uuid, 'S', ${senior}::uuid, 'S', clock_timestamp(), 'y')`),
        )
      )?.code,
    ).toBe('42501');
  });
});

describe('read follows reach', () => {
  // Break caught (the registry's R1.1): every block globally readable, which disclosed one hub's grounds and reason to every other hub's staff.
  it('shows a hub-local block to the staff of its hub and to an all-hub reader, a platform-wide one to any staff reader of vendors, and nothing to anyone else', async () => {
    const who = await sender();
    const inA = await block(who, LOCAL);
    const inB = await block(who, { scope: 'HUB_LOCAL', hub: HUB_B, tier: 'S' });
    const everywhere = await block(who, PLATFORM);

    expect(await readable(acting('vendor.read', [HUB_A]), who)).toEqual(
      [inA, everywhere].toSorted(),
    );
    expect(await readable(acting('vendor.read', [HUB_B]), who)).toEqual(
      [inB, everywhere].toSorted(),
    );
    expect(await readable(acting('vendor.read', 'ALL'), who)).toEqual(
      [inA, inB, everywhere].toSorted(),
    );
    // The acts read what they act on, by the same reach.
    expect(await readable(acting(LIFT, [HUB_A]), who)).toEqual([inA, everywhere].toSorted());
    expect(await readable(acting(CREATE, [HUB_B]), who)).toEqual([inB, everywhere].toSorted());
    // No other key reads one, and no other kind of principal does.
    expect(await readable(acting('pickup.read', 'ALL'), who)).toEqual([]);
    expect(await readable(acting(BOOK, 'ALL'), who)).toEqual([]);
    expect(await readable(riderContext('vendor.read'), who)).toEqual([]);
    expect(await readable(vendorContext('vendor.read'), who)).toEqual([]);
  });
});

describe('the lift of a block', () => {
  // Break caught: a lift the policy does not allow where it should be (the act would fail), one in a hub outside the grant, or one made twice.
  it('lifts a hub-local block from its hub once, and no block of another hub, and never a lifted one again', async () => {
    const who = await sender();
    const own = await block(who, LOCAL);
    const foreign = await block(who, { scope: 'HUB_LOCAL', hub: HUB_B, tier: 'S' });
    const lifter = randomUUID();

    expect(await changed(acting(LIFT, [HUB_A], lifter), liftAs(foreign, lifter, 'S'))).toBe(0);
    expect(await changed(acting(LIFT, [HUB_A], lifter), liftAs(own, lifter, 'S'))).toBe(1);
    expect(await changed(acting(LIFT, [HUB_A], lifter), liftAs(own, lifter, 'S'))).toBe(0);
  });

  // Break caught: a block a Platform Admin made lifted by a Senior Ops (the lift is symmetric or higher), at the table, whatever the policy says; a lift in another name or under another key.
  it('lets a Platform Admin alone lift a platform-wide block, and refuses a lift under another key or in another name', async () => {
    const who = await sender();
    const everywhere = await block(who, PLATFORM);
    const senior = randomUUID();
    const platform = randomUUID();

    expect(
      (
        await refusal(acting(LIFT, [HUB_A], senior), (tx) =>
          tx.execute(liftAs(everywhere, senior, 'S')),
        )
      )?.constraint,
    ).toBe('ad_hoc_sender_block_lift_by_tier');
    expect(await changed(acting(CREATE, 'ALL', platform), liftAs(everywhere, platform, 'P'))).toBe(
      0,
    );
    expect(
      (
        await refusal(acting(LIFT, 'ALL', platform), (tx) =>
          tx.execute(liftAs(everywhere, randomUUID(), 'P')),
        )
      )?.code,
    ).toBe('42501');
    expect(await changed(acting(LIFT, 'ALL', platform), liftAs(everywhere, platform, 'P'))).toBe(1);
  });

  // Break caught: the lift's columns whole or absent, and a lifted block altered or deleted afterwards (by the login's grants, the table's guard and the absence of a delete).
  it('writes the four lift columns and no other column, holds a block as it was made for every writer, and is never deleted', async () => {
    const who = await sender();
    const own = await block(who, LOCAL);
    const lifter = randomUUID();

    for (const statement of [
      sql`update ad_hoc_sender_block set reason = 'Changed' where id = ${own}::uuid`,
      sql`update ad_hoc_sender_block set scope = 'PLATFORM_WIDE', hub_id = null where id = ${own}::uuid`,
      sql`delete from ad_hoc_sender_block where id = ${own}::uuid`,
    ]) {
      expect(
        (await refusal(acting(LIFT, [HUB_A], lifter), (tx) => tx.execute(statement)))?.code,
      ).toBe('42501');
    }
    // The owner of the table is held to the same record: the made columns do not move, and a lift is final.
    await expect(
      admin.query(`update ad_hoc_sender_block set reason = 'Changed' where id = $1`, [own]),
    ).rejects.toMatchObject({ constraint: 'ad_hoc_sender_block_kept' });
    expect(await changed(acting(LIFT, [HUB_A], lifter), liftAs(own, lifter, 'S'))).toBe(1);
    await expect(
      admin.query(`update ad_hoc_sender_block set lift_reason = 'Again' where id = $1`, [own]),
    ).rejects.toMatchObject({ constraint: 'ad_hoc_sender_block_kept' });
    // The lift is whole: who, which tier, when and why come together.
    const open = await block(await sender(), LOCAL);
    await expect(
      admin.query(`update ad_hoc_sender_block set lifted_at = clock_timestamp() where id = $1`, [
        open,
      ]),
    ).rejects.toMatchObject({ constraint: 'ad_hoc_sender_block_lift_whole' });
  });
});

describe('one block is active for a reach', () => {
  // Break caught: two active blocks of one reach (two lifts then needed to let the sender book again), or a second reach refused.
  it('allows one active block for a hub and one for the platform, and another once the first is lifted', async () => {
    const who = await sender();
    const first = await block(who, LOCAL);
    await expect(block(who, LOCAL)).rejects.toMatchObject({
      constraint: 'ad_hoc_sender_block_one_active_local',
    });
    await block(who, { scope: 'HUB_LOCAL', hub: HUB_B, tier: 'S' });
    await block(who, PLATFORM);
    await expect(block(who, PLATFORM)).rejects.toMatchObject({
      constraint: 'ad_hoc_sender_block_one_active_platform',
    });
    await admin.query(
      `update ad_hoc_sender_block set lifted_by = $2, lifted_tier = 'S', lifted_at = clock_timestamp(), lift_reason = 'Settled' where id = $1`,
      [first, randomUUID()],
    );
    await block(who, LOCAL);
  });
});

describe('the booking asks whether a sender may book in a hub', () => {
  const asks = async (context: SecurityContext, who: string, hub: string | null) => {
    let answer: boolean | null | undefined;
    await built.service.transactionWithContext(context, async (tx) => {
      const result = await tx.execute(
        sql`select melarc.ad_hoc_sender_booking_block_open(${who}::uuid, ${hub}::uuid) as open`,
      );
      answer = (result.rows[0] as { open: boolean | null }).open;
    });
    return answer;
  };

  // Break caught (GBT-R2, GBT-R3, GBT-R6 at the table): a hub-local block that stops another hub, a platform-wide one that stops none, a lifted block that still stops, a block that is not asked for.
  it('says a block stops the booking in its hub, a platform-wide one in every hub, and a lifted one in none', async () => {
    const quiet = await sender();
    const local = await sender();
    const everywhere = await sender();
    const lifted = await sender();
    await block(local, LOCAL);
    await block(everywhere, PLATFORM);
    const gone = await block(lifted, LOCAL);
    await admin.query(
      `update ad_hoc_sender_block set lifted_by = $2, lifted_tier = 'S', lifted_at = clock_timestamp(), lift_reason = 'Settled' where id = $1`,
      [gone, randomUUID()],
    );
    const booking = acting(BOOK, [HUB_A, HUB_B]);

    expect(await asks(booking, quiet, HUB_A)).toBe(false);
    expect(await asks(booking, local, HUB_A)).toBe(true);
    expect(await asks(booking, local, HUB_B)).toBe(false);
    expect(await asks(booking, everywhere, HUB_A)).toBe(true);
    expect(await asks(booking, everywhere, HUB_B)).toBe(true);
    expect(await asks(booking, lifted, HUB_A)).toBe(false);
    expect(await asks(booking, null as never, HUB_A)).toBeNull();
    // A hub the grant does not reach is not asked about, whatever blocks it holds.
    await block(local, { scope: 'HUB_LOCAL', hub: HUB_B, tier: 'S' });
    expect(await asks(acting(BOOK, [HUB_A]), local, HUB_B)).toBeNull();
    expect(await asks(acting(BOOK, 'ALL'), local, HUB_B)).toBe(true);
  });

  // Break caught: the answer given to whoever asks (a vendor, a rider, an officer reading under another key), which would tell a hub's officer of a block they may not read.
  it('answers the key that books and no other, and no principal that is not staff', async () => {
    const who = await sender();
    await block(who, LOCAL);

    for (const key of ['vendor.read', 'pickup.read', LIFT, CREATE]) {
      expect(
        (
          await refusal(acting(key, 'ALL'), (tx) =>
            tx.execute(
              sql`select melarc.ad_hoc_sender_booking_block_open(${who}::uuid, ${HUB_A}::uuid)`,
            ),
          )
        )?.code,
        key,
      ).toBe('42501');
    }
    expect(
      (
        await refusal(riderContext(BOOK), (tx) =>
          tx.execute(
            sql`select melarc.ad_hoc_sender_booking_block_open(${who}::uuid, ${HUB_A}::uuid)`,
          ),
        )
      )?.code,
    ).toBe('42501');
  });
});
