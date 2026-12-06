import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { STAFF_STATUSES } from '../../../staff/staff-identity.schema.js';
import { RIDER_STATUSES } from '../rider/rider-vocabulary.js';
import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_ACCESS_REMOVAL_OUTCOMES,
  IDENTITY_DECISION_ACTS,
  SIGN_IN_PRINCIPALS,
  SIGN_IN_STANDINGS,
  SUCCESSOR_REFUSAL_RULES,
} from './identity-administration-vocabulary.js';

const read = (path: string): string =>
  readFileSync(resolve(import.meta.dirname, '../../../../../..', path), 'utf8').replaceAll(
    '\r',
    '',
  );

/**
 * The closed sets the identity administration counts with (SLICE-009, S9.33): each is the one of the acts and the statuses that exist, so that a status or a rule added to one of them without the other is a failure to decide
 * and not a label that is never counted (or one the registry refuses in the middle of an act).
 */
describe('the closed sets of identity administration', () => {
  // Break caught: an act that decides on a record read first, and is not counted, or one that is counted and is not an act of this slice.
  it('are the ten acts that decide on a record read first, in the order of the specification', () => {
    expect([...IDENTITY_DECISION_ACTS]).toEqual([
      'RIDER_DECISION',
      'RIDER_AVAILABILITY',
      'RIDER_SUSPENSION',
      'RIDER_REACTIVATION',
      'RIDER_OFFBOARDING',
      'STAFF_SUSPENSION',
      'STAFF_REACTIVATION',
      'STAFF_OFFBOARDING',
      'BUNDLE_PROPOSAL',
      'BUNDLE_DECISION',
    ]);
  });

  // Break caught: an act that ends no access counted as one that does (a reactivation, a proposal), or one that ends access left out; and an act the stale counter does not know.
  it('count as ending access only the six acts that end it, each an act that is counted when it is stale', () => {
    expect([...IDENTITY_ACCESS_REMOVAL_ACTS]).toEqual([
      'RIDER_AVAILABILITY',
      'RIDER_SUSPENSION',
      'RIDER_OFFBOARDING',
      'STAFF_SUSPENSION',
      'STAFF_OFFBOARDING',
      'BUNDLE_DECISION',
    ]);
    for (const act of IDENTITY_ACCESS_REMOVAL_ACTS) {
      expect((IDENTITY_DECISION_ACTS as readonly string[]).includes(act), act).toBe(true);
    }
  });

  // Break caught (the review of 6 December 2026, finding 7): an outcome added or dropped without the alert rules and the runbook knowing, so that a failure is counted that no rule reads, or a rule reads one that is never counted.
  it('knows two outcomes of an access removal that failed, a rollback and an unknown commit', () => {
    expect([...IDENTITY_ACCESS_REMOVAL_OUTCOMES]).toEqual(['ROLLED_BACK', 'UNKNOWN']);
  });

  // Break caught: a standing a person can hold that no sign-in counts (a status added to the rider or the staff member and not here), or a standing no person can hold.
  it('hold every status of a staff member and of a rider but ACTIVE as a standing, and no other', () => {
    expect([...SIGN_IN_PRINCIPALS]).toEqual(['STAFF', 'RIDER']);
    const held = new Set([...STAFF_STATUSES, ...RIDER_STATUSES].filter((s) => s !== 'ACTIVE'));
    expect(new Set(SIGN_IN_STANDINGS)).toEqual(held);
    expect(SIGN_IN_STANDINGS.length).toBe(held.size);
    expect([...SIGN_IN_STANDINGS]).not.toContain('ACTIVE');
  });

  // Break caught: a rule the offboarding refuses with that the counter does not know (it would be OTHER), or one the counter names that the service never gives.
  it('name the five rules the offboarding of a bootstrap administrator refuses with, and OTHER', () => {
    const service = read('apps/api/src/staff/staff-standing.service.ts');
    const emitted = [...service.matchAll(/'(bootstrap_successor_[a-z_]+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect([...new Set(emitted)].toSorted()).toEqual(
      SUCCESSOR_REFUSAL_RULES.filter((rule) => rule !== 'OTHER').toSorted(),
    );
    expect(SUCCESSOR_REFUSAL_RULES.at(-1)).toBe('OTHER');
    expect(SUCCESSOR_REFUSAL_RULES).toHaveLength(6);
  });
});
