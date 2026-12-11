import type { BreadcrumbEntry } from '../../../components/ui/page-header/PageHeader';
import type { StatusMap } from '../../../components/ui/status-badge/StatusBadge';
import {
  RIDER_AVAILABILITY_STATUSES,
  type RiderDeviceStatus,
  type RiderDeviceView,
  type RiderGrounds,
  type RiderStatus,
  type RiderView,
} from '../../../platform/rider/rider-shape';
import { formatInstant } from '../../../platform/time/format-time';

/**
 * The pages above a task on one rider (the first binding of a device, the revoking or replacing of one): the roster, then the rider, which is the way back to the record and so the only way
 * back a task form draws. The rider is named once it is read; until then, and where a failure leaves it unread, the entry says "The rider" and goes to the same page.
 */
export function riderTrail(id: string, name: string | undefined): readonly BreadcrumbEntry[] {
  return [ROSTER_CRUMB, { label: name ?? 'The rider', to: `/admin/riders/${id}` }];
}

/** The way up to the roster, the first entry of every trail of the rider screens (and the only one of New rider, which is about no rider yet). */
export const ROSTER_CRUMB: BreadcrumbEntry = { label: 'Riders', to: '/admin/riders' };

/**
 * How the rider screens (S0.60) name what a rider is, in words and never by a code or an id. Typed over the whole enumeration, so a status the contract adds is a compile error here
 * until someone decides how it reads. The two statuses of onboarding (SLICE-009) are approved by the Product Owner on 6 December 2026 (D-09-17).
 */
export const RIDER_STATUS_MAP: StatusMap<RiderStatus> = {
  PENDING_APPROVAL: { tone: 'warning', label: 'Awaiting approval' },
  ACTIVE: { tone: 'success', label: 'Active' },
  INACTIVE: { tone: 'neutral', label: 'Inactive' },
  TEMPORARILY_UNAVAILABLE: { tone: 'warning', label: 'Temporarily unavailable' },
  SUSPENDED: { tone: 'warning', label: 'Suspended' },
  OFFBOARDED: { tone: 'neutral', label: 'Offboarded' },
  REJECTED: { tone: 'danger', label: 'Rejected' },
};

export const RIDER_DEVICE_STATUS_MAP: StatusMap<RiderDeviceStatus> = {
  ACTIVE: { tone: 'success', label: 'Active' },
  REVOKED: { tone: 'neutral', label: 'Revoked' },
  REPLACED: { tone: 'neutral', label: 'Replaced' },
};

/**
 * The statuses in the order a filter lists them: the riders awaiting approval first, beside *All* (the awaiting-approval view of SLICE-009 is this filter's value), then the working one,
 * and the rejected last.
 */
export const RIDER_STATUS_ORDER: readonly RiderStatus[] = [
  'PENDING_APPROVAL',
  'ACTIVE',
  'INACTIVE',
  'TEMPORARILY_UNAVAILABLE',
  'SUSPENDED',
  'OFFBOARDED',
  'REJECTED',
];

/** Whether the rider has set a PIN: said, never shown (a PIN is never represented). */
export const pinSentence = (rider: RiderView): string =>
  rider.pin_established ? 'Set' : 'Not set yet';

/** Whether a device is `ACTIVE`: the rider holds at most one. */
export const deviceSentence = (rider: RiderView): string =>
  rider.has_active_device ? 'One active device' : 'No active device';

/** What the status means for signing in, in a sentence. A status other than `ACTIVE` refuses a sign-in whatever the device and the PIN say. */
export function statusSentence(status: RiderStatus): string {
  switch (status) {
    case 'PENDING_APPROVAL':
      return RIDER_ONBOARDING_WORDS.record.pendingSentence;
    case 'REJECTED':
      return RIDER_ONBOARDING_WORDS.record.rejectedSentence;
    case 'ACTIVE':
      return 'This rider is active.';
    case 'INACTIVE':
      return 'This rider cannot sign in while they are inactive.';
    case 'TEMPORARILY_UNAVAILABLE':
      return 'This rider cannot sign in while they are temporarily unavailable.';
    case 'SUSPENDED':
      return 'This rider is suspended and cannot sign in.';
    case 'OFFBOARDED':
      return 'This rider has left and cannot sign in.';
  }
}

/**
 * Whether the rider is ready to sign in: active, with a PIN and an `ACTIVE` device (the readiness the roster derives, never stored). Said as a
 * sentence that names what is missing, so that an officer sees what to do next.
 */
