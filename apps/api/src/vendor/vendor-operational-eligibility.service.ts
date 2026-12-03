import { sql } from 'drizzle-orm';

import {
  VENDOR_ALLOWANCE_STATES,
  VENDOR_ORGANIZATION_STATUSES,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import {
  eligibilityOf,
  type EligibilityFacts,
  type VendorOperationalEligibilityView,
} from './vendor-operational-eligibility.js';

export interface VendorOperationalEligibilityOptions {
  readonly runner: OperationRunner;
}

const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;

/**
 * `getVendorOperationalEligibility` (`vendor.read`, at the caller's scope; contract 5.127.0): **the derived, lossy yes/no** that lets an officer of one hub act without reading the restricted
 * global control records. The records are read in one snapshot, **separately** (the organisation's status, the financial standing, and the allowance's state through
 * `melarc.vendor_allowance_state_for_eligibility`, which judges the caller and returns the state alone: the allowance row is read by an all-hub reader only), and handed to `eligibilityOf`, which says
 * only what a booking and a payment need. The answer carries no record, no reason, no holder and no way to tell which condition holds. A record that is missing is a fault of the read, never a guess.
 *
 * The hub axis is informative on a read, as `getVendorOrganization`'s is: an organisation that exists in a hub the grant does not reach is `HUB_SCOPE_VIOLATION`, one that does not exist is `NOT_FOUND`.
 */
export class VendorOperationalEligibilityService {
  readonly #options: VendorOperationalEligibilityOptions;

  constructor(options: VendorOperationalEligibilityOptions) {
    this.#options = options;
  }

  async get(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<VendorOperationalEligibilityView> {
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const found = await tx.execute(
          sql`select operational_status, responsible_hub_id from vendor_organization where id = ${id}::uuid`,
        );
        const organization = found.rows[0] as
          { operational_status: string; responsible_hub_id: string } | undefined;
        if (organization === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
        if (!scopeIncludesHub(authorized.scope, organization.responsible_hub_id)) {
          throw ApiException.of(ErrorCode.HubScopeViolation, 'The record is outside your hubs');
        }
        const operationalStatus = VENDOR_ORGANIZATION_STATUSES.find(
          (status) => status === organization.operational_status,
        );
        const allowance = await tx.execute(
          sql`select melarc.vendor_allowance_state_for_eligibility(${id}::uuid) as state`,
        );
        const allowanceText = (allowance.rows[0] as { state: string | null } | undefined)?.state;
        const allowanceState = VENDOR_ALLOWANCE_STATES.find((state) => state === allowanceText);
        const holdRead = await tx.execute(
          sql`select melarc.vendor_security_hold_open(${id}::uuid) as held`,
        );
        const securityHoldOpen = (holdRead.rows[0] as { held: boolean | null } | undefined)?.held;
        if (typeof securityHoldOpen !== 'boolean') {
          throw new Error('A vendor organisation was read without its security hold standing');
        }
        const standing = await tx.execute(
          sql`select financial_status from vendor_financial_standing where vendor_organization_id = ${id}::uuid`,
        );
        const financial = (standing.rows[0] as { financial_status: string } | undefined)
          ?.financial_status;
        // A vendor with no row has never been overdue; a value the table's check does not allow is a fault.
        if (financial !== undefined && financial !== 'GOOD' && financial !== 'OVERDUE') {
          throw new Error('A financial standing was read that the table does not allow');
        }
        if (operationalStatus === undefined || allowanceState === undefined) {
          throw new Error('A vendor organisation was read without its status or its allowance');
        }
        const at = await tx.execute(sql`select now() as at`);
        const facts: EligibilityFacts = {
          operationalStatus,
          financialStatus: financial ?? 'GOOD',
          allowanceState,
          securityHoldOpen,
        };
        return eligibilityOf(id, facts, timestampOf((at.rows[0] as { at: Date | string }).at));
      },
      ONE_SNAPSHOT,
    );
  }
}
