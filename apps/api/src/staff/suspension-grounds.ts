/**
 * The grounds of a suspension (SLICE-009, Milestone B; state-machines.md section 27; domain-model.md section 6.8; errors-and-enums.md): **four, and the set is closed**, one set for staff and riders. 30.9 calls them "four starting
 * categories, the same structure as a vendor's" - starting, and still four: a fifth is a decision of the Product Owner, never an interpretation. They are the category an auditor filters on; the reason beside them is what a reviewer reads,
 * and lives on the audit event alone. **A drafted vocabulary until the Product Owner approves it** (D-09-04).
 */
export const SUSPENSION_GROUNDS = [
  'SAFETY_VIOLATION',
  'POLICY_OR_CONDUCT_VIOLATION',
  'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
  'SECURITY_BREACH',
] as const;

export type SuspensionGrounds = (typeof SUSPENSION_GROUNDS)[number];

export const isSuspensionGrounds = (value: unknown): value is SuspensionGrounds =>
  typeof value === 'string' && (SUSPENSION_GROUNDS as readonly string[]).includes(value);