export function readinessSentence(rider: RiderView): string {
  if (rider.status === 'PENDING_APPROVAL') return RIDER_ONBOARDING_WORDS.record.pendingReadiness;
  if (rider.status === 'REJECTED') return RIDER_ONBOARDING_WORDS.record.rejectedReadiness;
  if (rider.status !== 'ACTIVE') return 'Not ready: the rider is not active.';
  if (rider.pin_established && rider.has_active_device) return 'Ready to sign in.';
  if (!rider.pin_established && !rider.has_active_device) {
    return 'Not ready: the rider has no device yet and has not set a PIN. Both come with the first device.';
  }
  if (!rider.has_active_device) return 'Not ready: the rider has no active device.';
  return 'Not ready: the rider has not set a PIN.';
}

/**
 * A status at which a device may be bound (the first binding and a replacement): the server refuses the others with `STATE_CONFLICT`. The
 * specifications are silent on it; the build holds the line that costs nothing (plan section 7.47), so the page offers a binding only here.
 */
export function mayBindDevice(status: RiderStatus): boolean {
  return status === 'ACTIVE' || status === 'INACTIVE' || status === 'TEMPORARILY_UNAVAILABLE';
}

/** Who registered a device: an officer's id is never shown, only that Melarc did, in person; a device with no record says so. */
export const registeredBySentence = (device: RiderDeviceView): string =>
  device.registered_by === null || device.registered_by === undefined
    ? 'Not recorded'
    : 'A Melarc officer, in person';

/**
 * Why a device cannot be bound to this rider now, in one line under the record's acts: a rider who waits is bound once approved, a rejected one never, and one whose access has ended not
 * while it has. `undefined` for a status at which a device may be bound.
 */
export function noBindingSentence(status: RiderStatus): string | undefined {
  if (mayBindDevice(status)) return undefined;
  if (status === 'PENDING_APPROVAL') return RIDER_ONBOARDING_WORDS.record.bindAfterApproval;
  if (status === 'REJECTED') return RIDER_ONBOARDING_WORDS.record.noBindingRejected;
  return 'A device cannot be registered while this rider’s access has ended.';
}

/**
 * **The words of rider onboarding (SLICE-009, S9.9), in one place: approved by the Product Owner on 6 December 2026 (D-09-17).** The New rider form (`/admin/riders/new`), the roster's
 * awaiting-approval view (`/admin/riders`) and the application and decision on the record (`/admin/riders/{id}`). A refusal of authority is not here: it is the table's
 * (`platform/problem/capability-words.ts`), and a refusal of an act is the operation's (`platform/problem/rider-copy.ts`). Nothing here names a PIN's value, a key, a code or a token; a
 * role is named only where the maker-checker exception is told plainly (PRODUCT_DESIGN_DIRECTION section 6.2), never as a refusal.
 */
export const RIDER_ONBOARDING_WORDS = {
  // approved 6 December 2026 (D-09-17)
  form: {
    title: 'New rider',
    description:
      'The rider waits for another officer’s approval before they can be bound to a handset.',
    riderSection: 'The rider',
    hubSection: 'The hub',
    fullName: 'Full name',
    phone: 'Phone',
    phoneHelp: 'The rider’s own number, with the country code, for example +233 24 000 0000.',
    hub: 'Hub',
    hubHelp: 'The hub the rider works from.',
    noHub: 'Your session lists no hub to place a rider in.',
    chooseHub: 'Choose a hub',
    review: 'Review',
    reviewTitle: 'Check before you add the rider',
    back: 'Go back and change',
    submit: 'Add the rider',
    cancel: 'Cancel',
    tryAgain: 'Try again',
    lookAtWaiting: 'Look at the riders awaiting approval',
    reviewWaits:
      'Adding the rider makes a record that waits for approval. Until another officer approves it, the rider cannot sign in, cannot be bound to a handset and cannot be given a run.',
    reviewApprover:
      'A different approver is needed, unless you are a Platform Admin. Nothing is issued now: no PIN, no handset and no sign-in.',
    added: (name: string): string => `${name} was added and is waiting for approval.`,
    another: 'Add another',
  },
  // approved 6 December 2026 (D-09-17)
  roster: {
    newRider: 'New rider',
    noneWaitingTitle: 'No rider is waiting for approval',
    noneWaiting: 'A rider appears here as soon as someone adds one.',
  },
  // approved 6 December 2026 (D-09-17)
  record: {
    pendingSentence:
      'This rider is waiting for approval and cannot sign in, be bound to a handset or be given a run.',
    rejectedSentence:
      'This rider was rejected. The record is kept, and the phone can be used for a new rider.',
    pendingReadiness: 'Not ready: the rider is waiting for approval.',
    rejectedReadiness: 'Not ready: the rider was rejected.',
    bindAfterApproval: 'A device can be registered once the rider is approved.',
    noBindingRejected: 'A device cannot be registered for a rejected rider.',
    application: 'Application',
    madeBy: 'Made by',
    decidedBy: 'Decided by',
    reason: 'Reason',
    notDecided: 'Not decided yet',
    anOfficer: 'An officer',
    reasonUnread: 'Recorded, but its words could not be read.',
    reasonLoading: 'Loading the reason…',
    reasonRetired: 'A reason that is no longer offered',
    decision: 'Decision',
    choice: 'What do you decide?',
    approve: 'Approve',
    approveHelp:
      'The rider becomes active. Nothing is issued: a handset is bound in person afterwards.',
    reject: 'Reject',
    rejectHelp:
      'A rejection is final. A corrected application is a new rider, and the same phone can be used again.',
    note: 'Note',
    noteHelp:
      'Optional. One line, up to 1000 characters. Leave out email addresses and telephone numbers.',
    reviewDecision: 'Review the decision',
    // In the place of the review while the page knows the rider changed (the Product Owner's ruling and words of 7 December 2026, the SLICE-009 findings, item 3).
    readAgain: 'Read the rider again before you decide.',
    approveRider: 'Approve rider',
    maker:
      'You made this rider. Only a Platform Admin can approve or reject a rider they made; anyone else needs a different approver.',
    approveTitle: (name: string): string => `Approve ${name}?`,
    approveConsequence: (name: string): string =>
      `${name} becomes active. Nothing is issued: no PIN, no handset and no sign-in. A handset is bound in person afterwards.`,
    rejectTitle: (name: string): string => `Reject ${name}?`,
    rejectConsequence:
      'The rejection is final: no act returns it to review. A corrected application is a new rider, and the same phone can be used again.',
    rejectReason: (label: string): string => `Reason: ${label}`,
    approved: (name: string): string =>
      `${name} is approved and active. They have no handset yet: register the first device to bind one.`,
    rejected: (name: string): string => `${name} is rejected.`,
  },
} as const;

