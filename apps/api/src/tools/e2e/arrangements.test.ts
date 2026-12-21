import { describe, expect, it } from 'vitest';

import {
  ARRANGEMENTS,
  OBSERVATIONS,
  arrange,
  deliveryRunCodes,
  fixturePickupCode,
  ONBOARDING_PICKUP_PLACE,
  observe,
  type ArrangementClient,
} from './arrangements.js';

/** A connection that records what it was asked and answers from a list, so the statements can be read without a database. */
function fakeClient(answers: readonly { rows?: unknown[]; rowCount?: number }[] = []) {
  const asked: { text: string; values: readonly unknown[] }[] = [];
  let at = 0;
  const client: ArrangementClient = {
    query: (text, values = []) => {
      asked.push({ text: text.replace(/\s+/g, ' ').trim(), values });
      const answer = answers[at] ?? { rows: [], rowCount: 0 };
      at += 1;
      return Promise.resolve({ rows: answer.rows ?? [], rowCount: answer.rowCount ?? 0 });
    },
  };
  return { client, asked };
}

/**
 * Whether the text of a statement holds an argument's value. A value of two characters or more is looked for anywhere in the text (every such sample of the list is distinctive). A single character is
 * looked for as a token of its own: a digit is in every placeholder (`$5`) and in every number (`45 minutes`) of a statement, so a place of 0 to 6 can be told from them in no other way, and the arrangements
 * that take one are held by `leavesTheTextAlone` as well, which does not depend on what a value looks like.
 */
function holds(text: string, value: string): boolean {
  if (value === '') return false;
  if (value.length > 1) return text.includes(value);
  return new RegExp(`(?<![\\w$.])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.])`).test(
    text,
  );
}

/**
 * Break caught: an argument put into the text of a statement. The statements an arrangement sends for two different sets of arguments are the same text: whatever a value looks like, nothing of it
 * is in the text, because it reaches the database as a parameter. The values it sent are returned, to say that the arguments did arrive.
 */
async function leavesTheTextAlone(
  name: string,
  first: readonly string[],
  second: readonly string[],
): Promise<{ readonly first: readonly unknown[][]; readonly second: readonly unknown[][] }> {
  const answers = [{ rowCount: 1 }, { rowCount: 1 }, { rowCount: 1 }];
  const one = fakeClient(answers);
  const other = fakeClient(answers);
  await arrange(one.client, name, first);
  await arrange(other.client, name, second);
  expect(other.asked.map((statement) => statement.text)).toEqual(
    one.asked.map((statement) => statement.text),
  );
  return {
    first: one.asked.map((statement) => [...statement.values]),
    second: other.asked.map((statement) => [...statement.values]),
  };
}

