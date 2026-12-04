import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import { isWellFormedUnicode } from '../platform/auth/credentials/unicode.js';
import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { serverErrorIn } from '../platform/database/database-failures.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';

export interface VendorPickupLocationView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly label: string;
  readonly location: {
    readonly address: string;
    readonly landmark?: string;
    readonly map_link?: string;
    readonly latitude?: number;
    readonly longitude?: number;
  };
  readonly is_default: boolean;
  readonly active: boolean;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_by: string | null;
  readonly updated_at: string | null;
  /** The value a change sends as `If-Match` (contract 5.126.0). */
  readonly version: string;
}

type LocationShape = VendorPickupLocationView['location'];

interface LocationRow {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly label: string;
  readonly location: LocationShape;
  readonly is_default: boolean;
  readonly active: boolean;
  readonly created_by: string;
  readonly created_at: string | Date;
  readonly updated_by: string | null;
  readonly updated_at: string | Date | null;
}

const COLUMNS = sql`id, vendor_organization_id, label, location, is_default, active, created_by, created_at, updated_by, updated_at`;

const iso = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

const DOMAIN = 'melarc.vendor-pickup-location.version.v1';

/**
 * The version of a location: a digest of what a change would change (the label, the place, the default and the standing) and of its identity, and of the moment it was last
 * changed. It moves when any of them moves and for nothing else, and it is compared under the organisation's locations' lock, recomputed from the row in that transaction.
 */
export function versionOf(row: {
  readonly id: string;
  readonly label: string;
  readonly location: LocationShape;
  readonly is_default: boolean;
  readonly active: boolean;
  readonly updated_at: string | Date | null;
}): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        DOMAIN,
        row.id,
        row.label,
        row.location,
        row.is_default,
        row.active,
        row.updated_at === null ? null : iso(row.updated_at),
      ]),
      'utf8',
    )
    .digest('base64url');
  return `"${digest}"`;
}

const VERSION = /^"[A-Za-z0-9_-]{43}"$/;
const versionMatches = (header: string | undefined, current: string): boolean =>
  typeof header === 'string' && VERSION.test(header) && header === current;

function viewOf(row: LocationRow): VendorPickupLocationView {
  return {
    id: row.id,
    vendor_organization_id: row.vendor_organization_id,
    label: row.label,
    location: row.location,
    is_default: row.is_default,
    active: row.active,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    updated_by: row.updated_by,
    updated_at: row.updated_at === null ? null : iso(row.updated_at),
    version: versionOf(row),
  };
}

/** What `createVendorPickupLocation` and `updateVendorPickupLocation` take (`VendorPickupLocationCreate`, `VendorPickupLocationUpdate`): never a default flag, a standing or an organisation. */
export interface LocationBody {
  readonly label?: string;
  readonly location?: LocationShape;
}

export interface VendorPickupLocationsOptions {
  readonly runner: Pick<OperationRunner, 'read' | 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Pick<Clock, 'now'>;
}

const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/u;
const LABEL_LIMIT = 120;
const ADDRESS_LIMIT = 300;
const LANDMARK_LIMIT = 200;
const LINK_LIMIT = 500;

const violation = (
  pointer: string,
  rule: string,
  location: 'body' | 'header' = 'body',
): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

const stateConflict = (message: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message);

/** A line a person reads: well-formed, not blank, with no control character, within its limit. */
function lineProblem(value: string, limit: number): string | undefined {
  if (!isWellFormedUnicode(value) || CONTROL_CHARACTER.test(value) || value.trim() === '') {
    return 'format';
  }
  return value.length > limit ? 'maxLength' : undefined;
}

