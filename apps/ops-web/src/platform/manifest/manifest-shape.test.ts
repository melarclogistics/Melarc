import { describe, expect, it } from 'vitest';

import {
  handoverFixture,
  listedManifestFixture,
  manifestFixture,
  MANIFEST_ID,
  REQUEST_ONE_ID,
  REQUEST_TWO_ID,
  STOP_ONE_ID,
  STOP_TWO_ID,
  stopFixture,
  summaryFixture,
} from '../../test-support/manifest-fixture';
import {
  parseHandover,
  parseHandoverPage,
  parseHubHandoverForm,
  parseManifest,
  parseManifestPage,
  parseStop,
} from './manifest-shape';

describe('the form of a close in the hub’s name (getHubHandoverForm; D-CL2)', () => {
  // Break caught: a form drawn from an answer that is not one (a request named twice, a count that is not one, a request that is not an identifier), whose pre-fill the officer would confirm.
  it('reads each collected request with its count, none for a run that collected nothing, and refuses an answer that is not the form', () => {
    const rows = [
      { pickup_request_id: REQUEST_ONE_ID, collected_count: 3 },
      { pickup_request_id: REQUEST_TWO_ID, collected_count: 0 },
    ];
    expect(parseHubHandoverForm({ rows })).toEqual(rows);
    expect(parseHubHandoverForm({ rows: [] })).toEqual([]);
    for (const wrong of [
      undefined,
      [],
      {},
      { rows: {} },
      { rows: [rows[0], rows[0]] },
      { rows: [{ pickup_request_id: 'not-an-id', collected_count: 1 }] },
      { rows: [{ pickup_request_id: REQUEST_ONE_ID, collected_count: -1 }] },
      { rows: [{ pickup_request_id: REQUEST_ONE_ID, collected_count: 1.5 }] },
      { rows: [{ pickup_request_id: REQUEST_ONE_ID }] },
    ]) {
      expect(parseHubHandoverForm(wrong), JSON.stringify(wrong)).toBeUndefined();
    }
  });
});

describe('a stop', () => {
  it('is read with the fields the screens draw', () => {
    const stop = parseStop(
      stopFixture({
        state: 'ARRIVED',
        arrived_at: '2026-11-04T08:30:00Z',
        pickup_summary: summaryFixture('ACC-PR-7KQ2MZ'),
      }),
    );

    expect(stop).toMatchObject({
      id: STOP_ONE_ID,
      sequence: 1,
      state: 'ARRIVED',
      arrived_at: '2026-11-04T08:30:00Z',
      pickup_summary: {
        reference: 'ACC-PR-7KQ2MZ',
        sender_display_name: 'Demo Fabrics Ltd',
        declared_package_count: 3,
        resolved_pickup_location: { address: '14 Demo Lane, Osu' },
      },
    });
  });

  // Break caught: the rider's contact number carried to a screen that has no use for it (ops-portal.md section 7 names a pickup by its place).
  it('keeps no contact number of the summary', () => {
    const stop = parseStop(
      stopFixture({
        pickup_summary: summaryFixture('ACC-PR-7KQ2MZ', { contact_phone: '+233209999999' }),
      }),
    );

    expect(JSON.stringify(stop)).not.toContain('233209999999');
    expect(JSON.stringify(stop)).not.toContain('contact_phone');
  });

  // Break caught: the staff-only claim of a stop dropped (the page could not tell a held request from a released one), or a value that is not a boolean taken for one.
  it('keeps whether the claim is released where the answer says it, and refuses a value that is not a boolean', () => {
    expect(parseStop(stopFixture({ claim_released: false }))?.claim_released).toBe(false);
    expect(parseStop(stopFixture({ claim_released: true }))?.claim_released).toBe(true);
    // A rider's read, or a build before it, says nothing: the stop has none.
    expect(parseStop(stopFixture())).not.toHaveProperty('claim_released');
    expect(parseStop({ ...stopFixture(), claim_released: 'yes' })).toBeUndefined();
    expect(parseStop({ ...stopFixture(), claim_released: null })).toBeUndefined();
  });

  it('reads a skip with the officer’s note, and a system skip with none', () => {
    const byOfficer = parseStop(
      stopFixture({
        state: 'SKIPPED',
        skipped: {
          reason_code: 'LOCATION_INACCESSIBLE',
          note: 'Gate locked',
          skipped_at: '2026-11-04T09:00:00Z',
        },
      }),
    );
    const bySystem = parseStop(
      stopFixture({
        state: 'SKIPPED',
        skipped: { reason_code: 'REQUEST_CANCELLED', skipped_at: '2026-11-04T09:00:00Z' },
      }),
    );

    expect(byOfficer?.skipped).toEqual({
      reason_code: 'LOCATION_INACCESSIBLE',
      note: 'Gate locked',
      skipped_at: '2026-11-04T09:00:00Z',
    });
    expect(bySystem?.skipped).toEqual({
      reason_code: 'REQUEST_CANCELLED',
      skipped_at: '2026-11-04T09:00:00Z',
    });
  });

  // Break caught: a stop that says it is skipped with no record of a skip, or records one while pending: not a stop the API sends.
  it.each([
    ['skipped with no skip recorded', { state: 'SKIPPED' as const }],
    [
      'pending with a skip recorded',
      { skipped: { reason_code: 'RUN_CUT_SHORT', skipped_at: '2026-11-04T09:00:00Z' } },
    ],
    ['a state the contract does not have', { state: 'LOST' as never }],
    ['a place that is not a whole number from 1', { sequence: 0 }],
    ['a request that is not an identifier', { pickup_request_id: 'nope' }],
    ['a summary reference that is not a code', { pickup_summary: summaryFixture('nope') }],
    [
      'a skip whose reason is not a code',
      {
        state: 'SKIPPED' as const,
        skipped: { reason_code: '<b>', skipped_at: '2026-11-04T09:00:00Z' },
      },
    ],
  ])('is refused with %s', (_name, overrides) => {
    expect(parseStop(stopFixture(overrides))).toBeUndefined();
  });
});

