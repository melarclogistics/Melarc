import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  authorizationForKey,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import type { SuspensionGrounds } from './suspension-grounds.js';

/**
 * A rider as the reads answer it (`RiderSummary`, `RiderDetail`, `RegisteredDevice`; domain-model.md section 6.8): **identity and readiness
 * only**. Who the rider is and where they belong, whether a PIN is established and whether exactly one `ACTIVE` device exists: nothing that
 * is a PIN, a hash, a key, a failed-attempt count or a lock, and nothing about the rider's work. The administrative acts (S0.53b, S0.53c,
 * S0.58) build the same view from the same columns, so the ETag they recompute under the rider's lock is the one the read gave.
 *
 * The rider tables are the staff domain's (plan section 3, placement); `dispatch` reads them through these helpers and holds no table of
 * its own, so there is no second identity store and no duplicated logic.
 */
export interface RiderView {
  readonly id: string;
  readonly full_name: string;
  readonly phone: string;
  readonly status: string;
  readonly primary_hub_id: string;
  readonly pin_established: boolean;
  readonly has_active_device: boolean;
}

/**
 * Who made a rider and who decided it (`RiderApplication`; SLICE-009, contract 5.133.0). **Returned only to a caller whose grant of `staff.identity.approve` reaches the rider's hub** (`RiderDetail.application`): the roster
 * names no officer and a reader without that grant sees no application. `outcome` says what the decision was, so that a rejection never reads as an approval; the label a screen draws is *decided by* whatever the outcome.
 * No address, number or credential of an officer is represented: a name and an identifier.
 */
export interface RiderApplicationView {
  readonly outcome: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly made_by: string;
  readonly made_by_name: string | null;
  readonly made_at: string;
  readonly decided_by: string | null;
  readonly decided_by_name: string | null;
  readonly decided_at: string | null;
  readonly rejection_reason_code: string | null;
}

/**
 * The facts of the application as the row holds them, **whoever may read them**: the ETag of a rider is the digest of the whole record (`rider-etag.ts`), so a reader who may not see the application still holds the version a
 * decision takes. Moments are ISO text, the database's own.
 */
export interface RiderApplicationFacts {
  readonly created_by: string;
  readonly created_at: string;
  readonly approved_by: string | null;
  readonly decided_at: string | null;
  readonly decision_reason_code: string | null;
}

/** A device the rider has held. Neither the key nor anything that could stand for it is a column the runtime can select. */
export interface RiderDeviceView {
  readonly id: string;
  readonly principal_type: string;
  readonly principal_id: string;
  readonly device_kind: string;
  readonly status: string;
  readonly registered_at: string;
  readonly registered_by: string | null;
}

/** The columns of a rider a representation is made of, with the credential generation (the ETag's) and the moment a page position uses. */
export interface RiderRow {
  readonly id: string;
  readonly full_name: string;
  readonly phone: string;
  readonly status: string;
  readonly primary_hub_id: string;
  readonly pin_established: boolean;
  readonly has_active_device: boolean;
  /** `bigint` comes back from a raw statement as text. */
  readonly credential_generation: number | string;
  readonly created_at_text: string;
  /** The application (migration 0157): the maker, the moment the rider was made, the checker, the moment and the reason of the decision. A timestamp comes back as a `Date` from the driver. */
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly approved_by: string | null;
  readonly decided_at: Date | string | null;
  readonly decision_reason_code: string | null;
  /** The grounds of the suspension in force (migration 0161): set exactly while the status is `SUSPENDED`. */
  readonly suspension_grounds: string | null;
}

/** `r` is `rider_identity`: the statement that reads it names it so. */
export const RIDER_COLUMNS = sql.raw(
  `r.id, r.full_name, r.phone, r.status, r.primary_hub_id, (r.pin_established_at is not null) as pin_established,
   exists (select 1 from registered_device d where d.rider_identity_id = r.id and d.status = 'ACTIVE') as has_active_device,
   r.credential_generation, r.created_at::text as created_at_text,
   r.created_by, r.created_at, r.approved_by, r.decided_at, r.decision_reason_code, r.suspension_grounds`,
);