/** The place as section 3.5 states it: an address, and optionally a landmark, a link and coordinates; nothing about a zone (serviceability is judged at booking, `AC-VLOC-11`). */
function checkedLocation(place: LocationShape): LocationShape {
  const address = lineProblem(place.address, ADDRESS_LIMIT);
  if (address !== undefined) throw violation('/location/address', address);
  if (place.landmark !== undefined) {
    const problem = lineProblem(place.landmark, LANDMARK_LIMIT);
    if (problem !== undefined) throw violation('/location/landmark', problem);
  }
  if (place.map_link !== undefined) {
    let link: URL | undefined;
    try {
      link = new URL(place.map_link);
    } catch {
      link = undefined;
    }
    if (
      link === undefined ||
      (link.protocol !== 'https:' && link.protocol !== 'http:') ||
      place.map_link.length > LINK_LIMIT
    ) {
      throw violation('/location/map_link', 'format');
    }
  }
  if (place.latitude !== undefined && !(place.latitude >= -90 && place.latitude <= 90)) {
    throw violation('/location/latitude', 'range');
  }
  if (place.longitude !== undefined && !(place.longitude >= -180 && place.longitude <= 180)) {
    throw violation('/location/longitude', 'range');
  }
  return {
    address: place.address.trim(),
    ...(place.landmark === undefined ? {} : { landmark: place.landmark.trim() }),
    ...(place.map_link === undefined ? {} : { map_link: place.map_link }),
    ...(place.latitude === undefined ? {} : { latitude: place.latitude }),
    ...(place.longitude === undefined ? {} : { longitude: place.longitude }),
  };
}

function checkedLabel(label: string): string {
  const problem = lineProblem(label, LABEL_LIMIT);
  if (problem !== undefined) throw violation('/label', problem);
  return label.trim();
}

const OPERATION_CREATE = 'createVendorPickupLocation';

/**
 * The saved pickup locations of a vendor (S1.14 the read; SLICE-008 Milestone B, S8.14 and S8.15, the four acts; domain-model.md section 6.18; migrations 0143 and 0144).
 *
 * - **`createVendorPickupLocation`**: one transaction, under `Idempotency-Key`. The organisation must be `ACTIVE` (`STATE_CONFLICT`). **The first active location becomes the default and a later one does not**
 *   (`AC-VLOC-01`, `-02`): the default is decided under the lock of the organisation's locations, and the one-default index of `0045` decides a race. No serviceability is evaluated (`AC-VLOC-11`).
 * - **`updateVendorPickupLocation`**: the label, the place or both, on the version read; **it never touches a booked request** (a request snapshots the place it resolves, `AC-VLOC-04`), and it is the one
 *   act that records the address on either side of the change.
 * - **`setDefaultVendorPickupLocation`**: in one act the previous default is cleared and this one set (`AC-VLOC-03`); a retired location cannot (`AC-VLOC-08`), and the event names both.
 * - **`deactivateVendorPickupLocation`**: retires and retains (`AC-VLOC-05`); the default is refused while another active location exists (`AC-VLOC-06`) and the last may go (`AC-VLOC-07`).
 *
 * **Who may**: a vendor its own organisation's, Ops the organisations of the hubs of their grant (`AC-VLOC-09`, `-10`). The organisation's own read policy for the key holds the hub for staff; a location of
 * another hub is `PERMISSION_DENIED` for Ops and a vendor's other vendor's is `NOT_FOUND`, as an id that matches nothing. **The organisation's locations are locked**
 * (`FOR NO KEY UPDATE`) before a version is judged or the default decided, because staff hold no lock on the organisation's own row under this key; each act compares the version it was sent with against the
 * row read under that lock.
 */
export class VendorPickupLocationsService {
  readonly #options: VendorPickupLocationsOptions;

