/**
 * What the integrated harness (`e2e/`) does to the data of its own disposable database that no operation of the application will ever
 * do, and what it reads there that no operation shows (S0.45; plan section 3, "Time": a test ages a row with SQL, because there is no
 * production time-travel switch). It is the harness's counterpart of the database kit's `admin()` and `observe()`
 * (`test/database/support/`): the same arrangements, reachable from a process that depends on nothing inside the API.
 *
 * Both lists are closed. An arrangement or an observation has a name, takes its arguments in a fixed order and sends every one of them
 * as a statement parameter, never in the text of a statement. An arrangement that changes no row fails, so that a journey can never pass
 * for a lapse that did not happen. An observation reads no column that holds a secret: a hash, a token, a sealed seed, a payload.
 *
 * It runs only through `e2e-database` (`tools/e2e-database.ts`), as the cluster administrator, on a database that tool made.
 */

import { randomUUID } from 'node:crypto';

/** The smallest surface the arrangements need from a connection, so that they can be read and tested without one. */
export interface ArrangementClient {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly unknown[]; readonly rowCount: number | null }>;
}

const SETUP_PURPOSES: ReadonlySet<string> = new Set([
  'STAFF_CREDENTIAL_SETUP',
  'MFA_ENROLMENT',
  'MFA_REENROLMENT',
  'BOOTSTRAP_SETUP',
]);

/** The weekdays a base fee names, as the hub's settings write them (this module depends on nothing inside the API, so the list is its own). */
const WEEKDAYS: readonly string[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

/** A period in whole minutes, as the argument of `make_interval`. */
function minutes(value: string | undefined): number {
  const text = value ?? '';
  if (!/^[0-9]{1,6}$/.test(text) || Number(text) < 1 || Number(text) > 100_000) {
    throw new Error('minutes is a whole number from 1 to 100000');
  }
  return Number(text);
}

function workEmail(value: string | undefined): string {
  const text = value ?? '';
  if (text === '' || text.length > 320 || /\s/.test(text) || !text.includes('@')) {
    throw new Error('the work email is the canonical address of a staff identity');
  }
  return text;
}

/** A whole number of parcels counted at a stop, from 1 to 20: a stop of the journeys counts a handful. */
function parcelsCounted(value: string | undefined): number {
  const text = value ?? '';
  if (!/^[0-9]{1,2}$/.test(text) || Number(text) < 1 || Number(text) > 20) {
    throw new Error('parcels is a whole number from 1 to 20');
  }
  return Number(text);
}

/** A rider's phone, as it signs in: E.164. */
function riderPhone(value: string | undefined): string {
  const text = value ?? '';
  if (!/^\+[1-9][0-9]{7,14}$/.test(text)) {
    throw new Error('the phone is a number in the form of E.164');
  }
  return text;
}

/** The place of a collected delivery, from 0 to 6: the run that one journey of the walk has of its own (`deliveryRunCodes`). */
function deliveryPlace(value: string | undefined): number {
  const text = value ?? '';
  if (!/^[0-6]$/.test(text)) throw new Error('place is a whole number from 0 to 6');
  return Number(text);
}

/** The parcels of the one stop of a collected delivery, from 1 to 8: an order is made for each of them on the real screens. */
function deliveryParcels(value: string | undefined): number {
  const text = value ?? '';
  if (!/^[1-8]$/.test(text)) throw new Error('parcels is a whole number from 1 to 8');
  return Number(text);
}

/** A time of day on the hub's clock, `HH:MM`, as the setting that holds one is written (settings.md: a time of day, `Africa/Accra`). */
function timeOfDay(value: string | undefined): string {
  const text = value ?? '';
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(text)) {
    throw new Error('the time is HH:MM on the hub’s clock, from 00:00 to 23:59');
  }
  return text;
}

export interface Arrangement {
  /** The arguments, by name, in the order they are given. */
  readonly arguments: readonly string[];
  /** Arguments that make a valid call, for the tests of the list. */
  readonly sample: readonly string[];
  /** Makes the change and returns how many rows it reached. */
  run(client: ArrangementClient, args: readonly string[]): Promise<number>;
}

const IDENTITY = `(select id from staff_identity where work_email_canonical = $1)`;
const VENDOR_ACCOUNT = `(select id from vendor_account where account_identifier = $1)`;

/** A vendor account's identifier: eight characters of its alphabet (SECURITY_DESIGN.md section 13.7a). */
function accountIdentifier(value: string | undefined): string {
  const text = value ?? '';
  if (!/^[2-9A-HJKMNP-Z]{8}$/.test(text))
    throw new Error('the account identifier is eight characters of its alphabet');
  return text;
}

/**
 * Runs `work` with a guard trigger of `table` switched off, and switches it on again whatever happened. The tables guard their own
 * history on purpose (a grant keeps its moments, a session is never back-dated, a challenge keeps its times), and the application
 * must never be able to change them; letting time pass is the one thing a test must do to them, and only as the administrator of its own
 * disposable database.
 */
async function withTriggerOff<T>(
  client: ArrangementClient,
  table: string,
  trigger: string,
  work: () => Promise<T>,
): Promise<T> {
  await client.query(`alter table ${table} disable trigger ${trigger}`);
  try {
    return await work();
  } finally {
    await client.query(`alter table ${table} enable trigger ${trigger}`);
  }
}

