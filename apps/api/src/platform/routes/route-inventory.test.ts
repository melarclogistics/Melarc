import { createRequire } from 'node:module';

import { Controller, Get, Module } from '@nestjs/common';
import type { Router as ExpressRouter } from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { AccessFixtureModule, FixtureModule } from '../../test-support/fixtures.js';
import { appWith, startTestApp, type TestApp } from '../../test-support/test-app.js';
import { RequiresPermission } from './access-declaration.js';
import { assertRoutesAreSound, inspectRoutes } from './route-inventory.js';
import { ownerKeysOf } from '../evidence/evidence-owners.js';

// The router class of the Express that the platform adapter runs on: the application does not depend on it directly.
const { Router } = createRequire(
  createRequire(import.meta.url).resolve('@nestjs/platform-express'),
)('express') as { Router: () => ExpressRouter };

let running: TestApp | undefined;

async function start(options?: Parameters<typeof startTestApp>[0]): Promise<TestApp> {
  running = await startTestApp(options);
  return running;
}

afterEach(async () => {
  await running?.stop();
  running = undefined;
});

/** The credential setup operations and the staff sign-in are pages of the Ops Portal, limited in the recovery and the staff sign-in buckets. */
const OPS_BROWSER = { kind: 'browser', surfaces: ['OPS_PORTAL'] };
/** The vendor's setup, its additional browser's enrolment and its sign-in are pages of the Vendor PWA. */
const VENDOR_BROWSER = { kind: 'browser', surfaces: ['VENDOR_PWA'] };
/** The rider's enrolment, challenge and sign-in are operations of the native Rider app: no `Origin`, no cookie. */
const RIDER_NATIVE = { kind: 'native' };