describe('the arrangements of the integrated harness', () => {
  // Break caught: an arrangement the list does not name being run, which would make the tool a way to write any statement.
  it('refuses a name the list does not hold, before any statement is sent', async () => {
    const { client, asked } = fakeClient();
    await expect(arrange(client, 'drop-everything', ['a@b.example'])).rejects.toThrow(
      /not an arrangement/,
    );
    expect(asked).toEqual([]);
  });

  // Break caught: a statement built from the caller's text, which would let an argument change what the statement is.
  it('sends every value as a parameter and never in the text of a statement', async () => {
    for (const [name, arrangement] of Object.entries(ARRANGEMENTS)) {
      const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }, { rowCount: 1 }]);
      const args = arrangement.sample;
      await arrange(client, name, args);
      expect(asked.length, name).toBeGreaterThan(0);
      for (const statement of asked) {
        for (const value of args) {
          expect(holds(statement.text, value), `${name}: ${value} is in the text`).toBe(false);
        }
      }
    }
  });

  // Break caught: an arrangement that reaches no row and says it worked, which would let a journey pass for a lapse that never happened.
  it('fails when it changed nothing', async () => {
    for (const [name, arrangement] of Object.entries(ARRANGEMENTS)) {
      const { client } = fakeClient([{ rowCount: 0 }, { rowCount: 0 }, { rowCount: 0 }]);
      await expect(arrange(client, name, arrangement.sample), name).rejects.toThrow(
        /changed no row/,
      );
    }
  });

  // Break caught: the wrong number of arguments being read as the right ones.
  it('refuses the wrong number of arguments', async () => {
    const { client, asked } = fakeClient();
    await expect(arrange(client, 'expire-setup-grant', ['a@b.example'])).rejects.toThrow(
      /takes 2 arguments/,
    );
    expect(asked).toEqual([]);
  });

  // Break caught: a purpose that is not one of the grants' purposes being sent on to the database.
  it('refuses a grant purpose the table does not hold', async () => {
    const { client, asked } = fakeClient();
    await expect(
      arrange(client, 'expire-setup-grant', ['a@b.example', 'ANYTHING']),
    ).rejects.toThrow(/purpose/);
    expect(asked).toEqual([]);
  });

  // Break caught: a lapse that ages another bucket (the staff sign-in's, which a journey is meant to meet), or that takes a key and so can be
  // pointed at a person; or that ages by less than the minute of the rolling window.
  it('lets the minute of the rider challenge limit pass for that bucket only, and takes no argument', async () => {
    const { client, asked } = fakeClient([{ rowCount: 3 }]);
    await expect(arrange(client, 'lapse-rider-challenge-window', [])).resolves.toBe(3);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.text).toBe(
      "update rate_limit_admission set admitted_at = admitted_at - interval '61 seconds' where bucket = 'rate_limit_rider_challenge'",
    );
    await expect(arrange(client, 'lapse-rider-challenge-window', ['x'])).rejects.toThrow(
      /takes 0 arguments/,
    );
  });

  // Break caught: the guard that stops the application from back-dating a session being left off for the update, or left off afterwards.
  it('turns the session guard off for the one update and on again whatever happened', async () => {
    const answers = [{ rowCount: 0 }, { rowCount: 1 }, { rowCount: 0 }];
    const { client, asked } = fakeClient(answers);
    await arrange(client, 'idle-session', ['a@b.example', '31']);
    expect(asked.map((statement) => statement.text.split(' ').slice(0, 5).join(' '))).toEqual([
      'alter table session disable trigger',
      'update session set issued_at =',
      'alter table session enable trigger',
    ]);

    const failing: ArrangementClient = {
      query: (text) =>
        text.startsWith('update')
          ? Promise.reject(new Error('refused'))
          : Promise.resolve({ rows: [], rowCount: 0 }),
    };
    const enabled: string[] = [];
    const watched: ArrangementClient = {
      query: (text, values) => {
        enabled.push(text.replace(/\s+/g, ' ').trim());
        return failing.query(text, values);
      },
    };
    await expect(arrange(watched, 'idle-session', ['a@b.example', '31'])).rejects.toThrow(
      'refused',
    );
    expect(enabled.at(-1)).toMatch(/enable trigger session_guard/);
  });

  // Break caught: a table's guard left off after the arrangement, which would let the application back-date a grant, a challenge or a
  // session for the rest of the run. Each guarded table is switched off, written once, and switched on again, and the guard is on again
  // when the write is refused.
  it.each([
    ['expire-setup-grant', ['a@b.example', 'STAFF_CREDENTIAL_SETUP'], 'setup_grant'],
    ['expire-mfa-challenge', ['a@b.example'], 'mfa_challenge'],
    ['idle-session', ['a@b.example', '31'], 'session'],
  ] as const)(
    '%s writes only with the guard of %s off, and leaves it on',
    async (name, args, table) => {
      const statements: string[] = [];
      const client: ArrangementClient = {
        query: (text) => {
          statements.push(text.replace(/\s+/g, ' ').trim());
          return text.trim().startsWith('update')
            ? Promise.reject(new Error('refused'))
            : Promise.resolve({ rows: [], rowCount: 1 });
        },
      };

      await expect(arrange(client, name, args)).rejects.toThrow('refused');

      expect(statements[0]).toMatch(new RegExp(`^alter table ${table} disable trigger `));
      expect(statements[1]).toMatch(/^update /);
      expect(statements.at(-1)).toMatch(new RegExp(`^alter table ${table} enable trigger `));
      expect(statements).toHaveLength(3);
    },
  );

  // Break caught: a period that is not a plain number of minutes being sent as one.
  it('takes minutes as a whole number from 1 to 100000', async () => {
    const { client, asked } = fakeClient();
    for (const bad of ['0', '-1', '1.5', 'x', '100001', '']) {
      await expect(arrange(client, 'idle-session', ['a@b.example', bad]), bad).rejects.toThrow(
        /minutes/,
      );
    }
    expect(asked).toEqual([]);
  });
});

describe('the observations of the integrated harness', () => {
  // Break caught: an observation the list does not name being run.
  it('refuses a name the list does not hold', async () => {
    const { client, asked } = fakeClient();
    await expect(observe(client, 'secrets', ['a@b.example'])).rejects.toThrow(/not an observation/);
    expect(asked).toEqual([]);
  });

  // Break caught: an observation that reads a column that holds a secret, which the harness would then carry into a log.
  it('reads no column that holds a secret', () => {
    for (const [name, observation] of Object.entries(OBSERVATIONS)) {
      expect(observation.text, name).not.toMatch(
        /hash|secret|ciphertext|nonce|seed|private|csrf_token|payload|bundle_snapshot/i,
      );
    }
  });

  it('answers with the rows the database gave', async () => {
    const { client } = fakeClient([{ rows: [{ status: 'REVOKED' }, { status: 'ACTIVE' }] }]);
    expect(await observe(client, 'factors', ['a@b.example'])).toEqual([
      { status: 'REVOKED' },
      { status: 'ACTIVE' },
    ]);
  });
});

describe('the vendor and rider entries of the lists (S0.62)', () => {
  // Break caught: a vendor or rider entry that takes any text as its key, so that a journey could reach a row it does not name.
  it('names a vendor by its identifier and a rider by its phone, and refuses anything else before a statement is sent', async () => {
    const { client, asked } = fakeClient([
      { rows: [] },
      { rows: [] },
      { rowCount: 0 },
      { rowCount: 0 },
    ]);
    await observe(client, 'vendor-sessions', ['ABCDEFGH']);
    await observe(client, 'rider-lock', ['+233200000001']);
    expect(asked.map((statement) => statement.values)).toEqual([['ABCDEFGH'], ['+233200000001']]);
    for (const [name, key] of [
      ['vendor-sessions', 'a@b.example'],
      ['vendor-lock', 'abcdefgh'],
      ['rider-sessions', 'ABCDEFGH'],
      ['rider-lock', '0200000001'],
    ] as const) {
      await expect(observe(client, name, [key]), name).rejects.toThrow();
    }
    await expect(arrange(client, 'expire-vendor-setup-grant', ['a@b.example'])).rejects.toThrow(
      /account identifier/,
    );
    expect(asked).toHaveLength(2);
    expect(ARRANGEMENTS['expire-vendor-setup-grant']?.arguments).toEqual(['account identifier']);
  });
});