export const ARRANGEMENTS: Readonly<Record<string, Arrangement>> = {
  /**
   * Lets the time of a pending grant pass: it ends a minute ago and was issued two hours before that. The application then finds it
   * lapsed by the database's own clock, which is the clock a persisted expiry is judged by. A grant with no expiry (the bootstrap
   * secret) is not reached: it does not lapse.
   */
  'expire-setup-grant': {
    arguments: ['work email', 'purpose'],
    sample: ['a@b.example', 'STAFF_CREDENTIAL_SETUP'],
    async run(client, args) {
      const purpose = args[1] ?? '';
      if (!SETUP_PURPOSES.has(purpose)) throw new Error('purpose is not a staff grant purpose');
      const email = workEmail(args[0]);
      const result = await withTriggerOff(client, 'setup_grant', 'all', () =>
        client.query(
          `update setup_grant
              set issued_at = issued_at - interval '2 hours',
                  expires_at = clock_timestamp() - interval '1 minute'
            where principal_type = 'STAFF' and principal_id = ${IDENTITY}
              and purpose = $2 and state = 'PENDING' and expires_at is not null`,
          [email, purpose],
        ),
      );
      return result.rowCount ?? 0;
    },
  },

  /**
   * The same passing of time for a vendor's pending setup grant (row 12, the vendor half; S0.62), named by the account's identifier: the
   * one key a vendor has that is not a person's.
   */
  'expire-vendor-setup-grant': {
    arguments: ['account identifier'],
    sample: ['ABCDEFGH'],
    async run(client, args) {
      const identifier = accountIdentifier(args[0]);
      const result = await withTriggerOff(client, 'setup_grant', 'all', () =>
        client.query(
          `update setup_grant
              set issued_at = issued_at - interval '2 hours',
                  expires_at = clock_timestamp() - interval '1 minute'
            where principal_type = 'VENDOR' and principal_id = ${VENDOR_ACCOUNT}
              and purpose = 'VENDOR_CREDENTIAL_SETUP' and state = 'PENDING' and expires_at is not null`,
          [identifier],
        ),
      );
      return result.rowCount ?? 0;
    },
  },

  /** Lets the five minutes of a pending sign-in challenge pass. */
  'expire-mfa-challenge': {
    arguments: ['work email'],
    sample: ['a@b.example'],
    async run(client, args) {
      const email = workEmail(args[0]);
      const result = await withTriggerOff(
        client,
        'mfa_challenge',
        'mfa_challenge_update_guard',
        () =>
          client.query(
            `update mfa_challenge
              set issued_at = clock_timestamp() - interval '10 minutes',
                  expires_at = clock_timestamp() - interval '1 second'
            where staff_identity_id = ${IDENTITY} and state = 'PENDING'`,
            [email],
          ),
      );
      return result.rowCount ?? 0;
    },
  },

  /**
   * Lets `minutes` pass for the live sessions of an identity: issued, last active and expiring that much earlier. The guard that stops
   * the application from back-dating a session is switched off for the one update, and on again whatever happened.
   */
  'idle-session': {
    arguments: ['work email', 'minutes'],
    sample: ['a@b.example', '31'],
    async run(client, args) {
      const email = workEmail(args[0]);
      const period = minutes(args[1]);
      const result = await withTriggerOff(client, 'session', 'session_guard', () =>
        client.query(
          `update session
              set issued_at = issued_at - make_interval(mins => $2),
                  last_activity_at = last_activity_at - make_interval(mins => $2),
                  expires_at = expires_at - make_interval(mins => $2)
            where principal_type = 'STAFF' and principal_id = ${IDENTITY} and terminated_at is null`,
          [email, period],
        ),
      );
      return result.rowCount ?? 0;
    },
  },

  /**
   * Lets `days` pass for the trusted browsers an identity holds that are not removed: each was created, and ends, that much earlier. The
   * guard that keeps a trusted browser's moments write-once is switched off for the one update, and on again whatever happened. The
   * application then finds the seven days over by the database's own clock, which is the clock a persisted expiry is judged by.
   */
  'age-trusted-browsers': {
    arguments: ['work email', 'days'],
    sample: ['a@b.example', '8'],
    async run(client, args) {
      const email = workEmail(args[0]);
      const text = args[1] ?? '';
      if (!/^[0-9]{1,3}$/.test(text) || Number(text) < 1 || Number(text) > 400) {
        throw new Error('days is a whole number from 1 to 400');
      }
      const result = await withTriggerOff(
        client,
        'trusted_browser',
        'trusted_browser_update_guard',
        () =>
          client.query(
            `update trusted_browser
              set created_at = created_at - make_interval(days => $2),
                  expires_at = expires_at - make_interval(days => $2)
            where staff_identity_id = ${IDENTITY} and revoked_at is null`,
            [email, Number(text)],
          ),
      );
      return result.rowCount ?? 0;
    },
  },

  /**
   * Lets the minute of the rider challenge limit pass (`rate_limit_rider_challenge`: a rolling 60 seconds, counted on the database's clock):
   * every admission of that bucket is a minute and a second older. The limiter is the product's and is not gone around; only the time it
   * counts by moves, as it would in a minute. No argument: the run's database holds the run's admissions and no others, and a run that has
   * made none has nothing to age (it fails, as every arrangement that reaches no row does).
   */
  'lapse-rider-challenge-window': {
    arguments: [],
    sample: [],
    async run(client) {
      const result = await client.query(
        `update rate_limit_admission set admitted_at = admitted_at - interval '61 seconds'
          where bucket = 'rate_limit_rider_challenge'`,
      );
      return result.rowCount ?? 0;
    },
  },

  /** Lets the fifteen minutes of a lock pass: the lock has ended and the count of failures is as it was. */
  'lapse-lock': {
    arguments: ['work email'],
    sample: ['a@b.example'],
    async run(client, args) {
      const result = await client.query(
        `update staff_identity set locked_until = clock_timestamp() - interval '1 second'
          where work_email_canonical = $1 and locked_until is not null`,
        [workEmail(args[0])],
      );
      return result.rowCount ?? 0;
    },
  },

  /** Lets the fifteen minutes of a rider's lock pass, as `lapse-lock` does for a staff member: the lock has ended, the count of failures is as it was. */
  'lapse-rider-lock': {
    arguments: ['phone'],
    sample: ['+99900000001'],
    async run(client, args) {
      const result = await client.query(
        `update rider_identity set locked_until = clock_timestamp() - interval '1 second'
          where phone = $1 and locked_until is not null`,
        [phone(args[0])],
      );
      return result.rowCount ?? 0;
    },
  },

  /**
   * The pool of a day's confirmed pickups, as a run of real bookings would have left it (S1.25's journey): `count` requests of the demonstration
   * vendor, `CONFIRMED` and on no manifest, for the hub the vendor belongs to and for the service date given, each of three packages, with codes
   * and names that say they are fixtures. The booking itself is not walked, because it depends on what the seed does not hold (no zone alias, no
   * saved pickup location: OB-S1-02) and on the hour of the day (the booking cut-off); everything after the pool is the product's own. At most
   * eight, because a code is made from its place in the run (`ACC-PR-HXA2MN`, `ACC-PR-HXB3MN`, ...), which is how a journey names a request
   * without reading it. It fails when the vendor is not there, and a second call for the same codes is refused by the table.
   */
  'add-confirmed-pickups': {
    arguments: ['account identifier', 'service date', 'count'],
    sample: ['ABCDEFGH', '2026-11-03', '8'],
    async run(client, args) {
      const identifier = accountIdentifier(args[0]);
      const day = args[1] ?? '';
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day))
        throw new Error('the service date is YYYY-MM-DD');
      const count = Number(args[2] ?? '');
      if (!Number.isInteger(count) || count < 1 || count > 8) {
        throw new Error('count is a whole number from 1 to 8');
      }
      const codes = Array.from({ length: count }, (_, at) => fixturePickupCode(at));
      return confirmedPickups(client, identifier, day, codes);
    },
  },

  /**
   * One confirmed pickup for the rider onboarding journey (SLICE-009, S9.10), so that the rider the journey made through the Ops Portal can be given a run through the real screens: the
   * request of the place after the four the manifest journey's pool holds (`ACC-PR-HXE6MN`), `CONFIRMED` and on no manifest, for the hub the vendor belongs to and for the service date given.
   * The same rows as `add-confirmed-pickups` writes, in a place of their own so that the two never meet on a code. It fails when the vendor is not there, and a second call is refused by the table.
   */
  'add-onboarding-pickup': {
    arguments: ['account identifier', 'service date'],
    sample: ['ABCDEFGH', '2026-11-03'],
    async run(client, args) {
      const identifier = accountIdentifier(args[0]);
      const day = args[1] ?? '';
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day))
        throw new Error('the service date is YYYY-MM-DD');
      return confirmedPickups(client, identifier, day, [
        fixturePickupCode(ONBOARDING_PICKUP_PLACE),
      ]);
    },
  },

  /**
   * A run of the hub that its rider has finished collecting, as a day of real work would have left it (the orders' journey, Run G2): the run is **in progress and held by the rider**,
   * with two stops of the demonstration vendor, both counted and closed. The first is counted with the photo of every parcel (a vendor to be checked in against its door photos) and the
   * second with the exception Ops gives to let a count through without them (a vendor to be counted without photos), each named for what it is. The rider's collection (the arrival,
   * the photographs, the vendor's code, the count) is not walked, because the Rider app does not exist and its photographs need a store a journey does not run; **the rider's own act
   * after it is the product's**: the journey hands the run over to the hub through the real route (`submitHubHandover`), which completes the run and opens each stop's intake, and every
   * act after that is an operation of the product. The rows are the ones the database kit's `handOver` arranges (`test/database/support/handed-over.ts`), written in the same order and in
   * one transaction, the guards of the two tables that hold bytes put aside for those two statements alone, as the kit does. **Each collection's handshake is confirmed**, as the vendor's code at the door leaves it: it is
   * the moment custody passed, which every order is dated from. It fails when the rider or the vendor is not there.
   */
  'add-collected-run': {
    arguments: [
      'rider phone',
      'account identifier',
      'service date',
      'photographed parcels',
      'unphotographed parcels',
    ],
    sample: ['+99900000001', 'ABCDEFGH', '2026-11-03', '17', '18'],
    async run(client, args) {
      const number = riderPhone(args[0]);
      const identifier = accountIdentifier(args[1]);
      const day = args[2] ?? '';
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day))
        throw new Error('the service date is YYYY-MM-DD');
      return collectedRun(client, {
        riderPhone: number,
        identifier,
        day,
        manifestCode: 'ACC-MF-HXJ2MN',
        stops: [
          {
            counted: parcelsCounted(args[3]),
            photographed: true,
            code: 'ACC-PR-HXJ2MN',
            sender: 'Fixture Kente Crafts',
          },
          {
            counted: parcelsCounted(args[4]),
            photographed: false,
            code: 'ACC-PR-HXK3MN',
            sender: 'Fixture Adwoa Stalls',
          },
        ],
        custody: 'RECENT',
      });
    },
  },

  /**
   * The run of a delivery's own walk (SLICE-002, E6, Batch 11; arrangement A1): ONE run its rider has finished collecting, in progress and held by the rider, with ONE stop of the demonstration vendor, counted with the
   * photograph of every parcel (the vendor is checked in by "All N here" on the real screens), `parcels` of them (1 to 8), for the hub's current day, and **the custody of its collection dated noon of the hub's previous
   * day** (`Custody`, `PREVIOUS_DAY`). The real itemization, made later on the real screens, then promises each order the first served day after yesterday, which is today whenever the order's service area is served today, so
   * that the run can be planned, called, approved, received and started on the day it is made: the orders' journey (`add-collected-run`) dates its custody half an hour ago, and its orders are promised the day after today. The
   * sender's default payer is the recipient, so each order owes its own fee at the door. Its place (0 to 6) names the run and its request (`deliveryRunCodes`), so that each journey of the walk has a run of its own and no two
   * meet on a code: a place made twice is refused by the table. Everything else is the collected run of the orders' journey, which this shares statement for statement (`collectedRun`): the rider's own act after it is the
   * product's (`submitHubHandover`). It fails when the rider or the vendor is not there.
   */
  'add-collected-delivery': {
    arguments: ['rider phone', 'account identifier', 'place', 'parcels'],
    sample: ['+99900000001', 'ABCDEFGH', '5', '8'],
    async run(client, args) {
      const number = riderPhone(args[0]);
      const identifier = accountIdentifier(args[1]);
      const place = deliveryPlace(args[2]);
      const parcels = deliveryParcels(args[3]);
      const codes = deliveryRunCodes(place);
      return collectedRun(client, {
        riderPhone: number,
        identifier,
        day: null,
        manifestCode: codes.manifest,
        stops: [
          {
            counted: parcels,
            photographed: true,
            code: codes.request,
            sender: `Fixture Delivery Stall ${DELIVERY_SENDERS[place] ?? ''}`,
          },
        ],
        custody: 'PREVIOUS_DAY',
      });
    },
  },

  /**
   * A name by which an address is placed in a zone of the hub (Run K): the seed holds no zone alias (OB-S1-02), so no address is placed by the server and the checker's request for an address that moves the route or the
   * price (S1.39g) has nothing to walk. One alias, of the kind AREA, for one zone of the launch hub, named by its code. The words are the arrangement's argument and are written lower case, as the hub's own are.
   */
  'add-zone-alias': {
    arguments: ['alias', 'zone code'],
    sample: ['kasoa', 'KASOA_CORRIDOR'],
    async run(client, args) {
      const alias = (args[0] ?? '').trim().toLowerCase();
      if (!/^[a-z][a-z ]{1,40}$/.test(alias)) throw new Error('an alias is words of letters');
      const code = args[1] ?? '';
      if (!/^[A-Z_]{3,40}$/.test(code)) throw new Error('a zone is named by its code');
      const made = await client.query(
        `insert into service_zone_alias (id, hub_id, zone_id, alias, kind)
         select gen_random_uuid(), z.hub_id, z.id, $1, 'AREA' from service_zone z where z.code = $2`,
        [alias, code],
      );
      return made.rowCount ?? 0;
    },
  },

  /**
   * The weekday a corridor's flat fee is for, moved (found by the hosted run of Thursday 3 December 2026). The seed prices a corridor at the flat fee of Accra & Tema on its batch day, Friday, and at its higher off-day fee on
   * any other day the hub serves, so an order moved into a corridor is priced differently only when it is committed for a day that is not Friday, and no journey chooses that day: the order is committed for the next day the hub serves, on a
   * clock that is not the journey's. The next version of the corridor's base fee is written, with the same amount, for the one weekday given; `SUN`, a day the hub does not serve, makes every day it does serve an off day for the corridor, so the
   * move always shows a difference. The seed's own version is left as it was: settings are versioned, and the new version is effective from the moment of the arrangement.
   */
  'set-corridor-batch-day': {
    arguments: ['service area', 'weekday'],
    sample: ['KASOA_CORRIDOR', 'SUN'],
    async run(client, args) {
      const area = args[0] ?? '';
      if (!/^[A-Z_]{3,40}$/.test(area)) throw new Error('a service area is named by its code');
      const day = args[1] ?? '';
      if (!WEEKDAYS.includes(day)) {
        throw new Error('a weekday is MON, TUE, WED, THU, FRI, SAT or SUN');
      }
      const made = await client.query(
        `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
         select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1,
                jsonb_build_object('amount_minor', s.value -> 'amount_minor', 'days', jsonb_build_array($2::text)),
                s.unit, clock_timestamp(), s.created_by
           from hub_setting s
          where s.setting_key = 'service_area_base_fee' and s.scope_ref = $1
            and s.version = (select max(v.version) from hub_setting v
                              where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)`,
        [area, day],
      );
      return made.rowCount ?? 0;
    },
  },

  /**
   * The one authority the real seed grants to no bundle, arranged for a run's own database only (SLICE-002, E6, Batch 11; arrangement A2; the owner's decision that `dispatch.run.dispatch` is granted to no bundle stands, and
   * so does the seed): a staff bundle named `Fixture dispatch approver (e2e)` that holds what `Ops Staff` holds and, besides, the key to approve, receive and recall a load (`dispatch.run.dispatch`) at the reach of the
   * run-building key (`dispatch.run.create`), as the database kit's own fixture does (`bundleThatApproves`, `test/database/support/load-approvals.ts`). **It is a fixture authority, and the evidence that uses it says so.**
   * The journey makes its officer through the real "Add a staff profile" screen (its roles are every bundle of the staff audience: `listAssignableStaffRoleBundles`), the officer signs in as Ops Staff does (the bundle
   * copies Ops Staff's `privileged`, which is false: no second step) and the session carries the key (the snapshot copies the bundle's grants at the sign-in). The bundle is new, so nothing holds it: no policy lock is
   * taken and no revision is raised, and no row of a bundle that exists is written. The statements are the cluster administrator's, on a disposable database, as the kit's are: no operation of the product makes a bundle.
   * It fails when `Ops Staff`, or its run-building key, is not there (nothing of it is kept), and when it is made twice (the name is the table's unique key).
   */
  'add-dispatch-approver-bundle': {
    arguments: [],
    sample: [],
    async run(client) {
      const bundle = randomUUID();
      await client.query('begin');
      try {
        const made = await client.query(
          `insert into role_bundle (id, name, audience, privileged)
           select $1::uuid, 'Fixture dispatch approver (e2e)', b.audience, b.privileged
             from role_bundle b where b.name = 'Ops Staff' and b.audience = 'STAFF'`,
          [bundle],
        );
        if ((made.rowCount ?? 0) === 0) {
          await client.query('rollback');
          return 0;
        }
        // The key first, at the reach of the run-building key; a bundle that could not be given it is not kept.
        const key = await client.query(
          `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
           select $1::uuid, 'dispatch.run.dispatch', g.hub_scope, g.ownership_scope, g.tier
             from role_bundle_grant g join role_bundle b on b.id = g.bundle_id
            where b.name = 'Ops Staff' and g.permission_key = 'dispatch.run.create'`,
          [bundle],
        );
        if ((key.rowCount ?? 0) === 0) {
          await client.query('rollback');
          return 0;
        }
        // Then what Ops Staff holds, as it holds it (the run-building key included, so that this reaches a row whenever the key did).
        const rest = await client.query(
          `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
           select $1::uuid, g.permission_key, g.hub_scope, g.ownership_scope, g.tier
             from role_bundle_grant g join role_bundle b on b.id = g.bundle_id
            where b.name = 'Ops Staff' and g.permission_key <> 'dispatch.run.dispatch'`,
          [bundle],
        );
        await client.query('commit');
        return (key.rowCount ?? 0) + (rest.rowCount ?? 0);
      } catch (error) {
        await client.query('rollback').catch(() => undefined);
        throw error;
      }
    },
  },

  /**
   * The hub's delivery-morning time of day (SLICE-002, E6, Batch 11; arrangement A3; `delivery_morning_sms_time`, settings.md section 7.3): **the owner has not set it** (D-02-53(a): no default is invented), so the setting
   * is a fixture of a run's own database, and the evidence that uses it says so. While it is unset the Ops record shows a parcel's morning text as `NOT_CONFIGURED` ("No time is set for the hub"), and the early send is offered where the record says it may go (`may_send_now`, the server's own decision:
   * Batch 13, C3, and Batch 14, item 05), because the service itself (`sendPreDeliverySms`, `melarc.request_morning_notice`) does not ask for the setting. A time later than the walk keeps the
   * text `NOT_DUE` for the whole walk, so that the early send is offered, the scheduler (the delivery worker's day-end lane, which decides only from the time on) reaches nothing, and the one text is the officer's. The next
   * version of the setting is written for each hub that is configured, effective now, as `HH:MM` on the hub's clock; a setting is never rewritten (the table refuses it), and a second call is a later version.
   */
  'set-morning-sms-time': {
    arguments: ['time of day'],
    sample: ['06:47'],
    async run(client, args) {
      const time = timeOfDay(args[0]);
      const made = await client.query(
        `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
         select gen_random_uuid(), h.id, 'delivery_morning_sms_time', '',
                coalesce((select max(v.version) from hub_setting v
                           where v.hub_id = h.id and v.setting_key = 'delivery_morning_sms_time' and v.scope_ref = ''), 0) + 1,
                to_jsonb($1::text), 'time of day, Africa/Accra', clock_timestamp(), $2
           from hub h
          where exists (select 1 from hub_setting c where c.hub_id = h.id)`,
        [time, ARRANGED_ACTOR],
      );
      return made.rowCount ?? 0;
    },
  },
};

