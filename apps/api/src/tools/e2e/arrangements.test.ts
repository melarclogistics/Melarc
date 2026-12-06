import { describe, expect, it } from 'vitest';

import {
  ARRANGEMENTS,
  OBSERVATIONS,
  arrange,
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
        for (const value of args) expect(statement.text, name).not.toContain(value);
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
