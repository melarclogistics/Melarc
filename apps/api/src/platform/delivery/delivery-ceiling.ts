import type { PrincipalRef } from '../auth/ports/identity-directory.port.js';

/**
 * What the ceiling on the credential messages is made of (OB-S1-71; the Product Owner's order of 5 December 2026), apart from the adapter that
 * enforces it (`worker/ceiling.delivery-provider.adapter.ts`) and the store that counts for it (`worker/worker-job-store.ts`), so that neither
 * imports the other.
 */

/** What a day's spending is judged against: the most credential messages one person is sent in a day, and the most in all. */
export interface DeliveryCeilingLimits {
  readonly perPersonPerDay: number;
  readonly perDay: number;
}

/** Which ceiling a message met: that of the person it is for, or that of the day as a whole. */
export type CeilingReached = 'PERSON' | 'DAY';

/**
 * What the ceiling counts: the messages a provider took today (the UTC day, which is Accra's), for one person and in all. It is a read and nothing
 * else, and it is the worker's own login that makes it.
 */
export interface AcceptedToday {
  readonly person: number;
  readonly overall: number;
}

export interface DeliveryCeilingCounts {
  acceptedToday(principal: PrincipalRef): Promise<AcceptedToday>;
}
