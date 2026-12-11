import { sql } from 'drizzle-orm';

import type { DatabaseService } from '../../database/database.service.js';
import type { SecurityContext } from '../../database/transaction-context.js';
import { DELIVERY_WORKER_PRINCIPAL_ID } from '../../delivery/delivery-parameters.js';
import type { GaugeReading } from '../../metrics/exposition.js';
import { randomUUIDv7 } from '../crypto/uuid-v7.js';
import type { Clock } from '../ports/clock.port.js';
import { SESSION_PRINCIPALS, type SessionPrincipal } from './identity-administration-vocabulary.js';

/**
 * The production detector of an access-ending act that succeeded and left a session usable (D-09-23; the Product Owner's decisions of 6 and 7 December 2026; OBSERVABILITY_AND_RECOVERY.md section 3, the *Identity
 * administration* row, and section 4.3f). Every act that ends someone's access (a suspension, an offboarding, a rider made unavailable, the approval of a bundle change) ends **all** the person's unended sessions in its own
 * transaction, and a session is issued only to a person who is `ACTIVE`, under the bundle they hold, with their row locked. So in a working platform the two counts read here are **zero**, and any other figure is a session
 * that outlived its person's standing or bundle, whichever act or path left it, which the counters of the acts cannot see (they count an act that failed, not one that succeeded and left something behind).
 *
 * **Everything it reads is one database function** (`melarc.sessions_outliving_access`, migration 0181), executable by the capability role `melarc_worker_cap_session_standing_check` alone, which the worker's login inherits:
 * the role holds no privilege on any table, the function is read-only, and it answers four counts and nothing of a person. The worker's private metrics endpoint reads it **at every read** (no lane, no schedule), so a
 * figure is never older than the scrape, and a read that fails makes the endpoint answer `503` (`process-metrics.ts`): a scraper sees the target unhealthy, never a zero.
 */

/** What the check counts. A session is counted while nothing has ended it (`terminated_at` is null), whether or not its time has passed: an act ends them all, so one it left is the defect either way. */
export interface SessionsOutlivingAccess {
  /** The unended sessions of a person who is not `ACTIVE`, by the kind of person: a staff member's or a rider's status, a vendor account's status. */
  readonly standing: Readonly<Record<SessionPrincipal, number>>;
  /** The unended sessions of a staff member that were issued from a bundle other than the one the person holds now. */
  readonly bundle: number;
}

export interface SessionStandingCheckOptions {
  /** The database the worker connects through, as `melarc_worker_runtime`: the `session_standing_check` capability is opened over it. */
  readonly database: Pick<DatabaseService, 'transactionWithContext'>;
  /** The time of the correlation identifiers it makes (UUIDv7). */
  readonly clock: Pick<Clock, 'now'>;
}

interface FunctionRow {
  readonly out_staff: number;
  readonly out_rider: number;
  readonly out_vendor: number;
  readonly out_bundle: number;
}

export class SessionStandingCheck {
  readonly #database: Pick<DatabaseService, 'transactionWithContext'>;
  readonly #clock: Pick<Clock, 'now'>;

  constructor(options: SessionStandingCheckOptions) {
    this.#database = options.database;
    this.#clock = options.clock;
  }

  /** One read, in a transaction of its own, under the check's own capability. */
  async read(): Promise<SessionsOutlivingAccess> {
    const context: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: DELIVERY_WORKER_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'session_standing_check',
      correlationId: randomUUIDv7(this.#clock),
    };
    const row = await this.#database.transactionWithContext(context, async (tx) => {
      const result = await tx.execute(
        sql`select out_staff, out_rider, out_vendor, out_bundle from melarc.sessions_outliving_access()`,
      );
      return result.rows[0] as unknown as FunctionRow | undefined;
    });
    if (row === undefined) throw new Error('The session standing check gave no answer');
    return {
      standing: { STAFF: row.out_staff, RIDER: row.out_rider, VENDOR: row.out_vendor },
      bundle: row.out_bundle,
    };
  }
}

/** The gauges of a reading, as the worker's metrics endpoint serves them: one series for each kind of person, always present, and the bundle's. No label is an identifier. */
export function sessionStandingGauges(reading: SessionsOutlivingAccess): GaugeReading[] {
  return [
    ...SESSION_PRINCIPALS.map((principal) => ({
      name: 'identity_sessions_outliving_standing',
      labels: { principal },
      value: reading.standing[principal],
    })),
    { name: 'identity_sessions_outliving_bundle', value: reading.bundle },
  ];
}
