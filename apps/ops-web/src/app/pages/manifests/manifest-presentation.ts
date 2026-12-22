import type { StatusMap } from '../../../components/ui/status-badge/StatusBadge';
import type { AttributedReason } from '../../../platform/pickup/pickup-shape';
import type {
  CustodyView,
  HandoverState,
  ManifestState,
  RunCloseOutcome,
  StopState,
  StopView,
  SystemSkipReason,
} from '../../../platform/manifest/manifest-shape';
import { MAX_STOPS, SYSTEM_SKIP_REASONS } from '../../../platform/manifest/manifest-shape';
import { STOPS_WORDS } from '../../../platform/problem/manifest-copy';

/**
 * How the manifest screens say things (S1.25): what a state is called, and the sentences a record's facts are told in. The words belong to the
 * screens and not to the server; every mapping is typed over its whole enumeration, so a value the contract adds is a compile error here until
 * someone decides how it reads. A state is told by its words, and the tone supports them and never carries them. Nothing here decides what a
 * person may do: the acts offered follow the record and the held keys, and the server decides.
 */
export const MANIFEST_STATE_MAP: StatusMap<ManifestState> = {
  DRAFT: { tone: 'warning', label: 'Draft' },
  DISPATCHED: { tone: 'info', label: 'Dispatched' },
  IN_PROGRESS: { tone: 'info', label: 'In progress' },
  COMPLETED: { tone: 'success', label: 'Completed' },
  CANCELLED: { tone: 'neutral', label: 'Cancelled' },
};

/** What each state of a manifest means to the officer looking at it, in one sentence: where it stands and what comes next. */
export const MANIFEST_STATE_SENTENCES: Readonly<Record<ManifestState, string>> = {
  // The situation only: what has to happen before a draft is dispatched is said once, in the line under the acts and in the question of the dispatch (the Product Owner, 10 November 2026).
  DRAFT: 'It is a draft. Nothing has been sent to a rider.',
  DISPATCHED:
    'It is dispatched. Its rider can see the stops and starts the run on the run’s day. Until then it can still be cancelled.',
  IN_PROGRESS: 'The run is in progress. A stop is worked by the rider, or skipped by Ops.',
  COMPLETED: 'The run is completed.',
  CANCELLED: 'It was cancelled. Its requests that are still confirmed are back in the pool.',
};

/** A stop is told as its state, and a stop skipped by the system is told as why, because it needs nothing from the officer. */
export type StopStatus =
  StopState | 'SKIPPED_REQUEST_CANCELLED' | 'SKIPPED_MANIFEST_CANCELLED' | 'SKIPPED_STOP_REMOVED';

/** How each of the system's skips is told, as a status. */
const SYSTEM_SKIP_STATUS: Readonly<Record<SystemSkipReason, StopStatus>> = {
  REQUEST_CANCELLED: 'SKIPPED_REQUEST_CANCELLED',
  MANIFEST_CANCELLED: 'SKIPPED_MANIFEST_CANCELLED',
  STOP_REMOVED: 'SKIPPED_STOP_REMOVED',
};

export const STOP_STATUS_MAP: StatusMap<StopStatus> = {
  PENDING: { tone: 'neutral', label: 'To be worked' },
  ARRIVED: { tone: 'info', label: 'Rider arrived' },
  COLLECTED: { tone: 'success', label: 'Collected' },
  PARTIALLY_COLLECTED: { tone: 'warning', label: 'Partly collected' },
  FAILED: { tone: 'danger', label: 'Failed' },
  SKIPPED: { tone: 'neutral', label: 'Skipped' },
  SKIPPED_REQUEST_CANCELLED: { tone: 'neutral', label: 'Cancelled with its request' },
  SKIPPED_MANIFEST_CANCELLED: { tone: 'neutral', label: 'Cancelled with the pickup run' },
  SKIPPED_STOP_REMOVED: { tone: 'neutral', label: 'Taken off the run' },
};

export function isSystemSkip(reason: string): reason is SystemSkipReason {
  return (SYSTEM_SKIP_REASONS as readonly string[]).includes(reason);
}

/** The status a stop is drawn with. A stop skipped because its request was cancelled is a stop that needs nothing, and says so. */
export function stopStatusOf(stop: StopView): StopStatus {
  if (
    stop.state === 'SKIPPED' &&
    stop.skipped !== undefined &&
    isSystemSkip(stop.skipped.reason_code)
  ) {
    return SYSTEM_SKIP_STATUS[stop.skipped.reason_code];
  }
  return stop.state;
}

/** Whether a stop is still to be worked: it has not been collected, failed or skipped. The Ops skip is offered for these, and the server decides. */
export function isToBeWorked(stop: StopView): boolean {
  return stop.state === 'PENDING' || stop.state === 'ARRIVED';
}

/**
 * The close in the hub's name a run waits for (SLICE-001 Stage 5, 1c; D-CL2), from the record alone, or `undefined` for none. Only a run in progress whose every stop is worked, the
 * caller having found no custody handover pending: **something collected and the hub holds the parcels**, which no rider can hand over (`HUB_HANDOVER`); or **nothing collected**,
 * which can only be a run the system did not complete because a custody handover took parcels (`OUTCOME`: a run that collected nothing, whose custody took none, is completed by
 * the system the moment its last stop is worked). The server judges every case again: this decides only what the page offers.
 */
export type RunClose = 'HUB_HANDOVER' | 'OUTCOME';

