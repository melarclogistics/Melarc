import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Controller, Get, Module } from '@nestjs/common';
import { ApiExcludeController, ApiOperation, type OpenAPIObject } from '@nestjs/swagger';
import { afterEach, describe, expect, it } from 'vitest';

import { loadContract } from '../../test-support/contract.js';
import { FixtureModule } from '../../test-support/fixtures.js';
import { appWith, startTestApp, type TestApp } from '../../test-support/test-app.js';
import { TechnicalEndpoint } from '../routes/access-declaration.js';
import { inspectRoutes } from '../routes/route-inventory.js';
import { buildOpenApiDocument } from './build-openapi-document.js';
import { diffRoutes, listDocumentedRoutes } from './document-routes.js';
import { writeGeneratedArtifacts } from './generate-artifacts.js';

/** A route a developer hides from the generated description, to dodge drift detection. */
@Controller('fixture-hidden')
@TechnicalEndpoint()
@ApiExcludeController()
class HiddenFixtureController {
  @Get('secret-route')
  hidden(): { ok: boolean } {
    return { ok: true };
  }
}

/** A documented route, described the way slices will describe theirs. */
@Controller('fixture-documented')
@TechnicalEndpoint()
class DocumentedFixtureController {
  @Get('items/:itemId')
  @ApiOperation({ operationId: 'getFixtureItem', summary: 'Read one fixture item' })
  item(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({ controllers: [HiddenFixtureController, DocumentedFixtureController] })
class OpenApiFixtureModule {}

let running: TestApp | undefined;
const scratch: string[] = [];

async function start(options?: Parameters<typeof startTestApp>[0]): Promise<TestApp> {
  running = await startTestApp(options);
  return running;
}

afterEach(async () => {
  await running?.stop();
  running = undefined;
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('listDocumentedRoutes', () => {
  // Break caught: a conversion that leaves OpenAPI path templates or the server prefix unrestored, so
  // the description could never be compared with the live router.
  it('restores the server prefix, writes parameters as :name and ignores non-operation keys', () => {
    const document = {
      openapi: '3.0.0',
      info: { title: 't', version: 'v' },
      servers: [{ url: '/api/v1' }],
      paths: {
        '/orders/{orderId}/lines/{lineId}': {
          get: {},
          put: {},
          parameters: [],
          summary: 'not an operation',
        },
        '/orders': { post: {} },
      },
    } as unknown as OpenAPIObject;

    expect(listDocumentedRoutes(document)).toEqual([
      { method: 'GET', path: '/api/v1/orders/:orderId/lines/:lineId' },
      { method: 'POST', path: '/api/v1/orders' },
      { method: 'PUT', path: '/api/v1/orders/:orderId/lines/:lineId' },
    ]);
  });
});

describe('diffRoutes', () => {
  const probe = { method: 'GET', path: '/livez' };
  const ghost = { method: 'GET', path: '/api/v1/ghosts/:ghostId' };
  const hidden = { method: 'POST', path: '/api/v1/hidden' };

  // Break caught: a route the description documents and the router does not serve going unreported. The
  // application test below asserts an empty `documentedButNotLive`, which an implementation that never
  // reports anything also satisfies, so this one feeds the function a documented route nobody serves.
  it('reports a documented route that is not live, and nothing else', () => {
    const diff = diffRoutes([probe], [probe, ghost]);

    expect(diff.documentedButNotLive).toEqual([ghost]);
    expect(diff.liveButNotDocumented).toEqual([]);
  });

  // Break caught: the reverse: a live route the description leaves out going unreported, which is how a
  // route hidden with an exclusion decorator would escape.
  it('reports a live route that is not documented, and nothing else', () => {
    const diff = diffRoutes([probe, hidden], [probe]);

    expect(diff.liveButNotDocumented).toEqual([hidden]);
    expect(diff.documentedButNotLive).toEqual([]);
  });

  // Break caught: a route known by its path alone. The same path under another method is another route, so
  // a documented POST does not make a live GET documented, and the reverse.
  it('tells the two directions apart when the method is the only difference', () => {
    const live = { method: 'GET', path: '/api/v1/things' };
    const documented = { method: 'POST', path: '/api/v1/things' };

    expect(diffRoutes([live], [documented])).toEqual({
      liveButNotDocumented: [live],
      documentedButNotLive: [documented],
    });
  });

  it('reports nothing when the two agree, whatever the order', () => {
    expect(diffRoutes([probe, hidden], [hidden, probe])).toEqual({
      liveButNotDocumented: [],
      documentedButNotLive: [],
    });
  });

  it('reports every route that is on one side only, in the order given', () => {
    const second = { method: 'DELETE', path: '/api/v1/ghosts/:ghostId' };

    expect(diffRoutes([], [ghost, second]).documentedButNotLive).toEqual([ghost, second]);
    expect(diffRoutes([ghost, second], []).liveButNotDocumented).toEqual([ghost, second]);
  });
});

describe('the generated description of the real application', () => {
  // Break caught: a business route documented that does not exist, or the technical probes leaking into
  // a description that is compared with the product contract.
  it('documents the three credential setup operations, the three checks a page of an e-mailed link makes when it opens, the two staff sign-in steps, the two operations on the caller’s own session, the four reads of S0.35, the three operations of S0.36, the three of S0.37, the four of the trusted browser (staff-authentication.md §5.8), the four of S0.47 (the vendor reads, the re-issue and the vendor’s setup), the vendor sign-in of S0.48, the four of S0.49 (the vendor’s own browsers), the recovery request of S0.50, its completion (S0.51a), the two administrator recoveries (S0.51b), the two reads of the rider roster (S0.53a), the three acts on a rider’s device (S0.53b, S0.53c, S0.58), the completion of its enrolment (S0.57) and the rider’s challenge and sign-in (S0.59), and nothing else', async () => {
    const { app } = await start();
    const document = buildOpenApiDocument(app);

    expect(
      Object.entries(document.paths).map(([path, item]) => [
        path,
        Object.keys(item),
        (Object.values(item) as { operationId?: string }[]).map(
          (operation) => operation.operationId,
        ),
      ]),
    ).toEqual([
      ['/auth/staff/setup/credential', ['post'], ['completeStaffCredentialSetup']],
      // The checks a page of an e-mailed link makes when it opens (6 December 2026), each beside the operation it stands before.
      ['/auth/staff/setup/credential/check', ['post'], ['checkStaffCredentialSetupLink']],
      ['/auth/staff/setup/mfa', ['post'], ['completeMfaEnrolment']],
      ['/auth/staff/setup/mfa/begin', ['post'], ['beginMfaReenrolment']],
      ['/auth/staff/setup/mfa/begin/check', ['post'], ['checkMfaReenrolmentLink']],
      // D-09-22: a first authenticator's link, begun with the person's password, and its check.
      ['/auth/staff/setup/authenticator/begin', ['post'], ['beginMfaFirstEnrolment']],
      ['/auth/staff/setup/authenticator/check', ['post'], ['checkMfaFirstEnrolmentLink']],
      // S0.47: the vendor's own setup, beside the staff's.
      ['/auth/vendor/setup/credential', ['post'], ['completeVendorCredentialSetup']],
      // S0.48: the vendor sign-in; S0.49: the vendor's own browsers, registered in the same platform module.
      ['/auth/vendor/sign-in', ['post'], ['vendorSignIn']],
      ['/auth/vendor/device/grant', ['post'], ['requestAdditionalDeviceGrant']],
      ['/auth/vendor/device/enrol', ['post'], ['completeAdditionalDeviceEnrolment']],
      ['/auth/vendor/devices', ['get'], ['listVendorDevices']],
      ['/auth/vendor/devices/{id}/revoke', ['post'], ['revokeVendorDevice']],
      // S0.57: the handset completes a rider's device binding; S0.59: the rider's challenge and sign-in, native operations of the Rider app.
      ['/auth/rider/device/enrol', ['post'], ['completeRiderDeviceEnrolment']],
      ['/auth/rider/sign-in/challenge', ['post'], ['requestRiderSignInChallenge']],
      ['/auth/rider/sign-in', ['post'], ['riderSignIn']],
      ['/auth/staff/sign-in', ['post'], ['staffSignIn']],
      ['/auth/staff/sign-in/mfa', ['post'], ['completeStaffMfaSignIn']],
      ['/auth/session', ['get', 'delete'], ['getCurrentSession', 'signOut']],
      // The trusted browser (staff-authentication.md §5.8): a person's own, listed and removed.
      ['/auth/staff/trusted-browsers', ['get'], ['listTrustedBrowsers']],
      ['/auth/staff/trusted-browsers/{id}', ['delete'], ['revokeTrustedBrowser']],
      // S0.50: the self-service recovery request.
      ['/auth/recovery/request', ['post'], ['requestCredentialRecovery']],
      ['/auth/recovery/complete', ['post'], ['completeCredentialRecovery']],
      ['/auth/recovery/complete/check', ['post'], ['checkCredentialRecoveryLink']],
      // Task C1: the count of the work waiting in each queue the session may read.
      ['/ops/queue-summary', ['get'], ['getQueueSummary']],
      // Task C2: the lookup of a record by its code, a name or a phone number typed in full (a POST that changes nothing, since 6 November 2026).
      ['/ops/lookup', ['post'], ['lookupRecords']],
      // S1.11: the evidence operations (`x-permission: owner`): the rider declares and completes a record, the staff of the hub are given a way to read it.
      ['/evidence', ['post'], ['createEvidence']],
      ['/evidence/{id}/complete', ['post'], ['completeEvidenceUpload']],
      [
        '/evidence/{id}/retrieval-authorization',
        ['post'],
        ['createEvidenceRetrievalAuthorization'],
      ],
      // S1.35b: the limits the evidence store holds a photo to, read by the page before it offers one.
      ['/evidence-limits', ['get'], ['getEvidenceLimits']],
      // S0.53a: the rider roster, the first routes of the `dispatch` module.
      // SLICE-009 (5.133.0): the creation of a rider beside the roster that lists them.
      ['/ops/riders', ['get', 'post'], ['listRiders', 'createRiderIdentity']],
      ['/ops/riders/{riderId}', ['get'], ['getRider']],
      // SLICE-002, task B1: the recipient's call before dispatch, the calls to make and one record with every attempt.
      ['/recipient-confirmations', ['get'], ['listRecipientConfirmations']],
      ['/orders/{id}/confirmation', ['get'], ['getRecipientConfirmation']],
      ['/orders/{id}/confirmation/attempts', ['post'], ['recordConfirmationAttempt']],
      // SLICE-002, task B6: who is calling.
      ['/orders/{id}/confirmation/claim', ['post'], ['claimRecipientCall']],
      // SLICE-002, task B8: an officer's early send of the delivery-morning SMS.
      ['/orders/{id}/pre-delivery-sms', ['post'], ['sendPreDeliverySms']],
      // SLICE-002, task B5: the promise of an order, read and revised.
      ['/orders/{id}/delivery-commitment', ['post'], ['reviseDeliveryCommitment']],
      ['/delivery-commitment-revisions', ['post'], ['reviseDeliveryCommitments']],
      ['/orders/{id}/delivery-commitments', ['get'], ['listDeliveryCommitments']],
      // SLICE-002, task B5 and the Batch 5 corrections: a request for another place, read and decided.
      [
        '/orders/{id}/delivery-location-change',
        ['get', 'put'],
        ['listDeliveryLocationChanges', 'decideDeliveryLocationChange'],
      ],
      // SLICE-002, tasks B9, B2 and B3: the holding area, the senior queue and a sender's side of a held parcel.
      ['/held-parcels', ['get'], ['listHeldParcels']],
      ['/orders/{id}/hold-follow-up', ['post'], ['recordHoldFollowUp']],
      ['/orders/{id}/confirmation/escalate', ['post'], ['escalateRecipientConfirmation']],
      ['/orders/{id}/hold-extension', ['post'], ['decideHoldExtension']],
      ['/orders/{id}/confirmation/reinstate', ['post'], ['reinstateRefusedConfirmation']],
      ['/orders/{id}/contact-assistance', ['post'], ['submitVendorContactAssistance']],
      ['/orders/{id}/hold-instruction', ['post'], ['recordVendorHoldInstruction']],
      ['/orders/{id}/contact-instructions', ['post'], ['recordContactInstruction']],
      ['/orders/{id}/contact-exceptions', ['get'], ['getOrderContactException']],
      // SLICE-002, task B7: the contacts kept with a parcel.
      ['/orders/{id}/contacts', ['post', 'get'], ['addOrderContact', 'listOrderContacts']],
      ['/orders/{id}/contacts/{contact_id}/confirm', ['post'], ['confirmOrderContact']],
      ['/orders/{id}/contacts/{contact_id}/end', ['post'], ['endOrderContact']],
      // S1.24: the custody of a run's parcels moving to another rider or to the hub (the `fleet` domain).
      // SLICE-002, task C1: the draft run, its ready pool, its stops' order and its rider.
      ['/ready-pool', ['get'], ['listReadyPool']],
      ['/delivery-runs', ['get', 'post'], ['listDeliveryRuns', 'createDeliveryRun']],
      ['/delivery-runs/{id}', ['get'], ['getDeliveryRun']],
      ['/delivery-runs/{id}/stops', ['put'], ['setDeliveryStopOrder']],
      ['/delivery-runs/{id}/assign-rider', ['post'], ['assignDeliveryRider']],
      // SLICE-002, task C4: the release, the rider's reorder, and the rider's day.
      ['/delivery-runs/{id}/release', ['post'], ['releaseDeliveryRunForConfirmation']],
      ['/delivery-runs/{id}/my-stops', ['put'], ['reorderMyDeliveryStops']],
      // SLICE-002, task C2: a draft gains and loses parcels, two drafts exchange them, a draft is cancelled and reopened.
      ['/delivery-runs/{id}/add-stops', ['post'], ['addDeliveryStops']],
      ['/delivery-runs/{id}/remove-stop', ['post'], ['removeDeliveryStop']],
      ['/delivery-runs/{id}/transfer-stops', ['post'], ['transferDeliveryStops']],
      ['/delivery-runs/{id}/cancel', ['post'], ['cancelDeliveryRun']],
      ['/delivery-runs/{id}/reopen', ['post'], ['reopenDeliveryRun']],
      // SLICE-002, task D1: Ops approves a run's load, or withdraws the approval.
      ['/delivery-runs/{id}/approve-load', ['post'], ['approveDeliveryRunLoad']],
      ['/delivery-runs/{id}/withdraw-approval', ['post'], ['withdrawDeliveryRunApproval']],
      // SLICE-002, task D2: the receipt of an approved load, by its rider or on its behalf.
      ['/delivery-runs/{id}/acknowledge-load', ['post'], ['acknowledgeDeliveryRunLoad']],
      ['/delivery-runs/{id}/record-receipt', ['post'], ['recordDeliveryRunLoadReceipt']],
      // SLICE-002, task D2 part 2: the recovery of a load.
      ['/delivery-runs/{id}/load-discrepancies', ['post'], ['reportLoadDiscrepancy']],
      [
        '/delivery-runs/{id}/load-discrepancies/{discrepancy_id}/resolve',
        ['post'],
        ['resolveLoadDiscrepancy'],
      ],
      ['/delivery-runs/{id}/recall-load', ['post'], ['recallDeliveryRunLoad']],
      // SLICE-002, task D3: the rider's own start of a received run.
      ['/delivery-runs/{id}/start', ['post'], ['startDeliveryRun']],
      ['/riders/{id}/readiness', ['put'], ['recordRiderReadiness']],
      ['/rider-readiness', ['get'], ['listRiderReadiness']],
      ['/motorcycle-reports', ['post'], ['reportMotorcycleIssue']],
      ['/motorcycle-reports/{id}/clear', ['post'], ['clearMotorcycleForService']],
      ['/pickup-manifests/{id}/custody-handover', ['post'], ['initiateRunCustodyHandover']],
      ['/pickup-manifests/{id}/custody-handover/accept', ['post'], ['acceptRunCustodyHandover']],
      ['/pickup-manifests/{id}/custody-handover/fail', ['post'], ['failRunCustodyHandover']],
      ['/run-custody-handovers', ['get'], ['listRunCustodyHandovers']],
      ['/run-custody-handovers/{id}', ['get'], ['getRunCustodyHandover']],
      // S1.31: the custody holder's hub handover (the `hub` domain), which completes the run and opens one intake for each collected request.
      ['/pickup-manifests/{id}/hub-handover', ['post'], ['submitHubHandover']],
      // SLICE-001 Stage 5, 1c (D-CL2): an officer's close of a run in the hub's name, where no rider can hand it over, and the form it is pre-filled with.
      [
        '/pickup-manifests/{id}/hub-handover/record',
        ['get', 'post'],
        ['getHubHandoverForm', 'recordHubHandover'],
      ],
      // S1.32: the receiving side's reads (the awaiting-receive queue, one intake) and the advisory receive lock.
      ['/hub-intakes', ['get'], ['listHubIntakes']],
      ['/hub-intakes/{id}', ['get'], ['getHubIntake']],
      ['/hub-intakes/{id}/lock', ['post'], ['acquireIntakeLock']],
      // S1.33: the receiver's blind count.
      ['/hub-intakes/{id}/count', ['post'], ['submitBlindCount']],
      // S1.34: what is found at an intake after its count, and Senior Ops's adjudication.
      ['/hub-intakes/{id}/condition', ['post'], ['recordIntakeCondition']],
      ['/hub-intakes/{id}/discrepancy', ['post'], ['adjudicateDiscrepancy']],
      // S1.35b: receiving by run: the runs waiting at the hub, one run, the parcels being searched for, the photo check-in's acts and the senior officer's correction.
      ['/receiving-runs', ['get'], ['listReceivingRuns']],
      ['/receiving-runs/{manifest_id}', ['get'], ['getReceivingRun']],
      ['/missing-parcels', ['get'], ['listMissingParcels']],
      ['/intake-parcels/{parcel_id}/arrival', ['put'], ['recordParcelArrival']],
      ['/hub-intakes/{id}/check-in', ['post'], ['finishCheckIn']],
      // S1.38: the close of an intake.
      ['/hub-intakes/{id}/close', ['post'], ['closeHubIntake']],
      // Stage 5, item 2 (D-CL9): the reopen of a closed intake, registered after the close by the same controller.
      ['/hub-intakes/{id}/reopen', ['post'], ['reopenHubIntake']],
      ['/hub-intakes/{id}/extra-parcels', ['post'], ['addExtraParcel']],
      ['/hub-intakes/{id}/correction', ['post'], ['correctIntakeCount']],
      // S1.36: the order made for a parcel (itemization), and its preview (Stage 7).
      ['/hub-intakes/{id}/orders', ['post', 'get'], ['itemizeOrder', 'listIntakeOrders']],
      ['/hub-intakes/{id}/orders/preview', ['post'], ['previewOrder']],
      // S1.38: the read of an order (and its amendment, Stage 7) and the vendor's summary of a closed intake.
      ['/orders/{id}', ['get', 'patch'], ['getOrder', 'amendOrder']],
      ['/orders/{id}/amendments', ['get'], ['listOrderAmendments']],
      ['/orders/{id}/terms-adjustments', ['get'], ['listOrderTermsAdjustments']],
      ['/hub-intakes/{id}/summary', ['get'], ['getIntakeSummary']],
      // S1.39: the payer correction after the price froze, and the reads a checker opens it with (Stage 7).
      ['/payer-corrections', ['get'], ['listPayerCorrections']],
      ['/payer-corrections/{id}', ['get'], ['getPayerCorrection']],
      ['/orders/{id}/payer-correction', ['post'], ['requestPayerCorrection']],
      ['/payer-corrections/{id}/decision', ['post'], ['approvePayerCorrection']],
      ['/payer-corrections/{id}/recipient-agreement', ['post'], ['recordPayerCorrectionAgreement']],
      // S1.39g: the change of where a confirmed order goes.
      ['/orders/{id}/terms-change', ['post'], ['requestOrderTermsChange']],
      ['/order-terms-changes', ['get'], ['listOrderTermsChanges']],
      ['/order-terms-changes/{id}', ['get'], ['getOrderTermsChange']],
      ['/order-terms-changes/{id}/decision', ['post'], ['decideOrderTermsChange']],
      ['/order-terms-changes/{id}/recipient-agreement', ['post'], ['recordOrderTermsAgreement']],
      ['/hub-intakes/{id}/destination-zones', ['get'], ['listDestinationZones']],
      // Stage 7: what a close would find, and the reversal of a mistaken arrival.
      ['/hub-intake-exceptions', ['get'], ['listClosedIntakeExceptions']],
      ['/hub-intakes/{id}/closure', ['get'], ['getIntakeClosure']],
      ['/orders/{id}/recipient-correction', ['post'], ['correctOrderRecipient']],
      ['/orders/{id}/amendment-preview', ['post'], ['previewOrderAmendment']],
      ['/orders/{id}/arrival-reversal', ['post'], ['reverseOrderArrival']],
      ['/intake-parcels/{parcel_id}/waiting-for-vendor', ['put'], ['setParcelWaitingForVendor']],
      // S1.12e: the Ops message log.
      ['/notifications', ['get'], ['listNotifications']],
      // The domain modules (S0.35): the bundles a maker may name, the reason catalogue and the staff reads.
      ['/staff-role-bundles/assignable', ['get'], ['listAssignableStaffRoleBundles']],
      // S1.13 and S1.14: the pickup domain's booking and its reads, and the lookup of a returning walk-in.
      ['/pickup-requests', ['get', 'post'], ['listPickupRequests', 'createPickupRequest']],
      ['/pickup-requests/{id}', ['get'], ['getPickupRequest']],
      // S1.20: the manifest, built from confirmed requests, listed, and read with its stops.
      ['/pickup-manifests', ['post', 'get'], ['createPickupManifest', 'listPickupManifests']],
      ['/pickup-manifests/{id}', ['get'], ['getPickupManifest']],
      // S1.21: ordering, assigning a rider to, sending out and cancelling a manifest that has not started.
      ['/pickup-manifests/{id}/stops', ['put'], ['setManifestStopOrder']],
      // SLICE-002, task C3: a draft gains and loses requests.
      ['/pickup-manifests/{id}/add-stops', ['post'], ['addPickupStops']],
      ['/pickup-manifests/{id}/remove-stop', ['post'], ['removePickupStop']],
      ['/pickup-manifests/{id}/assign-rider', ['post'], ['assignRider']],
      ['/pickup-manifests/{id}/cancel', ['post'], ['cancelPickupManifest']],
      ['/pickup-manifests/{id}/dispatch', ['post'], ['dispatchManifest']],
      // S1.22: the rider's two acts on a run, the first operations of the pickup domain that only a rider performs.
      ['/pickup-manifests/{id}/start', ['post'], ['startRun']],
      ['/pickup-stops/{id}', ['get'], ['getPickupStop']],
      // S1.30: the evidence of a stop with the progress of its parcel photos, for Ops staff alone.
      ['/pickup-stops/{id}/evidence', ['get'], ['listPickupStopEvidence']],
      ['/pickup-stops/{id}/arrive', ['post'], ['arriveAtPickupStop']],
      ['/pickup-stops/{id}/skip', ['post'], ['skipPickupStop']],
      // Stage 5, item 5 (D-CL5): the return of the request of a skipped stop to the pool, registered after the skip by the next controller.
      ['/pickup-stops/{id}/return-to-pool', ['post'], ['returnPickupStopToPool']],
      // S1.28: the rider's report that a stop failed.
      ['/pickup-stops/{id}/fail', ['post'], ['reportPickupFailure']],
      // S1.26: the rider's count at the door.
      ['/pickup-stops/{id}/collect', ['post'], ['recordCollection']],
      // D-E1: the rider puts the photos of a count that is not yet made aside, in batches.
      ['/pickup-stops/{id}/parcel-photos', ['post'], ['stageParcelPhotos']],
      // D-CL22: the rider takes back a photo it staged by mistake, before the count.
      ['/pickup-stops/{id}/parcel-photos/release', ['post'], ['releaseParcelPhotos']],
      // D-A10: Ops lets a stop's count through without parcel photos, the day the camera fails.
      ['/pickup-stops/{id}/parcel-photo-exception', ['post'], ['authoriseParcelPhotoException']],
      // S1.27: the collection handshake, the two-party proof that closes a counted stop.
      ['/pickup-stops/{id}/handshake', ['post'], ['initiateHandshake']],
      ['/pickup-stops/{id}/handshake/verify', ['post'], ['verifyHandshake']],
      ['/pickup-stops/{id}/handshake/sms-fallback', ['post'], ['requestSmsHandshakeFallback']],
      ['/pickup-stops/{id}/handshake/ops-override', ['post'], ['authoriseHandshakeOverride']],
      ['/pickup-stops/{id}/handshake/resolve', ['post'], ['resolveHandshake']],
      // S1.29: the vendor's dispute of a collection.
      ['/pickup-stops/{id}/dispute', ['post'], ['disputeCollection']],
      // D-A3 (OB-S1-70): the Ops work lists of the collection and the failure.
      ['/collection-disputes', ['get'], ['listCollectionDisputes']],
      ['/handshakes-for-ops', ['get'], ['listHandshakesForOps']],
      ['/collection-shortfalls', ['get'], ['listCollectionShortfalls']],
      ['/pickup-failures', ['get'], ['listPickupFailures']],
      // S1.15: the confirmation of a pending request, and the decision on a booking that was confirmed past the cutoff.
      ['/pickup-requests/{id}/confirm', ['post'], ['confirmPickupRequest']],
      ['/pickup-requests/{id}/cutoff-exception', ['post'], ['resolveCutoffException']],
      // S1.16: the one-package exception, asked for and decided.
      ['/pickup-requests/{id}/one-package-exception', ['post'], ['requestOnePackageException']],
      [
        '/pickup-requests/{id}/one-package-exception/approve',
        ['post'],
        ['approveOnePackageException'],
      ],
      // S1.17: the cancellation, and the waiver of its charge.
      ['/pickup-requests/{id}/cancel', ['post'], ['cancelPickupRequest']],
      ['/pickup-requests/{id}/cancellation-charge/waiver', ['post'], ['waiveCancellationCharge']],
      // S1.18: the force-extension of the attempt cap, and the escalation.
      // S1.39: the payer edit before the price freezes.
      ['/pickup-requests/{id}/amend', ['post'], ['amendPickupRequest']],
      ['/pickup-requests/{id}/attempt-extension', ['post'], ['extendPickupAttempts']],
      ['/pickup-requests/{id}/escalate', ['post'], ['escalatePickupRequest']],
      ['/ad-hoc-senders', ['get'], ['findAdHocSender']],
      // SLICE-008, D-08-09: the blocks of a walk-in sender, the block of one and the lift of a block.
      [
        '/ad-hoc-senders/{id}/blocks',
        ['get', 'post'],
        ['listAdHocSenderBlocks', 'blockAdHocSender'],
      ],
      ['/ad-hoc-sender-blocks/{id}/lift', ['post'], ['liftAdHocSenderBlock']],
      ['/reason-definitions', ['get'], ['listReasonDefinitions']],
      // S0.36: the maker creates the profile, the checker approves it, and a credential setup is re-issued.
      ['/staff-identities', ['get', 'post'], ['listStaffIdentities', 'createStaffIdentity']],
      ['/staff-identities/{id}', ['get'], ['getStaffIdentity']],
      ['/staff-identities/{id}/approve', ['post'], ['approveStaffIdentity']],
      ['/ops/staff/{id}/credential/setup/reissue', ['post'], ['reissueStaffCredentialSetup']],
      // S0.51b: the administrator's recovery of a staff member's password, beside the re-issue.
      ['/ops/staff/{id}/credential/recover', ['post'], ['recoverStaffCredential']],
      // S0.37: the sessions of a principal, ending one, and the reset of a staff member's second factor.
      ['/auth/sessions', ['get'], ['listSessions']],
      ['/auth/sessions/{id}/revoke', ['post'], ['revokeSession']],
      ['/ops/staff/{id}/mfa/reset', ['post'], ['resetStaffMfa']],
      // D-09-22: the link to a first authenticator.
      ['/ops/staff/{id}/mfa/enrol', ['post'], ['enrolStaffMfa']],
      // The trusted browser, for a Platform Admin: another person's, listed and all removed.
      ['/ops/staff/{id}/trusted-browsers', ['get'], ['listStaffTrustedBrowsers']],
      ['/ops/staff/{id}/trusted-browsers/revoke', ['post'], ['revokeStaffTrustedBrowsers']],
      // S0.53b, S0.53c, S0.58: the in-person start of a rider's device binding and the report of its loss, `staff.device.*` and so the staff domain's.
      ['/ops/riders/{riderId}/device/register', ['post'], ['registerRiderDevice']],
      ['/ops/riders/{riderId}/device/reregister', ['post'], ['reregisterRiderDevice']],
      ['/ops/riders/{riderId}/device/revoke', ['post'], ['revokeRiderDevice']],
      // SLICE-009 (5.133.0): the decision on a rider, registered by the onboarding controller after the device controller.
      ['/ops/riders/{riderId}/approve', ['post'], ['approveRiderIdentity']],
      // SLICE-009 Milestone B (5.134.0): the four acts of a rider's standing, registered by the standing controller after the onboarding one.
      ['/ops/riders/{riderId}/availability', ['post'], ['setRiderAvailability']],
      ['/ops/riders/{riderId}/suspend', ['post'], ['suspendRider']],
      ['/ops/riders/{riderId}/reactivate', ['post'], ['reactivateRider']],
      ['/ops/riders/{riderId}/offboard', ['post'], ['offboardRider']],
      // SLICE-009 Milestone C (5.135.0): the three acts of a staff member's standing, registered by the standing controller after the rider's.
      ['/staff-identities/{id}/suspend', ['post'], ['suspendStaffIdentity']],
      ['/staff-identities/{id}/reactivate', ['post'], ['reactivateStaffIdentity']],
      ['/staff-identities/{id}/offboard', ['post'], ['offboardStaffIdentity']],
      // SLICE-009 Milestone D (5.137.0): a staff member's bundle change, registered by the bundle change controller after the standing one.
      ['/staff-identities/{id}/bundle', ['post'], ['proposeBundleChange']],
      ['/staff-identities/{id}/bundle/approve', ['post'], ['approveBundleChange']],
      ['/staff-identities/{id}/bundle-changes', ['get'], ['listStaffBundleChanges']],
      // S0.47: the vendor domain's reads and re-issue.
      ['/ops/vendors', ['get'], ['listVendorAccounts']],
      ['/ops/vendors/{id}', ['get'], ['getVendorAccount']],
      // SLICE-008, Milestone A: the maker's act that makes a vendor's application (S8.9) and the two reads of it (S8.10); the decision (S8.11) follows.
      [
        '/vendor-organizations',
        ['get', 'post'],
        ['listVendorOrganizations', 'createVendorOrganization'],
      ],
      ['/vendor-organizations/{id}', ['get'], ['getVendorOrganization']],
      ['/vendor-organizations/{id}/decision', ['post'], ['decideVendorOrganization']],
      ['/ops/vendors/{id}/credential/setup/reissue', ['post'], ['reissueVendorCredentialSetup']],
      ['/ops/vendors/{id}/credential/recover', ['post'], ['recoverVendorCredential']],
      // S1.14: a vendor organisation's saved pickup locations.
      [
        '/vendor-organizations/{id}/pickup-locations',
        ['get', 'post'],
        ['listVendorPickupLocations', 'createVendorPickupLocation'],
      ],
      // SLICE-008, Milestone B: the three acts that name a location.
      ['/vendor-pickup-locations/{id}', ['patch'], ['updateVendorPickupLocation']],
      ['/vendor-pickup-locations/{id}/default', ['post'], ['setDefaultVendorPickupLocation']],
      ['/vendor-pickup-locations/{id}/deactivate', ['post'], ['deactivateVendorPickupLocation']],
      // SLICE-008, Milestone C: the derived yes/no of a vendor's eligibility.
      ['/vendors/{id}/operational-eligibility', ['get'], ['getVendorOperationalEligibility']],
      // SLICE-008, Milestone C: the account allowance, its read and its two acts (S8.18).
      ['/vendor-organizations/{id}/allowance', ['get'], ['getVendorAllowance']],
      ['/vendor-organizations/{id}/allowance/enable', ['post'], ['enableVendorAllowance']],
      ['/vendor-organizations/{id}/allowance/disable', ['post'], ['disableVendorAllowance']],
      // SLICE-008, Milestone D: the suspension of a vendor and its lift (S8.21, S8.24).
      ['/vendor-organizations/{id}/suspension', ['post'], ['suspendVendor']],
      ['/vendor-organizations/{id}/termination', ['post'], ['terminateVendor']],
      ['/vendor-organizations/{id}/suspension/lift', ['post'], ['reactivateVendor']],
      // SLICE-008, Milestone D: the held items of a hub and the decision on one (S8.22).
      ['/vendor-suspension-holds', ['get'], ['listVendorSuspensionHolds']],
      ['/vendor-suspension-holds/{id}', ['get'], ['getVendorSuspensionHold']],
      ['/vendor-suspension-holds/{id}/disposition', ['post'], ['decideHeldParcelDisposition']],
      ['/vendor-suspension-holds/{id}/escalate', ['post'], ['escalateHeldParcel']],
      // SLICE-008, Milestone D: the vendor-level security holds (S8.26).
      [
        '/vendor-organizations/{id}/security-holds',
        ['get', 'post'],
        ['listSecurityRiskHolds', 'openSecurityRiskHold'],
      ],
      ['/security-holds/{id}/clear', ['post'], ['clearSecurityRiskHold']],
      // SLICE-008, D-08-15 (4): the correction of a vendor's business contact (the follow-up task of 9 December 2026).
      ['/vendor-organizations/{id}/contact', ['patch'], ['correctVendorContact']],
    ]);
    expect(document.servers).toEqual([{ url: '/api/v1' }]);
    expect(document.info.title).toContain('derived from the implementation');
  });

  // Break caught: a description in a different OpenAPI dialect from the contract's, so the semantic
  // comparison (B0.6) would silently compare 3.0 constructs with 3.1 ones.
  it('declares the same OpenAPI version as the contract', async () => {
    const { app } = await start();
    expect(buildOpenApiDocument(app).openapi).toBe(loadContract().openapi);
  });
});

describe('the generated description against the live router', () => {
  // Break caught: a registered route missing from the generated description, or a documented route that
  // is not registered. "The generated API description reflects actual registered routes."
  it('documents exactly the live routes that are not technical probes', async () => {
    const { app } = await start({ rootModule: appWith(FixtureModule, OpenApiFixtureModule) });
    const document = buildOpenApiDocument(app);
    const diff = diffRoutes(inspectRoutes(app).live, listDocumentedRoutes(document));

    expect(diff.documentedButNotLive).toEqual([]);
    expect(diff.liveButNotDocumented).toEqual([
      { method: 'GET', path: '/api/v1/fixture-hidden/secret-route' },
      { method: 'GET', path: '/livez' },
      { method: 'GET', path: '/readyz' },
    ]);
    expect(Object.keys(document.paths)).toContain('/fixture-documented/items/{itemId}');
  });

  // Break caught: a business route hidden from the description with an "exclude" decorator. It surfaces
  // here as live but undocumented, so a test that pins the technical set (the two probes) fails on it.
  it('surfaces a route hidden from the description', async () => {
    const { app } = await start({ rootModule: appWith(OpenApiFixtureModule) });
    const { liveButNotDocumented } = diffRoutes(
      inspectRoutes(app).live,
      listDocumentedRoutes(buildOpenApiDocument(app)),
    );
    const technicalProbes = ['GET /livez', 'GET /readyz'];

    const unexplained = liveButNotDocumented
      .map((route) => `${route.method} ${route.path}`)
      .filter((entry) => !technicalProbes.includes(entry));
    expect(unexplained).toEqual(['GET /api/v1/fixture-hidden/secret-route']);
  });
});

describe('writeGeneratedArtifacts', () => {
  // Break caught: artifacts that are not what the running application produced, for instance a copy of the
  // canonical contract presented as generated output (engineering-standards.md §4).
  it('writes the description and the route inventory derived from the application', async () => {
    const { app } = await start({ rootModule: appWith(OpenApiFixtureModule) });
    const outDir = mkdtempSync(join(tmpdir(), 'melarc-openapi-'));
    scratch.push(outDir);

    await writeGeneratedArtifacts(app, outDir);

    const document = JSON.parse(
      readFileSync(join(outDir, 'openapi.generated.json'), 'utf8'),
    ) as OpenAPIObject;
    const inventory = JSON.parse(
      readFileSync(join(outDir, 'route-inventory.generated.json'), 'utf8'),
    ) as { live: unknown[]; declared: unknown[] };

    expect(Object.keys(document.paths)).toEqual(['/fixture-documented/items/{itemId}']);
    expect(document.info.title).toContain('derived from the implementation');
    expect(inventory.live).toEqual(inspectRoutes(app).live);
    expect(inventory.declared).toEqual(inspectRoutes(app).declared);
  });
});