describe('the pool and the rider lock of the manifest journey (S1.25)', () => {
  // Break caught: a pool made of anything but confirmed, unmanifested requests of the named vendor, or one that takes its values in the text.
  it('adds confirmed requests of the named vendor for the day given, with every value as a parameter', async () => {
    const { client, asked } = fakeClient([{ rowCount: 3 }]);

    expect(await arrange(client, 'add-confirmed-pickups', ['ABCDEFGH', '2026-11-03', '3'])).toBe(3);

    expect(asked).toHaveLength(1);
    const [statement] = asked;
    expect(statement?.text).toContain("'CONFIRMED'");
    expect(statement?.text).toContain('join vendor_account a on a.account_identifier = $1');
    expect(statement?.text).not.toMatch(/manifest/);
    expect(statement?.values[0]).toBe('ABCDEFGH');
    expect(statement?.values[1]).toBe('2026-11-03');
    expect(statement?.values[3]).toEqual([
      fixturePickupCode(0),
      fixturePickupCode(1),
      fixturePickupCode(2),
    ]);
  });

  // Break caught (SLICE-009, S9.10): an onboarding request that shares a code with the manifest journey's pool, so that the two journeys meet on the table's refusal of a second call for one code; or one that takes its values in the text.
  it('adds the one confirmed request of the onboarding journey in a place of its own, with every value as a parameter', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    expect(await arrange(client, 'add-onboarding-pickup', ['ABCDEFGH', '2026-11-03'])).toBe(1);

    expect(asked).toHaveLength(1);
    const [statement] = asked;
    expect(statement?.text).toContain("'CONFIRMED'");
    expect(statement?.values[0]).toBe('ABCDEFGH');
    expect(statement?.values[1]).toBe('2026-11-03');
    expect(statement?.values[3]).toEqual([fixturePickupCode(ONBOARDING_PICKUP_PLACE)]);
    // The four places of the manifest journey's pool (at most four are asked of it) are not this one.
    expect([0, 1, 2, 3].map((at) => fixturePickupCode(at))).not.toContain(
      fixturePickupCode(ONBOARDING_PICKUP_PLACE),
    );
  });

  it.each([
    ['a day that is not a date', ['ABCDEFGH', '03/11/2026']],
    ['a vendor that is not an identifier', ['a@b.example', '2026-11-03']],
  ])('refuses the onboarding request for %s, before a statement is sent', async (_why, args) => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    await expect(arrange(client, 'add-onboarding-pickup', args)).rejects.toThrow();

    expect(asked).toEqual([]);
  });

  it.each([
    ['no request', ['ABCDEFGH', '2026-11-03', '0']],
    ['more than eight', ['ABCDEFGH', '2026-11-03', '9']],
    ['a count that is not a whole number', ['ABCDEFGH', '2026-11-03', 'two']],
    ['a day that is not a date', ['ABCDEFGH', '03/11/2026', '2']],
    ['a vendor that is not an identifier', ['a@b.example', '2026-11-03', '2']],
  ])('refuses %s, before a statement is sent', async (_why, args) => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    await expect(arrange(client, 'add-confirmed-pickups', args)).rejects.toThrow();

    expect(asked).toEqual([]);
  });

  // Break caught: a code outside the alphabet of an operational code, which the screens would refuse to show, or two requests with one code.
  it('names each request by its place in the run, in the alphabet of an operational code, and never twice', () => {
    const codes = Array.from({ length: 8 }, (_, at) => fixturePickupCode(at));

    expect(new Set(codes).size).toBe(8);
    for (const code of codes) expect(code).toMatch(/^ACC-PR-[2-9A-HJKMNP-Z]{6}$/);
  });

  it('lets the lock of a rider pass by its phone, and refuses a number that is not E.164', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    expect(await arrange(client, 'lapse-rider-lock', ['+99900000001'])).toBe(1);
    await expect(arrange(client, 'lapse-rider-lock', ['0200000001'])).rejects.toThrow();

    expect(asked).toHaveLength(1);
    expect(asked[0]?.text).toContain('update rider_identity set locked_until');
    expect(asked[0]?.values).toEqual(['+99900000001']);
  });
});

