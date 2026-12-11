import { sql, type SQL } from 'drizzle-orm';

/**
 * Which riders the roster contains, written once (SLICE-008, D-08-12; reporting-data-dictionary.md section 5.5.10). `listRiders` and the count of the
 * queue of rider applications waiting for approval (`getQueueSummary`) both call `riderCriteria`, so the count is the number of riders the roster
 * returns **by construction**. The position of a page is not a criterion and stays in the list.
 *
 * Every statement that uses these criteria selects from `RIDER_SOURCE` (`rider-view.ts`), whose alias `r` they name.
 */
export interface RiderCriteria {
  /** Only the riders in this status (`PENDING_APPROVAL` is the approver's queue), or all of them. */
  readonly status: string | null;
  /** Only the riders whose primary hub is this one. */
  readonly hubId: string | null;
  /** The `ilike` pattern of the search (`literal` has already made it match text, not a pattern), or none. */
  readonly pattern: string | null;
}

export function riderCriteria(criteria: RiderCriteria): SQL {
  const { status, hubId, pattern } = criteria;
  return sql`(${status}::text is null or r.status = ${status}::text)
           and (${hubId}::uuid is null or r.primary_hub_id = ${hubId}::uuid)
           and (${pattern}::text is null or r.full_name ilike ${pattern}::text escape '\\'
                or r.phone ilike ${pattern}::text escape '\\')`;
}