describe('a manifest', () => {
  it('is read with its stops in their sequence, whatever order they arrived in', () => {
    const manifest = parseManifest(
      manifestFixture({
        stops: [
          stopFixture({ id: STOP_TWO_ID, sequence: 2 }),
          stopFixture({ id: STOP_ONE_ID, sequence: 1 }),
        ],
      }),
      'required',
    );

    expect(manifest?.stops?.map((stop) => stop.id)).toEqual([STOP_ONE_ID, STOP_TWO_ID]);
    expect(manifest).toMatchObject({
      id: MANIFEST_ID,
      code: 'ACC-MF-Q92422',
      state: 'DRAFT',
      service_date: '2026-11-04',
      // The moment the run was made (contract 5.100.0): read and held, drawn by no screen yet.
      created_at: '2026-11-02T09:00:00Z',
    });
  });

  it('leaves out the moments and the rider that the answer leaves out or sends as null', () => {
    const manifest = parseManifest(manifestFixture(), 'required');

    expect(manifest).not.toHaveProperty('assigned_rider_id');
    expect(manifest).not.toHaveProperty('dispatched_at');
  });

  it('reads the moments of a run that has gone out', () => {
    const manifest = parseManifest(
      manifestFixture({
        state: 'IN_PROGRESS',
        assigned_rider_id: '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a',
        assigned_at: '2026-11-03T08:00:00Z',
        dispatched_at: '2026-11-03T09:00:00Z',
        started_at: '2026-11-04T07:30:00Z',
      }),
      'required',
    );

    expect(manifest).toMatchObject({
      assigned_rider_id: '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a',
      started_at: '2026-11-04T07:30:00Z',
    });
  });

  // Break caught (contract 5.146.0; D-CL4, D-CL13): who holds the parcels, who closed the run or when it was cancelled dropped by the guard, or an answer that states one of them in a
  // shape the contract does not have (a rider's custody with no rider, the hub's with one, a kind it does not name) taken for a run.
  it('reads who holds the parcels, who closed the run and when it was cancelled, and refuses them in a shape the contract does not have', () => {
    const rider = '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a';
    expect(
      parseManifest(manifestFixture({ custody: { held_by: 'RIDER', rider_id: rider } }), 'required')
        ?.custody,
    ).toEqual({ held_by: 'RIDER', rider_id: rider });
    expect(
      parseManifest(manifestFixture({ custody: { held_by: 'HUB' } }), 'required')?.custody,
    ).toEqual({
      held_by: 'HUB',
    });
    expect(
      parseManifest(manifestFixture({ closed_by: { kind: 'SYSTEM' } }), 'required')?.closed_by,
    ).toEqual({ kind: 'SYSTEM' });
    expect(
      parseManifest(manifestFixture({ cancelled_at: '2026-11-03T10:15:00Z' }), 'required')
        ?.cancelled_at,
    ).toBe('2026-11-03T10:15:00Z');
    for (const wrong of [
      { custody: { held_by: 'RIDER' } },
      { custody: { held_by: 'HUB', rider_id: rider } },
      { closed_by: { kind: 'HUB' } },
      { closed_by: { kind: 'OFFICER', rider_id: rider } },
      { closed_by: { kind: 'RIDER' } },
      { cancelled_at: 'yesterday' },
    ]) {
      expect(
        parseManifest({ ...manifestFixture(), ...wrong }, 'required'),
        JSON.stringify(wrong),
      ).toBe(undefined);
    }
  });

  // Break caught (contract 5.149.0; D-CL2): an officer's close in the hub's name dropped by the guard, or taken in a shape the contract does not have (no officer, no reason, a reason
  // that is not a code, an outcome it does not name, a rider beside the officer, the officer's facts beside another kind).
  it('reads an officer’s close in the hub’s name with its reason and its outcome, and refuses it in a shape the contract does not have', () => {
    const staff = '0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a';
    const rider = '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a';
    expect(
      parseManifest(
        manifestFixture({
          closed_by: { kind: 'OFFICER', staff_id: staff, reason_code: 'RIDER_UNREACHABLE' },
        }),
        'required',
      )?.closed_by,
    ).toEqual({ kind: 'OFFICER', staff_id: staff, reason_code: 'RIDER_UNREACHABLE' });
    expect(
      parseManifest(
        manifestFixture({
          closed_by: {
            kind: 'OFFICER',
            staff_id: staff,
            reason_code: 'CUSTODY_COUNT_WRONG',
            outcome: 'NO_PARCELS',
          },
        }),
        'required',
      )?.closed_by,
    ).toEqual({
      kind: 'OFFICER',
      staff_id: staff,
      reason_code: 'CUSTODY_COUNT_WRONG',
      outcome: 'NO_PARCELS',
    });
    for (const wrong of [
      { kind: 'OFFICER', reason_code: 'RIDER_UNREACHABLE' },
      { kind: 'OFFICER', staff_id: staff },
      { kind: 'OFFICER', staff_id: staff, reason_code: 'rider unreachable' },
      { kind: 'OFFICER', staff_id: staff, reason_code: 'RIDER_UNREACHABLE', outcome: 'LOST' },
      { kind: 'OFFICER', staff_id: staff, reason_code: 'RIDER_UNREACHABLE', rider_id: rider },
      { kind: 'SYSTEM', outcome: 'NO_PARCELS' },
      { kind: 'RIDER', rider_id: rider, staff_id: staff },
    ]) {
      expect(
        parseManifest({ ...manifestFixture(), closed_by: wrong }, 'required'),
        JSON.stringify(wrong),
      ).toBe(undefined);
    }
  });

  it('is a list entry with no stops, and a record only with them', () => {
    expect(parseManifest(listedManifestFixture(), 'optional')).not.toHaveProperty('stops');
    expect(parseManifest(listedManifestFixture(), 'required')).toBeUndefined();
  });

  // Break caught: a record drawn whose stops are another manifest's, repeated, or numbered alike (an order that cannot be sent back).
  it.each([
    ['a stop of another manifest', [stopFixture({ pickup_manifest_id: STOP_TWO_ID })]],
    ['a stop twice', [stopFixture(), stopFixture()]],
    ['two stops in one place', [stopFixture(), stopFixture({ id: STOP_TWO_ID })]],
    [
      'more than 64 stops',
      Array.from({ length: 65 }, (_, index) =>
        stopFixture({
          id: `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`,
          sequence: index + 1,
        }),
      ),
    ],
  ])('is refused with %s', (_name, stops) => {
    expect(parseManifest(manifestFixture({ stops }), 'required')).toBeUndefined();
  });

  it.each([
    ['a code that is not an operational code', { code: 'MF-1' }],
    ['a state the contract does not have', { state: 'ASSIGNED' as never }],
    ['a service date that does not exist', { service_date: '2026-02-30' }],
    ['a rider that is not an identifier', { assigned_rider_id: 'rider' }],
    ['a moment that is not a time', { dispatched_at: 'yesterday' }],
    // The moment of creation is the one moment the contract requires of every run (5.100.0): an answer without it is not the API's.
    ['no moment of creation', { created_at: undefined as never }],
    ['a moment of creation that is null', { created_at: null as never }],
    ['a moment of creation that is not a time', { created_at: 'yesterday' }],
  ])('is refused with %s', (_name, overrides) => {
    expect(parseManifest(manifestFixture(overrides), 'required')).toBeUndefined();
  });

  it('is a page, or nothing when one entry is not a manifest or one is listed twice', () => {
    const page = parseManifestPage({ items: [listedManifestFixture()], next_page_token: 'next' });
    expect(page?.items).toHaveLength(1);
    expect(page?.items[0]?.created_at).toBe('2026-11-02T09:00:00Z');
    expect(page?.nextPageToken).toBe('next');

    expect(
      parseManifestPage({
        items: [listedManifestFixture(), { ...listedManifestFixture(), code: 'x' }],
        next_page_token: null,
      }),
    ).toBeUndefined();
    expect(
      parseManifestPage({
        items: [listedManifestFixture(), listedManifestFixture()],
        next_page_token: null,
      }),
    ).toBeUndefined();
    expect(parseManifestPage({ items: [], next_page_token: '' })).toBeUndefined();
    expect(parseManifestPage([])).toBeUndefined();
  });
});