describe('the collected run of the orders’ journey (Run G2)', () => {
  const ARGS = ['+99900000001', 'ABCDEFGH', '2026-11-03', '17', '18'];
  const texts = (asked: readonly { text: string }[]) => asked.map((statement) => statement.text);

  // Break caught: a run that is not written in one transaction (a failure half way would leave a run with a stop and no count), one that does not close each stop with its count, or photographs written for the stop
  // that is counted without them (a vendor the journey means to count blind would be checked in against photos), or none for the stop that has them.
  it('writes the run, its two stops and what each stop was counted with, in one transaction, the photographs for the first stop alone', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);

    expect(await arrange(client, 'add-collected-run', ARGS)).toBe(1);

    const all = texts(asked);
    expect(all[0]).toBe('begin');
    expect(all.at(-1)).toBe('commit');
    expect(all.filter((text) => text.startsWith('insert into pickup_manifest'))).toHaveLength(1);
    expect(all.filter((text) => text.startsWith('insert into pickup_request'))).toHaveLength(2);
    expect(all.filter((text) => text.startsWith('insert into pickup_stop'))).toHaveLength(2);
    expect(all.filter((text) => text.startsWith('insert into collection_record'))).toHaveLength(2);
    expect(all.filter((text) => text.startsWith('insert into evidence'))).toHaveLength(1);
    expect(
      all.filter((text) => text.startsWith('insert into collection_parcel_photo')),
    ).toHaveLength(1);
    expect(
      all.filter((text) => text.startsWith('insert into parcel_photo_exception')),
    ).toHaveLength(1);
    // The run is in progress and held by the rider, and each stop is closed as counted.
    expect(all.find((text) => text.startsWith('insert into pickup_manifest'))).toContain(
      "'IN_PROGRESS'",
    );
    expect(
      all.filter((text) => text.startsWith("update pickup_stop set state = 'COLLECTED'")),
    ).toHaveLength(2);
    // The handshake of each collection is confirmed (the moment custody passed, which an order is dated from): without it the first order is refused as having no date.
    expect(
      all.filter((text) => text.startsWith('update collection_record set handshake_channel')),
    ).toHaveLength(2);
  });

  // Break caught: the guards of the tables put aside for more than the two statements that need it (the photographs and the exception), or left off when the transaction goes on.
  it('puts the guards aside only around the evidence and the exception, and puts them back at once', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);
    await arrange(client, 'add-collected-run', ARGS);
    const all = texts(asked);
    for (let at = 0; at < all.length; at += 1) {
      if (all[at] !== 'set local session_replication_role = replica') continue;
      expect(all[at + 1]).toMatch(/^insert into (evidence|parcel_photo_exception)/);
      expect(all[at + 2]).toBe('set local session_replication_role = origin');
    }
    expect(all.filter((text) => text.endsWith('= replica'))).toHaveLength(2);
    expect(all.filter((text) => text.endsWith('= origin'))).toHaveLength(2);
  });

  // Break caught: a run made when the rider or the vendor is not there (a stop with nobody to hand it over), or a transaction left open.
  it('makes nothing and rolls back when the rider or the vendor is not there', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 0 }]);

    await expect(arrange(client, 'add-collected-run', ARGS)).rejects.toThrow(/changed no row/);

    expect(texts(asked)).toEqual([
      expect.stringMatching(/^begin$/),
      expect.stringMatching(/^insert into pickup_manifest/),
      expect.stringMatching(/^rollback$/),
    ]);
  });

  it.each([
    ['a rider that is not a phone', ['0200000001', 'ABCDEFGH', '2026-11-03', '3', '4']],
    ['a vendor that is not an identifier', ['+99900000001', 'a@b.example', '2026-11-03', '3', '4']],
    ['a day that is not a date', ['+99900000001', 'ABCDEFGH', '03/11/2026', '3', '4']],
    ['no parcel counted', ['+99900000001', 'ABCDEFGH', '2026-11-03', '0', '4']],
    ['more than twenty parcels', ['+99900000001', 'ABCDEFGH', '2026-11-03', '3', '21']],
    [
      'a count that is not a whole number',
      ['+99900000001', 'ABCDEFGH', '2026-11-03', 'three', '4'],
    ],
  ])('refuses %s, before a statement is sent', async (_why, args) => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    await expect(arrange(client, 'add-collected-run', args)).rejects.toThrow();

    expect(asked).toEqual([]);
  });

  // Break caught: the one transaction left open by a statement that failed half way.
  it('rolls back, and tells why, when a statement fails', async () => {
    const asked: string[] = [];
    const client: ArrangementClient = {
      query: (text) => {
        asked.push(text.replace(/s+/g, ' ').trim());
        if (text.includes('insert into collection_record'))
          return Promise.reject(new Error('the guard said no'));
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    };

    await expect(arrange(client, 'add-collected-run', ARGS)).rejects.toThrow(/the guard said no/);

    expect(asked.at(-1)).toBe('rollback');
    expect(asked).not.toContain('commit');
  });

  // Break caught (Batch 11, E6): the collected run that the orders' journey has always had being re-dated by the collected delivery that shares its statements. Its custody stands thirty minutes ago and
  // is not the previous day's noon, and the run is of the day it is given and not of the hub's current day: the orders of that journey are promised as they have always been.
  it('still dates the custody thirty minutes ago and the run on the day it is given', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);

    await arrange(client, 'add-collected-run', ARGS);

    const custody = asked.filter((statement) =>
      statement.text.startsWith('update collection_record set handshake_channel'),
    );
    expect(custody).toHaveLength(2);
    for (const statement of custody) {
      expect(statement.text).toContain(
        "handshake_confirmed_at = clock_timestamp() - interval '30 minutes'",
      );
      expect(statement.text).not.toContain('Africa/Accra');
    }
    const manifest = asked.find((statement) =>
      statement.text.startsWith('insert into pickup_manifest'),
    );
    expect(manifest?.values).toContain('2026-11-03');
    const requests = asked.filter((statement) =>
      statement.text.startsWith('insert into pickup_request'),
    );
    expect(requests).toHaveLength(2);
    for (const statement of requests) expect(statement.values).toContain('2026-11-03');
  });
});

