import type { CopyRule } from './problem-copy';

/**
 * The words of the manifest screens (S1.25), keyed by operation, context and code like the rest of the table, and proposed for the Product Owner
 * to review with the composed screens. Each refused act names its own permission key and never a role (ops-portal.md section 7); a refusal that
 * states a rule says the rule and what to do next, because a refusal shown as a dead end misrepresents the policy. **A refusal that declares a
 * `details.rule` is worded by it** (`problemOf` reads the rule as the context when the page gave none): `service_date_passed` and
 * `request_not_confirmed` of the dispatch are two different things to do next. No wording names a count of the hub's, a price or a role.
 */
const OTHER_HUB = 'This pickup run belongs to a hub your account does not work in.';
const NOT_FOUND = 'This pickup run could not be found.';
const CHANGED =
  'This pickup run changed after you opened it: someone else may have acted on it. Reload it to see where it stands.';
const NOTE_NEEDED = 'Write a note saying why.';
/** A note the ledger would not keep: the field says what to change, and the words of the note are never repeated. */
const NOTE_REFUSED = 'Check the note marked below: it was not accepted as written.';
const OTHER_HUB_STOP = 'This stop belongs to a hub your account does not work in.';
const OTHER_HUB_HANDOVER = 'This custody handover belongs to a hub your account does not work in.';
/** The refusal of an officer's close in the hub's name for want of its key, in the words of `capability-words.ts`. */
const CLOSE_REFUSED =
  'Your account can’t close a run in the hub’s name. Ask an administrator for access.';

const count = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/**
 * What the page of a draft pickup run says when requests are added to it and when a stop is taken off it (SLICE-002, R14; `AC-SLICE-002-30`, `-31`): drafts for the Product Owner, in plain words. **A rule is
 * said where the choice is made** (before the act) **and the news says only what the answer shows**: an addition says the requests were added and, for a draft with a rider, that they are committed to it, which the
 * answer shows by naming the rider; a removal says the stop was taken off and kept, and tells what became of its request only from a read of the request. Nothing is said of telling the rider (the Rider app's, SLICE-016),
 * of a price, of a role or of a key.
 */
