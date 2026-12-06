import type { StatusMap } from '../../../components/ui/status-badge/StatusBadge';
import type {
  AssignableBundleView,
  BundleChangeState,
  BundleChangeView,
  StaffStatus,
} from '../../../platform/staff/staff-shape';

/**
 * How the staff screens say things: what a status is called and drawn as, which views of the list there are, and what a role or a hub is
 * called when only its id is known. The words belong to the screens and not to the server; the mapping is typed over the whole enum, so a
 * status the contract adds is a compile error here until someone decides how it reads.
 */
export const STAFF_STATUS_MAP: StatusMap<StaffStatus> = {
  PENDING_APPROVAL: { tone: 'warning', label: 'Waiting for approval' },
  ACTIVE: { tone: 'success', label: 'Active' },
  REJECTED: { tone: 'danger', label: 'Rejected' },
  SUSPENDED: { tone: 'warning', label: 'Suspended' },
  OFFBOARDED: { tone: 'neutral', label: 'Offboarded' },
};

/** The acts of a person's standing (SLICE-009, Milestone C), in the order the panel offers them. */
export const STAFF_STANDING_ACTS = ['suspend', 'reactivate', 'offboard'] as const;
export type StaffStandingAct = (typeof STAFF_STANDING_ACTS)[number];

/**
 * The statuses each act starts from (state-machines.md section 13.3), so that the panel offers an act only where the server would not refuse it for the status: suspension from an active person,
 * reactivation from a suspended one, offboarding from either. **A profile awaiting approval, rejected or offboarded is offered no act.** The page decides nothing: the server judges the key, the hub,
 * the status and the version on every request.
 */
export const STAFF_STANDING_ACT_STARTS: Readonly<Record<StaffStandingAct, readonly StaffStatus[]>> =
  {
    suspend: ['ACTIVE'],
    reactivate: ['SUSPENDED'],
    offboard: ['ACTIVE', 'SUSPENDED'],
  };

/**
 * **The words of a person's standing (SLICE-009, Milestone C, S9.24), in one place: approved by the Product Owner on 6 December 2026 (D-09-17).** The *Standing* panel on `/admin/staff/{id}`, its three
 * dialogs and what each says once it is done. A refusal is not here: what the server says no to is the operation's (`platform/problem/staff-copy.ts`), and the words of what a key lets a person do are the
 * table's (`capability-words.ts`). **Nothing here names a role or a key.** What a status does and does not change is said once, in `status`; the four grounds of a suspension are the rider's
 * (`RIDER_GROUNDS_WORDS`, the same four: one table for both, so that a change of a word is made once). A suspension keeps the password and the authenticator and ends every session and trusted browser; a
 * reactivation restores none of them; an offboarding ends them for good, kills every link, and deletes nothing.
 */
export const STAFF_STANDING_WORDS = {
  panel: 'Standing',
  statusFact: 'Status',
  /** What each status does and does not change, in one sentence. Typed over the whole enumeration. */
  status: {
    PENDING_APPROVAL:
      'There is no standing to change until the profile is approved: suspension and offboarding start from an active person.',
    ACTIVE:
      'Suspending or offboarding an active person signs them out everywhere and stops them signing in. Neither takes back anything they made.',
    SUSPENDED:
      'A suspended person is signed out and cannot sign in until someone with authority reactivates them. Their password and authenticator are kept, and what they made stays.',
    OFFBOARDED:
      'An offboarded person is signed out for good. Every recovery link and setup link they held is dead, and nothing is deleted.',
    REJECTED:
      'A rejected profile has no standing to change: the application was refused, and the record is kept.',
  } satisfies Readonly<Record<StaffStatus, string>>,
  /** Why no act is offered on the signed-in person's own record, which the server refuses too: said once, to a session that holds a key of the acts. */
  ownRecord: 'You can’t suspend or offboard your own account.',
  /** The acts' buttons, in the order the panel offers them. */
  buttons: {
    suspend: 'Suspend staff member',
    reactivate: 'Reactivate staff member',
    offboard: 'Offboard staff member',
  } satisfies Readonly<Record<StaffStandingAct, string>>,
  reasonHelp:
    'A short explanation on a single line, up to 1000 characters. Leave out email addresses and telephone numbers.',
  suspend: {
    title: (name: string): string => `Suspend ${name}?`,
    consequence:
      'A suspension signs the person out everywhere and ends the browsers they trust. It keeps their password and authenticator, and they cannot sign in until it is lifted.',
    grounds: 'Grounds',
    chooseGrounds: 'Choose the grounds',
    reason: 'Reason',
    confirm: 'Suspend',
  },
  reactivate: {
    title: (name: string): string => `Reactivate ${name}?`,
    consequence:
      'Reactivating lifts the suspension and makes the person active. It does not sign them in, and no trusted browser comes back: they sign in afresh, with their authenticator code if one is asked for.',
    reason: 'Reason',
    confirm: 'Reactivate',
  },
  offboard: {
    title: (name: string): string => `Offboard ${name}?`,
    consequence:
      'Offboarding cannot be undone. Every session and trusted browser of the person ends, every recovery link and setup link they were sent stops working, and they cannot sign in or be recovered. Nothing is deleted: their record and history are kept.',
    reason: 'Reason',
    confirm: 'Offboard',
  },
  /** What was recorded once an act is done, and **never more**: it says what the act did and promises nothing it did not (nobody is told, and nobody is signed in by a reactivation). */
  done: {
    suspended: (name: string): string =>
      `${name} is suspended. They are signed out everywhere and the browsers they trust have ended; their password and authenticator are kept.`,
    reactivated: (name: string): string =>
      `${name} is active again. This signs nobody in: they sign in afresh.`,
    offboarded: (name: string): string =>
      `${name} is offboarded, for good. Every session and trusted browser has ended, and every recovery link and setup link is dead. Nothing was deleted.`,
  },
} as const;