/** The actor of arranged rows, as the database kit's is: nobody a journey signs in as. */
const ARRANGED_ACTOR = '5eed0000-0000-4000-8000-0000000000e1';

/** What one stop of a collected run is made of. */
interface CollectedStop {
  readonly counted: number;
  /** With the photograph of every parcel; otherwise counted with the exception Ops gives to let a count through without them. */
  readonly photographed: boolean;
  readonly code: string;
  readonly sender: string;
}

/**
 * How the moment custody passed (`collection_record.handshake_confirmed_at`, which every order is dated from: `melarc.pickup_custody_at`) is dated. Each is the whole of a statement and never a statement with a hole in it:
 * nothing is put into the text of one.
 *
 * - `RECENT`: thirty minutes ago, as the orders' journey has always had it, so that every order it makes is promised the first served day after TODAY.
 * - `PREVIOUS_DAY`: noon of the hub's previous calendar day (`Africa/Accra`, which has no daylight saving: the zone the API reads the day by, `hubCalendarDate`), taken from the instant the transaction began (`now()`, the instant
 *   the run's own day is taken from), so that the real itemization, made later on the real screens, promises each order the first served day after yesterday: today, whenever today is a day the order's service area is served
 *   (Monday to Saturday for Accra & Tema; a corridor on its batch day only). Nothing reads the custody against any other moment of the run: the rest of the run is left as the orders' journey has it.
 */
