import { randomUUID } from 'node:crypto';

import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { carryInstants, laterCallTrigger, pastToday } from './support/load-receipts.js';
import { seedReferenceData } from './support/seeded.js';
import { HUB_A, HUB_B } from './support/staff-routes.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * SLICE-002, the close-out of 15 December 2026 (the audit's M2, and R4 section 4.2 decision 4: an approval stands until the end of the operating day).
 * **The end of the hub's operating day is judged by one comparison, asked here of the database with the instant given** (a test never moves the
 * database's clock, so the production comparison takes the instant as an argument and is called with `clock_timestamp()`), against a history of the
 * hub's setting that the test writes with fixed dates: the cutoff is reached at the minute and not before (`>=`), an approval that reached its end is
 * ended for good however the setting is changed afterwards, an extension made before the end is reached extends it, and a hub that has set nothing is
 * judged by the calendar alone.
 */
let database: TestDatabase;
let admin: pg.Client;

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  await admin.query(`insert into hub (id, name) values ($1, 'Kumasi')`, [HUB_B]);
}, 180_000);

afterAll(async () => {
  await admin.end();
  await database.drop();
});

let version = 0;
const setting = async (hub: string, from: string, value: unknown): Promise<void> => {
  version += 1;
  await admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values ($1, $2, 'delivery_operating_day_end', '', $3, $4::jsonb, 'time of day, Africa/Accra', $5::timestamptz, $6)`,
    [randomUUID(), hub, version, JSON.stringify(value), from, randomUUID()],
  );
};

/** Whether the day had ended at the instant, as the production comparison says it (NULL while the hub has set no end). */
const endedAt = async (hub: string, day: string, at: string): Promise<boolean | null> =>
  (
    await admin.query<{ v: boolean | null }>(
      `select melarc.operating_day_ended_at($1, $2::date, $3::timestamptz) as v`,
      [hub, day, at],
    )
  ).rows[0]?.v ?? null;

/** Whether an approval given at `since` had reached the end of its day by `now`, however the setting moved in between. */
const approvalEnded = async (hub: string, day: string, since: string, now: string) =>
  (
    await admin.query<{ v: boolean }>(
      `select melarc.approval_day_ended($1, $2::date, $3::timestamptz, $4::timestamptz) as v`,
      [hub, day, since, now],
    )
  ).rows[0]?.v;

describe('the end of a hub’s operating day', () => {
  // The hub's history, in the order it was written: the hub of Accra ends its day at 18:00 from the start of 2027, and the end is changed on four of the
  // days below. Accra keeps UTC, so an instant of the day is read as the clock of the hub.
  beforeAll(async () => {
    await setting(HUB_A, '2027-01-01T00:00:00Z', '18:00');
    // 10 March: extended to 23:00 at 18:30, after the 18:00 had been reached.
    await setting(HUB_A, '2027-03-10T18:30:00Z', '23:00');
    // 11 March: shortened to 11:00 at 12:00 (a moment already past), and put back to 18:00 at 12:30.
    await setting(HUB_A, '2027-03-11T12:00:00Z', '11:00');
    await setting(HUB_A, '2027-03-11T12:30:00Z', '18:00');
    // 12 March: extended to 23:00, to take effect at 19:00, an hour after 18:00 had passed.
    await setting(HUB_A, '2027-03-12T19:00:00Z', '23:00');
    // 13 March: 18:00 from the start of the day, extended to 20:00 at 17:00, before 18:00 is reached.
    await setting(HUB_A, '2027-03-13T00:00:00Z', '18:00');
    await setting(HUB_A, '2027-03-13T17:00:00Z', '20:00');
  });

  // Break caught: a day that ends a moment early or late, or the equality read as "not yet" (migration 0207 holds the cutoff with >=).
  it('is over at its minute and not a moment before, whichever side of it the instant is', async () => {
    expect(await endedAt(HUB_A, '2027-03-09', '2027-03-09T17:59:59.999999Z')).toBe(false);
    expect(await endedAt(HUB_A, '2027-03-09', '2027-03-09T18:00:00Z')).toBe(true);
    expect(await endedAt(HUB_A, '2027-03-09', '2027-03-09T18:00:00.000001Z')).toBe(true);
    // The setting in force at the instant is the one that counts: before the extension of the 10th it is 18:00.
    expect(await endedAt(HUB_A, '2027-03-10', '2027-03-10T18:29:59.999999Z')).toBe(true);
    expect(await endedAt(HUB_A, '2027-03-10', '2027-03-10T18:30:00Z')).toBe(false);
    expect(await endedAt(HUB_A, '2027-03-10', '2027-03-10T22:59:59.999999Z')).toBe(false);
    expect(await endedAt(HUB_A, '2027-03-10', '2027-03-10T23:00:00Z')).toBe(true);
    // A day that has passed is over whatever the setting was; a day to come is not over.
    expect(await endedAt(HUB_A, '2027-03-01', '2027-03-09T10:00:00Z')).toBe(true);
    expect(await endedAt(HUB_A, '2027-03-20', '2027-03-09T10:00:00Z')).toBe(false);
  });

  // Break caught (the Batch 6 review): a day that ends at 23:59 left open for its last minute, or a worker that runs a quarter of an hour late, past midnight, finding it still open.
  it('ends a 23:59 day at its minute, and a late check the next day finds it ended', async () => {
    const late = '00000000-0000-4000-8000-00000000000d';
    await admin.query(`insert into hub (id, name) values ($1, 'Ho')`, [late]);
    await setting(late, '2027-01-01T00:00:00Z', '23:59');
    expect(await endedAt(late, '2027-03-09', '2027-03-09T23:58:59.999999Z')).toBe(false);
    expect(await endedAt(late, '2027-03-09', '2027-03-09T23:59:00Z')).toBe(true);
    expect(await endedAt(late, '2027-03-09', '2027-03-10T00:14:59Z')).toBe(true);
    expect(await endedAt(late, '2027-03-10', '2027-03-10T00:14:59Z')).toBe(false);
  });

  // Break caught: the function the application calls judging a day by another clock than the database's: yesterday's day is over and tomorrow's is not,
  // for a hub whose end is set, whatever the minute is.
  it('is asked of the database’s clock by the function the application calls', async () => {
    const hub = '00000000-0000-4000-8000-00000000000c';
    await admin.query(`insert into hub (id, name) values ($1, 'Tamale')`, [hub]);
    await setting(hub, '2026-01-01T00:00:00Z', '23:59');
    const asked = await admin.query<{ yesterday: boolean | null; tomorrow: boolean | null }>(
      `select melarc.operating_day_ended($1, ((clock_timestamp() at time zone 'Africa/Accra')::date - 1)) as yesterday,
              melarc.operating_day_ended($1, ((clock_timestamp() at time zone 'Africa/Accra')::date + 1)) as tomorrow`,
      [hub],
    );
    expect(asked.rows[0]).toEqual({ yesterday: true, tomorrow: false });
  });

  // Break caught: an approval ended by the day and given back by a later setting; an extension made before the end not extending it; the instant of the
  // approval ignored.
  it('ends an approval at the end that was in force, for good, and lets an extension made before that end extend it', async () => {
    // 10 March: the 18:00 is reached at 18:00; the extension of 18:30 gives nothing back.
    expect(
      await approvalEnded(
        HUB_A,
        '2027-03-10',
        '2027-03-10T10:00:00Z',
        '2027-03-10T17:59:59.999999Z',
      ),
    ).toBe(false);
    expect(
      await approvalEnded(HUB_A, '2027-03-10', '2027-03-10T10:00:00Z', '2027-03-10T18:00:00Z'),
    ).toBe(true);
    expect(await endedAt(HUB_A, '2027-03-10', '2027-03-10T19:00:00Z')).toBe(false);
    expect(
      await approvalEnded(HUB_A, '2027-03-10', '2027-03-10T10:00:00Z', '2027-03-10T19:00:00Z'),
    ).toBe(true);
    expect(
      await approvalEnded(HUB_A, '2027-03-10', '2027-03-10T10:00:00Z', '2027-03-10T23:30:00Z'),
    ).toBe(true);
    // An approval given after the extension has the extended end.
    expect(
      await approvalEnded(
        HUB_A,
        '2027-03-10',
        '2027-03-10T19:00:00Z',
        '2027-03-10T22:59:59.999999Z',
      ),
    ).toBe(false);
    expect(
      await approvalEnded(HUB_A, '2027-03-10', '2027-03-10T19:00:00Z', '2027-03-10T23:00:00Z'),
    ).toBe(true);
    // 13 March: an extension made before 18:00 is reached extends the approval to 20:00.
    expect(
      await approvalEnded(HUB_A, '2027-03-13', '2027-03-13T10:00:00Z', '2027-03-13T17:59:59Z'),
    ).toBe(false);
    expect(
      await approvalEnded(
        HUB_A,
        '2027-03-13',
        '2027-03-13T10:00:00Z',
        '2027-03-13T19:59:59.999999Z',
      ),
    ).toBe(false);
    expect(
      await approvalEnded(HUB_A, '2027-03-13', '2027-03-13T10:00:00Z', '2027-03-13T20:00:00Z'),
    ).toBe(true);
  });

  // Break caught: an approval ended by a shortened day read as current again after the setting is put back, or a shortening that ends nothing.
  it('ends an approval at once by a day shortened to a moment already past, and does not give it back', async () => {
    expect(
      await approvalEnded(
        HUB_A,
        '2027-03-11',
        '2027-03-11T10:00:00Z',
        '2027-03-11T11:59:59.999999Z',
      ),
    ).toBe(false);
    expect(
      await approvalEnded(HUB_A, '2027-03-11', '2027-03-11T10:00:00Z', '2027-03-11T12:00:00Z'),
    ).toBe(true);
    expect(
      await approvalEnded(HUB_A, '2027-03-11', '2027-03-11T10:00:00Z', '2027-03-11T13:00:00Z'),
    ).toBe(true);
    // The day itself is judged by the setting in force: put back, it is open again for what is asked afresh, and an approval given then is current.
    expect(await endedAt(HUB_A, '2027-03-11', '2027-03-11T13:00:00Z')).toBe(false);
    expect(
      await approvalEnded(HUB_A, '2027-03-11', '2027-03-11T12:30:00Z', '2027-03-11T13:00:00Z'),
    ).toBe(false);
  });

  // Break caught: an extension that takes effect later, after the end was reached, reviving the approval when it comes into force.
  it('does not give an approval back when an extension takes effect after its end was reached', async () => {
    expect(
      await approvalEnded(HUB_A, '2027-03-12', '2027-03-12T10:00:00Z', '2027-03-12T18:30:00Z'),
    ).toBe(true);
    expect(
      await approvalEnded(HUB_A, '2027-03-12', '2027-03-12T10:00:00Z', '2027-03-12T19:30:00Z'),
    ).toBe(true);
    expect(await endedAt(HUB_A, '2027-03-12', '2027-03-12T19:30:00Z')).toBe(false);
    // An approval given while the extension is in force runs to its end.
    expect(
      await approvalEnded(HUB_A, '2027-03-12', '2027-03-12T19:30:00Z', '2027-03-12T22:59:59Z'),
    ).toBe(false);
  });

  // Break caught: a hub that has set nothing judged ended or open by guesswork (no default and no midnight), or an end that is not a time left open.
  it('knows nothing of a hub that has set no end, and is closed by an end that is not a time', async () => {
    expect(await endedAt(HUB_B, '2027-03-10', '2027-03-10T19:00:00Z')).toBeNull();
    expect(
      await approvalEnded(HUB_B, '2027-03-10', '2027-03-10T10:00:00Z', '2027-03-10T23:59:59Z'),
    ).toBe(false);
    await setting(HUB_B, '2027-01-01T00:00:00Z', '25:99');
    await expect(endedAt(HUB_B, '2027-03-10', '2027-03-10T10:00:00Z')).rejects.toMatchObject({
      code: '23514',
      detail: 'reason=SETTING_INVALID',
    });
    expect(
      await approvalEnded(HUB_B, '2027-03-10', '2027-03-10T10:00:00Z', '2027-03-10T10:00:01Z'),
    ).toBe(true);
  });
});

/** A day the carry rule is asked about, and the one before it: fixed, so that the instants below mean the same whenever the test runs. */
const CARRY_DAY = '2027-05-12';
const DAY_BEFORE = '2027-05-11';

/** Two unanswered calls of a parcel (a rider's, then an officer's) at the instants given, and nothing else of it. */
async function twoMisses(day: string, first: string, second: string): Promise<string> {
  const order = randomUUID();
  const version = randomUUID();
  await admin.query('set session_replication_role = replica');
  try {
    await admin.query(
      `insert into recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
       values ($1, $2, $3, 1, '+233240000001', '{"address": "1 Edge Street"}'::jsonb, $4::date, 'BACKFILL')`,
      [version, order, HUB_A, day],
    );
    for (const [actor, reason, at] of [
      ['RIDER', 'NO_ANSWER', first],
      ['OPS', 'NOT_REACHABLE', second],
    ] as const) {
      await admin.query(
        `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome,
                                                reason_snapshot, contact_number_used, contact_version_id, performed_at)
         values ($1, $2, $3, 'PRE_DISPATCH', $4, $5, 'UNSUCCESSFUL', 'unreachable', jsonb_build_object('reason_code', $6::text), '+233240000001', $7, $8::timestamptz)`,
        [randomUUID(), order, HUB_A, actor, randomUUID(), reason, version, at],
      );
    }
  } finally {
    await admin.query('reset session_replication_role');
  }
  return order;
}

const carried = async (first: string, second: string): Promise<boolean> => {
  const order = await twoMisses(CARRY_DAY, first, second);
  const found = await admin.query<{ paths: string[] }>(
    `select paths from melarc.carry_facts_rows(array[$1::uuid], $2::date, 2, 15)`,
    [order, CARRY_DAY],
  );
  return found.rows[0]?.paths.includes('NOBODY_REACHED') ?? false;
};

describe('the fifteen minutes between the two misses a parcel may be carried on (D-02-35)', () => {
  // Break caught: the gap counted by the minute rather than the time, or across midnight. Accra keeps UTC.
  it('counts fifteen minutes and not a second less, from the first minute of the day to the last', async () => {
    expect(await carried(`${CARRY_DAY} 00:00:00+00`, `${CARRY_DAY} 00:15:00+00`)).toBe(true);
    expect(await carried(`${CARRY_DAY} 00:00:00+00`, `${CARRY_DAY} 00:14:59+00`)).toBe(false);
    expect(await carried(`${CARRY_DAY} 23:44:00+00`, `${CARRY_DAY} 23:59:00+00`)).toBe(true);
    expect(await carried(`${CARRY_DAY} 23:44:01+00`, `${CARRY_DAY} 23:59:00+00`)).toBe(false);
  });

  // Break caught: a miss of the day before counted with one of today.
  it('counts only misses of the day itself', async () => {
    expect(await carried(`${DAY_BEFORE} 23:59:00+00`, `${CARRY_DAY} 00:14:00+00`)).toBe(false);
  });

  // Break caught: a fixture that waits for the clock, or places a call outside today, in the first minutes of a day (support/load-receipts.ts).
  it('places the fixture’s two calls on today at every time of day, without waiting', () => {
    expect(carryInstants(0, 15)).toEqual([0, 900]);
    expect(carryInstants(899, 15)).toEqual([0, 900]);
    expect(carryInstants(902, 15)).toEqual([1, 901]);
    expect(carryInstants(86_340, 15)).toEqual([85_439, 86_339]);
    expect(carryInstants(86_399, 15)).toEqual([85_498, 86_398]);
  });

  // Break caught: a call recorded after the fixture's calls sorting before them where their instants are still to come.
  it('keeps a later call the latest, whatever instants the fixture placed', async () => {
    const order = await twoMisses(
      CARRY_DAY,
      `${CARRY_DAY} 00:00:00+00`,
      `${CARRY_DAY} 00:15:00+00`,
    );
    const ids = await admin.query<{ id: string }>(
      `select id from recipient_contact_attempt where order_id = $1 order by performed_at`,
      [order],
    );
    // The last second of the day judged from its first, so that the instants are still to come whenever this runs.
    await pastToday(admin, ids.rows[0]?.id ?? '', ids.rows[1]?.id ?? '', {
      secondsToday: 86_399,
      nowSeconds: 0,
    });
    // The parcel here has no order, so the call is written with the other triggers aside; the fixture's own runs always, for this case alone.
    await admin.query(
      `alter table recipient_contact_attempt enable always trigger ${laterCallTrigger(order)}`,
    );
    await admin.query('set session_replication_role = replica');
    await admin.query(
      `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome, contact_number_used, contact_version_id, superseded)
       select $2, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, 'SUCCESSFUL', 'confirmed', contact_number_used, contact_version_id, true
         from recipient_contact_attempt where order_id = $1 limit 1`,
      [order, randomUUID()],
    );
    await admin.query('reset session_replication_role');
    const latest = await admin.query<{ outcome: string }>(
      `select outcome from recipient_contact_attempt where order_id = $1 order by performed_at desc limit 1`,
      [order],
    );
    expect(latest.rows[0]?.outcome).toBe('SUCCESSFUL');
  });

  // Break caught: the guard of the fixture's order put on every parcel's calls, or where nothing is still to come (it was one trigger over the whole table).
  it('guards the order of its own parcel alone, in the first minutes of a day and never at an ordinary hour', async () => {
    const calls = async (order: string): Promise<[string, string]> => {
      const ids = await admin.query<{ id: string }>(
        `select id from recipient_contact_attempt where order_id = $1 order by performed_at`,
        [order],
      );
      return [ids.rows[0]?.id ?? '', ids.rows[1]?.id ?? ''];
    };
    const guards = async (order: string): Promise<number | undefined> =>
      (
        await admin.query<{ n: number }>(
          'select count(*)::int as n from pg_trigger where tgname = $1',
          [laterCallTrigger(order)],
        )
      ).rows[0]?.n;
    /** A call of the parcel written with an instant of the first second of today, and whether it was stamped after the fixture's calls. */
    const stampedAfter = async (order: string): Promise<boolean | undefined> =>
      (
        await admin.query<{ after: boolean }>(
          `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome, contact_number_used, contact_version_id, superseded, performed_at)
           select $2, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, 'SUCCESSFUL', 'confirmed', contact_number_used, contact_version_id, true,
                  (clock_timestamp() at time zone 'Africa/Accra')::date::timestamp at time zone 'Africa/Accra'
             from recipient_contact_attempt where order_id = $1 limit 1
           returning performed_at > (select max(a.performed_at) from recipient_contact_attempt as a where a.order_id = $1) as after`,
          [order, randomUUID()],
        )
      ).rows[0]?.after;

    const atMidnight = await twoMisses(
      CARRY_DAY,
      `${CARRY_DAY} 00:00:00+00`,
      `${CARRY_DAY} 00:15:00+00`,
    );
    const atNoon = await twoMisses(
      CARRY_DAY,
      `${CARRY_DAY} 00:00:00+00`,
      `${CARRY_DAY} 00:15:00+00`,
    );
    await pastToday(admin, ...(await calls(atMidnight)), { secondsToday: 0, nowSeconds: 0 });
    await pastToday(admin, ...(await calls(atNoon)), { secondsToday: 43_200, nowSeconds: 43_200 });
    expect([await guards(atMidnight), await guards(atNoon)]).toEqual([1, 0]);

    // The guard set to run for these writes, which are made with the others aside.
    await admin.query(
      `alter table recipient_contact_attempt enable always trigger ${laterCallTrigger(atMidnight)}`,
    );
    await admin.query('set session_replication_role = replica');
    try {
      expect(await stampedAfter(atMidnight)).toBe(true);
      expect(await stampedAfter(atNoon)).toBe(false);
    } finally {
      await admin.query('reset session_replication_role');
    }
  });

  // Break caught: a guard left behind by its test for the tests after it (the two above each put one up).
  it('takes its guards away when its test ends', async () => {
    const left = await admin.query<{ n: number }>(
      "select count(*)::int as n from pg_trigger where tgname like 'test\\_call\\_latest\\_%'",
    );
    expect(left.rows[0]?.n).toBe(0);
  });
});
