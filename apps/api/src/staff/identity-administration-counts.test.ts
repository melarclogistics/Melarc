import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_DECISION_ACTS,
} from '../platform/auth/identity-administration/identity-administration-vocabulary.js';

const read = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, name), 'utf8').replaceAll('\r', '');

const SERVICES = {
  'rider-onboarding.service.ts': read('rider-onboarding.service.ts'),
  'rider-standing.service.ts': read('rider-standing.service.ts'),
  'staff-standing.service.ts': read('staff-standing.service.ts'),
  'bundle-change.service.ts': read('bundle-change.service.ts'),
} as const;

/**
 * The tripwire of the stale-decision counter (SLICE-009, S9.33; OBSERVABILITY_AND_RECOVERY.md section 4.3f): **a `STATE_CONFLICT` without a rule is a stale decision and is counted because it is made through `staleDecisionOf`, and a
 * refusal by a rule is not**. So the four services make no `STATE_CONFLICT` by hand but the one a rule names (`ruleRefusal`, with `details.rule`), and each act of the closed sets is given to the counters at least once. A refusal added
 * to a service with `ApiException.of(ErrorCode.StateConflict, …)` is a failure of this test and not an act that is never counted; a count taken out of a site is seen by the rehearsal (`identity-administration-alerts.db.test.ts`).
 */
describe('the acts of identity administration count every stale decision they make', () => {
  // Break caught: a plain STATE_CONFLICT written into a service by hand (a stale refusal no counter sees), or the older helper that made one with no count.
  it('make a STATE_CONFLICT by hand only as a refusal that names a rule', () => {
    for (const [name, source] of Object.entries(SERVICES)) {
      expect(source, name).not.toContain('stateConflict(');
      const made = [...source.matchAll(/ErrorCode\.StateConflict/g)];
      if (name === 'staff-standing.service.ts' || name === 'bundle-change.service.ts') {
        expect(made, name).toHaveLength(1);
        expect(source, name).toMatch(
          /const ruleRefusal = \(message: string, rule: string\): ApiException =>\s+ApiException\.of\(ErrorCode\.StateConflict, message, \{ rule \}\);/,
        );
      } else {
        expect(made, name).toHaveLength(0);
      }
    }
  });

  // Break caught: an act of the closed set that no service counts (a label that is never counted), or an act a service counts that the catalogue does not know.
  it('give every act of the closed sets to the counters, and no other', () => {
    const all = Object.values(SERVICES).join('\n');
    const stale = [...all.matchAll(/staleDecisionOf\(metrics, '([A-Z_]+)'\)/g)].map(
      (match) => match[1] ?? '',
    );
    expect(new Set(stale)).toEqual(new Set(IDENTITY_DECISION_ACTS));
    expect(stale).toHaveLength(IDENTITY_DECISION_ACTS.length);
    const removal = [...all.matchAll(/countingFailedRemoval\(metrics, '([A-Z_]+)', ([^,]+),/g)].map(
      (match) => [match[1] ?? '', match[2] ?? ''] as const,
    );
    expect(new Set(removal.map(([act]) => act))).toEqual(new Set(IDENTITY_ACCESS_REMOVAL_ACTS));
    expect(removal).toHaveLength(IDENTITY_ACCESS_REMOVAL_ACTS.length);
    // The availability act ends access only for a status other than ACTIVE, and the decision on a bundle change only when it approves; the others always.
    expect(Object.fromEntries(removal)).toEqual({
      RIDER_AVAILABILITY: "body.status !== 'ACTIVE'",
      RIDER_SUSPENSION: 'true',
      RIDER_OFFBOARDING: 'true',
      STAFF_SUSPENSION: 'true',
      STAFF_OFFBOARDING: 'true',
      BUNDLE_DECISION: 'body.approved',
    });
  });
});