  constructor(options: VendorPickupLocationsOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    organisationId: string,
  ): Promise<{ readonly items: readonly VendorPickupLocationView[] }> {
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const found = await transactionOf(handle).execute(sql`
        select ${COLUMNS}
          from vendor_pickup_location
         where vendor_organization_id = ${organisationId}::uuid
         order by is_default desc, active desc, created_at, id`);
      return { items: (found.rows as unknown as LocationRow[]).map(viewOf) };
    });
  }

  async create(
    authorized: AuthorizedRequest,
    correlationId: string,
    organisationId: string,
    request: {
      readonly body: { readonly label: string; readonly location: LocationShape };
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<VendorPickupLocationView> {
    const { runner, audit, idempotency, clock } = this.#options;
    const actor = authorized.session.principalId;
    const label = checkedLabel(request.body.label);
    const place = checkedLocation(request.body.location);
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw violation('Idempotency-Key', 'format', 'header');
    }

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: authorized.session.principalType,
        principalId: actor,
        operationId: OPERATION_CREATE,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as VendorPickupLocationView;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW')
        throw new Error('An idempotency record of this command is stranded');

      const organisation = await tx.execute(
        sql`select operational_status, responsible_hub_id from vendor_organization where id = ${organisationId}::uuid`,
      );
      const facts = organisation.rows[0] as
        { operational_status: string; responsible_hub_id: string } | undefined;
      if (facts === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      if (facts.operational_status !== 'ACTIVE') {
        throw stateConflict('Only a vendor whose application is approved saves a location');
      }

      // The organisation's locations are locked before the default is decided: two creations of the first location meet here, and the one-default index decides the rest.
      const held = await tx.execute(sql`
        select is_default, active from vendor_pickup_location
         where vendor_organization_id = ${organisationId}::uuid order by id for no key update`);
      const hasDefault = (held.rows as { is_default: boolean; active: boolean }[]).some(
        (row) => row.is_default && row.active,
      );
      const id = randomUUIDv7(clock);
      let inserted;
      try {
        inserted = await tx.execute(sql`
          insert into vendor_pickup_location (id, vendor_organization_id, label, location, is_default, active, created_by)
          values (${id}::uuid, ${organisationId}::uuid, ${label}, ${JSON.stringify(place)}::jsonb, ${!hasDefault}, true, ${actor}::uuid)
          returning ${COLUMNS}`);
      } catch (error) {
        // Two first locations saved together: the one-default index admits one, and the other is told the list changed under it.
        if (serverErrorIn(error)?.code === '23505') {
          throw stateConflict('The vendor’s locations changed while this one was saved');
        }
        throw error;
      }
      const view = viewOf(inserted.rows[0] as unknown as LocationRow);
      await audit.write(handle, {
        code: 'vendor.pickup_location.created',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorPickupLocation', id },
        responsibleHubId: facts.responsible_hub_id,
        vendorOrganizationId: organisationId,
        relatedIds: { created_by: actor },
        detail: { is_default: view.is_default },
      });
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(view)),
      });
      return view;
    });
  }

  async update(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: LocationBody,
  ): Promise<VendorPickupLocationView> {
    const label = body.label === undefined ? undefined : checkedLabel(body.label);
    const place = body.location === undefined ? undefined : checkedLocation(body.location);
    if (label === undefined && place === undefined) throw violation('/', 'minProperties');
    return this.#act(authorized, correlationId, id, ifMatch, async (found) => {
      const { tx, row, actor, hub, audit } = found;
      const changed = await tx.execute(sql`
        update vendor_pickup_location
           set label = ${label ?? row.label}, location = ${JSON.stringify(place ?? row.location)}::jsonb,
               updated_by = ${actor}::uuid, updated_at = clock_timestamp()
         where id = ${id}::uuid
        returning ${COLUMNS}`);
      const after = changed.rows[0] as unknown as LocationRow;
      await audit({
        code: 'vendor.pickup_location.updated',
        object: id,
        hub,
        organisation: row.vendor_organization_id,
        beforeAfter: {
          label: { before: row.label, after: after.label },
          address: { before: row.location.address, after: after.location.address },
        },
        related: { updated_by: actor },
      });
      return after;
    });
  }

  async setDefault(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
  ): Promise<VendorPickupLocationView> {
    return this.#act(authorized, correlationId, id, ifMatch, async (found) => {
      const { tx, row, actor, hub, audit, locations } = found;
      if (!row.active) throw stateConflict('A retired location cannot become the default');
      if (row.is_default) throw stateConflict('This location already is the default');
      const previous = locations.find((other) => other.is_default && other.active);
      // One act, both sides: the previous default is cleared first (the index admits one), then this one is set, in the one transaction.
      if (previous !== undefined) {
        await tx.execute(sql`
          update vendor_pickup_location
             set is_default = false, updated_by = ${actor}::uuid, updated_at = clock_timestamp()
           where id = ${previous.id}::uuid`);
      }
      const changed = await tx.execute(sql`
        update vendor_pickup_location
           set is_default = true, updated_by = ${actor}::uuid, updated_at = clock_timestamp()
         where id = ${id}::uuid
        returning ${COLUMNS}`);
      const after = changed.rows[0] as unknown as LocationRow;
      await audit({
        code: 'vendor.pickup_location.default_changed',
        object: id,
        hub,
        organisation: row.vendor_organization_id,
        related: {
          promoted_location_id: id,
          ...(previous === undefined ? {} : { demoted_location_id: previous.id }),
          updated_by: actor,
        },
      });
      return after;
    });
  }

  async deactivate(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
  ): Promise<VendorPickupLocationView> {
    return this.#act(authorized, correlationId, id, ifMatch, async (found) => {
      const { tx, row, actor, hub, audit, locations } = found;
      if (!row.active) throw stateConflict('This location is already retired');
      const others = locations.filter((other) => other.id !== id && other.active);
      if (row.is_default && others.length > 0) {
        throw stateConflict('Choose another default before retiring this one');
      }
      // Retired and retained: a default is not active, so the flag goes with the standing in the one statement (the last active location may be retired).
      const changed = await tx.execute(sql`
        update vendor_pickup_location
           set active = false, is_default = false, updated_by = ${actor}::uuid, updated_at = clock_timestamp()
         where id = ${id}::uuid
        returning ${COLUMNS}`);
      const after = changed.rows[0] as unknown as LocationRow;
      await audit({
        code: 'vendor.pickup_location.deactivated',
        object: id,
        hub,
        organisation: row.vendor_organization_id,
        related: { updated_by: actor },
        detail: { was_default: row.is_default },
      });
      return after;
    });
  }

  /**
   * What the three acts that name a location share: find it (and whether the caller's hub reaches it), lock the organisation's locations, compare the version and run the change. A location the
   * caller's policy does not show is `NOT_FOUND`; one that is shown while its organisation is not (the location read is the master's for staff, the organisation's is the hub's) is another hub's and is
   * `PERMISSION_DENIED`.
   */
  async #act(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    run: (found: {
      readonly tx: ReturnType<typeof transactionOf>;
      readonly row: LocationRow;
      readonly locations: readonly LocationRow[];
      readonly actor: string;
      readonly hub: string;
      readonly audit: (event: {
        readonly code:
          | 'vendor.pickup_location.updated'
          | 'vendor.pickup_location.default_changed'
          | 'vendor.pickup_location.deactivated';
        readonly object: string;
        readonly hub: string;
        readonly organisation: string;
        readonly beforeAfter?: Record<string, { before: string; after: string }>;
        readonly related: Record<string, string>;
        readonly detail?: Record<string, boolean>;
      }) => Promise<void>;
    }) => Promise<LocationRow>,
  ): Promise<VendorPickupLocationView> {
    const { runner, audit } = this.#options;
    const actor = authorized.session.principalId;
    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const seen = await tx.execute(sql`
        select l.vendor_organization_id, o.responsible_hub_id
          from vendor_pickup_location l
          left join vendor_organization o on o.id = l.vendor_organization_id
         where l.id = ${id}::uuid`);
      const first = seen.rows[0] as
        { vendor_organization_id: string; responsible_hub_id: string | null } | undefined;
      if (first === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      if (first.responsible_hub_id === null) {
        throw ApiException.of(
          ErrorCode.PermissionDenied,
          'The location belongs to a vendor of a hub outside your hubs',
        );
      }
      const locked = await tx.execute(sql`
        select ${COLUMNS} from vendor_pickup_location
         where vendor_organization_id = ${first.vendor_organization_id}::uuid order by id for no key update`);
      const locations = locked.rows as unknown as LocationRow[];
      const row = locations.find((candidate) => candidate.id === id);
      if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      if (!versionMatches(ifMatch, versionOf(row))) {
        throw stateConflict('The location has changed since it was read');
      }
      const hub = first.responsible_hub_id;
      const after = await run({
        tx,
        row,
        locations,
        actor,
        hub,
        audit: async (event) => {
          await audit.write(handle, {
            code: event.code,
            enhanced: false,
            outcome: 'SUCCEEDED',
            object: { type: 'VendorPickupLocation', id: event.object },
            responsibleHubId: event.hub,
            vendorOrganizationId: event.organisation,
            relatedIds: event.related,
            ...(event.beforeAfter === undefined ? {} : { beforeAfter: event.beforeAfter }),
            ...(event.detail === undefined ? {} : { detail: event.detail }),
          });
        },
      });
      return viewOf(after);
    });
  }
}