type Custody = 'RECENT' | 'PREVIOUS_DAY';

const CUSTODY_STATEMENTS: Readonly<Record<Custody, string>> = {
  RECENT: `update collection_record set handshake_channel = 'PORTAL', handshake_confirmed_at = clock_timestamp() - interval '30 minutes' where id = $1`,
  PREVIOUS_DAY: `update collection_record set handshake_channel = 'PORTAL',
                        handshake_confirmed_at = (((now() at time zone 'Africa/Accra')::date - 1) + time '12:00') at time zone 'Africa/Accra'
                  where id = $1`,
};

/** A run its rider has finished collecting, as the entries `add-collected-run` and `add-collected-delivery` ask for it. */
interface CollectedRun {
  readonly riderPhone: string;
  readonly identifier: string;
  /** `YYYY-MM-DD`, or none for the hub's current day, which the database takes (`Africa/Accra`) from the instant of the transaction. */
  readonly day: string | null;
  readonly manifestCode: string;
  readonly stops: readonly CollectedStop[];
  readonly custody: Custody;
}

/**
 * The run that `add-collected-run` and `add-collected-delivery` leave: in progress, held by the rider, one stop of the vendor for each of `stops`, each counted and closed, and its collection's handshake confirmed.
 * The rows are the ones the database kit's `handOver` arranges (`test/database/support/handed-over.ts`), written in the same order and in one transaction, the guards of the two tables that hold bytes put aside for those
 * statements alone, as the kit does. It reaches no row, and rolls back, when the rider or the vendor is not there.
 */