export const STOPS_WORDS = {
  /** In the facts of the run, after its stops: "3 stops, 1 taken off". */
  taken: (taken: number): string => `${String(taken)} taken off`,
  add: {
    title: 'Add requests',
    pool: (hub: string): string =>
      `These are the confirmed pickups of ${hub} that no pickup run holds. A pickup whose late booking waits for an Ops decision is not in it. Your choice is kept as you move between pages.`,
    room: (held: number, most: number): string =>
      `This pickup run holds ${String(held)} of at most ${String(most)} requests, so ${String(most - held)} more can be added.`,
    full: (most: number): string =>
      `This pickup run holds ${String(most)} requests, the most a pickup run takes. Use another pickup run for the rest.`,
    pastDay:
      'The day of this pickup run has passed, so no request can be added to it. Take stops off it, or cancel it and plan its requests again for a day that has not passed.',
    ordering:
      'The stops are being put in a new order. Save or discard that order before you add requests.',
    chooseSome: 'Choose at least one request from the pool.',
    listLabel: 'The requests to add, in order',
    noneChosen: 'No request is chosen yet.',
    chosen: (n: number): string =>
      `${count(n, 'request', 'requests')} chosen. ${n === 1 ? 'It follows' : 'They follow'} the last stop${n === 1 ? '' : ', in this order'}.`,
    emptyList: 'Choose requests from the pool to add them.',
    withRider:
      'This pickup run has a rider, so each request you add is committed to that rider, as the rest of the run is: the vendor can no longer cancel it themselves.',
    button: 'Add to the pickup run',
    checkRun: 'Check the pickup run',
    reloadRun: 'Reload the pickup run',
    onTheRun: 'Already on this pickup run.',
    removeOnTheRun: 'Take out the requests marked as already on this pickup run, then add.',
    capacity: (most: number): string =>
      `A pickup run holds at most ${String(most)} requests, and this choice would take it over. Take some out of the choice.`,
    truncated: (shown: number): string =>
      `Only the first ${String(shown)} refusals are shown. Put those right and add again to see any others.`,
    laterDay: 'Promised for a later day than this run’s',
    choiceFull: (room: number): string =>
      `This pickup run has room for ${String(room)} more, and that many are chosen. Use another pickup run for the rest.`,
    refreshWaits: 'Refresh waits until the requests are added.',
    noReasons:
      'No carry-over reason is configured yet, so a pickup from an earlier day cannot be added to this pickup run. The reasons are added to the reason catalogue by an administrator of the settings.',
    added: (n: number, committed: boolean): string =>
      `${n === 1 ? '1 request is' : `${String(n)} requests are`} added after the last stop.${
        committed
          ? ` ${n === 1 ? 'It is' : 'They are'} committed to the rider of this pickup run.`
          : ''
      }`,
  },
  remove: {
    button: 'Take off',
    label: (sequence: number, code: string | undefined): string =>
      `Take off stop ${String(sequence)}${code === undefined ? '' : `, ${code}`}`,
    title: (sequence: number): string => `Take stop ${String(sequence)} off the pickup run?`,
    consequence: (withRider: boolean): string =>
      `The stop stays in the history of this pickup run, marked as taken off, with your note. Its request, if it is still confirmed, goes back to the pool${withRider ? ' and is no longer committed to the rider' : ''}. A request cancelled in the meantime stays cancelled.`,
    noteLabel: 'Why it is taken off',
    noteHelp: 'One line, kept with the stop. Leave out phone numbers and email addresses.',
    confirm: 'Take the stop off',
    /** From the answer alone: the stop was taken off and is kept. */
    done: (sequence: number, code: string | undefined): string =>
      `Stop ${String(sequence)}${code === undefined ? '' : ` (${code})`} is taken off the pickup run. It stays in the history of the run, with your note.`,
    /**
     * From a read of the request after the act: it is still confirmed, and taking the stop off released it (and, when the run has a rider and the read says so, no rider is committed to it). **What the read cannot
     * prove it does not say**: the request carries no flag of being on a run, so whether another officer's draft has taken it again since is shown by the pool below and never told here (Batch 13, C1).
     */
    released: (uncommitted: boolean): string =>
      uncommitted
        ? 'The request is still confirmed, and taking the stop off released it: no rider is committed to it. The pool below shows whether another run holds it now.'
        : 'The request is still confirmed, and taking the stop off released it. The pool below shows whether another run holds it now.',
    /** From a read of the request after the act: cancelled meanwhile. */
    cancelled:
      'The request was cancelled in the meantime, so it keeps its status and the charge decision made when it was cancelled, and it does not go back to the pool.',
  },
} as const;

