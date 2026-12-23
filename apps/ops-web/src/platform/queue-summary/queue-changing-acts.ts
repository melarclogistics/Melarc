import type { ActMethod } from '../api/answer-observer';
import type { QueueName } from './queue-summary-shape';

/**
 * **Which acts of the portal can change what a queue holds**, so that the menu's counts and My work never lag an act the person has just taken
 * (the Product Owner's decision D11(b), 6 November 2026). The mechanism is one: the API client tells the portal whenever one of these is answered with
 * success (`observeActs`, `ApiClientProvider`), and the portal reads the queue summary again at once. No page calls it, so no page can forget it,
 * and an act a later task adds is either in {@link QUEUE_CHANGING_ACTS} or in {@link QUEUE_NEUTRAL_CALLS}: `test/queue-changing-acts.test.ts`
 * reads the source and fails on a call of the API that is in neither, and holds every entry to an operation of the contract.
 *
 * What an act can do to a queue is read from the queue's own definition ([the data dictionary](../../../../../features/reporting/reporting-data-dictionary.md),
 * section 5.5) and from the state machines: `queues` names every queue the act can move a record into or out of. It is a list of what is
 * possible and not of what happened (a confirmation of a request booked in time does not enter the cut-off review): re-reading is cheap, and a count
 * that lags an act is the failure this exists to prevent. The `path` is the one the call names (`/pickup-requests/{id}/confirm`), the way the
 * generated client is called.
 */
export interface QueueChangingAct {
  readonly method: ActMethod;
  readonly path: string;
  /** The contract's `operationId`, which the test holds the entry to. */
  readonly operation: string;
  /** The queues the act can move a record into or out of. Empty only for an act the decision names and no queue counts today. */
  readonly queues: readonly QueueName[];
  /** Why the act is here, in a line. */
  readonly why: string;
}