describe('the real application', () => {
  // Break caught: a business route appearing by accident, whether through a new controller or a raw
  // registration. Adding a route must change this list on purpose, in the same commit.
  it('answers exactly the two technical probes, the three credential setup operations, the two staff sign-in steps, the two operations on the caller’s own session, the four reads of S0.35, the three operations of S0.36, the three of S0.37, the four of the trusted browser (staff-authentication.md §5.8), the four of S0.47, the vendor sign-in of S0.48, the four of S0.49, the recovery request of S0.50, its completion (S0.51a), the two administrator recoveries (S0.51b), the two reads of the rider roster (S0.53a), the three acts on a rider’s device (S0.53b, S0.53c, S0.58), the completion of its enrolment (S0.57) and the rider’s sign-in with its challenge (S0.59), and declares nothing else', async () => {
    const { app } = await start();
    const inspection = inspectRoutes(app);

    expect(inspection.live).toEqual([
      { method: 'DELETE', path: '/api/v1/auth/session' },
      { method: 'DELETE', path: '/api/v1/auth/staff/trusted-browsers/:id' },
      { method: 'GET', path: '/api/v1/ad-hoc-senders' },
      { method: 'GET', path: '/api/v1/ad-hoc-senders/:id/blocks' },
      { method: 'GET', path: '/api/v1/auth/session' },
      { method: 'GET', path: '/api/v1/auth/sessions' },
      { method: 'GET', path: '/api/v1/auth/staff/trusted-browsers' },
      { method: 'GET', path: '/api/v1/auth/vendor/devices' },
      { method: 'GET', path: '/api/v1/collection-disputes' },
      { method: 'GET', path: '/api/v1/collection-shortfalls' },
      { method: 'GET', path: '/api/v1/delivery-runs' },
      { method: 'GET', path: '/api/v1/delivery-runs/:id' },
      { method: 'GET', path: '/api/v1/evidence-limits' },
      { method: 'GET', path: '/api/v1/handshakes-for-ops' },
      { method: 'GET', path: '/api/v1/held-parcels' },
      { method: 'GET', path: '/api/v1/hub-intake-exceptions' },
      { method: 'GET', path: '/api/v1/hub-intakes' },
      { method: 'GET', path: '/api/v1/hub-intakes/:id' },
      { method: 'GET', path: '/api/v1/hub-intakes/:id/closure' },
      { method: 'GET', path: '/api/v1/hub-intakes/:id/destination-zones' },
      { method: 'GET', path: '/api/v1/hub-intakes/:id/orders' },
      { method: 'GET', path: '/api/v1/hub-intakes/:id/summary' },
      { method: 'GET', path: '/api/v1/missing-parcels' },
      { method: 'GET', path: '/api/v1/notifications' },
      { method: 'GET', path: '/api/v1/ops/queue-summary' },
      { method: 'GET', path: '/api/v1/ops/riders' },
      { method: 'GET', path: '/api/v1/ops/riders/:riderId' },
      { method: 'GET', path: '/api/v1/ops/staff/:id/trusted-browsers' },
      { method: 'GET', path: '/api/v1/ops/vendors' },
      { method: 'GET', path: '/api/v1/ops/vendors/:id' },
      { method: 'GET', path: '/api/v1/order-terms-changes' },
      { method: 'GET', path: '/api/v1/order-terms-changes/:id' },
      { method: 'GET', path: '/api/v1/orders/:id' },
      { method: 'GET', path: '/api/v1/orders/:id/amendments' },
      { method: 'GET', path: '/api/v1/orders/:id/confirmation' },
      { method: 'GET', path: '/api/v1/orders/:id/contact-exceptions' },
      { method: 'GET', path: '/api/v1/orders/:id/contacts' },
      { method: 'GET', path: '/api/v1/orders/:id/delivery-commitments' },
      { method: 'GET', path: '/api/v1/orders/:id/delivery-location-change' },
      { method: 'GET', path: '/api/v1/orders/:id/terms-adjustments' },
      { method: 'GET', path: '/api/v1/payer-corrections' },
      { method: 'GET', path: '/api/v1/payer-corrections/:id' },
      { method: 'GET', path: '/api/v1/pickup-failures' },
      { method: 'GET', path: '/api/v1/pickup-manifests' },
      { method: 'GET', path: '/api/v1/pickup-manifests/:id' },
      { method: 'GET', path: '/api/v1/pickup-manifests/:id/hub-handover/record' },
      { method: 'GET', path: '/api/v1/pickup-requests' },
      { method: 'GET', path: '/api/v1/pickup-requests/:id' },
      { method: 'GET', path: '/api/v1/pickup-stops/:id' },
      { method: 'GET', path: '/api/v1/pickup-stops/:id/evidence' },
      { method: 'GET', path: '/api/v1/ready-pool' },
      { method: 'GET', path: '/api/v1/reason-definitions' },
      { method: 'GET', path: '/api/v1/receiving-runs' },
      { method: 'GET', path: '/api/v1/receiving-runs/:manifest_id' },
      { method: 'GET', path: '/api/v1/recipient-confirmations' },
      { method: 'GET', path: '/api/v1/rider-readiness' },
      { method: 'GET', path: '/api/v1/run-custody-handovers' },
      { method: 'GET', path: '/api/v1/run-custody-handovers/:id' },
      { method: 'GET', path: '/api/v1/staff-identities' },
      { method: 'GET', path: '/api/v1/staff-identities/:id' },
      // SLICE-009 Milestone D (S9.28): the permission-review history of a staff member.
      { method: 'GET', path: '/api/v1/staff-identities/:id/bundle-changes' },
      { method: 'GET', path: '/api/v1/staff-role-bundles/assignable' },
      { method: 'GET', path: '/api/v1/vendor-organizations' },
      { method: 'GET', path: '/api/v1/vendor-organizations/:id' },
      { method: 'GET', path: '/api/v1/vendor-organizations/:id/allowance' },
      { method: 'GET', path: '/api/v1/vendor-organizations/:id/pickup-locations' },
      { method: 'GET', path: '/api/v1/vendor-organizations/:id/security-holds' },
      { method: 'GET', path: '/api/v1/vendor-suspension-holds' },
      { method: 'GET', path: '/api/v1/vendor-suspension-holds/:id' },
      { method: 'GET', path: '/api/v1/vendors/:id/operational-eligibility' },
      { method: 'GET', path: '/livez' },
      { method: 'GET', path: '/readyz' },
      { method: 'PATCH', path: '/api/v1/orders/:id' },
      { method: 'PATCH', path: '/api/v1/vendor-organizations/:id/contact' },
      { method: 'PATCH', path: '/api/v1/vendor-pickup-locations/:id' },
      { method: 'POST', path: '/api/v1/ad-hoc-sender-blocks/:id/lift' },
      { method: 'POST', path: '/api/v1/ad-hoc-senders/:id/blocks' },
      { method: 'POST', path: '/api/v1/auth/recovery/complete' },
      { method: 'POST', path: '/api/v1/auth/recovery/complete/check' },
      { method: 'POST', path: '/api/v1/auth/recovery/request' },
      { method: 'POST', path: '/api/v1/auth/rider/device/enrol' },
      { method: 'POST', path: '/api/v1/auth/rider/sign-in' },
      { method: 'POST', path: '/api/v1/auth/rider/sign-in/challenge' },
      { method: 'POST', path: '/api/v1/auth/sessions/:id/revoke' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/authenticator/begin' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/authenticator/check' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/credential' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/credential/check' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/mfa' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/mfa/begin' },
      { method: 'POST', path: '/api/v1/auth/staff/setup/mfa/begin/check' },
      { method: 'POST', path: '/api/v1/auth/staff/sign-in' },
      { method: 'POST', path: '/api/v1/auth/staff/sign-in/mfa' },
      { method: 'POST', path: '/api/v1/auth/vendor/device/enrol' },
      { method: 'POST', path: '/api/v1/auth/vendor/device/grant' },
      { method: 'POST', path: '/api/v1/auth/vendor/devices/:id/revoke' },
      { method: 'POST', path: '/api/v1/auth/vendor/setup/credential' },
      { method: 'POST', path: '/api/v1/auth/vendor/sign-in' },
      { method: 'POST', path: '/api/v1/delivery-commitment-revisions' },
      { method: 'POST', path: '/api/v1/delivery-runs' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/acknowledge-load' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/add-stops' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/approve-load' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/assign-rider' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/cancel' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/load-discrepancies' },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/load-discrepancies/:discrepancy_id/resolve',
      },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/recall-load' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/record-receipt' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/release' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/remove-stop' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/reopen' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/start' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/transfer-stops' },
      { method: 'POST', path: '/api/v1/delivery-runs/:id/withdraw-approval' },
      { method: 'POST', path: '/api/v1/evidence' },
      { method: 'POST', path: '/api/v1/evidence/:id/complete' },
      { method: 'POST', path: '/api/v1/evidence/:id/retrieval-authorization' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/check-in' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/close' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/condition' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/correction' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/count' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/discrepancy' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/extra-parcels' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/lock' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/orders' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/orders/preview' },
      { method: 'POST', path: '/api/v1/hub-intakes/:id/reopen' },
      { method: 'POST', path: '/api/v1/motorcycle-reports' },
      { method: 'POST', path: '/api/v1/motorcycle-reports/:id/clear' },
      { method: 'POST', path: '/api/v1/ops/lookup' },
      // SLICE-009 Milestone A (S9.6, S9.7): the maker's act that makes a rider and the checker's that decides it.
      { method: 'POST', path: '/api/v1/ops/riders' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/approve' },
      // SLICE-009 Milestone B (S9.15 to S9.17): the four acts of a rider's standing.
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/availability' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/device/register' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/device/reregister' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/device/revoke' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/offboard' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/reactivate' },
      { method: 'POST', path: '/api/v1/ops/riders/:riderId/suspend' },
      { method: 'POST', path: '/api/v1/ops/staff/:id/credential/recover' },
      { method: 'POST', path: '/api/v1/ops/staff/:id/credential/setup/reissue' },
      { method: 'POST', path: '/api/v1/ops/staff/:id/mfa/enrol' },
      { method: 'POST', path: '/api/v1/ops/staff/:id/mfa/reset' },
      { method: 'POST', path: '/api/v1/ops/staff/:id/trusted-browsers/revoke' },
      { method: 'POST', path: '/api/v1/ops/vendors/:id/credential/recover' },
      { method: 'POST', path: '/api/v1/ops/vendors/:id/credential/setup/reissue' },
      { method: 'POST', path: '/api/v1/order-terms-changes/:id/decision' },
      { method: 'POST', path: '/api/v1/order-terms-changes/:id/recipient-agreement' },
      { method: 'POST', path: '/api/v1/orders/:id/amendment-preview' },
      { method: 'POST', path: '/api/v1/orders/:id/arrival-reversal' },
      { method: 'POST', path: '/api/v1/orders/:id/confirmation/attempts' },
      { method: 'POST', path: '/api/v1/orders/:id/confirmation/claim' },
      { method: 'POST', path: '/api/v1/orders/:id/confirmation/escalate' },
      { method: 'POST', path: '/api/v1/orders/:id/confirmation/reinstate' },
      { method: 'POST', path: '/api/v1/orders/:id/contact-assistance' },
      { method: 'POST', path: '/api/v1/orders/:id/contact-instructions' },
      { method: 'POST', path: '/api/v1/orders/:id/contacts' },
      { method: 'POST', path: '/api/v1/orders/:id/contacts/:contact_id/confirm' },
      { method: 'POST', path: '/api/v1/orders/:id/contacts/:contact_id/end' },
      { method: 'POST', path: '/api/v1/orders/:id/delivery-commitment' },
      { method: 'POST', path: '/api/v1/orders/:id/hold-extension' },
      { method: 'POST', path: '/api/v1/orders/:id/hold-follow-up' },
      { method: 'POST', path: '/api/v1/orders/:id/hold-instruction' },
      { method: 'POST', path: '/api/v1/orders/:id/payer-correction' },
      { method: 'POST', path: '/api/v1/orders/:id/pre-delivery-sms' },
      { method: 'POST', path: '/api/v1/orders/:id/recipient-correction' },
      { method: 'POST', path: '/api/v1/orders/:id/terms-change' },
      { method: 'POST', path: '/api/v1/payer-corrections/:id/decision' },
      { method: 'POST', path: '/api/v1/payer-corrections/:id/recipient-agreement' },
      { method: 'POST', path: '/api/v1/pickup-manifests' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/add-stops' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/assign-rider' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/cancel' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/custody-handover' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/custody-handover/accept' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/custody-handover/fail' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/dispatch' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/hub-handover' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/hub-handover/record' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/remove-stop' },
      { method: 'POST', path: '/api/v1/pickup-manifests/:id/start' },
      { method: 'POST', path: '/api/v1/pickup-requests' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/amend' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/attempt-extension' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/cancel' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/cancellation-charge/waiver' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/confirm' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/cutoff-exception' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/escalate' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/one-package-exception' },
      { method: 'POST', path: '/api/v1/pickup-requests/:id/one-package-exception/approve' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/arrive' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/collect' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/dispute' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/fail' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/handshake' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/handshake/ops-override' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/handshake/resolve' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/handshake/sms-fallback' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/handshake/verify' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/parcel-photo-exception' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/parcel-photos' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/parcel-photos/release' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/return-to-pool' },
      { method: 'POST', path: '/api/v1/pickup-stops/:id/skip' },
      { method: 'POST', path: '/api/v1/security-holds/:id/clear' },
      { method: 'POST', path: '/api/v1/staff-identities' },
      { method: 'POST', path: '/api/v1/staff-identities/:id/approve' },
      // SLICE-009 Milestone D (S9.28): a staff member's bundle change, proposed and decided.
      { method: 'POST', path: '/api/v1/staff-identities/:id/bundle' },
      { method: 'POST', path: '/api/v1/staff-identities/:id/bundle/approve' },
      // SLICE-009 Milestone C (S9.22, S9.23): the three acts of a staff member's standing.
      { method: 'POST', path: '/api/v1/staff-identities/:id/offboard' },
      { method: 'POST', path: '/api/v1/staff-identities/:id/reactivate' },
      { method: 'POST', path: '/api/v1/staff-identities/:id/suspend' },
      { method: 'POST', path: '/api/v1/vendor-organizations' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/allowance/disable' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/allowance/enable' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/decision' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/pickup-locations' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/security-holds' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/suspension' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/suspension/lift' },
      { method: 'POST', path: '/api/v1/vendor-organizations/:id/termination' },
      { method: 'POST', path: '/api/v1/vendor-pickup-locations/:id/deactivate' },
      { method: 'POST', path: '/api/v1/vendor-pickup-locations/:id/default' },
      { method: 'POST', path: '/api/v1/vendor-suspension-holds/:id/disposition' },
      { method: 'POST', path: '/api/v1/vendor-suspension-holds/:id/escalate' },
      { method: 'PUT', path: '/api/v1/delivery-runs/:id/my-stops' },
      { method: 'PUT', path: '/api/v1/delivery-runs/:id/stops' },
      { method: 'PUT', path: '/api/v1/intake-parcels/:parcel_id/arrival' },
      { method: 'PUT', path: '/api/v1/intake-parcels/:parcel_id/waiting-for-vendor' },
      { method: 'PUT', path: '/api/v1/orders/:id/delivery-location-change' },
      { method: 'PUT', path: '/api/v1/pickup-manifests/:id/stops' },
      { method: 'PUT', path: '/api/v1/riders/:id/readiness' },
    ]);
    expect(inspection.declared).toEqual([
      {
        method: 'DELETE',
        path: '/api/v1/auth/session',
        access: 'self',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA', 'RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'DELETE',
        path: '/api/v1/auth/staff/trusted-browsers/:id',
        access: 'self',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/ad-hoc-senders',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-008, D-08-09: the blocks of one walk-in sender (read follows reach, by the policy and the service).
      {
        method: 'GET',
        path: '/api/v1/ad-hoc-senders/:id/blocks',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/auth/session',
        access: 'self',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA', 'RIDER_ANDROID'],
          activity: 'background',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/auth/sessions',
        access: 'permission',
        permission: 'staff.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          // The tier of the principal's type, decided from the query before it is validated (F03 of 23 October 2026).
          tier: {
            byQuery: { param: 'principal_type', tiers: { STAFF: 'P', VENDOR: 'P', RIDER: 'S' } },
          },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/auth/staff/trusted-browsers',
        access: 'self',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // S0.49: the vendor's own browsers, from a session of the Vendor PWA.
      {
        method: 'GET',
        path: '/api/v1/auth/vendor/devices',
        access: 'self',
        authenticated: { surfaces: ['VENDOR_PWA'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // D-A3 (OB-S1-70): the Ops work lists of the collection and the failure, each under an existing key of the pickup domain, on the browser surface alone.
      {
        method: 'GET',
        path: '/api/v1/collection-disputes',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/collection-shortfalls',
        access: 'permission',
        permission: 'pickup.handshake.override',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-002, task C1: the draft run. A rider reads only a run dispatched to it.
      {
        method: 'GET',
        path: '/api/v1/delivery-runs',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/delivery-runs/:id',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id', surfaces: ['OPS_PORTAL'] },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.35b: the limits the evidence store holds a photo to, read by the page before it offers one (`background`: the page asks on its own).
      {
        method: 'GET',
        path: '/api/v1/evidence-limits',
        access: 'self',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'background' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/handshakes-for-ops',
        access: 'permission',
        permission: 'pickup.handshake.override',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // Stage 7 (OB-S1-151): the closes that left work, found again by the senior who may close with the exception; hub-scoped by the grant, and no record is named.
      {
        method: 'GET',
        path: '/api/v1/held-parcels',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/hub-intake-exceptions',
        access: 'permission',
        permission: 'hub.intake.close_exception',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE']),
      },
      // S1.12e: the Ops message log, `notification.read` at the hubs of the grant, on the browser surface alone.
      // S1.32: the receiving side's reads and lock, for the staff of the Ops Portal alone (the contract names the rider's session beside the browser's for the two reads; the surface gate refuses it, OB-S1-96).
      // The intake is the record the scope probe is asked about, so another hub's intake is HUB_SCOPE_VIOLATION and one that does not exist NOT_FOUND. The lock's request is `background` activity: the page keeping
      // its own lock is not the person acting.
      {
        method: 'GET',
        path: '/api/v1/hub-intakes',
        access: 'permission',
        permission: 'hub.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/hub-intakes/:id',
        access: 'permission',
        permission: 'hub.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.38: the vendor-facing summary of a closed intake (`pickup.read`; the staff of the hub and the vendor whose intake it is) and the read of an order (`pricing.read`).
      {
        method: 'GET',
        path: '/api/v1/hub-intakes/:id/closure',
        access: 'permission',
        permission: 'hub.intake.close',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // Run F (D-S7-5): the zones of the hub an intake belongs to, for an officer to choose one for an address that matches none, under the key that itemizes.
      {
        method: 'GET',
        path: '/api/v1/hub-intakes/:id/destination-zones',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/hub-intakes/:id/orders',
        access: 'permission',
        permission: 'hub.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/hub-intakes/:id/summary',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'background',
          record: { entity: 'pickup_intake', param: 'id', surfaces: ['OPS_PORTAL'] },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // S1.35b: receiving by run. The reads are `hub.read` at the hubs of the grant, on the browser surface alone; the acts are the keys of the counting and of the adjudication, on the intake
      // (or on the parcel, whose hub is its intake's): another hub's is HUB_SCOPE_VIOLATION and one that does not exist NOT_FOUND.
      {
        method: 'GET',
        path: '/api/v1/missing-parcels',
        access: 'permission',
        permission: 'hub.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/notifications',
        access: 'permission',
        permission: 'notification.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // Task C1: the count of the work waiting in each queue the session may read. A `self` operation of the Ops Portal, `background` like the
      // read of the session: the page asks for it on its own and it never extends the idle lifetime. Each entry is gated by the key of its list.
      {
        method: 'GET',
        path: '/api/v1/ops/queue-summary',
        access: 'self',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'background' },
        credentialModes: new Set(['COOKIE']),
      },
      // S0.53a: the two reads of the rider roster, `dispatch.read` at the hubs of the grant, on the browser surface alone: the Rider bundle holds
      // the key as well, and a rider's bearer credential is not one these operations take.
      {
        method: 'GET',
        path: '/api/v1/ops/riders',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/ops/riders/:riderId',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/ops/staff/:id/trusted-browsers',
        access: 'permission',
        permission: 'staff.session.revoke',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { minimum: 'P' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // S0.47: the two vendor reads, scoped through the organisation's responsible hub.
      {
        method: 'GET',
        path: '/api/v1/ops/vendors',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/ops/vendors/:id',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'vendor_account', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/order-terms-changes',
        access: 'permission',
        permission: 'pricing.correction.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/order-terms-changes/:id',
        access: 'permission',
        permission: 'pricing.correction.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order_terms_change', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/orders/:id',
        access: 'permission',
        permission: 'pricing.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'background',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/orders/:id/amendments',
        access: 'permission',
        permission: 'pricing.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'background',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-002, task B1: the record of an order's call before dispatch and every attempt. Staff by the hubs of the grant, a rider for the orders on the stops of a run assigned to it, a draft included;
      // the service tells another hub's order from an absent one (the order's scope probe), so the route names no record.
      {
        method: 'GET',
        path: '/api/v1/orders/:id/confirmation',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-002, task B7: the contacts of a parcel, read by an officer of its hub or the rider that holds its call.
      {
        method: 'GET',
        path: '/api/v1/orders/:id/contact-exceptions',
        access: 'permission',
        permission: 'delivery.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'VENDOR_PWA'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/orders/:id/contacts',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-002, task B5: the promise of an order, read by an officer of its hub, the rider that holds its call or the Vendor of the order.
      {
        method: 'GET',
        path: '/api/v1/orders/:id/delivery-commitments',
        access: 'permission',
        permission: 'delivery.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA', 'RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-002, task B5 and the Batch 5 corrections: the requests of a different place, read by an officer of the hub or the rider that holds the call.
      {
        method: 'GET',
        path: '/api/v1/orders/:id/delivery-location-change',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // Run K: the approved changes of where an order goes, a page at a time: the order's own read, for the staff of its hub and for the vendor whose order it is.
      {
        method: 'GET',
        path: '/api/v1/orders/:id/terms-adjustments',
        access: 'permission',
        permission: 'pricing.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'background',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // S1.39g: the change of where a confirmed order goes (the checker's queue and the detail, and the two acts).
      {
        method: 'GET',
        path: '/api/v1/payer-corrections',
        access: 'permission',
        permission: 'pricing.correction.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE']),
      },
      // Run H, item 6: the history of an order, a page at a time.
      {
        method: 'GET',
        path: '/api/v1/payer-corrections/:id',
        access: 'permission',
        permission: 'pricing.correction.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'payer_correction', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/pickup-failures',
        access: 'permission',
        permission: 'pickup.failure.resolve',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // S1.20: the reads of a manifest. A Rider holds the key for the runs assigned to it and reads one from its dispatch, so the Rider app is
      // served; a Vendor is not (a manifest is never vendor-visible).
      {
        method: 'GET',
        path: '/api/v1/pickup-manifests',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/pickup-manifests/:id',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-001 Stage 5, 1c (D-CL2): what an officer's close in the hub's name is pre-filled with, under the act's own key, for a run of the officer's hubs. A read of the
      // Ops Portal alone, so it takes a browser session's cookie and nothing else, as the reads of pickup requests do.
      {
        method: 'GET',
        path: '/api/v1/pickup-manifests/:id/hub-handover/record',
        access: 'permission',
        permission: 'hub.handover.record',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // Task A3.1 of the audit follow-up: the two reads of pickup requests are not served to a Rider (surfaces/rider-android.md: "Not a rider act"), so they name the Ops
      // Portal and the Vendor app, and take a browser session's cookie alone: a Rider's bearer is not a credential these routes read.
      {
        method: 'GET',
        path: '/api/v1/pickup-requests',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/pickup-requests/:id',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // S1.22: the read of one stop, the source of its `ETag`. Served like the manifest read, to staff by the hubs of the grant and to a rider by
      // assignment from dispatch, with the stop as the record the scope probe is asked about; a Vendor is not served (OB-S1-23).
      {
        method: 'GET',
        path: '/api/v1/pickup-stops/:id',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.30: the evidence of a stop with the progress of its parcel photos, for Ops staff alone (a browser session; the stop is the record the scope probe is asked about).
      {
        method: 'GET',
        path: '/api/v1/pickup-stops/:id/evidence',
        access: 'permission',
        permission: 'pickup.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-002, task C1: the ready pool, the portal’s alone.
      {
        method: 'GET',
        path: '/api/v1/ready-pool',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/reason-definitions',
        access: 'permission',
        permission: 'settings.reason.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/receiving-runs',
        access: 'permission',
        permission: 'hub.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/receiving-runs/:manifest_id',
        access: 'permission',
        permission: 'hub.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'manifest_id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-002, task B1: the calls to make (the Ops queue, the senior decision queue and a rider's calls: one read of the one record).
      {
        method: 'GET',
        path: '/api/v1/recipient-confirmations',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/rider-readiness',
        access: 'permission',
        permission: 'dispatch.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE']),
      },
      // S1.24: the custody handovers an actor is a party to, and one of them with its ETag. Staff by the hubs of the grant, a rider as a party.
      {
        method: 'GET',
        path: '/api/v1/run-custody-handovers',
        access: 'permission',
        permission: 'fleet.custody.read',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/run-custody-handovers/:id',
        access: 'permission',
        permission: 'fleet.custody.read',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          record: { entity: 'run_custody_handover', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'GET',
        path: '/api/v1/staff-identities',
        access: 'permission',
        permission: 'staff.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/staff-identities/:id',
        access: 'permission',
        permission: 'staff.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-009 Milestone D (S9.28): the history of a person's bundle changes, a safe read under the same key as the record.
      {
        method: 'GET',
        path: '/api/v1/staff-identities/:id/bundle-changes',
        access: 'permission',
        permission: 'staff.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/staff-role-bundles/assignable',
        access: 'permission',
        permission: 'permission.assignable_bundle.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-008 Milestone A (S8.10): the two reads of a vendor's application, scoped to the hubs of the grant; the record names itself, and the guard tells a miss on another hub.
      {
        method: 'GET',
        path: '/api/v1/vendor-organizations',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/vendor-organizations/:id',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'vendor_organization', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-008 Milestone C (S8.18): the allowance's read, an all-hub reader's, told by the service.
      {
        method: 'GET',
        path: '/api/v1/vendor-organizations/:id/allowance',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/vendor-organizations/:id/pickup-locations',
        access: 'permission',
        permission: 'vendor.pickup_location.manage',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
          record: { entity: 'vendor_organization', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/vendor-organizations/:id/security-holds',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/vendor-suspension-holds',
        access: 'permission',
        permission: 'vendor.held_parcel.decide',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'GET',
        path: '/api/v1/vendor-suspension-holds/:id',
        access: 'permission',
        permission: 'vendor.held_parcel.decide',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-008 Milestone C (S8.17): the derived yes/no of a vendor's eligibility; the record names itself, and the guard tells a miss on another hub.
      {
        method: 'GET',
        path: '/api/v1/vendors/:id/operational-eligibility',
        access: 'permission',
        permission: 'vendor.read',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'vendor_organization', param: 'id' },
        },
        credentialModes: new Set(['COOKIE']),
      },
      { method: 'GET', path: '/livez', access: 'technical' },
      { method: 'GET', path: '/readyz', access: 'technical' },
      {
        method: 'PATCH',
        path: '/api/v1/orders/:id',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008, D-08-15 (4): the correction of a vendor's business contact; the service judges the hub of the organisation (`PERMISSION_DENIED`) and tells one that does not exist (`NOT_FOUND`).
      {
        method: 'PATCH',
        path: '/api/v1/vendor-organizations/:id/contact',
        access: 'permission',
        permission: 'vendor.contact.correct',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone B (S8.14): the edit of a saved location; the service tells another hub's location from one that does not exist.
      {
        method: 'PATCH',
        path: '/api/v1/vendor-pickup-locations/:id',
        access: 'permission',
        permission: 'vendor.pickup_location.manage',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008, D-08-09: the lift of a block, and the block of a walk-in sender; the service judges the reach (`PERMISSION_DENIED`, `INSUFFICIENT_AUTHORITY`) and a block the caller may not read is not found.
      {
        method: 'POST',
        path: '/api/v1/ad-hoc-sender-blocks/:id/lift',
        access: 'permission',
        permission: 'vendor.sender_block.lift',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ad-hoc-senders/:id/blocks',
        access: 'permission',
        permission: 'vendor.sender_block.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S0.51a: the completion of a recovery link, a page of both surfaces, limited per token in the recovery bucket.
      {
        method: 'POST',
        path: '/api/v1/auth/recovery/complete',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: { kind: 'browser', surfaces: ['OPS_PORTAL', 'VENDOR_PWA'] },
      },
      // The check a page of a recovery link makes when it opens (6 December 2026): a read, limited under the key of the completion it stands before.
      {
        method: 'POST',
        path: '/api/v1/auth/recovery/complete/check',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: { kind: 'browser', surfaces: ['OPS_PORTAL', 'VENDOR_PWA'] },
      },
      // S0.50: a self-service recovery request, a page of both surfaces, limited per principal type and identifier in the recovery bucket.
      {
        method: 'POST',
        path: '/api/v1/auth/recovery/request',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: { kind: 'browser', surfaces: ['OPS_PORTAL', 'VENDOR_PWA'] },
      },
      // S0.57: the handset completes the binding with the grant of the QR code, an operation of the native Rider app limited per token in the
      // recovery bucket. It issues no session.
      {
        method: 'POST',
        path: '/api/v1/auth/rider/device/enrol',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: RIDER_NATIVE,
      },
      // S0.59: the rider's sign-in and the challenge it answers draw on one bucket, keyed on the canonical number whether or not it is a rider's.
      {
        method: 'POST',
        path: '/api/v1/auth/rider/sign-in',
        access: 'anonymous',
        bucket: 'rate_limit_rider_challenge',
        client: RIDER_NATIVE,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/rider/sign-in/challenge',
        access: 'anonymous',
        bucket: 'rate_limit_rider_challenge',
        client: RIDER_NATIVE,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/sessions/:id/revoke',
        access: 'permission',
        permission: 'staff.session.revoke',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'session', param: 'id' },
          tier: { rule: 'session_principal' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // D-09-22: a first authenticator's link, begun with the person's password, and the check its page makes when it opens; one budget for one link.
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/authenticator/begin',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/authenticator/check',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/credential',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      // The check a page of a first-password link makes when it opens (6 December 2026): a read, limited under the key of the act it stands before.
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/credential/check',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/mfa',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/mfa/begin',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      // The check a page of an authenticator re-enrolment link makes when it opens (6 December 2026): a read, limited under the key of the act it stands before.
      {
        method: 'POST',
        path: '/api/v1/auth/staff/setup/mfa/begin/check',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: OPS_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/staff/sign-in',
        access: 'anonymous',
        bucket: 'rate_limit_staff_signin',
        client: OPS_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/staff/sign-in/mfa',
        access: 'anonymous',
        bucket: 'rate_limit_privileged_mfa',
        client: OPS_BROWSER,
      },
      // S0.49: an additional browser redeems its grant, a page of the Vendor PWA, limited in the recovery bucket; a signed-in browser asks
      // for that grant, and ends another of the account's browsers.
      {
        method: 'POST',
        path: '/api/v1/auth/vendor/device/enrol',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: VENDOR_BROWSER,
      },
      {
        method: 'POST',
        path: '/api/v1/auth/vendor/device/grant',
        access: 'self',
        authenticated: { surfaces: ['VENDOR_PWA'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      {
        method: 'POST',
        path: '/api/v1/auth/vendor/devices/:id/revoke',
        access: 'self',
        authenticated: {
          surfaces: ['VENDOR_PWA'],
          activity: 'qualifying',
          record: { entity: 'registered_device', param: 'id' },
        },
        // The contract's default security (no override): the surface keeps a Rider's bearer out.
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S0.47: the vendor's own setup, a page of the Vendor PWA, limited in the recovery bucket.
      {
        method: 'POST',
        path: '/api/v1/auth/vendor/setup/credential',
        access: 'anonymous',
        bucket: 'rate_limit_recovery',
        client: VENDOR_BROWSER,
      },
      // S0.48: the vendor sign-in, limited per account identifier and browser in its own bucket.
      {
        method: 'POST',
        path: '/api/v1/auth/vendor/sign-in',
        access: 'anonymous',
        bucket: 'rate_limit_vendor_signin',
        client: VENDOR_BROWSER,
      },
      // SLICE-002, task B5: several promises revised, each judged on its own.
      {
        method: 'POST',
        path: '/api/v1/delivery-commitment-revisions',
        access: 'permission',
        permission: 'delivery.commitment.revise',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs',
        access: 'permission',
        permission: 'dispatch.run.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/acknowledge-load',
        access: 'permission',
        permission: 'dispatch.run.execute',
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/add-stops',
        access: 'permission',
        permission: 'dispatch.run.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/approve-load',
        access: 'permission',
        permission: 'dispatch.run.dispatch',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/assign-rider',
        access: 'permission',
        permission: 'dispatch.run.assign',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/cancel',
        access: 'permission',
        permission: 'dispatch.run.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/load-discrepancies',
        access: 'permission',
        permission: 'dispatch.run.execute',
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/load-discrepancies/:discrepancy_id/resolve',
        access: 'permission',
        permission: 'dispatch.run.dispatch',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/recall-load',
        access: 'permission',
        permission: 'dispatch.run.dispatch',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/record-receipt',
        access: 'permission',
        permission: 'dispatch.run.dispatch',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/release',
        access: 'permission',
        permission: 'dispatch.run.assign',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/remove-stop',
        access: 'permission',
        permission: 'dispatch.run.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/reopen',
        access: 'permission',
        permission: 'dispatch.run.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/start',
        access: 'permission',
        permission: 'dispatch.run.execute',
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/transfer-stops',
        access: 'permission',
        permission: 'dispatch.run.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/delivery-runs/:id/withdraw-approval',
        access: 'permission',
        permission: 'dispatch.run.dispatch',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.11: the evidence operations (`x-permission: owner`): a `self` route whose use case asks for the grant of the act the record is about. The rider declares and completes the record of a
      // stop it has arrived at (the Rider app); the staff of the hub are given a way to read it (the Ops Portal). The route states `owner`, and no permission key.
      {
        method: 'POST',
        path: '/api/v1/evidence',
        access: 'self',
        authenticated: {
          surfaces: ['RIDER_ANDROID', 'OPS_PORTAL'],
          activity: 'qualifying',
          owner: true,
          ownerKeys: ownerKeysOf('write'),
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/evidence/:id/complete',
        access: 'self',
        authenticated: {
          surfaces: ['RIDER_ANDROID', 'OPS_PORTAL'],
          activity: 'qualifying',
          owner: true,
          ownerKeys: ownerKeysOf('write'),
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/evidence/:id/retrieval-authorization',
        access: 'self',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          owner: true,
          ownerKeys: ownerKeysOf('read'),
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/check-in',
        access: 'permission',
        permission: 'hub.intake.count',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.38: the close of an intake, by the officer who holds `hub.intake.close` (the exception to parity is the same route with `hub.intake.close_exception` held besides).
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/close',
        access: 'permission',
        permission: 'hub.intake.close',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
          // The close writes the envelope of the vendor's text (`intake.completed`, OB-S1-143), so it carries the sub-ceiling of the operations that can cause an outbound text.
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // Task C2: the lookup of a record by its code, a name or a phone number typed in full. A `self` operation of the Ops Portal, `qualifying`: a
      // search typed into the top bar is the person's own act. Each kind it searches is gated by the key of that kind's own read. A POST that
      // changes nothing (the Product Owner, 6 November 2026), so that a number typed in full is in no URL: the CSRF guard judges it like any POST.
      // S1.34: what is found at an intake after its count: the receiver's condition, and Senior Ops's adjudication (a key Ops Staff do not hold: the guard refuses them before the body is read).
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/condition',
        access: 'permission',
        permission: 'hub.intake.count',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/correction',
        access: 'permission',
        permission: 'hub.osd.adjudicate',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.33: the receiver's blind count.
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/count',
        access: 'permission',
        permission: 'hub.intake.count',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/discrepancy',
        access: 'permission',
        permission: 'hub.osd.adjudicate',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/extra-parcels',
        access: 'permission',
        permission: 'hub.intake.count',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/lock',
        access: 'permission',
        permission: 'hub.intake.count',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'background',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.36: the order made for a parcel, with its first commitment (itemization, price and promise), by the officer who itemizes.
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/orders',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/orders/preview',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // Stage 5, item 2 (D-CL9): the reopen of a closed intake, by Senior Ops at their own hub and the Platform Admin at every hub.
      {
        method: 'POST',
        path: '/api/v1/hub-intakes/:id/reopen',
        access: 'permission',
        permission: 'hub.intake.reopen',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_intake', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/motorcycle-reports',
        access: 'permission',
        permission: 'dispatch.readiness.record',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/motorcycle-reports/:id/clear',
        access: 'permission',
        permission: 'dispatch.motorcycle.clear',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'motorcycle_report', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/lookup',
        access: 'self',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE']),
      },
      // SLICE-009 Milestone A (S9.6, S9.7): a rider is made by `staff.identity.create` (Ops Staff and Senior Ops at their own hub, Platform Admin at every hub) and decided by `staff.identity.approve` (Senior Ops at the rider's
      // hub, Platform Admin at every hub), the two keys a staff profile uses (permissions.md section 6).
      {
        method: 'POST',
        path: '/api/v1/ops/riders',
        access: 'permission',
        permission: 'staff.identity.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/approve',
        access: 'permission',
        permission: 'staff.identity.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-009 Milestone B (S9.15 to S9.17): the four acts of a rider's standing, each under its own key and on the record's version: the availability (`staff.rider_availability.set`: Ops Staff and Senior Ops at their hub, Platform Admin at every
      // hub), the suspension and its lift (`staff.suspension.create`, `staff.suspension.lift`: the suspension's own authority) and the offboarding (`staff.identity.offboard`), the last three Senior Ops at the rider's hub and Platform Admin at every hub.
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/availability',
        access: 'permission',
        permission: 'staff.rider_availability.set',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S0.53b, S0.53c: the in-person start of a rider's device binding. The first registration is `staff.device.register` (Senior Ops, or a
      // Platform Admin whose grant reaches the rider's hub) and the replacement `staff.device.reregister` (the same: Senior Ops at their own hub, a Platform Admin at every hub).
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/device/register',
        access: 'permission',
        permission: 'staff.device.register',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/device/reregister',
        access: 'permission',
        permission: 'staff.device.reregister',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S0.58: the report of a lost or stolen device, `staff.device.revoke` (Ops Staff, Senior Ops or a Platform Admin at the rider's own hub).
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/device/revoke',
        access: 'permission',
        permission: 'staff.device.revoke',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/offboard',
        access: 'permission',
        permission: 'staff.identity.offboard',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/reactivate',
        access: 'permission',
        permission: 'staff.suspension.lift',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/riders/:riderId/suspend',
        access: 'permission',
        permission: 'staff.suspension.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'riderId' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S0.51b: the administrator's recovery of a staff member's password, Platform Admin at every hub.
      {
        method: 'POST',
        path: '/api/v1/ops/staff/:id/credential/recover',
        access: 'permission',
        permission: 'staff.credential.recover',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/staff/:id/credential/setup/reissue',
        access: 'permission',
        permission: 'staff.identity.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'staff_identity_bundle' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // D-09-22: the link to a first authenticator, a Senior Ops's at its own hub and a Platform Admin's at every hub; the tier of the person's bundle is judged as the other staff acts judge it.
      {
        method: 'POST',
        path: '/api/v1/ops/staff/:id/mfa/enrol',
        access: 'permission',
        permission: 'staff.mfa.enrol',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'staff_identity_bundle' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/staff/:id/mfa/reset',
        access: 'permission',
        permission: 'staff.mfa.reset',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/ops/staff/:id/trusted-browsers/revoke',
        access: 'permission',
        permission: 'staff.session.revoke',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { minimum: 'P' },
        },
        // A browser session with its token, like the read beside it (the audit of 26 October 2026, decision 5): a Rider's bearer is no credential.
        credentialModes: new Set(['COOKIE']),
      },
      // S0.51b: the administrator's recovery of a vendor account's shared secret, Platform Admin at every hub.
      {
        method: 'POST',
        path: '/api/v1/ops/vendors/:id/credential/recover',
        access: 'permission',
        permission: 'vendor.credential.recover',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'vendor_account', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S0.47: the re-issue of a vendor's setup grant, the approval authority at the vendor's own hub.
      {
        method: 'POST',
        path: '/api/v1/ops/vendors/:id/credential/setup/reissue',
        access: 'permission',
        permission: 'vendor.organization.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'vendor_account', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/order-terms-changes/:id/decision',
        access: 'permission',
        permission: 'pricing.correction.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order_terms_change', param: 'id' },
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/order-terms-changes/:id/recipient-agreement',
        access: 'permission',
        permission: 'pricing.reprice.request',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order_terms_change', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // Stage 7 (the review of 20 November 2026, finding 3): what an amendment would give, calculated and written nowhere, under the key that itemizes.
      {
        method: 'POST',
        path: '/api/v1/orders/:id/amendment-preview',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.39: the payer correction after the price froze, by the maker and by the checker.
      {
        method: 'POST',
        path: '/api/v1/orders/:id/arrival-reversal',
        access: 'permission',
        permission: 'hub.osd.adjudicate',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-002, task B1: the call before dispatch, by the rider who holds it (the first call) or by Ops of the order's hub.
      {
        method: 'POST',
        path: '/api/v1/orders/:id/confirmation/attempts',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/confirmation/claim',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/confirmation/escalate',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/confirmation/reinstate',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/contact-assistance',
        access: 'permission',
        permission: 'vendor.contact_assistance.submit',
        authenticated: { surfaces: ['VENDOR_PWA'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/contact-instructions',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/contacts',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/contacts/:contact_id/confirm',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/contacts/:contact_id/end',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/delivery-commitment',
        access: 'permission',
        permission: 'delivery.commitment.revise',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/hold-extension',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/hold-follow-up',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/hold-instruction',
        access: 'permission',
        permission: 'vendor.contact_assistance.submit',
        authenticated: { surfaces: ['VENDOR_PWA'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/payer-correction',
        access: 'permission',
        permission: 'pricing.correction.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/pre-delivery-sms',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // Run F (D-S7-1): the correction of the recipient of a confirmed order, with a reason, under the key that itemizes (no new key).
      {
        method: 'POST',
        path: '/api/v1/orders/:id/recipient-correction',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/orders/:id/terms-change',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'order', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/payer-corrections/:id/decision',
        access: 'permission',
        permission: 'pricing.correction.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'payer_correction', param: 'id' },
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/payer-corrections/:id/recipient-agreement',
        access: 'permission',
        permission: 'pricing.correction.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'payer_correction', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.20: the creation of a manifest, Ops alone (a manifest groups the stops of many vendors and no vendor builds one).
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests',
        access: 'permission',
        permission: 'pickup.manifest.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-002, task C3: a draft gains and loses requests, under the key that builds it.
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/add-stops',
        access: 'permission',
        permission: 'pickup.manifest.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.21: the planning of a manifest before it goes out, Ops alone. The assignment of a rider has a key of its own.
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/assign-rider',
        access: 'permission',
        permission: 'pickup.manifest.assign',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/cancel',
        access: 'permission',
        permission: 'pickup.manifest.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.24: the three acts on the custody of a run. Opening and failing are Ops's; accepting is the receiving rider's or, for the hub, Ops's, and
      // its record scope is asked of the staff caller alone (the rider is answered NOT_ASSIGNED_RIDER by the operation).
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/custody-handover',
        access: 'permission',
        permission: 'fleet.custody.initiate',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/custody-handover/accept',
        access: 'permission',
        permission: 'fleet.custody.accept',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id', surfaces: ['OPS_PORTAL'] },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/custody-handover/fail',
        access: 'permission',
        permission: 'fleet.custody.initiate',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/dispatch',
        access: 'permission',
        permission: 'pickup.manifest.dispatch',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
          // R76: the dispatch texts the rider and the vendors, so the sub-ceiling of the provider-initiating operations applies.
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.31: the custody holder hands the run's collected parcels to the hub, which completes the run. The Rider app alone, and **no record scope**, for the reason given at `startRun`: a
      // rider who is not the run's, and an id that matches nothing, are told `NOT_ASSIGNED_RIDER` by the use case, and one that does not hold the parcels `NOT_CUSTODY_HOLDER`.
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/hub-handover',
        access: 'permission',
        permission: 'hub.handover.submit',
        authenticated: { surfaces: ['RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-001 Stage 5, 1c (D-CL2): an officer closes a run in the hub's name where no rider can. The Ops Portal alone, with the run's record scope: a run of another hub is
      // `HUB_SCOPE_VIOLATION` and one that does not exist `NOT_FOUND`, told by the guard.
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/hub-handover/record',
        access: 'permission',
        permission: 'hub.handover.record',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.22: the rider starts the run it was given. It declares **no record scope**: a rider who is not the run's rider is told
      // `NOT_ASSIGNED_RIDER` by the use case, the same for a colleague's run and an id that matches nothing, where a record scope would
      // answer a rider `NOT_FOUND` at the guard (errors-and-enums.md: a rider who acts on unassigned work is told so; one who looks it up is not).
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/remove-stop',
        access: 'permission',
        permission: 'pickup.manifest.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-manifests/:id/start',
        access: 'permission',
        permission: 'pickup.run.execute',
        authenticated: { surfaces: ['RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests',
        access: 'permission',
        permission: 'pickup.request.create',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.39: the payer edit before the price freezes.
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/amend',
        access: 'permission',
        permission: 'pickup.request.create',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/attempt-extension',
        access: 'permission',
        permission: 'pickup.attempt.extend',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/cancel',
        access: 'permission',
        permission: 'pickup.request.cancel',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/cancellation-charge/waiver',
        access: 'permission',
        permission: 'pickup.cancellation_charge.waive',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/confirm',
        access: 'permission',
        permission: 'pickup.request.confirm',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/cutoff-exception',
        access: 'permission',
        permission: 'pickup.request.confirm',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/escalate',
        access: 'permission',
        permission: 'pickup.failure.resolve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/one-package-exception',
        access: 'permission',
        permission: 'pickup.exception.request',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-requests/:id/one-package-exception/approve',
        access: 'permission',
        permission: 'pickup.exception.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_request', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.22: the rider arrives at a stop of the run it started; no record scope, for the reason given at `startRun`.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/arrive',
        access: 'permission',
        permission: 'pickup.run.execute',
        authenticated: { surfaces: ['RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.26: the rider records what it counted at the door; the Rider app alone, and no record scope, for the reason given at `startRun`.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/collect',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        // OB-S1-51: a short count writes an envelope for the notification lane (the Ops feed entry), so the sub-ceiling of the operations that write one applies.
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.29: the vendor disputes the collection of its own pickup; the Vendor app alone, and no record scope (the operation answers a stop that is not the vendor's as one that does not exist).
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/dispute',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        authenticated: { surfaces: ['VENDOR_PWA'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.28: the rider reports that a stop failed; the Rider app alone, and no record scope, for the reason given at `startRun`.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/fail',
        access: 'permission',
        permission: 'pickup.failure.report',
        // S1.28: a failure writes the envelope of the individual sender's text, so the sub-ceiling of the operations that can cause a text applies.
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.27: the collection handshake. The rider asks for the code of a stop it counted, enters the code of a sender, asks for the SMS fallback; the
      // vendor enters the code its rider shows. Ops overrides and resolves, with the stop found or refused by the record-scope guard. In the order of the paths.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/handshake',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/handshake/ops-override',
        access: 'permission',
        permission: 'pickup.handshake.override',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/handshake/resolve',
        access: 'permission',
        permission: 'pickup.handshake.resolve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/handshake/sms-fallback',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/handshake/verify',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        authenticated: { surfaces: ['VENDOR_PWA', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // D-A10: Ops lets a stop's count through without parcel photos, with the stop found or refused by the record-scope guard, as the handshake override is.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/parcel-photo-exception',
        access: 'permission',
        permission: 'pickup.handshake.override',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // D-E1: the rider puts the photos of a count aside, in batches: the Rider app alone, the key of the count, no provider-initiating ceiling (it queues no envelope).
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/parcel-photos',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        authenticated: { surfaces: ['RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // D-CL22: the rider takes back a photo it staged by mistake, before the count: the Rider app alone, the key of the count (no new key), no provider-initiating ceiling (it queues no envelope).
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/parcel-photos/release',
        access: 'permission',
        permission: 'pickup.collection.confirm',
        authenticated: { surfaces: ['RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // Stage 5, item 5 (D-CL5): Ops returns the request of a stop skipped because the run was cut short to the pool, under the key of the skip. The Ops Portal alone; it queues no envelope, so no provider-initiating ceiling.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/return-to-pool',
        access: 'permission',
        permission: 'pickup.stop.skip',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // S1.23: Ops skips a stop. The Ops Portal alone (no rider bundle holds the key), the stop found or refused by the record-scope guard.
      {
        method: 'POST',
        path: '/api/v1/pickup-stops/:id/skip',
        access: 'permission',
        permission: 'pickup.stop.skip',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_stop', param: 'id' },
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/security-holds/:id/clear',
        access: 'permission',
        permission: 'vendor.security_hold.manage',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/staff-identities',
        access: 'permission',
        permission: 'staff.identity.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/staff-identities/:id/approve',
        access: 'permission',
        permission: 'staff.identity.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'staff_identity_bundle' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-009 Milestone D (S9.28): a staff member's bundle change. The proposal has no tier rule (the approval is the gate); the decision needs a Platform Admin where either bundle is privileged.
      {
        method: 'POST',
        path: '/api/v1/staff-identities/:id/bundle',
        access: 'permission',
        permission: 'permission.bundle.assign',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/staff-identities/:id/bundle/approve',
        access: 'permission',
        permission: 'permission.bundle.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'bundle_change_either_side' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-009 Milestone C (S9.22, S9.23): the three acts of a staff member's standing, each at the tier the person's bundle needs.
      {
        method: 'POST',
        path: '/api/v1/staff-identities/:id/offboard',
        access: 'permission',
        permission: 'staff.identity.offboard',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'staff_identity_bundle' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/staff-identities/:id/reactivate',
        access: 'permission',
        permission: 'staff.suspension.lift',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'staff_identity_bundle' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/staff-identities/:id/suspend',
        access: 'permission',
        permission: 'staff.suspension.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'staff_identity', param: 'id' },
          tier: { rule: 'staff_identity_bundle' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone A (S8.9): the maker's act that makes a vendor's application.
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations',
        access: 'permission',
        permission: 'vendor.organization.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone A (S8.11): the checker's act; the organisation's read policy names no hub, so the service tells another hub's record.
      // SLICE-008 Milestone C (S8.18): the two decisions on the allowance, Platform Admin at every hub.
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/allowance/disable',
        access: 'permission',
        permission: 'vendor.allowance.disable',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/allowance/enable',
        access: 'permission',
        permission: 'vendor.allowance.enable',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/decision',
        access: 'permission',
        permission: 'vendor.organization.approve',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'vendor_organization', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone B (S8.14): the creation names the organisation (the guard tells a miss on another hub); the two acts on a location are judged by the service.
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/pickup-locations',
        access: 'permission',
        permission: 'vendor.pickup_location.manage',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
          record: { entity: 'vendor_organization', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone D (S8.21, S8.24): the suspension of a vendor and its lift; the service judges the hub of the organisation (`PERMISSION_DENIED`, `AC-VSUSP-06`).
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/security-holds',
        access: 'permission',
        permission: 'vendor.security_hold.manage',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/suspension',
        access: 'permission',
        permission: 'vendor.suspension.create',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/suspension/lift',
        access: 'permission',
        permission: 'vendor.suspension.lift',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-organizations/:id/termination',
        access: 'permission',
        permission: 'vendor.organization.terminate',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-pickup-locations/:id/deactivate',
        access: 'permission',
        permission: 'vendor.pickup_location.manage',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'POST',
        path: '/api/v1/vendor-pickup-locations/:id/default',
        access: 'permission',
        permission: 'vendor.pickup_location.manage',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone D (S8.22): the held items of a hub and the decision on one; the service tells an item of another hub (`PERMISSION_DENIED`) from one that does not exist.
      {
        method: 'POST',
        path: '/api/v1/vendor-suspension-holds/:id/disposition',
        access: 'permission',
        permission: 'vendor.held_parcel.decide',
        authenticated: { surfaces: ['OPS_PORTAL'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      // SLICE-008 Milestone D (S8.23): the escalation of a held item, Platform Admin's alone, with the notices 29.6 requires written in its transaction.
      {
        method: 'POST',
        path: '/api/v1/vendor-suspension-holds/:id/escalate',
        access: 'permission',
        permission: 'vendor.held_parcel.escalate',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          // The escalation writes the envelopes of the notices 29.6 requires (migration 0155), so it carries the sub-ceiling of the operations that can cause an outbound text.
          providerInitiating: true,
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/delivery-runs/:id/my-stops',
        access: 'permission',
        permission: 'dispatch.run.execute',
        authenticated: {
          surfaces: ['RIDER_ANDROID'],
          activity: 'qualifying',
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/delivery-runs/:id/stops',
        access: 'permission',
        permission: 'dispatch.run.sequence',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'delivery_run', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/intake-parcels/:parcel_id/arrival',
        access: 'permission',
        permission: 'hub.intake.count',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'intake_parcel', param: 'parcel_id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/intake-parcels/:parcel_id/waiting-for-vendor',
        access: 'permission',
        permission: 'hub.intake.itemize',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'intake_parcel', param: 'parcel_id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/orders/:id/delivery-location-change',
        access: 'permission',
        permission: 'dispatch.recipient_confirmation.work',
        authenticated: { surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'], activity: 'qualifying' },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/pickup-manifests/:id/stops',
        access: 'permission',
        permission: 'pickup.manifest.create',
        authenticated: {
          surfaces: ['OPS_PORTAL'],
          activity: 'qualifying',
          record: { entity: 'pickup_manifest', param: 'id' },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
      {
        method: 'PUT',
        path: '/api/v1/riders/:id/readiness',
        access: 'permission',
        permission: 'dispatch.readiness.record',
        authenticated: {
          surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
          activity: 'qualifying',
          record: { entity: 'rider_identity', param: 'id', surfaces: ['OPS_PORTAL'] },
        },
        credentialModes: new Set(['COOKIE', 'BEARER']),
      },
    ]);
    expect(inspection.undeclared).toEqual([]);
    expect(inspection.outsideNest).toEqual([]);
    expect(inspection.missingFromRouter).toEqual([]);
    expect(() => {
      assertRoutesAreSound(app);
    }).not.toThrow();
  });
});

describe('inspectRoutes', () => {
  // Break caught: the two enumerations drifting apart, for instance a prefix applied by one and not the
  // other, or path parameters rendered differently.
  it('finds the same routes from the router and from the decorators, parameters included', async () => {
    const { app } = await start({ rootModule: appWith(FixtureModule) });
    const inspection = inspectRoutes(app);

    expect(inspection.live.map((route) => `${route.method} ${route.path}`)).toEqual([
      'GET /api/v1/fixture/budget',
      'GET /api/v1/fixture/budget-after-pause',
      'GET /api/v1/fixture/budget-then-wait',
      'GET /api/v1/fixture/cooperative',
      'GET /api/v1/fixture/fail/:kind',
      'GET /api/v1/fixture/fails-after-answering',
      'GET /api/v1/fixture/orders/:id',
      'GET /api/v1/fixture/slow/:label',
      'GET /api/v1/fixture/throw-secret',
      'GET /api/v1/fixture/whoami',
      'GET /livez',
      'GET /readyz',
      'POST /api/v1/fixture/body/:label',
      'POST /api/v1/fixture/budget',
      'POST /api/v1/fixture/guarded',
    ]);
    expect(inspection.outsideNest).toEqual([]);
    expect(inspection.missingFromRouter).toEqual([]);
  });

  // Break caught (task C1): a tier, or a named record, added to a list that a queue count follows. `getQueueSummary` counts in the context
  // of the list's key and the grant's scope, and applies neither a tier nor a record scope; the count would then differ from the list. Whoever
  // adds one here must add it to the count (and its test) in the same change, and this test is what tells them.
  it('declares no tier and no record on the lists that a queue count follows', async () => {
    const { app } = await start();
    const followed = [
      '/api/v1/pickup-requests',
      '/api/v1/pickup-manifests',
      '/api/v1/staff-identities',
    ];

    const lists = inspectRoutes(app).declared.filter(
      (route) => route.method === 'GET' && followed.includes(route.path),
    );

    expect(lists.map((route) => route.path).toSorted()).toEqual([...followed].toSorted());
    for (const route of lists) {
      expect(route.authenticated?.tier, route.path).toBeUndefined();
      expect(route.authenticated?.record, route.path).toBeUndefined();
    }
  });

  // Break caught: a controller route with no access declaration going unnoticed until a request is refused.
  it('names the controller routes that declare no access', async () => {
    const { app } = await start({
      rootModule: appWith(AccessFixtureModule),
      allowUnsoundRoutes: true,
    });

    expect(inspectRoutes(app).undeclared).toEqual([
      { method: 'GET', path: '/api/v1/fixture-partial/undeclared' },
      { method: 'GET', path: '/api/v1/fixture-undeclared/ping' },
    ]);
  });

  // Break caught: a route registered straight on the HTTP server. It never passes through a guard, so
  // the deny-by-default rule cannot see it; only comparing the router with Nest's controllers can.
  it('names a route registered outside Nest', async () => {
    const { app } = await start();
    const express = app.getHttpAdapter().getInstance() as {
      get: (path: string, handler: () => void) => void;
    };
    express.get('/raw-debug', () => undefined);

    expect(inspectRoutes(app).outsideNest).toEqual([{ method: 'GET', path: '/raw-debug' }]);
  });

  // Break caught: a router mounted by hand being mistaken for Nest's own fallthrough. Nest's is an `_all` route on
  // `*path` and both halves of that must hold: a route that is only one of them is somebody's route and is named,
  // with a path that can never equal a declared one.
  it.each([
    ['a mounted route for every method on another path', 'all', '/hidden-all'],
    ['a mounted route on *path for one method only', 'get', '*path'],
  ])('names %s', async (_label, method, path) => {
    const { app } = await start();
    const express = app.getHttpAdapter().getInstance() as {
      use: (mount: string, router: unknown) => void;
    };
    const mounted = Router();
    mounted[method as 'all' | 'get'](path, () => undefined);
    express.use('/mounted', mounted);

    const named = inspectRoutes(app).outsideNest.map((route) => `${route.method} ${route.path}`);
    expect(named).toEqual([`${method === 'all' ? 'ALL' : 'GET'} (mounted router) ${path}`]);
  });

  // Break caught: a route that a controller declares but the router does not answer going unreported by the
  // inspection itself, which is what the assertion below relies on.
  it('names a declared route that the router does not answer', async () => {
    const { app } = await start();
    const express = app.getHttpAdapter().getInstance() as {
      router: { stack: { route?: { path: string } }[] };
    };
    express.router.stack = express.router.stack.filter((layer) => layer.route?.path !== '/livez');

    expect(inspectRoutes(app).missingFromRouter).toEqual([{ method: 'GET', path: '/livez' }]);
  });
});

describe('assertRoutesAreSound', () => {
  // Break caught: starting an API that carries an undeclared or foreign route.
  it('refuses an application with an undeclared route, naming it', async () => {
    const { app } = await start({
      rootModule: appWith(AccessFixtureModule),
      allowUnsoundRoutes: true,
    });
    expect(() => {
      assertRoutesAreSound(app);
    }).toThrow(/GET \/api\/v1\/fixture-undeclared\/ping/);
  });

  it('refuses an application with a route registered outside Nest, naming it', async () => {
    const { app } = await start();
    const express = app.getHttpAdapter().getInstance() as {
      get: (path: string, handler: () => void) => void;
    };
    express.get('/raw-debug', () => undefined);
    expect(() => {
      assertRoutesAreSound(app);
    }).toThrow(/GET \/raw-debug/);
  });

  // Break caught: the assertion passing an application that declares a route the router does not serve, which a
  // client would meet as a 404 on an operation the documents promise.
  it('refuses an application that declares a route the router does not answer, naming it', async () => {
    const { app } = await start();
    const express = app.getHttpAdapter().getInstance() as {
      router: { stack: { route?: { path: string } }[] };
    };
    express.router.stack = express.router.stack.filter((layer) => layer.route?.path !== '/readyz');

    expect(() => {
      assertRoutesAreSound(app);
    }).toThrow(/declared but not served: GET \/readyz/);
  });
});

describe('a route that names what the application does not have (S0.26; the review of 12 October 2026, F01)', () => {
  @Controller('ghost')
  class GhostController {
    @Get(':id')
    @RequiresPermission('staff.read', {
      surfaces: ['OPS_PORTAL'],
      activity: 'qualifying',
      record: { entity: 'ghost_record', param: 'id' },
      tier: { rule: 'ghost_rule' },
    })
    read(): string {
      return 'x';
    }
  }
  @Module({ controllers: [GhostController] })
  class GhostModule {}

  // Break caught: a record entity or a tier rule that does not exist accepted at start, so that the first request meets a lookup that
  // cannot be made (and a tier that is never asked is a tier never enforced).
  it('is incoherent, and stops the application at start, naming the entity and the rule', async () => {
    const { app } = await start({ rootModule: appWith(GhostModule), allowUnsoundRoutes: true });

    expect(inspectRoutes(app).incoherent.map(({ reason }) => reason)).toEqual([
      expect.stringContaining('record entity ghost_record'),
      expect.stringContaining('tier rule ghost_rule'),
    ]);
    expect(() => {
      assertRoutesAreSound(app);
    }).toThrow(/ghost_rule/);
  });
});
