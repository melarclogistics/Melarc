import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  authorizationForKey,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { riderEtagOf } from './rider-etag.js';
import {
  RIDER_COLUMNS,
  RIDER_SOURCE,
  applicationFactsOf,
  applicationViewOf,
  devicesOfRider,
  generationOf,
  standingFactsOf,
  standingViewOf,
  viewOf,
  type RiderApplicationView,
  type RiderDeviceView,
  type RiderRow,
  type RiderStandingView,
  type RiderView,
} from './rider-view.js';

/** The key whose grant decides a rider, and so the key whose grant is shown the application (SLICE-009, contract 5.133.0; permissions.md section 6). */
export const RIDER_APPROVAL_KEY = 'staff.identity.approve';

/** `RiderDetail`: the rider, every device it has held, **for a reader whose grant of the approval reaches the rider's hub alone**, the application, and, for every reader, its standing (SLICE-009, Milestone B). */
export interface RiderDetailView {
  readonly rider: RiderView;
  readonly devices: readonly RiderDeviceView[];
  readonly application?: RiderApplicationView;
  readonly standing: RiderStandingView;
}

export interface RiderDetailAnswer {
  readonly detail: RiderDetailView;
  /** The ETag of the record: the digest of the whole of it, whoever reads it (`rider-etag.ts`). */
  readonly etag: string;
  readonly row: RiderRow;
}

/**
 * Whether the caller may see the application of a rider of `hubId`: its grant of `staff.identity.approve` is held and reaches that hub. **The grant of this key and no other widens it**: a session that holds the all-hub scope
 * of another key (the roster's) is shown nothing it would not be shown without it, because the scope is read from the grant of the approval itself (`authorizationForKey`, `GBT-GS1`).
 */
export function mayReadApplication(authorized: AuthorizedRequest, hubId: string): boolean {
  const approval = authorizationForKey(authorized, RIDER_APPROVAL_KEY);
  return approval !== undefined && scopeIncludesHub(approval.scope, hubId);
}

/**
 * The record of a rider as the reads and the two onboarding acts answer it, from a row the caller's own context has read: the view and the devices, the application for a reader who may see it, and the ETag of the whole
 * record, so that what `getRider` returned, what `createRiderIdentity` returned and what an approval or a standing act compares `If-Match` with are one function of the same facts. **The standing** (the grounds of a suspension in force and whether the rider
 * holds a run in progress) is read for every reader: the grounds are part of the version, whether a run is in progress is not.
 */
export async function detailOfRow(
  handle: TransactionHandle,
  authorized: AuthorizedRequest,
  row: RiderRow,
): Promise<RiderDetailAnswer> {
  const rider = viewOf(row);
  const devices = await devicesOfRider(handle, row.id);
  const application = mayReadApplication(authorized, row.primary_hub_id)
    ? await applicationViewOf(handle, row)
    : undefined;
  const standing = await standingViewOf(handle, authorized, row);
  return {
    detail: { rider, devices, ...(application === undefined ? {} : { application }), standing },
    etag: riderEtagOf(
      rider,
      devices,
      generationOf(row),
      applicationFactsOf(row),
      standingFactsOf(row),
    ),
    row,
  };
}

/** The rider the caller's context shows, as `detailOfRow` answers it; one that is not shown, or has gone, is `NOT_FOUND`. */
export async function readRiderDetail(
  handle: TransactionHandle,
  authorized: AuthorizedRequest,
  id: string,
): Promise<RiderDetailAnswer> {
  const found = await transactionOf(handle).execute(
    sql`select ${RIDER_COLUMNS} from ${RIDER_SOURCE} where r.id = ${id}::uuid`,
  );
  const row = found.rows[0] as unknown as RiderRow | undefined;
  if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
  return detailOfRow(handle, authorized, row);
}