describe('a custody handover', () => {
  it('is read as a pending handover to the hub', () => {
    expect(parseHandover(handoverFixture())).toMatchObject({
      state: 'PENDING',
      to_hub_id: expect.any(String) as string,
    });
    expect(parseHandover(handoverFixture())).not.toHaveProperty('to_rider_id');
    expect(parseHandover(handoverFixture())).not.toHaveProperty('parcel_count_taken');
  });

  it('is read as a completed one, with the count the receiver took as a record', () => {
    const handover = parseHandover(
      handoverFixture({
        state: 'COMPLETED',
        parcel_count_taken: 7,
        resolved_at: '2026-11-04T10:30:00Z',
      }),
    );

    expect(handover).toMatchObject({ state: 'COMPLETED', parcel_count_taken: 7 });
  });

  // Break caught: a record that contradicts the contract's own statements of when a count and a resolution are set.
  it.each([
    ['a count on a pending handover', { parcel_count_taken: 3 }],
    [
      'a completed handover with no count',
      { state: 'COMPLETED' as const, resolved_at: '2026-11-04T10:30:00Z' },
    ],
    ['a pending handover that is resolved', { resolved_at: '2026-11-04T10:30:00Z' }],
    ['a failed handover that is not resolved', { state: 'FAILED' as const }],
    ['both destinations', { to_rider_id: '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a' }],
    ['no destination', { to_hub_id: null }],
    [
      'a negative count',
      { state: 'COMPLETED' as const, parcel_count_taken: -1, resolved_at: '2026-11-04T10:30:00Z' },
    ],
    ['a state the contract does not have', { state: 'LOST' as never }],
  ])('is refused with %s', (_name, overrides) => {
    expect(parseHandover(handoverFixture(overrides))).toBeUndefined();
  });

  // Break caught: the ceiling of a million that this parser had (and the form of the acceptance beside it), below the 2,147,483,647 the API takes and the database holds: a completed handover of
  // 1,000,001 parcels was refused, and with it the whole page of handovers that held it. Each side of the old line, the largest count, and one above it.
  it.each([0, 999_999, 1_000_000, 1_000_001, 10_000_001, 2_000_000_000, 2_147_483_647])(
    'is read as completed with %i parcels taken, however many',
    (taken) => {
      const handover = parseHandover(
        handoverFixture({
          state: 'COMPLETED',
          parcel_count_taken: taken,
          resolved_at: '2026-11-04T10:30:00Z',
        }),
      );
      expect(handover).toMatchObject({ state: 'COMPLETED', parcel_count_taken: taken });
    },
  );

  it.each([
    ['one above the largest the database holds', 2_147_483_648],
    ['an unsafe integer', 2 ** 53],
    ['a fraction', 1.5],
    ['text', '7'],
    ['not a number', Number.NaN],
  ])('is refused when the count taken is %s', (_name, taken) => {
    expect(
      parseHandover(
        handoverFixture({
          state: 'COMPLETED',
          parcel_count_taken: taken as number,
          resolved_at: '2026-11-04T10:30:00Z',
        }),
      ),
    ).toBeUndefined();
  });

  it('keeps a page of handovers whole when one of them took more than a million parcels', () => {
    const big = handoverFixture({
      id: '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b',
      state: 'COMPLETED',
      parcel_count_taken: 1_500_000,
      resolved_at: '2026-11-04T10:30:00Z',
    });
    const page = parseHandoverPage({
      items: [handoverFixture(), big],
      next_page_token: null,
    });
    expect(page?.items).toHaveLength(2);
    expect(page?.items[1]).toMatchObject({ parcel_count_taken: 1_500_000 });
  });

  it('is a page, refused whole when one entry is not a handover', () => {
    expect(
      parseHandoverPage({ items: [handoverFixture()], next_page_token: null })?.items,
    ).toHaveLength(1);
    expect(
      parseHandoverPage({
        items: [handoverFixture(), { ...handoverFixture(), id: 'x' }],
        next_page_token: null,
      }),
    ).toBeUndefined();
  });
});