/**
 * What a rider's standing adds to the version of its record, as the row holds it (SLICE-009, Milestone B): **the grounds of the suspension in force**, for every reader. The status is in the digest already, and the grounds move with
 * it (set when the rider is suspended, gone when the suspension is lifted or the rider is offboarded); they are in it too so that the version is the digest of the whole record and a later correction of a ground could never leave
 * a version unchanged. **`holds_run_in_progress` is not here, and never is**: it is derived from the runs, and a run that starts or ends changes no row of the rider.
 */
export interface RiderStandingFacts {
  readonly suspension_grounds: string | null;
}

export function standingFactsOf(row: Pick<RiderRow, 'suspension_grounds'>): RiderStandingFacts {
  return { suspension_grounds: row.suspension_grounds };
}

/**
 * `RiderStandingRun` (contract 5.136.0): **a run the rider's standing leaves Ops to resolve**, named only to a reader who may read it. `DISPATCHED`: the run was sent to the rider, has not started, and the rider is no longer active, so cannot start it (a dispatched run is not given to another rider: it is
 * cancelled and its requests planned again). `IN_PROGRESS`: the rider is responsible for the run, never a statement that goods were collected (the custody is the assigned rider's until a handover is completed, and then the receiver's), `assigned_to_rider` saying whether the run is the rider's own or was handed to them.
 */
export interface RiderStandingRunView {
  readonly id: string;
  readonly state: 'DISPATCHED' | 'IN_PROGRESS';
  readonly service_date: string;
  readonly assigned_to_rider: boolean;
}

/** The most runs a rider's record names: the oldest service dates first. A rider with more has the rest in the list of runs, which the screen offers when ten are named. */
export const MAX_RUNS_NAMED = 10;

/**
 * `RiderStanding`: the grounds of a suspension in force, whether the rider holds a pickup run in progress (D-09-06) and, **to a reader who holds the read of runs at the run's hub, the runs that need resolving** (`runs`, absent when there are none or the reader may read none). Derived facts that
 * refuse nothing and move nothing.
 */
export interface RiderStandingView {
  readonly holds_run_in_progress: boolean;
  readonly suspension_grounds: SuspensionGrounds | null;
  readonly runs?: readonly RiderStandingRunView[];
}

/** What `melarc.rider_standing_runs` (migration 0166) answers for one rider: references to the runs, the hub each is in, and nothing of a stop, a parcel or a vendor. */
interface RunReference {
  readonly manifest_id: string;
  readonly run_state: 'DISPATCHED' | 'IN_PROGRESS';
  readonly hub_id: string;
  readonly service_date: string;
  readonly assigned_to_rider: boolean;
}

/**
 * The runs named to this reader for this rider. **The server decides who is told**: the function answers references for the officers who read riders, and a run is named only to a caller whose own grant of `pickup.read` is held and reaches the run's hub (`authorizationForKey`, as the application of a rider is
 * named to the grant of the approval alone), so a reader who does not read runs, or whose hubs do not include the run's, is told nothing of them, not even that one exists. No query is made for a reader who may be told none.
 */
async function runsNamedTo(
  handle: TransactionHandle,
  authorized: AuthorizedRequest,
  riderId: string,
): Promise<readonly RiderStandingRunView[]> {
  const grant = authorizationForKey(authorized, 'pickup.read');
  if (grant === undefined) return [];
  const answered = await transactionOf(handle).execute(
    sql`select * from melarc.rider_standing_runs(${riderId}::uuid)`,
  );
  return (answered.rows as unknown as RunReference[])
    .filter((reference) => scopeIncludesHub(grant.scope, reference.hub_id))
    .slice(0, MAX_RUNS_NAMED)
    .map((reference) => ({
      id: reference.manifest_id,
      state: reference.run_state,
      service_date: reference.service_date,
      assigned_to_rider: reference.assigned_to_rider,
    }));
}

/**
 * The standing of a rider as the caller's own context shows it: the grounds from the row, and whether the rider holds the custody of a pickup run that is `IN_PROGRESS` (the rider it is assigned to until a handover of it is completed, and then its receiver) from the one function that answers it (`melarc.rider_holds_run`, migration 0162), which
 * judges the caller first (staff under the roster's key or one of the four keys of a rider's standing, for a rider its own read shows) and reads no column of a run. **It is a fact the answer carries and never an act**: nothing refuses
 * for it, and nothing moves because of it.
 */