export const MANIFEST_COPY: readonly CopyRule[] = [
  // The reads.
  { operation: 'listPickupManifests', text: 'The pickup runs could not be loaded.' },
  // A filter the server refuses (`state`, `service_date`; the screen sends only values the contract accepts, so this is a contract that moved).
  {
    operation: 'listPickupManifests',
    code: 'VALIDATION_FAILED',
    text: 'That filter was not accepted. Choose a state and a whole date.',
  },
  // A page of the list the server will not open (its `page_token` is refused): not a filter, and not worth asking for again.
  {
    operation: 'listPickupManifests',
    context: 'cursor',
    code: 'VALIDATION_FAILED',
    text: 'That page of the pickup runs could not be opened: its place in the list was not accepted. Go back to the first page to start again.',
  },
  { operation: 'getPickupManifest', text: 'This pickup run could not be loaded.' },
  { operation: 'getPickupManifest', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'getPickupManifest', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'getPickupStop', text: 'This stop could not be loaded.' },
  { operation: 'getPickupStop', code: 'NOT_FOUND', text: 'This stop could not be found.' },
  { operation: 'getPickupStop', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB_STOP },
  {
    operation: 'getPickupRequest',
    context: 'stop',
    text: 'The pickups behind some stops could not be loaded, so those stops are named by their place in the order.',
  },
  {
    operation: 'listPickupRequests',
    context: 'pool',
    text: 'The pool of confirmed pickups could not be loaded.',
  },
  {
    operation: 'listPickupRequests',
    context: 'pool',
    code: 'VALIDATION_FAILED',
    text: 'That page of the pool could not be opened: its place in the pool was not accepted. Go back to the first page to start again.',
  },
  {
    operation: 'listReasonDefinitions',
    context: 'carryover',
    text: 'The carry-over reasons could not be loaded.',
  },
  {
    operation: 'listReasonDefinitions',
    context: 'stop-skip',
    text: 'The reasons for skipping a stop could not be loaded.',
  },
  { operation: 'listRiders', context: 'rider-picker', text: 'The riders could not be searched.' },
  {
    operation: 'listRiders',
    context: 'rider-picker',
    code: 'VALIDATION_FAILED',
    text: 'That search was not accepted. Use at most 128 characters.',
  },
  { operation: 'getRider', context: 'manifest', text: 'The rider could not be loaded.' },
  {
    operation: 'listRunCustodyHandovers',
    text: 'The custody handover of this run could not be loaded.',
  },
  { operation: 'getRunCustodyHandover', text: 'The custody handover could not be loaded.' },
  {
    operation: 'getRunCustodyHandover',
    code: 'HUB_SCOPE_VIOLATION',
    text: OTHER_HUB_HANDOVER,
  },

  // Making a manifest.
  { operation: 'createPickupManifest', text: 'The pickup run was not created.' },
  {
    operation: 'createPickupManifest',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t make a pickup run. Ask an administrator for access.',
  },
  {
    operation: 'createPickupManifest',
    code: 'ALREADY_MANIFESTED',
    text: 'A request you chose is already on a pickup run, so nothing was created. The requests marked below are not available: refresh the pool and choose again.',
  },
  {
    operation: 'createPickupManifest',
    code: 'VALIDATION_FAILED',
    text: 'Some of what was entered was not accepted, so nothing was created. Check the day and the requests marked below.',
  },
  {
    operation: 'createPickupManifest',
    code: 'REASON_REQUIRED',
    text: 'A request carried over from an earlier day needs a reason, and a note where the reason asks for one. Check the requests marked below.',
  },
  {
    operation: 'createPickupManifest',
    code: 'REASON_NOT_ACTIVE',
    text: 'A carry-over reason you chose can no longer be used. Choose another for the requests marked below.',
  },
  {
    operation: 'createPickupManifest',
    context: 'unknown-outcome',
    text: 'We could not confirm whether the pickup run was created. Try again: the same pickup run is sent again safely and is not made twice.',
  },

  // Ordering the stops.
  { operation: 'setManifestStopOrder', text: 'The order was not saved.' },
  {
    operation: 'setManifestStopOrder',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t order the stops. Ask an administrator for access.',
  },
  { operation: 'setManifestStopOrder', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'setManifestStopOrder', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'setManifestStopOrder',
    code: 'STATE_CONFLICT',
    text: 'The stops cannot be ordered now: the pickup run was dispatched, or a request on it was cancelled or the pickup run changed after you opened it. Reload it to see where it stands.',
  },
  {
    operation: 'setManifestStopOrder',
    code: 'VALIDATION_FAILED',
    text: 'That order was not accepted: a stop that is no longer to be worked keeps its place, and every stop is listed once. Reload the pickup run and arrange the stops again.',
  },

  // Adding requests to a draft (SLICE-002, R14; AC-SLICE-002-30). A refused list adds nothing, and what the officer chose is kept.
  {
    operation: 'addPickupStops',
    text: 'The requests were not added. Nothing was changed: try again.',
  },
  {
    operation: 'addPickupStops',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t add requests to a pickup run. Ask an administrator for access.',
  },
  { operation: 'addPickupStops', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'addPickupStops', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'addPickupStops',
    code: 'STATE_CONFLICT',
    text: 'Nothing was added: the pickup run changed after you opened it, or it is no longer a draft. Reload it to see where it stands. Your choice is kept.',
  },
  {
    operation: 'addPickupStops',
    context: 'past_day',
    code: 'STATE_CONFLICT',
    text: 'The day of this pickup run has passed, so no request can be added to it and nothing was added. Take stops off it, or cancel it and plan its requests again for a day that has not passed.',
  },
  {
    operation: 'addPickupStops',
    code: 'ALREADY_MANIFESTED',
    text: 'A request you chose is already on a pickup run, so none was added. The requests marked below are not available: refresh the pool and choose again.',
  },
  {
    operation: 'addPickupStops',
    code: 'VALIDATION_FAILED',
    text: 'Some of what you chose was not accepted, so none was added. Each request that was refused is marked below, and the rest of your choice is kept.',
  },
  {
    operation: 'addPickupStops',
    code: 'REASON_REQUIRED',
    text: 'A request carried over from an earlier day needs a reason, and a note where the reason asks for one, so none was added. Check the requests marked below.',
  },
  {
    operation: 'addPickupStops',
    code: 'REASON_NOT_ACTIVE',
    text: 'A carry-over reason you chose can no longer be used, so none was added. Choose another for the requests marked below.',
  },
  {
    operation: 'addPickupStops',
    context: 'unknown-outcome',
    text: 'We could not confirm whether the requests were added. Try again: the same list is sent again safely and is not added twice.',
  },

  // Taking a stop off a draft (SLICE-002, R14; AC-SLICE-002-31). The stop stays as history, with the note.
  { operation: 'removePickupStop', text: 'The stop was not taken off.' },
  {
    operation: 'removePickupStop',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t take a stop off a pickup run. Ask an administrator for access.',
  },
  { operation: 'removePickupStop', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'removePickupStop', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'removePickupStop',
    code: 'STATE_CONFLICT',
    text: 'The stop was not taken off: the pickup run changed after you opened it, or the stop was resolved meanwhile (a request on it may have been cancelled). Reload the pickup run to see where it stands.',
  },
  { operation: 'removePickupStop', code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  {
    operation: 'removePickupStop',
    code: 'VALIDATION_FAILED',
    text: 'The stop was not taken off: the note was not accepted, or the stop is no longer on this pickup run. Check the note, and reload the pickup run if it is fine.',
  },

  // Assigning a rider.
  { operation: 'assignRider', text: 'The rider was not assigned.' },
  {
    operation: 'assignRider',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t assign a rider. Ask an administrator for access.',
  },
  { operation: 'assignRider', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'assignRider', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'assignRider',
    code: 'RIDER_UNAVAILABLE',
    text: 'This rider cannot be given the pickup run: they are not active, or they belong to another hub. Choose another rider.',
  },
  {
    operation: 'assignRider',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'This rider has no serviceable motorcycle. Choose another rider.',
  },
  {
    operation: 'assignRider',
    code: 'STATE_CONFLICT',
    text: 'A rider can be assigned to a draft only: this pickup run was dispatched or cancelled, or it changed after you opened it. Reload it to see where it stands.',
  },
  { operation: 'assignRider', code: 'VALIDATION_FAILED', text: 'Choose a rider from the list.' },

  // Dispatching.
  { operation: 'dispatchManifest', text: 'The pickup run was not dispatched.' },
  {
    operation: 'dispatchManifest',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t dispatch a pickup run. Ask an administrator for access.',
  },
  { operation: 'dispatchManifest', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'dispatchManifest', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'dispatchManifest', code: 'STATE_CONFLICT', text: CHANGED },
  {
    operation: 'dispatchManifest',
    context: 'service_date_passed',
    code: 'STATE_CONFLICT',
    text: 'The day of this run has passed, so it is never sent out. Nothing was sent. Cancel the pickup run, then plan its requests again for a day that has not passed, each carried over with a reason.',
  },
  {
    operation: 'dispatchManifest',
    context: 'request_not_confirmed',
    code: 'STATE_CONFLICT',
    text: 'A pickup on this pickup run is no longer confirmed, so nothing was sent and the pickup run is still a draft. A cancelled pickup is never sent to a rider. The stops concerned are marked on the page: reload the pickup run to see them.',
  },
  {
    operation: 'dispatchManifest',
    code: 'MANIFEST_EMPTY',
    text: 'Nothing is left to be worked on this pickup run, so there is nothing to send. Cancel it, or plan its requests again.',
  },
  {
    operation: 'dispatchManifest',
    code: 'RIDER_UNAVAILABLE',
    text: 'The pickup run has no rider, or its rider is no longer active or no longer belongs to this hub. Assign a rider and dispatch again.',
  },
  {
    operation: 'dispatchManifest',
    code: 'NO_SERVICEABLE_MOTORCYCLE',
    text: 'The rider has no serviceable motorcycle. Assign another rider.',
  },

  // Cancelling the manifest.
  { operation: 'cancelPickupManifest', text: 'The pickup run was not cancelled.' },
  {
    operation: 'cancelPickupManifest',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t cancel a pickup run. Ask an administrator for access.',
  },
  { operation: 'cancelPickupManifest', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'cancelPickupManifest', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'cancelPickupManifest',
    code: 'RUN_ALREADY_STARTED',
    text: 'This run has started, so the pickup run cannot be cancelled. From here the way out is to skip a stop, or to hand custody over.',
  },
  {
    operation: 'cancelPickupManifest',
    code: 'STATE_CONFLICT',
    text: 'This pickup run can no longer be cancelled: it is already cancelled or completed, or it changed after you opened it. Reload it to see where it stands.',
  },
  { operation: 'cancelPickupManifest', code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  { operation: 'cancelPickupManifest', code: 'VALIDATION_FAILED', text: NOTE_REFUSED },

  // Skipping a stop.
  { operation: 'skipPickupStop', text: 'The stop was not skipped.' },
  {
    operation: 'skipPickupStop',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t skip a stop. Ask an administrator for access.',
  },
  { operation: 'skipPickupStop', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB_STOP },
  { operation: 'skipPickupStop', code: 'NOT_FOUND', text: 'This stop could not be found.' },
  {
    operation: 'skipPickupStop',
    code: 'STATE_CONFLICT',
    text: 'This stop can no longer be skipped: it was collected, failed or skipped already, or it changed after you opened it. Reload it to see where it stands.',
  },
  // A stop whose parcels the rider has counted (S1.26): told as that, because "reload it" would send the officer back to what cannot change.
  {
    operation: 'skipPickupStop',
    context: 'collection_recorded',
    code: 'STATE_CONFLICT',
    text: 'The rider has already counted the parcels at this stop, so it is not skipped. Nothing was changed: the handshake closes the stop.',
  },
  {
    operation: 'skipPickupStop',
    code: 'REASON_REQUIRED',
    text: 'Something this skip needs is missing: a reason, or the note the reason asks for.',
  },
  {
    operation: 'skipPickupStop',
    code: 'REASON_NOT_ACTIVE',
    text: 'That reason can no longer be used to skip a stop. Choose another.',
  },
  { operation: 'skipPickupStop', code: 'VALIDATION_FAILED', text: NOTE_REFUSED },

  // Returning the request of a skipped stop to the pool (SLICE-001, Stage 5, item 5; D-CL5). Drafted with the build, 10 December 2026, for the Product Owner's approval.
  { operation: 'returnPickupStopToPool', text: 'The request was not returned to the pool.' },
  {
    operation: 'returnPickupStopToPool',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t return a request to the pool. Ask an administrator for access.',
  },
  { operation: 'returnPickupStopToPool', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB_STOP },
  { operation: 'returnPickupStopToPool', code: 'NOT_FOUND', text: 'This stop could not be found.' },
  { operation: 'returnPickupStopToPool', code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  { operation: 'returnPickupStopToPool', code: 'VALIDATION_FAILED', text: NOTE_REFUSED },
  {
    operation: 'returnPickupStopToPool',
    code: 'STATE_CONFLICT',
    text: 'The request was not returned: the stop changed after you opened it. Reload it to see where it stands.',
  },
  {
    operation: 'returnPickupStopToPool',
    context: 'stale',
    code: 'STATE_CONFLICT',
    text: 'The stop changed after you opened it, so the request was not returned. Reload it to see where it stands.',
  },
  {
    operation: 'returnPickupStopToPool',
    context: 'not_skipped',
    code: 'STATE_CONFLICT',
    text: 'This stop was not skipped, so its request cannot be returned to the pool.',
  },
  {
    operation: 'returnPickupStopToPool',
    context: 'not_run_cut_short',
    code: 'STATE_CONFLICT',
    text: 'This stop was skipped for another reason than the run being cut short. Its request is rescheduled or cancelled, not returned to the pool.',
  },
  {
    operation: 'returnPickupStopToPool',
    context: 'already_released',
    code: 'STATE_CONFLICT',
    text: 'This request is no longer held by this stop: it was returned to the pool already, or its run was cancelled.',
  },
  {
    operation: 'returnPickupStopToPool',
    context: 'request_not_confirmed',
    code: 'STATE_CONFLICT',
    text: 'The pickup request was cancelled, so it does not go back to the pool.',
  },
  {
    operation: 'returnPickupStopToPool',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This request clashed with an earlier attempt. Reload the stop before you try again.',
  },

  // The custody handover, Ops's side.
  { operation: 'initiateRunCustodyHandover', text: 'The handover was not opened.' },
  {
    operation: 'initiateRunCustodyHandover',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t open a custody handover. Ask an administrator for access.',
  },
  { operation: 'initiateRunCustodyHandover', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'initiateRunCustodyHandover', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'initiateRunCustodyHandover',
    code: 'STATE_CONFLICT',
    text: 'A handover cannot be opened now: the run is not in progress, one is already waiting, custody is already with the hub, or the pickup run changed after you opened it. Reload it to see where it stands.',
  },
  {
    operation: 'initiateRunCustodyHandover',
    code: 'RIDER_UNAVAILABLE',
    text: 'That rider cannot take custody: they are not active, they belong to another hub, or they hold it already. Choose another rider.',
  },
  {
    operation: 'initiateRunCustodyHandover',
    code: 'VALIDATION_FAILED',
    text: 'The destination was not accepted. Name one other rider, or this hub, and not both.',
  },
  { operation: 'initiateRunCustodyHandover', code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  // The rules a refused handover declares (`details.rule`): each is a different thing to do next, so none is told as "it changed, reload".
  {
    operation: 'initiateRunCustodyHandover',
    context: 'run_not_in_progress',
    code: 'STATE_CONFLICT',
    text: 'The run is not in progress, so custody cannot be handed over. A run that has not started, or is over, has nothing to hand over. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'initiateRunCustodyHandover',
    context: 'custody_handover_pending',
    code: 'STATE_CONFLICT',
    text: 'A handover of this run is already waiting, and only one can wait at a time. Reload the pickup run to see it, then accept it or mark it as failed.',
  },
  {
    operation: 'initiateRunCustodyHandover',
    context: 'custody_with_hub',
    code: 'STATE_CONFLICT',
    text: 'The hub already holds custody of this run, so there is no rider to hand it on from.',
  },
  { operation: 'acceptRunCustodyHandover', text: 'The handover was not accepted.' },
  {
    operation: 'acceptRunCustodyHandover',
    context: 'run_not_in_progress',
    code: 'STATE_CONFLICT',
    text: 'The run is not in progress any more, so there is nothing to accept. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'acceptRunCustodyHandover',
    context: 'no_custody_handover_pending',
    code: 'STATE_CONFLICT',
    text: 'No handover is waiting on this run: it was accepted or marked as failed already. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'failRunCustodyHandover',
    context: 'run_not_in_progress',
    code: 'STATE_CONFLICT',
    text: 'The run is not in progress any more, so there is nothing to mark as failed. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'failRunCustodyHandover',
    context: 'no_custody_handover_pending',
    code: 'STATE_CONFLICT',
    text: 'No handover is waiting on this run: it was accepted or marked as failed already. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'acceptRunCustodyHandover',
    code: 'PERMISSION_DENIED',
    text: 'Ops accepts only a handover to the hub, and only an account that can accept a custody handover can. A handover to a rider is the rider’s to accept.',
  },
  { operation: 'acceptRunCustodyHandover', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'acceptRunCustodyHandover', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'acceptRunCustodyHandover',
    code: 'STATE_CONFLICT',
    text: 'This handover is no longer waiting: it was accepted or marked failed already, or the run changed after you opened it. Reload it to see where it stands.',
  },
  {
    operation: 'acceptRunCustodyHandover',
    code: 'VALIDATION_FAILED',
    text: 'The number of parcels taken was not accepted. Use a whole number, zero or more.',
  },
  { operation: 'failRunCustodyHandover', text: 'The handover was not marked as failed.' },
  {
    operation: 'failRunCustodyHandover',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t mark a custody handover as failed. Ask an administrator for access.',
  },
  { operation: 'failRunCustodyHandover', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'failRunCustodyHandover', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'failRunCustodyHandover',
    code: 'STATE_CONFLICT',
    text: 'This handover is no longer waiting: it was accepted or marked failed already, or the run changed after you opened it. Reload it to see where it stands.',
  },
  { operation: 'failRunCustodyHandover', code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  { operation: 'failRunCustodyHandover', code: 'VALIDATION_FAILED', text: NOTE_REFUSED },
  // An officer's close of a run in the hub's name (SLICE-001 Stage 5, 1c; D-CL2): approved by the Product Owner on 9 December 2026.
  { operation: 'getHubHandoverForm', text: 'What was collected on this run could not be loaded.' },
  {
    operation: 'getHubHandoverForm',
    code: 'PERMISSION_DENIED',
    text: CLOSE_REFUSED,
  },
  { operation: 'getHubHandoverForm', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'getHubHandoverForm', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'recordHubHandover', text: 'The run was not closed.' },
  { operation: 'recordHubHandover', code: 'PERMISSION_DENIED', text: CLOSE_REFUSED },
  { operation: 'recordHubHandover', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'recordHubHandover', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'recordHubHandover', code: 'STATE_CONFLICT', text: CHANGED },
  {
    operation: 'recordHubHandover',
    context: 'run_not_in_progress',
    code: 'STATE_CONFLICT',
    text: 'The run is not in progress any more, so there is nothing to close. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'recordHubHandover',
    context: 'custody_handover_pending',
    code: 'STATE_CONFLICT',
    text: 'A custody handover of this run is waiting. Accept it or mark it as failed first, then close the run.',
  },
  {
    operation: 'recordHubHandover',
    context: 'rider_holds_parcels',
    code: 'STATE_CONFLICT',
    text: 'A rider holds the parcels of this run, so the rider hands them over at the hub. The office closes a run only when the hub holds its parcels.',
  },
  {
    operation: 'recordHubHandover',
    context: 'nothing_to_close',
    code: 'STATE_CONFLICT',
    text: 'Nothing was collected on this run and no custody handover took parcels, so the system closes it. Reload the pickup run to see where it stands.',
  },
  {
    operation: 'recordHubHandover',
    code: 'STOPS_UNRESOLVED',
    text: 'A stop of this run is still to be worked. Each stop is collected, failed or skipped before the run is closed.',
  },
  {
    operation: 'recordHubHandover',
    code: 'REASON_REQUIRED',
    text: 'Choose a reason, and write a note where the reason asks for one.',
  },
  {
    operation: 'recordHubHandover',
    code: 'REASON_NOT_ACTIVE',
    text: 'That reason is no longer offered. Choose another.',
  },
  {
    operation: 'recordHubHandover',
    code: 'VALIDATION_FAILED',
    text: 'Check what is marked below: it was not accepted as sent.',
  },
];