async function collectedRun(client: ArrangementClient, run: CollectedRun): Promise<number> {
  const manifest = randomUUID();
  await client.query('begin');
  try {
    const made = await client.query(
      `insert into pickup_manifest (id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, dispatched_at, started_at, created_by)
       select $1, $6, o.responsible_hub_id, coalesce($2::date, (now() at time zone 'Africa/Accra')::date), 'IN_PROGRESS', r.id, clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours',
              clock_timestamp() - interval '1 hour', $3
         from vendor_account a
         join vendor_organization o on o.id = a.vendor_organization_id
         join rider_identity r on r.phone = $4 and r.status <> 'REJECTED'
        where a.account_identifier = $5`,
      [manifest, run.day, ARRANGED_ACTOR, run.riderPhone, run.identifier, run.manifestCode],
    );
    const reached = made.rowCount ?? 0;
    if (reached === 0) {
      await client.query('rollback');
      return 0;
    }
    for (const [at, stop] of run.stops.entries()) {
      const request = randomUUID();
      const stopId = randomUUID();
      const record = randomUUID();
      await client.query(
        `insert into pickup_request (id, code, vendor_organization_id, sender_name, responsible_hub_id, pickup_intent, state, declared_package_count,
                                     resolved_pickup_location, primary_phone, scheduled_service_date, default_payer_intent, created_by, confirmed_at, confirmed_by,
                                     rider_assigned)
         select $1, $2, o.id, $3, o.responsible_hub_id, 'OWN_PACKAGES', 'CONFIRMED', $4::int, '{"address":"Demonstration shop (fixture)"}'::jsonb, '+99900000011',
                coalesce($5::date, (now() at time zone 'Africa/Accra')::date), 'RECIPIENT_PAYS', $6, clock_timestamp(), $6, true
           from vendor_account a join vendor_organization o on o.id = a.vendor_organization_id
          where a.account_identifier = $7`,
        [request, stop.code, stop.sender, stop.counted, run.day, ARRANGED_ACTOR, run.identifier],
      );
      await client.query(
        `insert into pickup_stop (id, pickup_manifest_id, pickup_request_id, responsible_hub_id, sequence, state, arrived_at, pickup_summary)
         select $1, $2, $3, m.responsible_hub_id, $4::int, 'ARRIVED', clock_timestamp() - interval '40 minutes',
                jsonb_build_object('reference', $5::text, 'sender_display_name', $6::text, 'declared_package_count', $7::int,
                                   'resolved_pickup_location', jsonb_build_object('address', 'Demonstration shop (fixture)'), 'location_note', null, 'contact_phone', '+99900000011')
           from pickup_manifest m where m.id = $2`,
        [stopId, manifest, request, at + 1, stop.code, stop.sender, stop.counted],
      );
      if (stop.photographed) {
        await client.query('set local session_replication_role = replica');
        await client.query(
          `insert into evidence (id, owner_type, owner_id, purpose, captured_at, captured_by_actor, captured_by_principal_type, storage_ref, responsible_hub_id,
                                 vendor_organization_id, access_rule, retention_policy, state, content_type, byte_size, checksum_sha256, upload_ttl_seconds,
                                 upload_expires_at, uploaded_at, validated_signature, scanner, scanner_signature_version, scanned_at)
           select gen_random_uuid(), 'PICKUP_STOP', $1::uuid, 'PARCEL_PHOTO', clock_timestamp() - interval '45 minutes', r.id, 'RIDER',
                  'ev/' || md5(random()::text || clock_timestamp()::text || n::text), m.responsible_hub_id, o.id,
                  'SUBJECT_READERS', 'PICKUP_STOP_EVIDENCE', 'STORED', 'image/jpeg', 100, repeat('a', 64), 900, clock_timestamp() + interval '15 minutes',
                  clock_timestamp(), 'JPEG', 'journey', '1', clock_timestamp()
             from generate_series(1, $2::int) as n
             join pickup_manifest m on m.id = $3
             join rider_identity r on r.id = m.assigned_rider_id
             join vendor_account a on a.account_identifier = $4
             join vendor_organization o on o.id = a.vendor_organization_id`,
          [stopId, stop.counted, manifest, run.identifier],
        );
        await client.query('set local session_replication_role = origin');
      }
      await client.query(
        `insert into collection_record (id, pickup_stop_id, responsible_hub_id, declared_count, collected_count, variance, handshake_type, recorded_by)
         select $1, s.id, s.responsible_hub_id, $2::int, $2::int, 'MATCH', 'VENDOR_ENTERED_RIDER_DISPLAYED', m.assigned_rider_id
           from pickup_stop s join pickup_manifest m on m.id = s.pickup_manifest_id where s.id = $3`,
        [record, stop.counted, stopId],
      );
      if (stop.photographed) {
        await client.query(
          `insert into collection_parcel_photo (evidence_id, collection_record_id)
           select e.id, $1 from evidence e where e.owner_id = $2 and e.purpose = 'PARCEL_PHOTO'`,
          [record, stopId],
        );
      } else {
        await client.query('set local session_replication_role = replica');
        await client.query(
          `insert into parcel_photo_exception (id, pickup_stop_id, responsible_hub_id, authorised_by, authorised_at, note)
           select gen_random_uuid(), s.id, s.responsible_hub_id, (select id from staff_identity order by created_at limit 1), clock_timestamp(),
                  'arranged by the journey'
             from pickup_stop s where s.id = $1`,
          [stopId],
        );
        await client.query('set local session_replication_role = origin');
      }
      await client.query(
        `update pickup_stop set state = 'COLLECTED', resolved_at = clock_timestamp() where id = $1`,
        [stopId],
      );
      // The vendor's code was entered at the door: the collection's handshake is confirmed, which is the moment custody passed and what every order is dated from (`melarc.pickup_custody_at`), as `Custody` dates it.
      await client.query(CUSTODY_STATEMENTS[run.custody], [record]);
    }
    await client.query('commit');
    return reached;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  }
}