export async function standingViewOf(
  handle: TransactionHandle,
  authorized: AuthorizedRequest,
  row: Pick<RiderRow, 'id' | 'suspension_grounds'>,
): Promise<RiderStandingView> {
  const answered = await transactionOf(handle).execute(
    sql`select melarc.rider_holds_run(${row.id}::uuid) as holds`,
  );
  const holds = (answered.rows[0] as { holds: boolean } | undefined)?.holds;
  if (typeof holds !== 'boolean') {
    throw new Error('Whether a rider holds a run in progress was asked and not answered');
  }
  const runs = await runsNamedTo(handle, authorized, row.id);
  return {
    holds_run_in_progress: holds,
    suspension_grounds: row.suspension_grounds as SuspensionGrounds | null,
    ...(runs.length === 0 ? {} : { runs }),
  };
}

export const RIDER_SOURCE = sql.raw(`rider_identity r`);

export function viewOf(row: RiderRow): RiderView {
  return {
    id: row.id,
    full_name: row.full_name,
    phone: row.phone,
    status: row.status,
    primary_hub_id: row.primary_hub_id,
    pin_established: row.pin_established,
    has_active_device: row.has_active_device,
  };
}

const isoOf = (moment: Date | string): string => new Date(moment).toISOString();

/** The facts of the application the row holds (the digest of the ETag reads these, for every reader). */
export function applicationFactsOf(row: RiderRow): RiderApplicationFacts {
  return {
    created_by: row.created_by,
    created_at: isoOf(row.created_at),
    approved_by: row.approved_by,
    decided_at: row.decided_at === null ? null : isoOf(row.decided_at),
    decision_reason_code: row.decision_reason_code,
  };
}

/** What the decision was, from the status the rider holds: pending while it awaits one, rejected when it was refused, and approved for every other status (the rider's own standing after that is the status's). */
export function applicationOutcomeOf(status: string): RiderApplicationView['outcome'] {
  if (status === 'PENDING_APPROVAL') return 'PENDING';
  return status === 'REJECTED' ? 'REJECTED' : 'APPROVED';
}

/**
 * The application of a rider as it is shown to a caller who may see it: the two officers' names are asked of one function (`melarc.rider_application_names`, migration 0158), which gives a name for an identity the caller's own
 * read of the rider shows and for the keys under which the record is read, and nothing else of an officer. A rider the seed made carries the reserved system actor as both actors, which is no identity of any table:
 * it has no name, and is shown as none.
 */
export async function applicationViewOf(
  handle: TransactionHandle,
  row: RiderRow,
): Promise<RiderApplicationView> {
  const named = await transactionOf(handle).execute(
    sql`select staff_id, display_name from melarc.rider_application_names(${`{${row.id}}`}::uuid[])`,
  );
  const names = new Map(
    (named.rows as unknown as { staff_id: string; display_name: string }[]).map((each) => [
      each.staff_id,
      each.display_name,
    ]),
  );
  const facts = applicationFactsOf(row);
  return {
    outcome: applicationOutcomeOf(row.status),
    made_by: facts.created_by,
    made_by_name: names.get(facts.created_by) ?? null,
    made_at: facts.created_at,
    decided_by: facts.approved_by,
    decided_by_name: facts.approved_by === null ? null : (names.get(facts.approved_by) ?? null),
    decided_at: facts.decided_at,
    rejection_reason_code: facts.decision_reason_code,
  };
}

export function generationOf(row: Pick<RiderRow, 'credential_generation'>): number {
  const generation = Number(row.credential_generation);
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new RangeError('A credential generation is a whole number, zero or more');
  }
  return generation;
}

/** Every device a rider has held, `REVOKED` and `REPLACED` included, newest first (then by id, so the order is total). */
export async function devicesOfRider(
  handle: TransactionHandle,
  riderId: string,
): Promise<RiderDeviceView[]> {
  const result = await transactionOf(handle).execute(
    sql`select id, principal_type, principal_id, device_kind, status, registered_at, registered_by
          from registered_device
         where principal_type = 'RIDER' and rider_identity_id = ${riderId}::uuid
         order by registered_at desc, id`,
  );
  const rows = result.rows as unknown as (Omit<RiderDeviceView, 'registered_at'> & {
    readonly registered_at: Date | string;
  })[];
  return rows.map((row) => ({
    id: row.id,
    principal_type: row.principal_type,
    principal_id: row.principal_id,
    device_kind: row.device_kind,
    status: row.status,
    registered_at: new Date(row.registered_at).toISOString(),
    registered_by: row.registered_by,
  }));
}
