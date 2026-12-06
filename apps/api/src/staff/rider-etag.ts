import { createHash } from 'node:crypto';

import type {
  RiderApplicationFacts,
  RiderDeviceView,
  RiderStandingFacts,
  RiderView,
} from './rider-view.js';

/**
 * The ETag of a rider (`getRider`; the `If-Match` that `reregisterRiderDevice` takes): an **opaque strong validator of what the read
 * returned**, in the form of the vendor account's (`vendor-account-etag.ts`). It is the digest of the complete representation (every field
 * of the rider's view and of each device the rider has held, in the read's order) and of the PIN's **generation**, which moves when the PIN
 * is set or replaced and which no read shows. So it changes when the rider's status, name, number or hub changes, when the PIN is
 * established or replaced, and when the device set changes (a registration, a replacement, a revocation), and **never for a failed
 * sign-in, a lock or a rehash of the PIN at a new cost**, which neither the representation nor the generation holds. A mutation compares it
 * under the rider's lock, recomputed from the same facts in that transaction.
 *
 * **The application is part of the digest, for every reader** (SLICE-009, `v2`): the maker, the moment the rider was made, the checker, the moment and the reason of the decision, as the row holds them. A reader who may not see the
 * application block still holds the version `approveRiderIdentity` takes, and the version changes when a decision is made. The names are not in it: they are a display of the identities, which the digest never reads.
 *
 * **The grounds of a suspension in force are part of the digest too, for every reader** (SLICE-009, Milestone B, `v3`), so that the version is the digest of the whole record. **Whether the rider holds a run in progress is not** (`standing.holds_run_in_progress`):
 * it is derived from the runs, and a run that starts or ends changes no row of the rider, so it could never move the version.
 */
const DOMAIN = 'melarc.rider-etag.v3';

/** The facts of the application in the order hashed. The record type has exactly the keys of the facts, so a field added there stops this file building. */
function applicationFields(facts: RiderApplicationFacts): readonly unknown[] {
  const fields: Record<keyof RiderApplicationFacts, unknown> = {
    created_by: facts.created_by,
    created_at: facts.created_at,
    approved_by: facts.approved_by,
    decided_at: facts.decided_at,
    decision_reason_code: facts.decision_reason_code,
  };
  return Object.values(fields);
}

/** The standing facts in the order hashed (the record type has exactly the keys of the facts, so a field added there stops this file building). */
function standingFields(facts: RiderStandingFacts): readonly unknown[] {
  const fields: Record<keyof RiderStandingFacts, unknown> = {
    suspension_grounds: facts.suspension_grounds,
  };
  return Object.values(fields);
}

/** The fields in the order hashed. The record types have exactly the keys of the views, so a field added there stops this file building. */
function riderFields(view: RiderView): readonly unknown[] {
  const fields: Record<keyof RiderView, unknown> = {
    id: view.id,
    full_name: view.full_name,
    phone: view.phone,
    status: view.status,
    primary_hub_id: view.primary_hub_id,
    pin_established: view.pin_established,
    has_active_device: view.has_active_device,
  };
  return Object.values(fields);
}

function deviceFields(view: RiderDeviceView): readonly unknown[] {
  const fields: Record<keyof RiderDeviceView, unknown> = {
    id: view.id,
    principal_type: view.principal_type,
    principal_id: view.principal_id,
    device_kind: view.device_kind,
    status: view.status,
    registered_at: view.registered_at,
    registered_by: view.registered_by,
  };
  return Object.values(fields);
}

const RIDER_ETAG = /^"[A-Za-z0-9_-]{43}"$/;

export function riderEtagOf(
  rider: RiderView,
  devices: readonly RiderDeviceView[],
  generation: number,
  application: RiderApplicationFacts,
  standing: RiderStandingFacts,
): string {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new RangeError('A credential generation is a non-negative safe integer');
  }
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        DOMAIN,
        generation,
        riderFields(rider),
        devices.map((device) => deviceFields(device)),
        applicationFields(application),
        standingFields(standing),
      ]),
      'utf8',
    )
    .digest('base64url');
  return `"${digest}"`;
}

/** Whether the header is exactly the current ETag. Missing, weak, a list, unquoted, another form and different all answer `false`. */
export function riderEtagMatches(header: string | undefined, current: string): boolean {
  return typeof header === 'string' && RIDER_ETAG.test(header) && header === current;
}