/** The acts of a rider's standing (SLICE-009, Milestone B), in the order the panel offers them. */
export const STANDING_ACTS = ['availability', 'suspend', 'reactivate', 'offboard'] as const;
export type StandingAct = (typeof STANDING_ACTS)[number];

/**
 * The statuses each act starts from (state-machines.md section 27), so that the panel offers an act only where the server would not refuse it for the status: availability and suspension from the
 * three availability statuses, reactivation from a suspension alone, offboarding from those and a suspension. **A rider awaiting approval, rejected or offboarded is offered no act.** The page
 * decides nothing: the server judges the status and the version on every request.
 */
export const STANDING_ACT_STARTS: Readonly<Record<StandingAct, readonly RiderStatus[]>> = {
  availability: RIDER_AVAILABILITY_STATUSES,
  suspend: RIDER_AVAILABILITY_STATUSES,
  reactivate: ['SUSPENDED'],
  offboard: [...RIDER_AVAILABILITY_STATUSES, 'SUSPENDED'],
};

/**
 * The four grounds of a suspension in words, in the order the contract lists them. Typed over the whole enumeration, so a ground the contract adds is a compile error here until someone decides
 * how it reads. **Approved by the Product Owner on 6 December 2026 (D-09-04, D-09-17).**
 */
export const RIDER_GROUNDS_WORDS: Readonly<Record<RiderGrounds, string>> = {
  SAFETY_VIOLATION: 'Safety violation',
  POLICY_OR_CONDUCT_VIOLATION: 'Policy or conduct violation',
  REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE: 'Repeated performance or attendance failure',
  SECURITY_BREACH: 'Security breach',
};

/**
 * **The words of a rider's standing (SLICE-009, Milestone B, S9.18), in one place: approved by the Product Owner on 6 December 2026 (D-09-17).** The *Standing* panel on `/admin/riders/{id}`, its four
 * dialogs and what each says once it is done. A refusal is not here: the three of authority, hub and change, and the words of a field, are the operation's (`platform/problem/rider-copy.ts`), and the words
 * of what a key lets a person do are the table's (`capability-words.ts`). **Nothing here names a role or a key.** What a status does and does not change is said once, in `status`: a suspension keeps the
 * handset and the PIN, moves no run and takes nothing back; every move out of Active ends the rider's session and a move back signs nobody in.
 */
