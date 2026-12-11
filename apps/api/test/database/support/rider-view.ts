/**
 * What a rider reads of a run or a stop is what staff read of it, less the members that are staff's alone: `claim_released` (D-CL5, contract
 * 5.155.0: a stop's request returned to the pool is for the office to see; the rider's own view is unchanged, AC-SLICE-001-80). A test that
 * holds the two readings against each other takes the staff's through this and compares the rest member for member.
 */
const STAFF_ONLY_MEMBERS: ReadonlySet<string> = new Set(['claim_released']);

function withoutStaffOnly(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !STAFF_ONLY_MEMBERS.has(key)));
}

export function asTheRiderReadsIt(read: unknown): Record<string, unknown> {
  const record = read as { stops?: unknown } & Record<string, unknown>;
  const stops = record.stops;
  const rest = withoutStaffOnly(record);
  return Array.isArray(stops)
    ? { ...rest, stops: stops.map((stop) => withoutStaffOnly(stop as Record<string, unknown>)) }
    : rest;
}