describe('the zone alias of the change-of-address journey (Run K)', () => {
  // Break caught: a statement that takes the alias or the zone into its text, one that writes any kind of alias but the area's, or a name that is not words or a zone that is not a code.
  it('writes one alias of the kind area for the zone it is named by, with both as parameters, and refuses what is not a name and a code', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);
    expect(await arrange(client, 'add-zone-alias', ['Kasoa', 'KASOA_CORRIDOR'])).toBe(1);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.text).toContain('insert into service_zone_alias');
    expect(asked[0]?.text).toContain("'AREA'");
    expect(asked[0]?.text).not.toContain('kasoa');
    expect(asked[0]?.text).not.toContain('KASOA_CORRIDOR');
    expect(asked[0]?.values).toEqual(['kasoa', 'KASOA_CORRIDOR']);
    for (const bad of [
      ['1; drop table x', 'TEMA'],
      ['', 'TEMA'],
      ['tema', "TEMA'; --"],
      ['tema', 'tema'],
    ]) {
      await expect(arrange(fakeClient().client, 'add-zone-alias', bad)).rejects.toThrow();
    }
    // A zone that does not exist changes no row, and that is told.
    await expect(
      arrange(fakeClient([{ rowCount: 0 }]).client, 'add-zone-alias', ['tema', 'NOWHERE']),
    ).rejects.toThrow(/changed no row/);
  });
});

describe('the corridor batch day of the change-of-address journey (the hosted run of Thursday 3 December 2026)', () => {
  // Break caught: a statement that rewrites the seed's own version instead of writing the next one, one that changes the amount, one that takes the area or the day into its text, or a day that is not a weekday.
  it('writes the next version of the corridor’s base fee, with the same amount, for the one weekday given, both as parameters, and refuses what is not a code and a weekday', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);
    expect(await arrange(client, 'set-corridor-batch-day', ['KASOA_CORRIDOR', 'SUN'])).toBe(1);
    expect(asked).toHaveLength(1);
    const text = asked[0]?.text ?? '';
    expect(text).toContain('insert into hub_setting');
    expect(text).not.toMatch(/\bupdate\b|\bdelete\b/);
    expect(text).toContain("s.setting_key = 'service_area_base_fee'");
    expect(text).toContain('s.version + 1');
    expect(text).toContain("'amount_minor', s.value -> 'amount_minor'");
    expect(text).not.toContain('KASOA_CORRIDOR');
    expect(text).not.toContain('SUN');
    expect(asked[0]?.values).toEqual(['KASOA_CORRIDOR', 'SUN']);
    // The refusal is the arrangement's own, before any statement is sent: a client that would answer "one row" must not be asked at all.
    for (const bad of [
      ['kasoa_corridor', 'SUN'],
      ["KASOA'; --", 'SUN'],
      ['KASOA_CORRIDOR', 'sun'],
      ['KASOA_CORRIDOR', 'SUNDAY'],
      ['KASOA_CORRIDOR', ''],
    ]) {
      const refused = fakeClient([{ rowCount: 1 }]);
      await expect(arrange(refused.client, 'set-corridor-batch-day', bad)).rejects.toThrow(
        /a service area is named by its code|a weekday is/,
      );
      expect(refused.asked, bad.join(' ')).toEqual([]);
    }
    // A corridor the hub does not price changes no row, and that is told.
    await expect(
      arrange(fakeClient([{ rowCount: 0 }]).client, 'set-corridor-batch-day', ['NOWHERE', 'SUN']),
    ).rejects.toThrow(/changed no row/);
  });
});