export const RIDER_STANDING_WORDS = {
  panel: 'Standing',
  statusFact: 'Status',
  groundsFact: 'Grounds',
  /** What each status does and does not change, in one sentence. Typed over the whole enumeration. */
  status: {
    PENDING_APPROVAL:
      'There is no standing to change until the rider is approved: availability, suspension and offboarding start from an approved rider.',
    ACTIVE:
      'An active rider is available for runs. Any other status signs them out and stops them being given a run, and takes back nothing they hold.',
    INACTIVE:
      'An inactive rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
    TEMPORARILY_UNAVAILABLE:
      'A temporarily unavailable rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
    SUSPENDED:
      'A suspended rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
    OFFBOARDED:
      'An offboarded rider has left for good: no sign-in, no run and no new handset. Their record, devices and history are kept, and nothing is deleted.',
    REJECTED:
      'A rejected rider has no standing to change: the application was refused, and the record is kept.',
  } satisfies Readonly<Record<RiderStatus, string>>,
  /** The run-in-progress notice, drawn only when the read says the rider holds one. A derived fact, never an act. */
  run: {
    inProgress: (name: string): string =>
      `${name} has a pickup run in progress. A status does not move it: to hand the run to another rider, open the custody handover of that run.`,
    /** Who is responsible for the run, and whose run it is (a completed handover can make the two different people). It says nothing of parcels: **whether any were collected is read from the run itself** (the review of 6 December 2026, finding 4). */
    holder: (name: string, date: string, assigned: boolean): string =>
      assigned
        ? `The run of ${date}: assigned to ${name}, who is responsible for it.`
        : `The run of ${date}: handed to ${name}, who is responsible for it now. It is assigned to another rider.`,
    /** A dispatched run whose rider can no longer start it: what is true, and the way out the product has (cancel it and plan its requests again; the reassignment of a dispatched run is a later slice's). */
    dispatched: (name: string, count: number): string =>
      count === 1
        ? `${name} has a dispatched run that has not started. ${name} cannot start it now, and a dispatched run is not given to another rider: open it to cancel it, then plan its requests again.`
        : `${name} has ${String(count)} dispatched runs that have not started. ${name} cannot start them now, and a dispatched run is not given to another rider: open each to cancel it, then plan its requests again.`,
    open: (date: string): string => `Open the run of ${date}`,
    everyInProgress: 'See every run in progress',
    everyDispatched: 'See every dispatched run',
  },
  /** The acts' buttons, in the order the panel offers them. */
  buttons: {
    availability: 'Set availability',
    suspend: 'Suspend rider',
    reactivate: 'Reactivate rider',
    offboard: 'Offboard rider',
  } satisfies Readonly<Record<StandingAct, string>>,
  reasonHelp:
    'A short explanation on a single line, up to 1000 characters. Leave out email addresses and telephone numbers.',
  availability: {
    title: (name: string): string => `Set ${name}’s availability?`,
    consequence:
      'A move out of Active signs the rider out, and a move back to Active signs nobody in: the rider signs in on their handset. While a rider is inactive or temporarily unavailable they cannot sign in or be given a run, and their handset and PIN are kept.',
    choice: 'New availability',
    note: 'Note',
    noteHelp:
      'Optional. One line, up to 1000 characters. Leave out email addresses and telephone numbers.',
    confirm: 'Set availability',
  },
  suspend: {
    title: (name: string): string => `Suspend ${name}?`,
    consequence:
      'A suspension signs the rider out and stops them signing in or being given a run. It keeps their handset and PIN, and it does not move a run or take back anything they hold.',
    grounds: 'Grounds',
    chooseGrounds: 'Choose the grounds',
    reason: 'Reason',
    confirm: 'Suspend',
  },
  reactivate: {
    title: (name: string): string => `Reactivate ${name}?`,
    consequence:
      'Reactivating a rider lifts the suspension and makes them active. It does not sign them in: the rider signs in again on their handset, which was kept.',
    reason: 'Reason',
    confirm: 'Reactivate',
  },
  offboard: {
    title: (name: string): string => `Offboard ${name}?`,
    consequence:
      'Offboarding cannot be undone. The rider’s sessions end, any handset bound to them is revoked, any pending enrolment ends, and they cannot be bound to a handset again. Nothing is deleted: their record, devices and history are kept.',
    reason: 'Reason',
    confirm: 'Offboard',
  },
  /** What was recorded once an act is done, and **never more**: it says what the act did and promises nothing it did not (the rider is not told, and no run is moved). */
  done: {
    activeAgain: (name: string): string =>
      `${name} is active again. This signs nobody in: the rider signs in on their handset.`,
    inactive: (name: string): string =>
      `${name} is now inactive. They cannot sign in or be given a run, and any session they had has ended.`,
    unavailable: (name: string): string =>
      `${name} is now temporarily unavailable. They cannot sign in or be given a run, and any session they had has ended.`,
    suspended: (name: string): string =>
      `${name} is suspended. They cannot sign in or be given a run, any session they had has ended, and their handset and PIN are kept.`,
    offboarded: (name: string): string =>
      `${name} is offboarded, for good. Any session has ended and any handset is revoked. Nothing was deleted.`,
  },
} as const;

/** A person and the moment they acted, in one line: by name (an officer whose name is not given is "An officer", and never an identifier). */
export function actedBy(name: string | null, at: string | null): string {
  const who = name ?? RIDER_ONBOARDING_WORDS.record.anOfficer;
  const when = at === null ? undefined : formatInstant(at);
  return when === undefined ? who : `${who} · ${when}`;
}