export const QUEUE_CHANGING_ACTS: readonly QueueChangingAct[] = [
  {
    method: 'POST',
    path: '/pickup-requests',
    operation: 'createPickupRequest',
    queues: ['PICKUP_AWAITING_CONFIRMATION'],
    why: 'A booking is made `PENDING`, which is the queue of requests waiting for confirmation.',
  },
  {
    method: 'POST',
    path: '/pickup-requests/{id}/confirm',
    operation: 'confirmPickupRequest',
    queues: ['PICKUP_AWAITING_CONFIRMATION', 'PICKUP_CUTOFF_REVIEW', 'PICKUP_UNMANIFESTED_POOL'],
    why: 'A confirmed request leaves the waiting queue and enters the pool, or the cut-off review when it was booked late.',
  },
  {
    method: 'POST',
    path: '/pickup-requests/{id}/cancel',
    operation: 'cancelPickupRequest',
    queues: [
      'PICKUP_AWAITING_CONFIRMATION',
      'PICKUP_CUTOFF_REVIEW',
      'PICKUP_EXCEPTION_APPROVAL',
      'PICKUP_UNMANIFESTED_POOL',
      'PICKUP_RUNS_IN_PROGRESS',
    ],
    why: 'A cancelled request leaves every queue it was in (AC-QSUM-12), its stop on a run is skipped, and a rescheduled one is a new request.',
  },
  {
    method: 'POST',
    path: '/pickup-requests/{id}/cutoff-exception',
    operation: 'resolveCutoffException',
    queues: ['PICKUP_CUTOFF_REVIEW', 'PICKUP_UNMANIFESTED_POOL', 'PICKUP_AWAITING_CONFIRMATION'],
    why: 'A decided late booking leaves the review and enters the pool, or is moved to the next day as a new request.',
  },
  {
    method: 'POST',
    path: '/pickup-requests/{id}/one-package-exception',
    operation: 'requestOnePackageException',
    queues: ['PICKUP_EXCEPTION_APPROVAL'],
    why: 'A requested exception enters the approvers’ queue.',
  },
  {
    method: 'POST',
    path: '/pickup-requests/{id}/one-package-exception/approve',
    operation: 'approveOnePackageException',
    queues: ['PICKUP_EXCEPTION_APPROVAL'],
    why: 'A decided exception, approved or rejected, leaves the approvers’ queue.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests',
    operation: 'createPickupManifest',
    queues: ['PICKUP_UNMANIFESTED_POOL'],
    why: 'The requests put on a new run leave the pool.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/add-stops',
    operation: 'addPickupStops',
    queues: ['PICKUP_UNMANIFESTED_POOL'],
    why: 'The requests added to a draft leave the pool.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/remove-stop',
    operation: 'removePickupStop',
    queues: ['PICKUP_UNMANIFESTED_POOL'],
    why: 'The request of a stop taken off a draft is released: if it is still confirmed it returns to the pool.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/assign-rider',
    operation: 'assignRider',
    queues: [],
    why: 'Named by the decision. No queue counts a run before the rider starts it, so none changes today; it is here so that a queue defined later is not left behind.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/dispatch',
    operation: 'dispatchManifest',
    queues: [],
    why: 'Named by the decision, on the same terms as the assignment: a dispatched run is not yet in progress.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/cancel',
    operation: 'cancelPickupManifest',
    queues: ['PICKUP_UNMANIFESTED_POOL', 'PICKUP_RUNS_IN_PROGRESS'],
    why: 'The requests of a cancelled run return to the pool, and a run in progress stops being one.',
  },
  {
    method: 'POST',
    path: '/pickup-stops/{id}/skip',
    operation: 'skipPickupStop',
    queues: ['PICKUP_RUNS_IN_PROGRESS'],
    why: 'The system completes a run in the same act as the skip of its last stop, and a completed run is no longer in progress.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/custody-handover/accept',
    operation: 'acceptRunCustodyHandover',
    queues: ['PICKUP_RUNS_IN_PROGRESS'],
    why: 'The system may complete the run in the same act as an acceptance of its custody.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/custody-handover/fail',
    operation: 'failRunCustodyHandover',
    queues: ['PICKUP_RUNS_IN_PROGRESS'],
    why: 'The system may complete the run in the same act as a failed handover.',
  },
  {
    method: 'POST',
    path: '/pickup-manifests/{id}/hub-handover/record',
    operation: 'recordHubHandover',
    queues: ['PICKUP_RUNS_IN_PROGRESS', 'HUB_RECEIVING_RUNS_WAITING'],
    why: 'An officer’s close in the hub’s name completes the run and, where something was collected, opens its intakes, which the receiving queue by run then waits on (D-CL2).',
  },
  {
    method: 'POST',
    path: '/hub-intakes/{id}/check-in',
    operation: 'finishCheckIn',
    queues: ['HUB_RECEIVING_RUNS_WAITING', 'HUB_MISSING_PARCELS_SEARCHING'],
    why: 'Finishing a vendor takes it out of the vendors waiting to be checked in, and a run out of the queue by run when it was the last, and opens the list of missing parcels for what was not found.',
  },
  {
    method: 'PUT',
    path: '/intake-parcels/{parcel_id}/arrival',
    operation: 'recordParcelArrival',
    queues: ['HUB_MISSING_PARCELS_SEARCHING'],
    why: 'A parcel that is found leaves the list of missing parcels; a tap before the vendor is finished moves no queue.',
  },
  {
    method: 'POST',
    path: '/hub-intakes/{id}/correction',
    operation: 'correctIntakeCount',
    queues: ['HUB_MISSING_PARCELS_SEARCHING'],
    why: 'A senior officer’s correction routes the vendor again, into or out of the case that needs a decision and the list of missing parcels.',
  },
  {
    method: 'POST',
    path: '/hub-intakes/{id}/count',
    operation: 'submitBlindCount',
    queues: ['HUB_RECEIVING_RUNS_WAITING'],
    why: 'Counting a vendor that has no photos finishes it, and takes its run out of the queue by run when it was the last vendor waiting.',
  },
  {
    method: 'POST',
    path: '/hub-intakes/{id}/discrepancy',
    operation: 'adjudicateDiscrepancy',
    queues: ['HUB_MISSING_PARCELS_SEARCHING'],
    why: 'Accepting what arrived or writing off what is missing closes the case, and its missing parcels leave the list of those being searched for; Still searching leaves them on it.',
  },
  {
    method: 'POST',
    path: '/pickup-stops/{id}/return-to-pool',
    operation: 'returnPickupStopToPool',
    queues: ['PICKUP_UNMANIFESTED_POOL'],
    why: 'The request of a skipped stop is released from the run that held it and is on the pool of confirmed requests no run holds again (D-CL5).',
  },
  {
    method: 'POST',
    path: '/orders/{id}/arrival-reversal',
    operation: 'reverseOrderArrival',
    queues: ['HUB_MISSING_PARCELS_SEARCHING'],
    why: 'Taking back a mistaken arrival puts the parcel back on the list of missing parcels and the vendor back in review (S1.39), so the parcels being searched for grow by one.',
  },
  {
    method: 'POST',
    path: '/staff-identities',
    operation: 'createStaffIdentity',
    queues: ['STAFF_AWAITING_APPROVAL'],
    why: 'A new profile is `PENDING_APPROVAL` from creation.',
  },
  {
    method: 'POST',
    path: '/staff-identities/{id}/approve',
    operation: 'approveStaffIdentity',
    queues: ['STAFF_AWAITING_APPROVAL'],
    why: 'A profile approved or rejected leaves the approvers’ queue.',
  },
  {
    method: 'POST',
    path: '/vendor-organizations',
    operation: 'createVendorOrganization',
    queues: ['VENDOR_AWAITING_APPROVAL'],
    why: 'A new application is `PENDING_SENIOR_OPS_REVIEW` from creation (SLICE-008, D-08-12).',
  },
  {
    method: 'POST',
    path: '/vendor-organizations/{id}/decision',
    operation: 'decideVendorOrganization',
    queues: ['VENDOR_AWAITING_APPROVAL'],
    why: 'An application approved or rejected leaves the approvers’ queue.',
  },
  {
    method: 'POST',
    path: '/ops/riders',
    operation: 'createRiderIdentity',
    queues: ['RIDER_AWAITING_APPROVAL'],
    why: 'A new rider application is `PENDING_APPROVAL` from creation (SLICE-008, D-08-12).',
  },
  {
    method: 'POST',
    path: '/ops/riders/{riderId}/approve',
    operation: 'approveRiderIdentity',
    queues: ['RIDER_AWAITING_APPROVAL'],
    why: 'An application approved or rejected leaves the approvers’ queue.',
  },
];

