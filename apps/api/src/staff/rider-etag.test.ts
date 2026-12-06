import { describe, expect, it } from 'vitest';

import { riderEtagMatches, riderEtagOf } from './rider-etag.js';
import type {
  RiderApplicationFacts,
  RiderDeviceView,
  RiderStandingFacts,
  RiderView,
} from './rider-view.js';

/**
 * The ETag of a rider is the digest of the whole record, **the application included, whoever reads it** (SLICE-009, `rider-etag.ts` `v2`): a reader who may not see the application block still holds the version
 * `approveRiderIdentity` takes, and the version moves when any fact of the application does. **From `v3` (Milestone B) the grounds of a suspension in force are in it too**, and whether the rider holds a run in progress is
 * not: it is derived from the runs, and no row of the rider moves when a run starts.
 */
const RIDER: RiderView = {
  id: '0193f5c0-0000-7000-8000-000000000001',
  full_name: 'Kofi Boateng',
  phone: '+233241234567',
  status: 'PENDING_APPROVAL',
  primary_hub_id: '0193f5c0-0000-7000-8000-0000000000a1',
  pin_established: false,
  has_active_device: false,
};
const DEVICES: readonly RiderDeviceView[] = [];
const APPLICATION: RiderApplicationFacts = {
  created_by: '0193f5c0-0000-7000-8000-0000000000b1',
  created_at: '2026-12-04T09:00:00.000Z',
  approved_by: null,
  decided_at: null,
  decision_reason_code: null,
};
const STANDING: RiderStandingFacts = { suspension_grounds: null };

describe('the ETag of a rider', () => {
  it('is a strong validator of one form, the same for the same record and different for another', () => {
    const etag = riderEtagOf(RIDER, DEVICES, 0, APPLICATION, STANDING);
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(riderEtagOf(RIDER, DEVICES, 0, { ...APPLICATION }, { ...STANDING })).toBe(etag);
    expect(riderEtagMatches(etag, etag)).toBe(true);
    expect(riderEtagMatches(`W/${etag}`, etag)).toBe(false);
  });

  // Break caught: a digest that leaves a fact of the application out, so that a decision that changes only that fact leaves the version where it was and a stale `If-Match` still matches.
  it.each([
    ['the maker', { created_by: '0193f5c0-0000-7000-8000-0000000000b2' }],
    ['the moment the rider was made', { created_at: '2026-12-04T09:00:01.000Z' }],
    ['the checker', { approved_by: '0193f5c0-0000-7000-8000-0000000000c1' }],
    ['the moment of the decision', { decided_at: '2026-12-05T09:00:00.000Z' }],
    ['the reason of a rejection', { decision_reason_code: 'RIDER_DETAILS_INCORRECT' }],
  ])('moves when %s moves', (_name, change) => {
    expect(riderEtagOf(RIDER, DEVICES, 0, { ...APPLICATION, ...change }, STANDING)).not.toBe(
      riderEtagOf(RIDER, DEVICES, 0, APPLICATION, STANDING),
    );
  });

  // Break caught: a digest that leaves the grounds of a suspension out, so that a version read before a correction of a ground still matches after it.
  it.each([
    'SAFETY_VIOLATION',
    'POLICY_OR_CONDUCT_VIOLATION',
    'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
    'SECURITY_BREACH',
  ])('moves with the grounds of a suspension in force (%s)', (grounds) => {
    const suspended: RiderView = { ...RIDER, status: 'SUSPENDED' };
    expect(
      riderEtagOf(suspended, DEVICES, 0, APPLICATION, { suspension_grounds: grounds }),
    ).not.toBe(riderEtagOf(suspended, DEVICES, 0, APPLICATION, { suspension_grounds: null }));
  });

  it('tells one ground from another', () => {
    const suspended: RiderView = { ...RIDER, status: 'SUSPENDED' };
    expect(
      riderEtagOf(suspended, DEVICES, 0, APPLICATION, { suspension_grounds: 'SAFETY_VIOLATION' }),
    ).not.toBe(
      riderEtagOf(suspended, DEVICES, 0, APPLICATION, { suspension_grounds: 'SECURITY_BREACH' }),
    );
  });

  // Break caught: a version that moved when a run started (whether the rider holds a run in progress is derived and no part of it): the standing facts are the grounds and nothing else, so no run can reach the digest.
  it('takes nothing of a run: the standing facts are the grounds and nothing else', () => {
    expect(Object.keys(STANDING)).toEqual(['suspension_grounds']);
  });

  it('still moves with the status, the PIN’s generation and the device set, as it always has', () => {
    const etag = riderEtagOf(RIDER, DEVICES, 0, APPLICATION, STANDING);
    expect(riderEtagOf({ ...RIDER, status: 'ACTIVE' }, DEVICES, 0, APPLICATION, STANDING)).not.toBe(
      etag,
    );
    expect(riderEtagOf(RIDER, DEVICES, 1, APPLICATION, STANDING)).not.toBe(etag);
    expect(
      riderEtagOf(
        RIDER,
        [
          {
            id: '0193f5c0-0000-7000-8000-0000000000d1',
            principal_type: 'RIDER',
            principal_id: RIDER.id,
            device_kind: 'RIDER_ANDROID_KEYPAIR',
            status: 'ACTIVE',
            registered_at: '2026-12-04T10:00:00.000Z',
            registered_by: null,
          },
        ],
        0,
        APPLICATION,
        STANDING,
      ),
    ).not.toBe(etag);
  });
});