/** The senders of the collected deliveries, by place: each run is of a vendor named for its place, in letters only (a number typed into a name is masked on the screens). */
const DELIVERY_SENDERS: readonly string[] = [
  'Alpha',
  'Bravo',
  'Charlie',
  'Delta',
  'Echo',
  'Foxtrot',
  'Golf',
];

/**
 * The codes of the run and of its request of the nth collected delivery (from 0 to 6), in the alphabet of an operational code and in a place of their own: no other arrangement writes one of them (the pool's are
 * `fixturePickupCode`, the orders' journey's run is `HXJ2MN` and `HXK3MN`), so that the journeys of the walk meet on no code, and a place made twice is refused by the table.
 */
export function deliveryRunCodes(place: number): {
  readonly manifest: string;
  readonly request: string;
} {
  const tail = `HX${'PQRSTUV'.charAt(place)}${String(place + 2)}MN`;
  return { manifest: `ACC-MF-${tail}`, request: `ACC-PR-${tail}` };
}

/** The place of the onboarding journey's one pickup request among the arranged codes: after the four of the manifest journey's pool. */
export const ONBOARDING_PICKUP_PLACE = 4;

/** Confirmed pickups of the demonstration vendor with the codes given, on no manifest, for the day (the rows of `add-confirmed-pickups` and `add-onboarding-pickup`). */
async function confirmedPickups(
  client: ArrangementClient,
  identifier: string,
  day: string,
  codes: readonly string[],
): Promise<number> {
  const result = await client.query(
    `insert into pickup_request (id, code, vendor_organization_id, sender_name, responsible_hub_id, pickup_intent, state,
                                 declared_package_count, resolved_pickup_location, primary_phone, scheduled_service_date,
                                 default_payer_intent, created_by, confirmed_at, confirmed_by)
     select gen_random_uuid(), c.code, o.id, 'Demonstration Sender (fixture)', o.responsible_hub_id, 'OWN_PACKAGES', 'CONFIRMED',
            3, '{"address":"Demonstration shop (fixture)"}'::jsonb, '+99900000011', $2::date, 'RECIPIENT_PAYS', $3,
            clock_timestamp(), $3
       from unnest($4::text[]) as c(code)
       join vendor_account a on a.account_identifier = $1
       join vendor_organization o on o.id = a.vendor_organization_id`,
    [identifier, day, ARRANGED_ACTOR, codes],
  );
  return result.rowCount ?? 0;
}