/** A call that can change something and changes no queue, and why. The test that reads the source needs every call of the API to be here or above. */
export interface QueueNeutralCall {
  readonly method: ActMethod;
  readonly path: string;
  readonly operation: string;
  readonly why: string;
}

const neutral = (
  why: string,
  calls: readonly (readonly [ActMethod, string, string])[],
): QueueNeutralCall[] =>
  calls.map(([method, path, operation]) => ({ method, path, operation, why }));

export const QUEUE_NEUTRAL_CALLS: readonly QueueNeutralCall[] = [
  ...neutral(
    'Works a failed or cancelled request, which none of the six queues counts: a failed stop keeps its claim and its request stays confirmed and on a run (state-machines.md section 4), and a cancelled request is in no queue.',
    [
      ['POST', '/pickup-requests/{id}/escalate', 'escalatePickupRequest'],
      ['POST', '/pickup-requests/{id}/attempt-extension', 'extendPickupAttempts'],
      ['POST', '/pickup-requests/{id}/cancellation-charge/waiver', 'waiveCancellationCharge'],
    ],
  ),
  // SLICE-002, E3 and E4: the day's delivery runs (the draft, its stops, its rider and release, the rider's check-in and the motorcycle, and the load's approval, receipt, discrepancies and recall). The queue
  // summary counts the six queues of the pickup family and none of these.
  ...neutral(
    'Plans or works a delivery run or its load (a draft and its stops, its rider and release, the check-in and the motorcycle, the approval, the receipt, a discrepancy, the recall), which none of the six queues counts: the runs read their own state with their own lists.',
    [
      ['POST', '/delivery-runs', 'createDeliveryRun'],
      ['PUT', '/delivery-runs/{id}/stops', 'setDeliveryStopOrder'],
      ['POST', '/delivery-runs/{id}/add-stops', 'addDeliveryStops'],
      ['POST', '/delivery-runs/{id}/remove-stop', 'removeDeliveryStop'],
      ['POST', '/delivery-runs/{id}/transfer-stops', 'transferDeliveryStops'],
      ['POST', '/delivery-runs/{id}/cancel', 'cancelDeliveryRun'],
      ['POST', '/delivery-runs/{id}/reopen', 'reopenDeliveryRun'],
      ['POST', '/delivery-runs/{id}/assign-rider', 'assignDeliveryRider'],
      ['POST', '/delivery-runs/{id}/release', 'releaseDeliveryRunForConfirmation'],
      ['PUT', '/riders/{id}/readiness', 'recordRiderReadiness'],
      ['POST', '/motorcycle-reports', 'reportMotorcycleIssue'],
      ['POST', '/motorcycle-reports/{id}/clear', 'clearMotorcycleForService'],
      ['POST', '/delivery-runs/{id}/approve-load', 'approveDeliveryRunLoad'],
      ['POST', '/delivery-runs/{id}/withdraw-approval', 'withdrawDeliveryRunApproval'],
      ['POST', '/delivery-runs/{id}/record-receipt', 'recordDeliveryRunLoadReceipt'],
      [
        'POST',
        '/delivery-runs/{id}/load-discrepancies/{discrepancy_id}/resolve',
        'resolveLoadDiscrepancy',
      ],
      ['POST', '/delivery-runs/{id}/recall-load', 'recallDeliveryRunLoad'],
    ],
  ),
  // SLICE-002, E5 R8: the day an order is promised for, moved on a request. The queue summary counts the six queues of the pickup family and none of the promises or the delivery days; the page reads its own history again, and the runs and the pool it moved the parcel out of (`useReadAgainAfterRevision`).
  ...neutral(
    'Moves the day an order is promised for on a request (a new promise is appended and the one before it is kept), which none of the six queues counts: the stop leaves the old day’s draft, and the runs, the pool and the calls read their own lists.',
    [['POST', '/orders/{id}/delivery-commitment', 'reviseDeliveryCommitment']],
  ),
  // SLICE-002, E2: the calls to recipients and the holding area. The queue summary counts the six queues of the pickup family and none of these (the recipient queue's own counts are in its list, `counts_by_view`).
  ...neutral(
    'Works the call of a parcel before dispatch (a claim, a call, the early text, the contacts, the sender’s answer, a word of a refusal, an escalation, the follow-up and the extension of a hold), which none of the six queues counts: the queue of the calls reads its own counts with its list.',
    [
      ['POST', '/orders/{id}/confirmation/claim', 'claimRecipientCall'],
      ['POST', '/orders/{id}/confirmation/attempts', 'recordConfirmationAttempt'],
      ['POST', '/orders/{id}/pre-delivery-sms', 'sendPreDeliverySms'],
      ['POST', '/orders/{id}/contacts', 'addOrderContact'],
      ['POST', '/orders/{id}/contacts/{contact_id}/confirm', 'confirmOrderContact'],
      ['POST', '/orders/{id}/contacts/{contact_id}/end', 'endOrderContact'],
      ['POST', '/orders/{id}/contact-instructions', 'recordContactInstruction'],
      ['POST', '/orders/{id}/confirmation/escalate', 'escalateRecipientConfirmation'],
      ['POST', '/orders/{id}/confirmation/reinstate', 'reinstateRefusedConfirmation'],
      ['POST', '/orders/{id}/hold-follow-up', 'recordHoldFollowUp'],
      ['POST', '/orders/{id}/hold-extension', 'decideHoldExtension'],
    ],
  ),
  // SLICE-002, E5 R7: the officer's decision of a place a recipient or a sender asked for.
  ...neutral(
    'Decides a request to change the place an order goes to (accepts it, or declines it and sends the parcel back to be called): none of the six queues counts the requests or the calls, and the queue of the calls reads its own counts with its list.',
    [['PUT', '/orders/{id}/delivery-location-change', 'decideDeliveryLocationChange']],
  ),
  ...neutral('Changes the order or the custody of a run, and no queue counts either.', [
    ['PUT', '/pickup-manifests/{id}/stops', 'setManifestStopOrder'],
    ['POST', '/pickup-manifests/{id}/custody-handover', 'initiateRunCustodyHandover'],
  ]),
  ...neutral(
    'Settles a handshake, or lets a stop’s count through without photos, and no queue counts either: a run that collected something is closed by the hub’s handover and never completed by the system (`pickup-run-completion.ts`), so none of the three turns a stop terminal that a run waits on.',
    [
      ['POST', '/pickup-stops/{id}/handshake/ops-override', 'authoriseHandshakeOverride'],
      ['POST', '/pickup-stops/{id}/handshake/resolve', 'resolveHandshake'],
      ['POST', '/pickup-stops/{id}/parcel-photo-exception', 'authoriseParcelPhotoException'],
    ],
  ),
  ...neutral(
    'A read that is a `POST` (the authorization to read one stored photo): the server changes nothing, and it is a query of the screen that opens the photo and not an act.',
    [['POST', '/evidence/{id}/retrieval-authorization', 'createEvidenceRetrievalAuthorization']],
  ),
  ...neutral(
    'Receiving at a hub (S1.35): the lock of a vendor, its condition, a parcel added that is not on the list and the evidence of a finding. Neither queue of the hub counts what these change: the queue by run counts the runs that wait, the list of missing parcels counts the parcels of a case that is open (the lock is also `background` activity: the page keeping its own lock).',
    [
      ['POST', '/hub-intakes/{id}/lock', 'acquireIntakeLock'],
      ['POST', '/hub-intakes/{id}/condition', 'recordIntakeCondition'],
      ['POST', '/hub-intakes/{id}/extra-parcels', 'addExtraParcel'],
      ['POST', '/evidence', 'createEvidence'],
      ['POST', '/evidence/{id}/complete', 'completeEvidenceUpload'],
    ],
  ),
  ...neutral(
    'Orders at a hub (S1.40): the price checked before an order is made or changed, the order made or changed, the recipient of a confirmed order corrected (its name, its phone and an address in the same zone, with a reason: the price, the zone and the date never move), the close of a vendor whose orders are made, the mark of a parcel the officer is waiting on the vendor’s details for (Run G1, D-S7-12: it moves no count of any queue, and the parcel stays one that needs its order), and the request and the decision of a change of who pays. No queue of the hub counts what these change: the queue by run counts runs not yet checked in, and the parcels being searched for are the missing ones of a case in review, which none of these opens (only taking back an arrival does, and it is above).',
    [
      ['POST', '/hub-intakes/{id}/orders/preview', 'previewOrder'],
      ['POST', '/orders/{id}/amendment-preview', 'previewOrderAmendment'],
      ['POST', '/hub-intakes/{id}/orders', 'itemizeOrder'],
      ['PATCH', '/orders/{id}', 'amendOrder'],
      ['POST', '/orders/{id}/recipient-correction', 'correctOrderRecipient'],
      ['PUT', '/intake-parcels/{parcel_id}/waiting-for-vendor', 'setParcelWaitingForVendor'],
      ['POST', '/hub-intakes/{id}/close', 'closeHubIntake'],
      ['POST', '/hub-intakes/{id}/reopen', 'reopenHubIntake'],
      ['POST', '/orders/{id}/payer-correction', 'requestPayerCorrection'],
      ['POST', '/payer-corrections/{id}/decision', 'approvePayerCorrection'],
      ['POST', '/orders/{id}/terms-change', 'requestOrderTermsChange'],
      ['POST', '/order-terms-changes/{id}/decision', 'decideOrderTermsChange'],
      // The officer's record of the recipient's agreement to a dearer change (contract 5.208.0): it moves no change into or out of a queue, and the change is still waiting for its decision.
      ['POST', '/order-terms-changes/{id}/recipient-agreement', 'recordOrderTermsAgreement'],
      // The same record for a payer correction (contract 5.209.0): the correction is still waiting for its decision.
      ['POST', '/payer-corrections/{id}/recipient-agreement', 'recordPayerCorrectionAgreement'],
    ],
  ),
  ...neutral(
    'A vendor’s saved pickup locations (SLICE-008): made, changed, made the default and deactivated. None of the four writes a pickup request, a run or an intake, and no queue counts a saved location.',
    [
      ['POST', '/vendor-organizations/{id}/pickup-locations', 'createVendorPickupLocation'],
      ['PATCH', '/vendor-pickup-locations/{id}', 'updateVendorPickupLocation'],
      ['POST', '/vendor-pickup-locations/{id}/default', 'setDefaultVendorPickupLocation'],
      ['POST', '/vendor-pickup-locations/{id}/deactivate', 'deactivateVendorPickupLocation'],
    ],
  ),
  ...neutral(
    'The allowance of a vendor’s account (SLICE-008): each act records a decision and changes no order (state-machines.md section 25), and no queue counts an allowance.',
    [
      ['POST', '/vendor-organizations/{id}/allowance/enable', 'enableVendorAllowance'],
      ['POST', '/vendor-organizations/{id}/allowance/disable', 'disableVendorAllowance'],
    ],
  ),
  ...neutral(
    'The correction of a vendor’s business contact (SLICE-008, D-08-15 (4)): it rewrites the phone and the email of an `ACTIVE` or `SUSPENDED` organisation and nothing else, so it moves no record into or out of a queue of the pickups or of the hub, and, being refused for an application that waits, it does not enter or leave the queue of applications awaiting approval either.',
    [['PATCH', '/vendor-organizations/{id}/contact', 'correctVendorContact']],
  ),
  ...neutral(
    'Blocking an ad-hoc sender and lifting the block (SLICE-008, D-08-09): a block stops a new booking and changes no record of a queue (a pickup already booked goes ahead), and its lift writes the block alone, so neither moves a request into or out of a queue of the pickups or of the hub.',
    [
      ['POST', '/ad-hoc-senders/{id}/blocks', 'blockAdHocSender'],
      ['POST', '/ad-hoc-sender-blocks/{id}/lift', 'liftAdHocSenderBlock'],
    ],
  ),
  ...neutral(
    'A vendor’s standing (SLICE-008): the suspension, its lifting, the termination, the hub’s decision on a held item, the escalation of one and the vendor-level security hold with its clearing. They write the vendor’s own rows and a hold row beside an order and never the order, a pickup request, a run or an intake, so none moves a record into or out of a queue of the pickups or of the hub, and each starts from a vendor that is decided, so none enters or leaves the queue of applications awaiting approval; the hub’s worklist of held items is a page and not a queue the menu counts (state-machines.md section 26).',
    [
      ['POST', '/vendor-organizations/{id}/suspension', 'suspendVendor'],
      ['POST', '/vendor-organizations/{id}/suspension/lift', 'reactivateVendor'],
      ['POST', '/vendor-organizations/{id}/termination', 'terminateVendor'],
      ['POST', '/vendor-suspension-holds/{id}/disposition', 'decideHeldParcelDisposition'],
      ['POST', '/vendor-suspension-holds/{id}/escalate', 'escalateHeldParcel'],
      ['POST', '/vendor-organizations/{id}/security-holds', 'openSecurityRiskHold'],
      ['POST', '/security-holds/{id}/clear', 'clearSecurityRiskHold'],
    ],
  ),
  ...neutral(
    'A rider’s standing (SLICE-009, Milestone B): availability, suspension, reactivation and offboarding. None moves a run, which only the custody handover Ops opens does (state-machines.md section 27, goods in hand): a run in progress stays one whatever its rider’s status, and no queue of the summary counts a rider but the applications awaiting approval, which none of the four enters or leaves (each starts from a rider that is decided).',
    [
      ['POST', '/ops/riders/{riderId}/availability', 'setRiderAvailability'],
      ['POST', '/ops/riders/{riderId}/suspend', 'suspendRider'],
      ['POST', '/ops/riders/{riderId}/reactivate', 'reactivateRider'],
      ['POST', '/ops/riders/{riderId}/offboard', 'offboardRider'],
    ],
  ),
  ...neutral(
    'A staff member’s standing (SLICE-009, Milestone C): suspension, its lifting and offboarding. Each starts from an `ACTIVE` or `SUSPENDED` profile, so none enters or leaves the approvers’ queue (which counts the profiles awaiting approval), and no other queue of the summary counts a staff member in any status; what the person made stays where it was (state-machines.md section 13.3).',
    [
      ['POST', '/staff-identities/{id}/suspend', 'suspendStaffIdentity'],
      ['POST', '/staff-identities/{id}/reactivate', 'reactivateStaffIdentity'],
      ['POST', '/staff-identities/{id}/offboard', 'offboardStaffIdentity'],
    ],
  ),
  ...neutral(
    'A change of a staff member’s role (SLICE-009, Milestone D): its proposal and its decision. Both are acts on an `ACTIVE` profile, so neither enters or leaves the approvers’ queue (the profiles awaiting approval), and no queue of the summary counts a change of role.',
    [
      ['POST', '/staff-identities/{id}/bundle', 'proposeBundleChange'],
      ['POST', '/staff-identities/{id}/bundle/approve', 'approveBundleChange'],
    ],
  ),
  ...neutral('Acts on a rider’s device, which no queue counts.', [
    ['POST', '/ops/riders/{riderId}/device/register', 'registerRiderDevice'],
    ['POST', '/ops/riders/{riderId}/device/reregister', 'reregisterRiderDevice'],
    ['POST', '/ops/riders/{riderId}/device/revoke', 'revokeRiderDevice'],
  ]),
  ...neutral('Acts on a credential, a session or a trusted browser, which no queue counts.', [
    ['POST', '/ops/staff/{id}/credential/setup/reissue', 'reissueStaffCredentialSetup'],
    ['POST', '/ops/staff/{id}/credential/recover', 'recoverStaffCredential'],
    ['POST', '/ops/staff/{id}/mfa/reset', 'resetStaffMfa'],
    ['POST', '/ops/staff/{id}/mfa/enrol', 'enrolStaffMfa'],
    ['POST', '/auth/sessions/{id}/revoke', 'revokeSession'],
    ['DELETE', '/auth/staff/trusted-browsers/{id}', 'revokeTrustedBrowser'],
    ['POST', '/ops/staff/{id}/trusted-browsers/revoke', 'revokeStaffTrustedBrowsers'],
    ['POST', '/ops/vendors/{id}/credential/setup/reissue', 'reissueVendorCredentialSetup'],
    ['POST', '/ops/vendors/{id}/credential/recover', 'recoverVendorCredential'],
  ]),
  ...neutral('Ends the session: there is nobody left to show a count to.', [
    ['DELETE', '/auth/session', 'signOut'],
  ]),
  ...neutral('A search: a POST so that the text is not in an address, and it changes nothing.', [
    ['POST', '/ops/lookup', 'lookupRecords'],
  ]),
  ...neutral('Made with no session, before anyone is signed in to have a queue.', [
    ['POST', '/auth/staff/sign-in', 'staffSignIn'],
    ['POST', '/auth/staff/sign-in/mfa', 'completeStaffMfaSignIn'],
    ['POST', '/auth/staff/setup/credential', 'completeStaffCredentialSetup'],
    ['POST', '/auth/staff/setup/credential/check', 'checkStaffCredentialSetupLink'],
    ['POST', '/auth/staff/setup/mfa/begin', 'beginMfaReenrolment'],
    ['POST', '/auth/staff/setup/mfa/begin/check', 'checkMfaReenrolmentLink'],
    ['POST', '/auth/staff/setup/authenticator/begin', 'beginMfaFirstEnrolment'],
    ['POST', '/auth/staff/setup/authenticator/check', 'checkMfaFirstEnrolmentLink'],
    ['POST', '/auth/staff/setup/mfa', 'completeMfaEnrolment'],
    ['POST', '/auth/recovery/request', 'requestCredentialRecovery'],
    ['POST', '/auth/recovery/complete', 'completeCredentialRecovery'],
    ['POST', '/auth/recovery/complete/check', 'checkCredentialRecoveryLink'],
  ]),
];

const KEYS = new Set(QUEUE_CHANGING_ACTS.map((act) => `${act.method} ${act.path}`));

/** Whether an act the API answered with success can have changed what a queue holds, and the summary is to be read again. */
export function changesAQueue(method: string, path: string): boolean {
  return KEYS.has(`${method} ${path}`);
}