describe('the collected delivery of the integrated walk (SLICE-002, E6, arrangement A1)', () => {
  const NAME = 'add-collected-delivery';
  const ARGS = ['+99900000002', 'ABCDEFGH', '3', '2'];
  const texts = (asked: readonly { text: string }[]) => asked.map((statement) => statement.text);
  const startingWith = (
    asked: readonly { text: string; values: readonly unknown[] }[],
    text: string,
  ) => asked.find((statement) => statement.text.startsWith(text));

  // Break caught: a delivery's run that is not made whole in one transaction, one with a second stop or a stop counted without photographs (the vendor would be counted blind, and "All N here" is the check-in
  // of a vendor with photographs), a photograph written for the stop and not the exception beside it, or the guards of the tables that hold bytes put aside for more than the evidence.
  it('writes one run of one photographed stop in one transaction, and puts the guards aside only around the evidence', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);

    expect(await arrange(client, NAME, ARGS)).toBe(1);

    const all = texts(asked);
    expect(all[0]).toBe('begin');
    expect(all.at(-1)).toBe('commit');
    const count = (prefix: string) => all.filter((text) => text.startsWith(prefix)).length;
    expect(count('insert into pickup_manifest')).toBe(1);
    expect(count('insert into pickup_request')).toBe(1);
    expect(count('insert into pickup_stop')).toBe(1);
    expect(count('insert into collection_record')).toBe(1);
    expect(count('insert into evidence')).toBe(1);
    expect(count('insert into collection_parcel_photo')).toBe(1);
    expect(count('insert into parcel_photo_exception')).toBe(0);
    expect(count("update pickup_stop set state = 'COLLECTED'")).toBe(1);
    expect(count('update collection_record set handshake_channel')).toBe(1);
    expect(all.find((text) => text.startsWith('insert into pickup_manifest'))).toContain(
      "'IN_PROGRESS'",
    );
    // The recipient pays: every order of this run owes its own fee at the door, which is what the walk of a doorstep delivery is about.
    expect(all.find((text) => text.startsWith('insert into pickup_request'))).toContain(
      "'RECIPIENT_PAYS'",
    );
    const aside = all.indexOf('set local session_replication_role = replica');
    expect(all[aside + 1]).toMatch(/^insert into evidence/);
    expect(all[aside + 2]).toBe('set local session_replication_role = origin');
    expect(all.filter((text) => text.endsWith('= replica'))).toHaveLength(1);
    expect(all.filter((text) => text.endsWith('= origin'))).toHaveLength(1);
  });

  // Break caught: the parcels asked for not being the ones declared, counted and photographed (the check-in says "All N here" from the photographs, and an order is made for each parcel), or the rider and
  // the vendor not being the ones named.
  it('declares, counts and photographs the parcels asked for, and names the rider and the vendor, each as a parameter', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);

    await arrange(client, NAME, ARGS);

    for (const prefix of [
      'insert into pickup_request',
      'insert into pickup_stop',
      'insert into evidence',
      'insert into collection_record',
    ]) {
      expect(startingWith(asked, prefix)?.values, prefix).toContain(2);
    }
    expect(startingWith(asked, 'insert into pickup_manifest')?.values).toEqual(
      expect.arrayContaining(['+99900000002', 'ABCDEFGH']),
    );
    expect(startingWith(asked, 'insert into pickup_request')?.values).toContain('ABCDEFGH');
    expect(startingWith(asked, 'insert into evidence')?.values).toContain('ABCDEFGH');
  });

  // Break caught: the custody dated as the orders' journey dates it (thirty minutes ago), which promises every order the day after TODAY and leaves nothing to deliver today; the previous day taken from the
  // wrong zone (the hub's day is Africa/Accra's, as the API's `hubCalendarDate` has it) or the wrong hour; or the run's day and the custody's taken from two instants, which a midnight between them would split.
  it('dates the custody to noon of the hub’s previous day and the run to the hub’s current day, from one instant', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);

    await arrange(client, NAME, ARGS);

    const custody = startingWith(asked, 'update collection_record set handshake_channel');
    expect(custody?.text).toContain(
      "handshake_confirmed_at = (((now() at time zone 'Africa/Accra')::date - 1) + time '12:00') at time zone 'Africa/Accra'",
    );
    expect(custody?.text).not.toContain('clock_timestamp()');
    expect(custody?.text).not.toContain('interval');
    const manifest = startingWith(asked, 'insert into pickup_manifest');
    expect(manifest?.text).toContain(
      "coalesce($2::date, (now() at time zone 'Africa/Accra')::date)",
    );
    expect(manifest?.values[1]).toBeNull();
    const request = startingWith(asked, 'insert into pickup_request');
    expect(request?.text).toContain(
      "coalesce($5::date, (now() at time zone 'Africa/Accra')::date)",
    );
    expect(request?.values[4]).toBeNull();
  });

  // Break caught: a code outside the alphabet of an operational code (the screens would refuse to show it), two places with one code (the table refuses the second run), or a code another arrangement
  // makes (the pool's, the onboarding request's, the orders' journey's run), which would make the journeys meet on the table's refusal.
  it('names the run and its request by the place, in the alphabet of an operational code, and never as another arrangement does', () => {
    const elsewhere = new Set<string>([
      'ACC-MF-HXJ2MN',
      'ACC-PR-HXJ2MN',
      'ACC-PR-HXK3MN',
      ...Array.from({ length: 8 }, (_, at) => fixturePickupCode(at)),
    ]);
    const seen = new Set<string>();
    for (const place of [0, 1, 2, 3, 4, 5, 6]) {
      const { manifest, request } = deliveryRunCodes(place);
      expect(manifest).toMatch(/^ACC-MF-[2-9A-HJKMNP-Z]{6}$/);
      expect(request).toMatch(/^ACC-PR-[2-9A-HJKMNP-Z]{6}$/);
      for (const code of [manifest, request]) {
        expect(elsewhere.has(code), code).toBe(false);
        expect(seen.has(code), code).toBe(false);
        seen.add(code);
      }
    }
    expect(seen.size).toBe(14);
  });

  // Break caught: the place not reaching the codes (two journeys would make the same run), or the codes of a place not being the ones the run is written with.
  it('writes the codes of its place, and another place writes others', async () => {
    const written = async (place: string) => {
      const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 1 }]);
      await arrange(client, NAME, ['+99900000002', 'ABCDEFGH', place, '2']);
      return {
        manifest: startingWith(asked, 'insert into pickup_manifest')?.values,
        request: startingWith(asked, 'insert into pickup_request')?.values,
      };
    };

    const three = await written('3');
    const four = await written('4');

    expect(three.manifest).toContain(deliveryRunCodes(3).manifest);
    expect(three.request).toContain(deliveryRunCodes(3).request);
    expect(four.manifest).toContain(deliveryRunCodes(4).manifest);
    expect(four.request).toContain(deliveryRunCodes(4).request);
    expect(four.manifest).not.toContain(deliveryRunCodes(3).manifest);
    expect(four.request).not.toContain(deliveryRunCodes(3).request);
  });

  // Break caught: an argument put into the text of a statement, which the single digits of a place and of a count cannot show by looking for them (every digit is in a placeholder), whatever the
  // arguments: the same statements for two different sets, and the second set as values.
  it('puts no argument into the text of a statement, whatever it looks like', async () => {
    const sent = await leavesTheTextAlone(
      NAME,
      ['+99900000002', 'ABCDEFGH', '0', '1'],
      ['+99900000003', 'ZYXWVUTS', '5', '8'],
    );

    expect(sent.second.flat()).toEqual(
      expect.arrayContaining(['+99900000003', 'ZYXWVUTS', 8, deliveryRunCodes(5).manifest]),
    );
    expect(sent.first.flat()).not.toContain('ZYXWVUTS');
  });

  // Break caught: a run made when the rider or the vendor is not there (a stop with nobody to hand it over), or a transaction left open.
  it('makes nothing and rolls back when the rider or the vendor is not there', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }, { rowCount: 0 }]);

    await expect(arrange(client, NAME, ARGS)).rejects.toThrow(/changed no row/);

    expect(texts(asked)).toEqual([
      expect.stringMatching(/^begin$/),
      expect.stringMatching(/^insert into pickup_manifest/),
      expect.stringMatching(/^rollback$/),
    ]);
  });

  it.each([
    ['a rider that is not a phone', ['0200000001', 'ABCDEFGH', '3', '2'], /E\.164/],
    ['a vendor that is not an identifier', ['+99900000002', 'a@b.example', '3', '2'], /identifier/],
    ['a place below the first', ['+99900000002', 'ABCDEFGH', '-1', '2'], /place is a whole number/],
    ['a place past the seventh', ['+99900000002', 'ABCDEFGH', '7', '2'], /place is a whole number/],
    [
      'a place that is not a number',
      ['+99900000002', 'ABCDEFGH', 'x', '2'],
      /place is a whole number/,
    ],
    [
      'a place with a leading zero',
      ['+99900000002', 'ABCDEFGH', '03', '2'],
      /place is a whole number/,
    ],
    ['no place', ['+99900000002', 'ABCDEFGH', '', '2'], /place is a whole number/],
    ['no parcel', ['+99900000002', 'ABCDEFGH', '3', '0'], /parcels is a whole number/],
    [
      'more than eight parcels',
      ['+99900000002', 'ABCDEFGH', '3', '9'],
      /parcels is a whole number/,
    ],
    [
      'a count that is not a whole number',
      ['+99900000002', 'ABCDEFGH', '3', 'two'],
      /parcels is a whole number/,
    ],
  ])('refuses %s, before a statement is sent', async (_why, args, message) => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    await expect(arrange(client, NAME, args)).rejects.toThrow(message);

    expect(asked).toEqual([]);
  });

  // Break caught: a place made twice, which the table refuses (its codes are unique), being hidden or left with a transaction open: the table's own refusal reaches the journey and nothing is kept.
  it('rolls back, and tells why, when a statement fails or its place was made already', async () => {
    const asked: string[] = [];
    const client: ArrangementClient = {
      query: (text) => {
        asked.push(text.replace(/\s+/g, ' ').trim());
        if (text.includes('insert into pickup_manifest')) {
          return Promise.reject(
            new Error('duplicate key value violates unique constraint "pickup_manifest_code_key"'),
          );
        }
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    };

    await expect(arrange(client, NAME, ARGS)).rejects.toThrow(/pickup_manifest_code_key/);

    expect(asked.at(-1)).toBe('rollback');
    expect(asked).not.toContain('commit');
    expect(asked).toHaveLength(3);
  });
});