/** How the state of a change of role reads (SLICE-009, Milestone D): typed over the whole enumeration, so a state the contract adds is a compile error here until someone decides its words. */
export const BUNDLE_CHANGE_STATE_MAP: StatusMap<BundleChangeState> = {
  PROPOSED: { tone: 'warning', label: 'Awaiting a decision' },
  APPROVED: { tone: 'success', label: 'Approved' },
  REJECTED: { tone: 'neutral', label: 'Refused' },
};

/** The acts of a change of role, in the order the *Authority* panel offers them. */
export const STAFF_AUTHORITY_ACTS = ['propose', 'approve', 'refuse'] as const;
export type StaffAuthorityAct = (typeof STAFF_AUTHORITY_ACTS)[number];

/**
 * **The words of a change of a person's role (SLICE-009, Milestone D, S9.29), in one place: approved by the Product Owner on 6 December 2026 (D-09-17).** The *Authority* panel on `/admin/staff/{id}`, its three
 * dialogs, the history and what each act says once it is done. A refusal is not here: what the server says no to is the operation's (`platform/problem/staff-copy.ts`). **Nothing here names a key**, and the
 * one authority it names is the one the contract makes decide a privileged change (a Platform Admin, as the profile's approval already says it); a role is otherwise the person's own, by the name the server
 * gave. **No note is ever drawn**: the API returns none, and the history carries a reason by its label. An approval signs the person out of every session; a proposal and a refusal change nothing.
 */
export const STAFF_AUTHORITY_WORDS = {
  panel: 'Authority',
  /** The role the person holds now (the *Profile* panel names it *Role* too, among the other facts). */
  roleFact: 'Role now',
  /** Said of a person who is not active, for whom no change of role can be proposed or decided. */
  notActive: 'A role can be changed only while the person is active.',
  /** The one change awaiting a decision. */
  open: {
    heading: 'Awaiting a decision',
    change: 'Change',
    reason: 'Reason',
    proposedBy: 'Proposed by',
    consequence: (name: string): string =>
      `Approving it signs ${name} out of every session, and they sign in again with the new role. Refusing it changes nothing.`,
    /** Where either bundle of the change is privileged, by the bundle's flag and never its name. */
    platformAdmin: 'A Platform Admin decides this change.',
    /** To the officer who proposed it and holds the key of the decision: the server decides whether they may. */
    proposer:
      'You proposed this change. Another officer decides it, unless you are a Platform Admin.',
  },
  /** From one role to another, in words (never an arrow a screen reader reads as a symbol). */
  fromTo: (from: string, to: string): string => `From ${from} to ${to}`,
  /** Who did it and when. */
  byAt: (name: string, at: string): string => `${name}, ${at}`,
  /** Why no act is offered on the signed-in person's own record, which the server refuses too: said once, to a session that holds a key of the acts. */
  ownRecord: 'You can’t propose or decide a change to your own role.',
  buttons: {
    propose: 'Propose a new role',
    approve: 'Approve change',
    refuse: 'Refuse change',
  } satisfies Readonly<Record<StaffAuthorityAct, string>>,
  note: 'Note',
  noteHelp: STAFF_STANDING_WORDS.reasonHelp,
  noteRequired: 'Enter a note for this reason.',
  propose: {
    title: (name: string): string => `Propose a new role for ${name}?`,
    consequence: (name: string): string =>
      `Proposing changes nothing yet: ${name} keeps their role and stays signed in until the change is approved. Approving it signs them out of every session.`,
    current: 'Role now',
    role: 'New role',
    chooseRole: 'Choose the new role',
    chooseRoleError: 'Choose the new role.',
    /** A role a Platform Admin decides a change to, as the option says it. */
    flagged: (name: string): string => `${name} (a Platform Admin decides)`,
    noOtherRole: 'No other role can be given now, so a change of role cannot be proposed.',
    confirm: 'Propose change',
  },
  approve: {
    title: (name: string): string => `Approve the change of role for ${name}?`,
    consequence: (name: string, to: string): string =>
      `${name} gets the role ${to} now and is signed out of every session. They sign in again with the new role.`,
    confirm: 'Approve change',
  },
  refuse: {
    title: (name: string): string => `Refuse the change of role for ${name}?`,
    consequence: (name: string, from: string): string =>
      `Refusing changes nothing: ${name} keeps the role ${from} and stays signed in. The proposal stays in the history as refused.`,
    confirm: 'Refuse change',
  },
  /** What was recorded once an act is done, and **never more**. */
  done: {
    proposed: (name: string, to: string): string =>
      `A change of role to ${to} is proposed for ${name}. Nothing changes until it is approved.`,
    approved: (name: string, to: string): string =>
      `${name} now has the role ${to} and is signed out of every session.`,
    refused: (name: string): string =>
      `The change of role for ${name} is refused. Nothing changed.`,
  },
  history: {
    heading: 'History',
    label: (name: string): string => `Changes of role for ${name}, newest first`,
    empty: (name: string): string => `No change of role has been proposed for ${name}.`,
    loading: 'Loading the changes of role…',
    reason: 'Reason',
    proposedBy: 'Proposed by',
    decidedBy: 'Decided by',
  },
} as const;