export function runCloseOf(manifest: {
  readonly state: ManifestState;
  readonly stops?: readonly StopView[];
  readonly custody?: CustodyView;
}): RunClose | undefined {
  const stops = manifest.stops;
  if (manifest.state !== 'IN_PROGRESS' || stops === undefined || stops.length === 0) {
    return undefined;
  }
  if (stops.some(isToBeWorked)) return undefined;
  const collected = stops.some(
    (stop) => stop.state === 'COLLECTED' || stop.state === 'PARTIALLY_COLLECTED',
  );
  if (!collected) return 'OUTCOME';
  return manifest.custody?.held_by === 'HUB' ? 'HUB_HANDOVER' : undefined;
}

/**
 * The words of the return of a request to the pool (D-CL5), on the page of a stop skipped because the run was cut short. Drafted with the build, 10 December 2026, for the Product Owner's approval.
 */
export const RETURN_TO_POOL_WORDS = {
  act: 'Return the request to the pool',
  title: 'Return the request to the pool?',
  description:
    'The run was cut short, so this pickup was not done. The request goes back to the pool of requests that no run holds, with the same promise and no rider, and can go on the next run. This cannot be undone.',
  noteLabel: 'Why is the request being returned?',
  noteHelp: 'For example: the rider could not finish the run. It is kept with the act.',
  noteRequired: 'Write why the request is being returned to the pool.',
  confirm: 'Return the request',
  cancel: 'Cancel',
  done: 'The request was returned to the pool. It can go on the next run.',
  held: 'This stop still holds its request, so no other run can take it.',
  released: 'This stop no longer holds its request: it can go on another run.',
  claimLabel: 'Its request',
} as const;

/** What became of a run's parcels, as the officer chooses it and as the record tells it (D-CL2). Approved by the Product Owner on 9 December 2026. */
export const RUN_CLOSE_OUTCOME_WORDS: Readonly<
  Record<RunCloseOutcome, { readonly label: string; readonly help: string }>
> = {
  NO_PARCELS: {
    label: 'There were no parcels',
    help: 'The count taken at the custody handover was a mistake.',
  },
  PARCELS_AT_HUB: {
    label: 'The parcels are at the hub',
    help: 'They reached the hub, though no stop recorded a collection.',
  },
  PARCELS_MISSING: {
    label: 'The parcels are missing',
    help: 'Nobody knows where they are now.',
  },
};

export const HANDOVER_STATE_MAP: StatusMap<HandoverState> = {
  PENDING: { tone: 'warning', label: 'Waiting for the receiver' },
  COMPLETED: { tone: 'success', label: 'Custody handed over' },
  FAILED: { tone: 'danger', label: 'Did not happen' },
};

export const FAILURE_LABELS: Readonly<Record<NonNullable<StopView['failure_category']>, string>> = {
  VENDOR_UNAVAILABLE: 'The vendor was not available',
  ACCESS_DENIED: 'Access was denied',
  PARCEL_NOT_READY: 'The parcel was not ready',
  REFUSED_COLLECTION: 'The collection was refused',
};

/**
 * The reason a stop was skipped, in words. A system skip is told as what it is; an officer's skip is told by the label the catalogue gives its
 * code, and when the catalogue no longer offers the code (it was retired, or the reasons could not be read) as a skip whose reason is not in the
 * current list, never as the code itself.
 */
export function skipReasonText(
  stop: StopView,
  catalogue: readonly AttributedReason[] | undefined,
): string | undefined {
  const skip = stop.skipped;
  if (skip === undefined) return undefined;
  if (skip.reason_code === 'REQUEST_CANCELLED') {
    return 'Its request was cancelled, so the stop was skipped with it.';
  }
  if (skip.reason_code === 'MANIFEST_CANCELLED') {
    return 'The pickup run was cancelled, so the stop was skipped with it.';
  }
  if (skip.reason_code === 'STOP_REMOVED') {
    return 'Ops took it off the run before it went out.';
  }
  const label = catalogue?.find((reason) => reason.code === skip.reason_code)?.label;
  return label === undefined
    ? 'Skipped by Ops. The reason is not in the current list of reasons.'
    : `Skipped by Ops: ${label}.`;
}

/** The stops of a pickup run in words: "3 stops", "1 stop". */
export function stopsText(count: number): string {
  return `${String(count)} ${count === 1 ? 'stop' : 'stops'}`;
}

/**
 * What the server's rule for a place of the manifest being made means to the officer, in words. The places are of the request list
 * (`/pickup_request_ids/n`), of the day (`/service_date`) and of the carry-over entries (`/carryover/n`); a rule these words do not know is
 * told as a refusal and never as the rule itself.
 */
export const CREATION_RULE_WORDS: Readonly<Record<string, string>> = {
  already_manifested: 'Already on a pickup run.',
  not_available:
    'Not available for a pickup run: it is not there, or not one your session acts on.',
  duplicate: 'Chosen twice.',
  hub_mismatch: 'Belongs to another hub than the first request chosen.',
  not_confirmed: 'Not confirmed any more.',
  awaiting_cutoff_review: 'Its late booking still waits for an Ops decision.',
  before_scheduled_day: 'Promised for a later day than this run’s.',
  promise_changed: 'Its promised day changed while you were choosing. Refresh the pool.',
  carryover_reason_required: 'Promised for an earlier day: it needs a carry-over reason.',
  reason: 'The carry-over reason was not accepted.',
  format: 'Choose a day that exists.',
  operating_day: 'The hub does not run on that day. Runs go from Monday to Saturday.',
  past_day: 'That day has passed. Choose today or a later day.',
  // Adding requests to a draft (R14): the whole list, and the entries of the carried-over ones.
  capacity: STOPS_WORDS.add.capacity(MAX_STOPS),
  not_carried_over: 'Not promised for an earlier day than this run’s, so it needs no reason.',
  not_listed: 'Not one of the requests to add.',
};

export const creationRuleWords = (rule: string): string =>
  Object.hasOwn(CREATION_RULE_WORDS, rule) ? (CREATION_RULE_WORDS[rule] ?? '') : 'Not accepted.';