/** The code of the nth arranged pickup request (from 0), in the alphabet of an operational code (no 0, O, 1, I or L). */
export function fixturePickupCode(at: number): string {
  return `ACC-PR-HX${'ABCDEFGH'.charAt(at)}${String(at + 2)}MN`;
}

/** Runs a named arrangement and returns how many rows it reached. Refuses a name that is not in the list, and a change that reached none. */
export async function arrange(
  client: ArrangementClient,
  name: string,
  args: readonly string[],
): Promise<number> {
  const arrangement = Object.hasOwn(ARRANGEMENTS, name) ? ARRANGEMENTS[name] : undefined;
  if (arrangement === undefined) throw new Error(`${name} is not an arrangement`);
  if (args.length !== arrangement.arguments.length) {
    throw new Error(
      `${name} takes ${String(arrangement.arguments.length)} arguments (${arrangement.arguments.join(', ')})`,
    );
  }
  const reached = await arrangement.run(client, args);
  if (reached === 0) throw new Error(`${name} changed no row: the thing to arrange is not there`);
  return reached;
}

export interface Observation {
  readonly text: string;
  /** What names the identity: a staff member's work email unless said otherwise, a vendor account's identifier, a rider's phone. */
  readonly key?: 'account identifier' | 'phone';
}

/** A rider's phone, as it signs in: E.164. */
function phone(value: string | undefined): string {
  const text = value ?? '';
  if (!/^\+[1-9][0-9]{7,14}$/.test(text))
    throw new Error('the phone is a number in the form of E.164');
  return text;
}

