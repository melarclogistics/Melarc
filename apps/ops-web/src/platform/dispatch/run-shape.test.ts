import { describe, expect, it } from 'vitest';

import {
  approvalFixture,
  blockerFixture,
  discrepancyFixture,
  openReportFixture,
  readinessFixture,
  readinessPage,
  receiptFixture,
  runFixture,
  SOME_NUMBER,
  stopFixture,
} from '../../test-support/run-fixture';
import {
  parseMotorcycleReport,
  parseRefusedChecks,
  parseRiderReadinessPage,
  parseRun,
} from './run-shape';

/**
 * What the run's page believes of an answer (`run-shape.ts`). A judge reads the fields a screen draws and **has no place for the rest**: the number of a recipient is in a staff read of a run and is on no
 * page of the run, and a field outside the contract's enumerations is an answer that is not the API's.
 */
describe('the readiness of the riders', () => {
  it('reads each rider’s verdict and the open reports with the version their clearance takes', () => {
    const page = parseRiderReadinessPage(
      readinessPage(
        [
          readinessFixture({
            ready: false,
            failures: ['not_checked_in', 'no_motorcycle'],
            status: null,
            motorcycle: null,
          }),
        ],
        [openReportFixture()],
      ),
    );
    expect(page?.items[0]).toMatchObject({
      ready: false,
      failures: ['not_checked_in', 'no_motorcycle'],
      motorcycle: null,
    });
    expect(page?.open_reports[0]).toMatchObject({ registration: 'GR-1234-20', etag: '"report-1"' });
  });

  it('refuses a page whose report has no version, whose failure is unknown or whose item is not a rider', () => {
    expect(
      parseRiderReadinessPage(
        readinessPage([readinessFixture()], [{ ...openReportFixture(), etag: undefined }]),
      ),
    ).toBeUndefined();
    expect(
      parseRiderReadinessPage(readinessPage([readinessFixture({ failures: ['too_tall'] })])),
    ).toBeUndefined();
    expect(
      parseRiderReadinessPage({ items: [{ rider_id: 'nobody' }], next_page_token: null }),
    ).toBeUndefined();
    expect(parseRiderReadinessPage('not a page')).toBeUndefined();
  });

  it('reads a motorcycle answer’s version from its header and never from its body', () => {
    const { etag: ignored, ...fields } = openReportFixture();
    expect(ignored).toBe('"report-1"');
    expect(parseMotorcycleReport(fields, '"report-2"')?.etag).toBe('"report-2"');
    expect(parseMotorcycleReport(fields, undefined)).toBeUndefined();
  });
});

describe('a run as staff read it', () => {
  it('keeps the parcels, the server’s counts and the load, and no number of a recipient anywhere', () => {
    const body = runFixture({
      state: 'DISPATCHED',
      released_for_confirmation_at: '2026-12-19T07:00:00.000Z',
      dispatched_at: '2026-12-19T08:30:00.000Z',
      approval: approvalFixture({ state: 'RECEIVED' }),
      receipt: receiptFixture(),
      blockers: [blockerFixture()],
      discrepancies: [discrepancyFixture()],
      discrepancies_open_count: 1,
      stops: [
        stopFixture('a', { differences: ['RECIPIENT_PHONE', 'DESTINATION'] }),
        stopFixture('c'),
      ],
    });
    const run = parseRun(body);
    expect(run).toMatchObject({
      parcel_count: 2,
      visit_count: 2,
      possible_collection_minor: 7000,
      rider_pickups: { stop_count: 1, declared_package_count: 3 },
      receipt: { method: 'RIDER', parcel_count: 1 },
      blockers: [{ rule: 'not_called', next_action: 'CALL_RECIPIENT' }],
      discrepancies: [{ kind: 'MISSING', state: 'OPEN' }],
    });
    expect(run?.stops[0]?.differences).toEqual(['RECIPIENT_PHONE', 'DESTINATION']);
    expect(JSON.stringify(run)).not.toContain(SOME_NUMBER);
    expect(JSON.stringify(run)).not.toContain('recipient_phone');
  });

  it('tells a figure the server did not give as none, never as zero', () => {
    const { parcel_count, visit_count, possible_collection_minor, rider_pickups, ...rest } =
      runFixture();
    expect([parcel_count, visit_count, possible_collection_minor, rider_pickups]).toBeDefined();
    const run = parseRun(rest);
    expect(run?.parcel_count).toBeNull();
    expect(run?.visit_count).toBeNull();
    expect(run?.possible_collection_minor).toBeNull();
    expect(run?.rider_pickups).toBeNull();
  });

  it('refuses an answer that is not a run of this API, whole', () => {
    expect(parseRun({ ...runFixture(), stops: 'none' })).toBeUndefined();
    expect(parseRun({ ...runFixture(), state: 'ON_THE_MOON' })).toBeUndefined();
    expect(
      parseRun({ ...runFixture(), stops: [stopFixture('a', { state: 'FLOATING' })] }),
    ).toBeUndefined();
    expect(
      parseRun({ ...runFixture(), blockers: [blockerFixture({ next_action: 'PANIC' })] }),
    ).toBeUndefined();
    expect(
      parseRun({ ...runFixture(), approval: approvalFixture({ parcels: [{ order_id: 'x' }] }) }),
    ).toBeUndefined();
    expect(parseRun({ ...runFixture(), recall: { id: 'x' } })).toBeUndefined();
    expect(parseRun(null)).toBeUndefined();
  });
});

describe('the checks a refused approval lists', () => {
  it('reads every check with its parcel, its rule and the carry its facts meet, and skips what is not one', () => {
    const checks = parseRefusedChecks({
      code: 'DISPATCH_NOT_CLEARED',
      details: {
        violations: [
          {
            in: 'path',
            pointer: '/id',
            rule: 'unreached',
            code: 'DISPATCH_NOT_CLEARED',
            stop_id: '00000000-0000-4000-8000-000000000101',
            order_id: '00000000-0000-4000-8000-000000000201',
            carry_paths: ['NOBODY_REACHED'],
          },
          { in: 'body', pointer: '/kept/0', rule: 'kept_not_eligible', code: 'VALIDATION_FAILED' },
          { in: 'path', pointer: '/id', rule: 'has spaces', code: 'DISPATCH_NOT_CLEARED' },
          'not an entry',
        ],
      },
    });
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({ rule: 'unreached', carry_paths: ['NOBODY_REACHED'] });
    expect(checks[1]).toMatchObject({
      rule: 'kept_not_eligible',
      pointer: '/kept/0',
      stop_id: null,
    });
  });

  it('reads none from an answer that lists none', () => {
    expect(
      parseRefusedChecks({ code: 'STATE_CONFLICT', details: { rule: 'facts_changed' } }),
    ).toEqual([]);
    expect(parseRefusedChecks(undefined)).toEqual([]);
  });
});
