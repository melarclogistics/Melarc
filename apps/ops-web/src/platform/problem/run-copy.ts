import type { ReleaseHold } from '../dispatch/run-release';
import type { CopyRule } from './problem-copy';

/**
 * The words of the run's page (SLICE-002, E3: planning and release of a draft; E4: the review, approval, receipt and recall of its load), keyed by operation, context and code like the rest of the table and
 * proposed for the Product Owner to review with the composed screens. A refusal that declares a `details.rule` is worded by it (`problemOf` reads the rule as the context when the page gave none), and a
 * rule with no words falls back to the operation's own. No wording names a role or a key; a refusal says what to do next, because a dead end misrepresents the policy.
 */
const OTHER_HUB = 'This delivery run belongs to a hub your account does not work in.';
const CHANGED =
  'This run changed after you opened it: someone else may have acted on it. Read it again to see where it stands. Nothing was changed.';
const NOTE_REFUSED =
  'Check the note marked below: it was not accepted as written. Keep it to what is needed, and leave out email addresses and telephone numbers.';
const NOT_A_DRAFT = 'This run is no longer a draft, so it cannot be changed here.';

/**
 * A rule's words for the codes it can come with: a conflict is `STATE_CONFLICT`, a refusal of what was typed is `VALIDATION_FAILED` or `REASON_REQUIRED`, and any other refusal needs no code. The table keeps a conflict,
 * a missing record and an invalid request from being worded as the operation's general failure, so each says which it is.
 */
const CODES = ['STATE_CONFLICT', 'VALIDATION_FAILED', 'REASON_REQUIRED'] as const;
const ruled = (operation: string, context: string, text: string): readonly CopyRule[] => [
  { operation, context, text },
  ...CODES.map((code) => ({ operation, context, code, text })),
];

/**
 * What the run's page says after parcels were moved to another draft (SLICE-002, Batch 11, finding 07), in the order the evidence comes: **first only what the answer of the move shows** (the parcels were
 * moved), then what each read of the two runs showed once it has answered. "Read again" is never said of a run whose read has not answered, and a read that failed is told as a refresh that failed: the move
 * stands, and nothing is moved a second time. Drafts for the Product Owner.
 */
export const MOVE_WORDS = {
  /** From the answer of the move: nothing is said of any read. */
  moved: 'The parcels were moved.',
  /** While a read of either run has not answered. */
  reading: 'Reading the runs again…',
  /** Only once the read of this run and the read of the run the parcels went to have both answered. */
  bothRead: 'Both runs were read again.',
  /** This run's read after the move failed: its checks are not known, and its decisions stay off until they are read. */
  thisRunNotRead:
    'This run could not be read again after the move, so what keeps its load from being approved is not known yet.',
  /** The read of the run the parcels went to failed: the move is not in doubt, the refresh is. */
  otherRunNotRead: (code: string | undefined): string =>
    `The run the parcels went to${code === undefined ? '' : ` (${code})`} could not be read again just now, so this page cannot say what it holds. The move itself is done, and nothing was moved a second time.`,
  /** The retry of that read, which reads and does nothing else. */
  readOtherAgain: 'Read the other run again',
} as const;

/**
 * What the two controls that release a run for calls say when they are drawn and cannot be pressed (SLICE-002, Batch 12, finding F): **one table**, so that the control at the head of the page and the one beside
 * the blocker say the same thing (`ReleaseControl`). The first two are the API's own rule told before it is asked (`not_service_day`: a run is released on its own day), the third is the server's verdict on the
 * rider as the readiness read gave it. Drafts for the Product Owner, which no one has approved.
 */
export const RELEASE_WORDS = {
  held: (hold: ReleaseHold, day: string): string => {
    switch (hold) {
      case 'day_to_come':
        return `This run is for ${day}. A run is released for calls on its own day.`;
      case 'day_passed':
        return `This run was for ${day}. A run is released for calls on its own day only, and that day has passed.`;
      case 'rider_not_ready':
        return 'The rider is not ready yet: what is missing is listed under the rider.';
    }
  },
} as const;

