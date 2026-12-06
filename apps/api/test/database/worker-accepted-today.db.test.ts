import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { AesGcmSecretCipher } from '../../src/platform/auth/crypto/aes-gcm.secret-cipher.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { WorkerJobStore } from '../../src/platform/delivery/worker/worker-job-store.js';
import { localKeys } from '../../src/test-support/key-config.js';
import { closeAll } from '../support/teardown.js';
import { openAdmin, type Admin } from './support/admin.js';
import { buildService, type BuiltService } from './support/service.js';
import { createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * The ceiling on the credential messages (OB-S1-71; the Product Owner's order of 5 December 2026) counts what the providers took today: the
 * `ACCEPTED` jobs whose acceptance the database wrote since the UTC midnight, for one person and in all. The ceiling stops a message by this
 * count, so each way a job is or is not in it is held here on its own, read as the worker's own login reads it (`melarc_worker_runtime`,
 * under the `credential_delivery` capability).
 */

let database: TestDatabase;
let work: BuiltService;
let admin: Admin;
let store: WorkerJobStore;

beforeAll(async () => {
  database = await createTestDatabase();
  work = buildService(database, { poolMax: 2, login: WORKER_RUNTIME_ROLE });
  admin = await openAdmin(database);
  store = new WorkerJobStore({
    database: work.service,
    cipher: new AesGcmSecretCipher(localKeys()),
    clock: new SystemClock(),
  });
});

afterAll(async () => {
  await closeAll([
    () => (admin as Admin | undefined)?.close(),
    () => (work as BuiltService | undefined)?.close(),
    () => (database as TestDatabase | undefined)?.drop(),
  ]);
});

beforeEach(async () => {
  await admin.query('delete from credential_delivery_job');
});

/** The UTC midnight that began today, as the database reckons it, written as an expression of the database's own clock. */
const MIDNIGHT = "(date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC')";

type PrincipalType = 'STAFF' | 'VENDOR';

interface Job {
  readonly state: 'ACCEPTED' | 'FAILED' | 'QUEUED';
  readonly principalType: PrincipalType;
  readonly principalId: string;
  /** For an accepted job: when the database wrote its acceptance, as an expression. */
  readonly acceptedAt?: string;
}

/** A row in the state the table's constraints admit for it (migration 0009), arranged as the administrator, past row-level security. */
async function arrange(job: Job): Promise<void> {
  const live = job.state === 'QUEUED';
  const accepted = job.state === 'ACCEPTED';
  const at = job.acceptedAt ?? "now() - interval '1 minute'";
  await admin.query(
    `insert into credential_delivery_job (id, kind, redemption_record_type, redemption_record_id, principal_type, principal_id, channel,
                                          state, attempt_count, next_attempt_at, expires_at, accepted_at, lease_owner, lease_version,
                                          lease_expires_at, provider_dedupe_id, outcome_class, payload_ciphertext, payload_nonce,
                                          payload_key_version, payload_envelope_version, payload_erased_at, created_at)
     values ($1, 'SETUP_GRANT', 'SETUP_GRANT', $2, $5, $3, 'EMAIL', '${job.state}', ${job.state === 'QUEUED' ? '0' : '1'},
             now() - interval '1 second', now() + interval '1 hour', ${accepted ? at : 'null'}, null, 0, null, $4,
             ${accepted ? "'ACCEPTED'" : job.state === 'FAILED' ? "'REJECTED'" : 'null'},
             ${live ? "decode(repeat('ab', 40), 'hex')" : 'null'}, ${live ? "decode(repeat('cd', 12), 'hex')" : 'null'},
             ${live ? '1' : 'null'}, ${live ? '1' : 'null'}, ${live ? 'null' : 'now()'}, ${accepted ? `(${at}) - interval '1 minute'` : "now() - interval '1 minute'"})`,
    [randomUUID(), randomUUID(), job.principalId, randomUUID(), job.principalType],
  );
}

const PERSON = randomUUID();
const OTHER = randomUUID();
const staff = (id: string): { type: PrincipalType; id: string } => ({ type: 'STAFF', id });

describe('the credential messages a provider took today', () => {
  // Break caught: a count that is not zero when nothing was sent, which would stop the first message of the day.
  it('is zero for the person and in all when nothing was accepted', async () => {
    expect(await store.acceptedToday(staff(PERSON))).toStrictEqual({ person: 0, overall: 0 });
  });

  // Break caught: the person's count and the day's confused for each other, or one person's messages counted as another's.
  it('counts the person’s messages and every message, separately', async () => {
    await arrange({ state: 'ACCEPTED', principalType: 'STAFF', principalId: PERSON });
    await arrange({
      state: 'ACCEPTED',
      principalType: 'STAFF',
      principalId: PERSON,
      acceptedAt: `${MIDNIGHT} + interval '2 seconds'`,
    });
    await arrange({ state: 'ACCEPTED', principalType: 'STAFF', principalId: OTHER });
    await arrange({ state: 'ACCEPTED', principalType: 'VENDOR', principalId: OTHER });

    expect(await store.acceptedToday(staff(PERSON))).toStrictEqual({ person: 2, overall: 4 });
    expect(await store.acceptedToday(staff(OTHER))).toStrictEqual({ person: 1, overall: 4 });
  });

  // Break caught: a vendor and a staff member who happen to share an identifier being counted as one person.
  it('tells a staff member from a vendor of the same identifier', async () => {
    await arrange({ state: 'ACCEPTED', principalType: 'VENDOR', principalId: PERSON });

    expect(await store.acceptedToday(staff(PERSON))).toStrictEqual({ person: 0, overall: 1 });
    expect(await store.acceptedToday({ type: 'VENDOR', id: PERSON })).toStrictEqual({
      person: 1,
      overall: 1,
    });
  });

  // Break caught: a day counted from the wrong midnight (a rolling day, or the server's own zone), which would lift the ceiling at the wrong hour.
  it('begins the day at the UTC midnight and not before', async () => {
    await arrange({
      state: 'ACCEPTED',
      principalType: 'STAFF',
      principalId: PERSON,
      acceptedAt: `${MIDNIGHT} - interval '1 second'`,
    });
    expect(await store.acceptedToday(staff(PERSON))).toStrictEqual({ person: 0, overall: 0 });

    await arrange({
      state: 'ACCEPTED',
      principalType: 'STAFF',
      principalId: PERSON,
      acceptedAt: `${MIDNIGHT} + interval '2 seconds'`,
    });
    expect(await store.acceptedToday(staff(PERSON))).toStrictEqual({ person: 1, overall: 1 });
  });

  // Break caught: a message that was refused or that is still waiting counted as one the provider took: the ceiling bounds what is paid for.
  it('counts accepted jobs only', async () => {
    await arrange({ state: 'FAILED', principalType: 'STAFF', principalId: PERSON });
    await arrange({ state: 'QUEUED', principalType: 'STAFF', principalId: PERSON });

    expect(await store.acceptedToday(staff(PERSON))).toStrictEqual({ person: 0, overall: 0 });
  });
});