describe('the fixture approver of the integrated walk (SLICE-002, E6, arrangement A2)', () => {
  const NAME = 'add-dispatch-approver-bundle';
  const BUNDLE =
    "insert into role_bundle (id, name, audience, privileged) select $1::uuid, 'Fixture dispatch approver (e2e)', b.audience, b.privileged from role_bundle b where b.name = 'Ops Staff' and b.audience = 'STAFF'";
  const THE_KEY =
    "insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier) select $1::uuid, 'dispatch.run.dispatch', g.hub_scope, g.ownership_scope, g.tier from role_bundle_grant g join role_bundle b on b.id = g.bundle_id where b.name = 'Ops Staff' and g.permission_key = 'dispatch.run.create'";
  const THE_REST =
    "insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier) select $1::uuid, g.permission_key, g.hub_scope, g.ownership_scope, g.tier from role_bundle_grant g join role_bundle b on b.id = g.bundle_id where b.name = 'Ops Staff' and g.permission_key <> 'dispatch.run.dispatch'";

  // Break caught: a role that is not made whole in one transaction (a bundle without the key could sign an officer in who cannot approve, one without Ops Staff's grants one who cannot plan or call), one that
  // is not of the staff audience (the "Add a staff profile" screen would not list it), one that does not follow Ops Staff's own sign-in (a second step the journey does not walk), the key at another reach
  // than the run-building key's (the DB kit's own fixture: `bundleThatApproves`), or Ops Staff's own bundle written to.
  it('makes one staff bundle that holds what Ops Staff holds and the key to approve at the reach of the run-building key, in one transaction', async () => {
    const { client, asked } = fakeClient([
      { rowCount: 1 },
      { rowCount: 1 },
      { rowCount: 1 },
      { rowCount: 33 },
    ]);

    expect(await arrange(client, NAME, [])).toBe(34);

    expect(asked.map((statement) => statement.text)).toEqual([
      'begin',
      BUNDLE,
      THE_KEY,
      THE_REST,
      'commit',
    ]);
    // One identifier for the bundle in all three statements: a uuid made by the arrangement, and no name or key from outside.
    const ids = asked.slice(1, 4).map((statement) => statement.values);
    expect(ids.every((values) => values.length === 1)).toBe(true);
    expect(new Set(ids.map((values) => values[0])).size).toBe(1);
    expect(String(ids[0]?.[0])).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    for (const statement of asked) expect(statement.text).not.toMatch(/\bupdate\b|\bdelete\b/);
  });

  // Break caught: a fixture that is made with no Ops Staff to copy (a bundle with nothing in it), or whose key could not be given because Ops Staff holds no run-building grant (a bundle that signs
  // in and approves nothing): either is told, and nothing of it is kept.
  it.each([
    ['Ops Staff is not there', [{ rowCount: 1 }, { rowCount: 0 }], 3],
    [
      'Ops Staff holds no key to create a run',
      [{ rowCount: 1 }, { rowCount: 1 }, { rowCount: 0 }],
      4,
    ],
  ])('rolls back, and says it changed no row, when %s', async (_why, answers, sent) => {
    const { client, asked } = fakeClient(answers);

    await expect(arrange(client, NAME, [])).rejects.toThrow(/changed no row/);

    expect(asked).toHaveLength(sent);
    expect(asked.at(-1)?.text).toBe('rollback');
    expect(asked.map((statement) => statement.text)).not.toContain('commit');
  });

  // Break caught: the fixture made twice (a second role of the same name), which the table's unique name refuses and the journey is told, with nothing of the second kept and no transaction left open.
  it('fails when it is made twice, because the name is the table’s key, and keeps nothing', async () => {
    const asked: string[] = [];
    const client: ArrangementClient = {
      query: (text) => {
        asked.push(text.replace(/\s+/g, ' ').trim());
        if (text.includes('insert into role_bundle ')) {
          return Promise.reject(
            new Error('duplicate key value violates unique constraint "role_bundle_name_key"'),
          );
        }
        return Promise.resolve({ rows: [], rowCount: 1 });
      },
    };

    await expect(arrange(client, NAME, [])).rejects.toThrow(/role_bundle_name_key/);

    expect(asked).toEqual(['begin', BUNDLE, 'rollback']);
  });

  // Break caught: an argument that could name another bundle or another key.
  it('takes no argument', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    await expect(arrange(client, NAME, ['Senior Ops'])).rejects.toThrow(/takes 0 arguments/);

    expect(asked).toEqual([]);
    expect(ARRANGEMENTS[NAME]?.arguments).toEqual([]);
  });
});