/**
 * What the dialog that adds parcels to a saved draft says under a parcel the API refused as changed since it was chosen (Batch 12, finding F): it is no longer chosen, and the officer looks, then chooses it
 * again. Drafts for the Product Owner.
 */
export const ADD_PARCELS_WORDS = {
  changed: 'Changed since you chose it. Look at it, then choose it again',
} as const;

export const RUN_COPY: readonly CopyRule[] = [
  // The reads.
  { operation: 'getDeliveryRun', text: 'This delivery run could not be loaded.' },
  { operation: 'getDeliveryRun', code: 'NOT_FOUND', text: 'This delivery run could not be found.' },
  { operation: 'getDeliveryRun', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'listRiderReadiness', text: 'The riders’ check-ins could not be loaded.' },
  {
    operation: 'listReasonDefinitions',
    context: 'run-removal',
    text: 'The reasons for taking a parcel off a run could not be loaded, so a parcel cannot be taken off yet. Try again.',
  },
  {
    operation: 'listReasonDefinitions',
    context: 'run-cancellation',
    text: 'The reasons for cancelling a run could not be loaded, so the run cannot be cancelled yet. Try again.',
  },
  {
    operation: 'listReadyPool',
    context: 'run-add',
    text: 'The parcels that could be added could not be loaded. Try again.',
  },

  // The order of the stops.
  {
    operation: 'setDeliveryStopOrder',
    text: 'The order could not be saved. Nothing was changed: read the run again.',
  },
  { operation: 'setDeliveryStopOrder', code: 'STATE_CONFLICT', text: CHANGED },
  ...ruled(
    'setDeliveryStopOrder',
    'incomplete',
    'The order left a parcel out. Read the run again and order every parcel.',
  ),
  ...ruled(
    'setDeliveryStopOrder',
    'not_on_run',
    'A parcel in the order is not on this run any more. Read the run again.',
  ),

  // Adding parcels.
  {
    operation: 'addDeliveryStops',
    text: 'The parcels could not be added. Nothing was added: try again.',
  },
  { operation: 'addDeliveryStops', code: 'STATE_CONFLICT', text: CHANGED },
  // A parcel changed after the officer chose it (Batch 12, finding F): the whole addition is refused by the rule the API declares, as nothing added, with the way forward. The parcels are marked in the dialog.
  ...ruled(
    'addDeliveryStops',
    'parcel_changed',
    'A parcel changed after you chose it, so nothing was added. The parcels that changed are marked: look at them, then choose them again.',
  ),
  {
    operation: 'addDeliveryStops',
    code: 'ORDER_NOT_COMMERCIALLY_CLEARED',
    text: 'A parcel is not paid for or reserved yet, so nothing was added. Choose other parcels.',
  },
  {
    operation: 'addDeliveryStops',
    code: 'REASON_REQUIRED',
    text: 'A higher-priority parcel of the same zone is left behind. Say why before adding these.',
  },
  {
    operation: 'addDeliveryStops',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'This run’s day has passed, so it takes no more parcels.',
  },
  {
    operation: 'addDeliveryStops',
    code: 'VALIDATION_FAILED',
    text: 'Some parcels could not be added: each one is marked below. Nothing was added.',
  },

  // Taking a parcel off.
  {
    operation: 'removeDeliveryStop',
    text: 'The parcels could not be taken off. Nothing was changed: try again.',
  },
  { operation: 'removeDeliveryStop', code: 'STATE_CONFLICT', text: CHANGED },
  {
    operation: 'removeDeliveryStop',
    code: 'REASON_NOT_ACTIVE',
    text: 'That reason can no longer be used. Choose another.',
  },
  {
    operation: 'removeDeliveryStop',
    code: 'REASON_REQUIRED',
    text: 'This reason needs a note. Write what happened.',
  },
  {
    operation: 'removeDeliveryStop',
    code: 'VALIDATION_FAILED',
    text: 'A parcel you chose is not on the run any more, or was named twice. Check the list and choose again.',
  },

  // Moving parcels to another draft.
  {
    operation: 'transferDeliveryStops',
    text: 'The parcels could not be moved. Neither run was changed: try again.',
  },
  {
    operation: 'transferDeliveryStops',
    code: 'STATE_CONFLICT',
    text: 'One of the two runs changed after you read it, or has left the hub. Neither run was changed: read them again.',
  },
  {
    operation: 'transferDeliveryStops',
    code: 'ORDER_NOT_COMMERCIALLY_CLEARED',
    text: 'A parcel cannot join the other run: it is not paid for or reserved. Neither run was changed.',
  },
  {
    operation: 'transferDeliveryStops',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'The other run’s day has passed. Neither run was changed.',
  },
  {
    operation: 'transferDeliveryStops',
    code: 'VALIDATION_FAILED',
    text: 'A parcel cannot join the other run, or the other run cannot take it. Neither run was changed.',
  },

  // Cancelling and reopening.
  {
    operation: 'cancelDeliveryRun',
    text: 'The run could not be cancelled. Nothing was changed: try again.',
  },
  { operation: 'cancelDeliveryRun', code: 'STATE_CONFLICT', text: CHANGED },
  ...ruled(
    'cancelDeliveryRun',
    'received',
    'This load has been received. A received load is recalled, not cancelled.',
  ),
  ...ruled('cancelDeliveryRun', 'not_draft', NOT_A_DRAFT),
  {
    operation: 'cancelDeliveryRun',
    code: 'REASON_NOT_ACTIVE',
    text: 'That reason can no longer be used. Choose another.',
  },
  {
    operation: 'cancelDeliveryRun',
    code: 'REASON_REQUIRED',
    text: 'This reason needs a note. Write what happened.',
  },
  ...ruled(
    'cancelDeliveryRun',
    'parcels_not_accounted_for',
    'Every parcel of an approved load must be accounted for with the reference of the hub’s count. Check the list below.',
  ),
  {
    operation: 'cancelDeliveryRun',
    code: 'VALIDATION_FAILED',
    text: 'A reference was not accepted: each is marked below. The run was not cancelled.',
  },
  {
    operation: 'reopenDeliveryRun',
    text: 'The run could not be reopened. Nothing was changed: try again.',
  },
  { operation: 'reopenDeliveryRun', code: 'STATE_CONFLICT', text: CHANGED },
  { operation: 'reopenDeliveryRun', code: 'REASON_REQUIRED', text: 'Say why the run is reopened.' },
  {
    operation: 'reopenDeliveryRun',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'A day that has passed, or whose work has ended, cannot be reopened. A run keeps its day.',
  },

  // The rider and the release.
  {
    operation: 'assignDeliveryRider',
    text: 'The rider could not be assigned. Nothing was changed: try again.',
  },
  { operation: 'assignDeliveryRider', code: 'STATE_CONFLICT', text: CHANGED },
  {
    operation: 'assignDeliveryRider',
    code: 'RIDER_UNAVAILABLE',
    text: 'This rider cannot take the run: not active at this hub, or not ready for a run already released. Choose another rider.',
  },
  {
    operation: 'assignDeliveryRider',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'This rider has no motorcycle that can be used today. Choose another rider, or check the motorcycle first.',
  },
  {
    operation: 'releaseDeliveryRunForConfirmation',
    text: 'The run could not be released. Nothing was sent to anyone: try again.',
  },
  { operation: 'releaseDeliveryRunForConfirmation', code: 'STATE_CONFLICT', text: CHANGED },
  ...ruled(
    'releaseDeliveryRunForConfirmation',
    'no_rider',
    'Assign a rider before the run is released.',
  ),
  ...ruled(
    'releaseDeliveryRunForConfirmation',
    'not_service_day',
    'A run is released on its own day only.',
  ),
  ...ruled(
    'releaseDeliveryRunForConfirmation',
    'no_eligible_work',
    'The run has no parcel to call about.',
  ),
  {
    operation: 'releaseDeliveryRunForConfirmation',
    code: 'RIDER_UNAVAILABLE',
    text: 'The rider is not ready: what is missing is listed below. Nothing was released.',
  },
  {
    operation: 'releaseDeliveryRunForConfirmation',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'The rider’s motorcycle cannot be used today: what is missing is listed below. Nothing was released.',
  },

  // The rider's check-in and the motorcycle.
  {
    operation: 'recordRiderReadiness',
    text: 'The check-in could not be recorded. Nothing was changed: try again.',
  },
  ...ruled(
    'recordRiderReadiness',
    'motorcycle_held',
    'That motorcycle is held by another rider. A motorcycle is held by one rider at a time.',
  ),
  {
    operation: 'recordRiderReadiness',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'Giving a rider a different motorcycle needs more authority than your account has.',
  },
  {
    operation: 'recordRiderReadiness',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'That motorcycle has a report open and cannot be given out.',
  },
  {
    operation: 'recordRiderReadiness',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'A check-in is for today only.',
  },
  {
    operation: 'recordRiderReadiness',
    code: 'VALIDATION_FAILED',
    text: 'The check-in was not accepted. Check the fields marked below.',
  },
  {
    operation: 'reportMotorcycleIssue',
    text: 'The report could not be recorded. Nothing was changed: try again.',
  },
  {
    operation: 'reportMotorcycleIssue',
    code: 'VALIDATION_FAILED',
    text: 'The report was not accepted. Check the fields marked below.',
  },
  {
    operation: 'clearMotorcycleForService',
    text: 'The motorcycle could not be cleared. Nothing was changed: try again.',
  },
  {
    operation: 'clearMotorcycleForService',
    code: 'STATE_CONFLICT',
    text: 'This report was cleared already, or changed after you read it. Read the reports again.',
  },

  // The approval of the load.
  {
    operation: 'approveDeliveryRunLoad',
    text: 'The load could not be approved. Nothing was approved: read the run again.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'DISPATCH_NOT_CLEARED',
    text: 'The load was not approved: some parcels are not cleared. Every check that failed is listed below.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'ORDER_NOT_COMMERCIALLY_CLEARED',
    text: 'The load was not approved: a parcel is not paid for or reserved. Every check that failed is listed below.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'RIDER_UNAVAILABLE',
    text: 'The load was not approved: the rider is not ready. Every check that failed is listed below.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'The load was not approved: the motorcycle cannot be used today. Every check that failed is listed below.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'The load was not approved: the day of this run has ended.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'SETTING_MISSING',
    text: 'The load was not approved: the hub’s day end is not set. Ask for it to be set.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'MANIFEST_EMPTY',
    text: 'The load was not approved: the run has no parcel.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'VALIDATION_FAILED',
    text: 'The load was not approved: a parcel carried with a reason is not one that may be carried. Every check that failed is listed below.',
  },
  {
    operation: 'approveDeliveryRunLoad',
    code: 'STATE_CONFLICT',
    text: 'The run is not as you were shown it, or another approval is live. Nothing was approved: read the run again and check each parcel.',
  },
  ...ruled(
    'approveDeliveryRunLoad',
    'facts_changed',
    'What you were shown changed before the approval was asked for. Nothing was approved: read the run again and check each parcel.',
  ),
  ...ruled(
    'approveDeliveryRunLoad',
    'approval_replaced',
    'Another approval is live for this run. Read the run again.',
  ),
  {
    operation: 'approveDeliveryRunLoad',
    code: 'REASON_REQUIRED',
    text: 'A parcel carried without the rider’s call needs its own reason.',
  },
  {
    operation: 'withdrawDeliveryRunApproval',
    text: 'The approval could not be withdrawn. Nothing was changed: try again.',
  },
  {
    operation: 'withdrawDeliveryRunApproval',
    code: 'STATE_CONFLICT',
    text: 'There is no live approval to withdraw, or the run changed after you read it. Read the run again.',
  },
  {
    operation: 'withdrawDeliveryRunApproval',
    code: 'REASON_REQUIRED',
    text: 'Say why the approval is withdrawn.',
  },

  // The receipt, the reports against the load and the recall.
  {
    operation: 'recordDeliveryRunLoadReceipt',
    text: 'The receipt could not be recorded. Nothing was recorded: read the run again to see whether one stands.',
  },
  {
    operation: 'recordDeliveryRunLoadReceipt',
    code: 'STATE_CONFLICT',
    text: 'The run is not as you read it. Read it again: a receipt may stand already.',
  },
  {
    operation: 'recordDeliveryRunLoadReceipt',
    code: 'DISPATCH_NOT_CLEARED',
    text: 'The receipt was not recorded: what was approved no longer holds. Every check that failed is listed below.',
  },
  {
    operation: 'recordDeliveryRunLoadReceipt',
    code: 'RIDER_UNAVAILABLE',
    text: 'The receipt was not recorded: the rider cannot receive the load now. The rider’s own handset is the way.',
  },
  {
    operation: 'recordDeliveryRunLoadReceipt',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'The receipt was not recorded: the motorcycle cannot be used today.',
  },
  {
    operation: 'recordDeliveryRunLoadReceipt',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'The receipt was not recorded: the day of this run has ended.',
  },
  {
    operation: 'recordDeliveryRunLoadReceipt',
    code: 'VALIDATION_FAILED',
    text: 'The receipt was not accepted. Check what you recorded of the rider’s word.',
  },
  {
    operation: 'resolveLoadDiscrepancy',
    text: 'The report could not be closed. Nothing was changed: try again.',
  },
  {
    operation: 'resolveLoadDiscrepancy',
    code: 'STATE_CONFLICT',
    text: 'This report was closed already, or the run changed. Read the run again.',
  },
  ...ruled(
    'resolveLoadDiscrepancy',
    'verification_reference_required',
    'A parcel reported missing needs the reference of the check that found it.',
  ),
  ...ruled(
    'resolveLoadDiscrepancy',
    'identified_is_in_the_load',
    'That order is one of this run’s own parcels, so it is not the parcel that was not expected.',
  ),
  {
    operation: 'resolveLoadDiscrepancy',
    code: 'VALIDATION_FAILED',
    text: 'The resolution was not accepted. Check the fields marked below.',
  },
  {
    operation: 'recallDeliveryRunLoad',
    text: 'The recall could not be recorded. Read the run again to see what was verified.',
  },
  {
    operation: 'recallDeliveryRunLoad',
    code: 'STATE_CONFLICT',
    text: 'The run changed after you read it: it may have started, or another officer may have recorded a parcel. Read the run again.',
  },
  ...ruled(
    'recallDeliveryRunLoad',
    'not_dispatched',
    'The load has not been received, or the run has started. A recall is possible before the start only.',
  ),
  ...ruled('recallDeliveryRunLoad', 'no_receipt', 'There is no receipt to recall.'),
  {
    operation: 'recallDeliveryRunLoad',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'Holding a parcel as not recovered needs more authority than your account has.',
  },
  {
    operation: 'recallDeliveryRunLoad',
    code: 'VALIDATION_FAILED',
    text: 'A reference was not accepted. Check the fields marked below.',
  },

  // The same note rule as everywhere else.
  { operation: 'resolveLoadDiscrepancy', code: 'REASON_REQUIRED', text: NOTE_REFUSED },
];