/**
 * What a role is called on the *Authority* panel: the name the list of assignable roles gives, or else **the name the history gave it** (the server names both bundles of a change, so that a role that is no
 * longer assignable, or a list the officer cannot read, still has its name), or "Another role" when the list was read and does not hold it. **Nothing when neither was read**: a role is shown by name or
 * not at all, never by id, and the record leaves it out rather than calling a role it could not look up "another" (as the *Profile* panel does).
 */
export function authorityRoleNameOf(
  bundleId: string,
  bundles: readonly AssignableBundleView[] | undefined,
  changes: readonly BundleChangeView[] | undefined,
): string | undefined {
  const id = bundleId.toLowerCase();
  const listed = bundles?.find((bundle) => bundle.id.toLowerCase() === id)?.name;
  if (listed !== undefined) return listed;
  for (const change of changes ?? []) {
    if (change.to_role_bundle_id.toLowerCase() === id) return change.to_role_bundle_name;
    if (change.from_role_bundle_id.toLowerCase() === id) return change.from_role_bundle_name;
  }
  return bundles === undefined ? undefined : roleNameOf(bundleId, bundles);
}

export const STAFF_VIEWS = {
  waiting: { label: 'Waiting for approval', status: 'PENDING_APPROVAL' },
  active: { label: 'Active', status: 'ACTIVE' },
  rejected: { label: 'Rejected', status: 'REJECTED' },
  suspended: { label: 'Suspended', status: 'SUSPENDED' },
  offboarded: { label: 'Offboarded', status: 'OFFBOARDED' },
  all: { label: 'Everyone', status: undefined },
} as const satisfies Record<string, { label: string; status: StaffStatus | undefined }>;

export type StaffView = keyof typeof STAFF_VIEWS;

/** The status a view asks the server for, or none for everyone. */
export function statusOfView(view: StaffView): StaffStatus | undefined {
  return STAFF_VIEWS[view].status;
}

/** A view out of the address, or nothing when the text is not one (a made-up view is not sent to the server as a made-up filter). */
export function viewOf(text: string | null): StaffView | undefined {
  return text !== null && Object.hasOwn(STAFF_VIEWS, text) ? (text as StaffView) : undefined;
}

/** The queue for a person who can work it, everyone for a person who cannot: the queue is empty to someone who may not decide. */
export function defaultViewFor(canApprove: boolean): StaffView {
  return canApprove ? 'waiting' : 'all';
}

/** What a role is called: the name the server gave in the list of assignable roles, or "Another role" (an id is no use to a person). */
export function roleNameOf(
  bundleId: string,
  bundles: readonly AssignableBundleView[] | undefined,
): string {
  return (
    bundles?.find((bundle) => bundle.id.toLowerCase() === bundleId.toLowerCase())?.name ??
    'Another role'
  );
}

/** What a hub is called: the name the session gives for the hubs it acts in, "No hub" for none, and "Another hub" for one it does not know. */
export function hubNameOf(
  hubId: string | null | undefined,
  hubs: readonly { readonly id: string; readonly display_name: string }[],
): string {
  if (hubId === null || hubId === undefined) return 'No hub';
  return (
    hubs.find((hub) => hub.id.toLowerCase() === hubId.toLowerCase())?.display_name ?? 'Another hub'
  );
}
