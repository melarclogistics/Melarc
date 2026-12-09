import { sql, type SQL } from 'drizzle-orm';

/**
 * Which vendor applications the list of vendor organisations contains, written once (SLICE-008, D-08-12; reporting-data-dictionary.md section
 * 5.5.9). `listVendorOrganizations` and the count of the queue of applications waiting for approval (`getQueueSummary`) both call
 * `vendorOrganizationCriteria`, so the count is the number of applications the list returns **by construction**. The position of a page is not
 * a criterion and stays in the list.
 *
 * Every statement that uses these criteria selects from `ORGANIZATION_SOURCE` (`vendor-organization-view.ts`): `a` is `vendor_account` and `o`
 * its `vendor_organization`, the organisation read through its account so that the account's policy, which holds the hub of the grant, is the scope.
 */
export interface VendorOrganizationCriteria {
  /** Only the applications in this status (`PENDING_SENIOR_OPS_REVIEW` is the approver's queue), or all of them. */
  readonly status: string | null;
  /** Only the organisations whose responsible hub is this one. */
  readonly hubId: string | null;
  /** The `ilike` pattern of the search (`literal` has already made it match text, not a pattern), or none. */
  readonly pattern: string | null;
}

export function vendorOrganizationCriteria(criteria: VendorOrganizationCriteria): SQL {
  const { status, hubId, pattern } = criteria;
  return sql`(${status}::text is null or o.operational_status = ${status}::text)
           and (${hubId}::uuid is null or o.responsible_hub_id = ${hubId}::uuid)
           and (${pattern}::text is null or o.legal_name ilike ${pattern}::text escape '\\'
                or o.trading_name ilike ${pattern}::text escape '\\' or a.account_identifier ilike ${pattern}::text escape '\\')`;
}