export const OBSERVATIONS: Readonly<Record<string, Observation>> = {
  /** The authenticators of an identity, oldest first, by status. */
  factors: {
    text: `select f.status, f.created_by_purpose as purpose
             from mfa_factor f join staff_identity s on s.id = f.staff_identity_id
            where s.work_email_canonical = $1 order by f.ordinal`,
  },
  /** The sessions of an identity, oldest first: whether each is live and, if not, why it ended. */
  sessions: {
    text: `select (x.terminated_at is null) as live, x.termination_reason as reason
             from session x join staff_identity s on s.id = x.principal_id
            where x.principal_type = 'STAFF' and s.work_email_canonical = $1 order by x.issued_at, x.id`,
  },
  /** The grants an identity has been given, oldest first, by purpose and state. */
  'setup-grants': {
    text: `select g.purpose, g.state
             from setup_grant g join staff_identity s on s.id = g.principal_id
            where g.principal_type = 'STAFF' and s.work_email_canonical = $1 order by g.issued_at, g.id`,
  },
  /** The failed-sign-in count of an identity and whether it is locked now. */
  lock: {
    text: `select failed_attempt_count as failures,
                  (locked_until is not null and locked_until > clock_timestamp()) as locked
             from staff_identity where work_email_canonical = $1`,
  },
  /**
   * The trusted browsers of an identity, oldest first: whether each is valid now, whether it has stood in for a code, and why it was
   * removed. It reads no credential and no hash.
   */
  'trusted-browsers': {
    text: `select (t.revoked_at is null and t.expires_at > clock_timestamp()) as valid,
                  (t.last_used_at is not null) as used, t.revocation_cause as cause
             from trusted_browser t join staff_identity s on s.id = t.staff_identity_id
            where s.work_email_canonical = $1 order by t.created_at, t.id`,
  },
  /** The sessions of a vendor account, by its identifier, oldest first: whether each is live and, if not, why it ended (S0.62). */
  'vendor-sessions': {
    key: 'account identifier',
    text: `select (x.terminated_at is null) as live, x.termination_reason as reason
             from session x join vendor_account a on a.id = x.principal_id
            where x.principal_type = 'VENDOR' and a.account_identifier = $1 order by x.issued_at, x.id`,
  },
  /** The failed-sign-in count of a vendor account, by its identifier, and whether it is locked now (row 13, the vendor). */
  'vendor-lock': {
    key: 'account identifier',
    text: `select c.failed_attempt_count as failures,
                  (c.locked_until is not null and c.locked_until > clock_timestamp()) as locked
             from vendor_credential c join vendor_account a on a.id = c.vendor_account_id
            where a.account_identifier = $1`,
  },
  /** The sessions of a rider, by the phone it signs in with, oldest first: whether each is live and, if not, why it ended (rows 7, 9). */
  'rider-sessions': {
    key: 'phone',
    text: `select (x.terminated_at is null) as live, x.termination_reason as reason
             from session x join rider_identity r on r.id = x.principal_id
            where x.principal_type = 'RIDER' and r.phone = $1 order by x.issued_at, x.id`,
  },
  /** The failed-sign-in count of a rider, by phone, and whether it is locked now (row 13, the rider). */
  'rider-lock': {
    key: 'phone',
    text: `select failed_attempt_count as failures,
                  (locked_until is not null and locked_until > clock_timestamp()) as locked
             from rider_identity where phone = $1 and status <> 'REJECTED'`,
  },
  /** The audit events that name an identity as their actor or their object, oldest first. */
  'audit-codes': {
    text: `select e.event_code as code, e.outcome
             from audit_event e join staff_identity s on (e.actor_id = s.id or e.object_id = s.id)
            where s.work_email_canonical = $1 order by e.recorded_at, e.id`,
  },
};

/** Runs a named observation and returns its rows. */
export async function observe(
  client: ArrangementClient,
  name: string,
  args: readonly string[],
): Promise<readonly unknown[]> {
  const observation = Object.hasOwn(OBSERVATIONS, name) ? OBSERVATIONS[name] : undefined;
  if (observation === undefined) throw new Error(`${name} is not an observation`);
  const key = observation.key ?? 'work email';
  if (args.length !== 1) throw new Error(`${name} takes 1 argument (${key})`);
  const value =
    key === 'account identifier'
      ? accountIdentifier(args[0])
      : key === 'phone'
        ? phone(args[0])
        : workEmail(args[0]);
  return (await client.query(observation.text, [value])).rows;
}