describe('the hub’s morning time of the integrated walk (SLICE-002, E6, arrangement A3)', () => {
  const NAME = 'set-morning-sms-time';

  // Break caught: a rewrite of a setting the table keeps by version (it refuses it, and a charge is explained by the version it read), a time that is not the text it was given or is put into the statement, the
  // setting of another key, scope or unit than the contract's, a hub that is not configured being given one, or the actor of the row being a person a journey signs in as.
  it('writes the next version of the hub’s delivery-morning time, as the text it was given, with the time as a parameter', async () => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    expect(await arrange(client, NAME, ['23:41'])).toBe(1);

    expect(asked).toHaveLength(1);
    const text = asked[0]?.text ?? '';
    expect(text).toMatch(
      /^insert into hub_setting \(id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by\) /,
    );
    expect(text).not.toMatch(/\bupdate\b|\bdelete\b/);
    expect(text).toContain("'delivery_morning_sms_time', ''");
    expect(text).toContain('coalesce((select max(v.version) from hub_setting v');
    expect(text).toContain(
      "v.setting_key = 'delivery_morning_sms_time' and v.scope_ref = ''), 0) + 1",
    );
    expect(text).toContain('to_jsonb($1::text)');
    expect(text).toContain("'time of day, Africa/Accra'");
    expect(text).toContain('clock_timestamp()');
    expect(text).toContain('where exists (select 1 from hub_setting c where c.hub_id = h.id)');
    expect(text).not.toContain('23:41');
    expect(asked[0]?.values).toHaveLength(2);
    expect(asked[0]?.values[0]).toBe('23:41');
  });

  // Break caught: a time that is not a time of day on the hub's clock being written (the lane reads only `HH:MM` and holds a hub whose value is anything else), or one that is a time written another way.
  it.each([
    '9:30',
    '24:00',
    '12:60',
    '1230',
    '12:30:00',
    ' 12:30',
    '12:30 ',
    '12:3',
    '',
    'noon',
    '99:99',
  ])('refuses %j as a time, before a statement is sent', async (bad) => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    await expect(arrange(client, NAME, [bad])).rejects.toThrow(/HH:MM/);

    expect(asked).toEqual([]);
  });

  it.each(['00:00', '06:05', '23:59'])('takes %s as a time', async (time) => {
    const { client, asked } = fakeClient([{ rowCount: 1 }]);

    expect(await arrange(client, NAME, [time])).toBe(1);

    expect(asked[0]?.values[0]).toBe(time);
  });

  // Break caught: a time put into the text of the statement.
  it('puts no time into the text of the statement, whatever it is', async () => {
    const sent = await leavesTheTextAlone(NAME, ['00:00'], ['23:59']);

    expect(sent.first[0]?.[0]).toBe('00:00');
    expect(sent.second[0]?.[0]).toBe('23:59');
  });

  // Break caught: a hub that is not configured being given a setting (nothing would read it), told as a success.
  it('says it changed no row where no hub is configured', async () => {
    await expect(arrange(fakeClient([{ rowCount: 0 }]).client, NAME, ['23:41'])).rejects.toThrow(
      /changed no row/,
    );
  });
});
