/**
 * What holding a permission lets a person do, in the plain words of a refusal (PRODUCT_DESIGN_DIRECTION section 6.5, the Product Owner's decision of 5 November 2026): **a refusal names the
 * capability and never the key or a role.** "Your account can't see pickup requests. Ask an administrator for access." is the whole message. The direction lets a key appear
 * only in a tooltip or in a technical detail meant for support, and never as the message; this portal draws it in neither, so the key (`pickup.read`) is on no screen. A person is
 * not asked to know what a key is, and a role name tells them nothing they can do.
 *
 * Every permission key the portal names has its words here (`capability-words.test.ts` reads the catalogue, `contracts/permissions.md`, and the source, and fails when a key the
 * portal names has none, or an entry names a key the portal never uses), and a key that has none is told as "do this", never as the key itself. The words follow
 * "Your account can't": a verb and what it acts on, in the words of the screen ("book a pickup", "see staff profiles"). The server judges every request whatever a screen says.
 *
 * **The words are this table's and no page's** (the review of f6cf02b: `cannotText('pickup.read', 'pickup.read')` drew a key and passed, because the second argument was free text): the
 * `doing` of {@link cannotText} and the `capability` of the refusal components are a {@link CapabilityWords}, a value of this table, so that the compiler refuses any other text.
 */
import type { ForbiddenKind } from '../../components/ui/forbidden-state/ForbiddenState';

const CAPABILITY = {
  // Pickup requests, exceptions and runs.
  'pickup.read': 'see pickup requests',
  'pickup.request.create': 'book a pickup',
  'pickup.request.confirm': 'confirm a pickup',
  'pickup.request.cancel': 'cancel a pickup',
  'pickup.request.cancel_chargeable': 'cancel a pickup a rider is already assigned to',
  'pickup.attempt.extend': 'allow a further pickup attempt',
  'pickup.failure.resolve': 'escalate or reschedule a failed pickup',
  'pickup.cancellation_charge.waive': 'waive a cancellation charge',
  'pickup.exception.request': 'ask for a one-package exception',
  'pickup.exception.approve': 'decide a one-package exception',
  'pickup.manifest.create': 'build or cancel a pickup run',
  'pickup.manifest.assign': 'assign a rider to a pickup run',
  'pickup.manifest.dispatch': 'send a pickup run out',
  'pickup.stop.skip': 'skip a stop',
  'pickup.handshake.override': 'work the handshakes, short counts and photo exceptions of a pickup',
  'pickup.handshake.resolve': 'resolve a pickup’s handshake by hand',
  // Custody of a run's parcels.
  'fleet.custody.read': 'see custody handovers',
  'fleet.custody.initiate': 'start a custody handover',
  'fleet.custody.accept': 'accept a custody handover',
  // Receiving at a hub: the intakes, the blind count and the adjudication of what is found.
  'hub.read': 'see what has been handed over at a hub',
  // An officer's close of a run in the hub's name (SLICE-001 Stage 5, 1c; D-CL2): approved by the Product Owner on 9 December 2026.
  'hub.handover.record': 'close a run in the hub’s name',
  'hub.intake.count': 'check in the parcels received at a hub',
  'hub.osd.adjudicate': 'decide what happens to missing or damaged parcels',
  // Orders at a hub: making and changing them, closing a vendor, and who pays once the price is fixed.
  'hub.intake.itemize': 'make orders for the parcels received at a hub',
  'hub.intake.close': 'close a vendor once its orders are made',
  'hub.intake.close_exception': 'close a vendor that still has parcels without an order',
  'hub.intake.reopen': 'reopen a closed vendor',
  'pricing.read': 'see the price of an order',
  'pricing.correction.create': 'ask for a change of who pays for an order',
  'pricing.correction.approve': 'decide a change of who pays for an order',
  'pricing.reprice.request': 'ask for an order to go to an address in another service area',
  // The message log and the reasons a screen reads.
  'notification.read': 'see the message log',
  'settings.reason.read': 'see the reasons for this act',
  // People, access and devices.
  'staff.read': 'see staff profiles',
  'staff.identity.create': 'create a staff profile',
  'staff.identity.approve': 'approve or reject a staff profile',
  'staff.mfa.reset': 'reset an authenticator',
  // D-09-22 (approved by the Product Owner on 8 December 2026).
  'staff.mfa.enrol': 'send an authenticator link',
  'staff.session.revoke': 'end sessions',
  'staff.credential.recover': 'start a password recovery',
  'staff.device.register': 'register a rider’s device',
  'staff.device.reregister': 'register a replacement handset',
  'staff.device.revoke': 'revoke a rider’s device',
  // A person's standing (SLICE-009, Milestones B and C): the acts, each behind its own key. A rider's availability has a key of its own, and **the three others gate a rider's acts and a staff member's alike**
  // (`staff.suspension.create`, `staff.suspension.lift`, `staff.identity.offboard`), so their words are true of both. Approved 6 December 2026 (D-09-17).
  'staff.rider_availability.set': 'set a rider’s availability',
  'staff.suspension.create': 'suspend a rider or a staff member',
  'staff.suspension.lift': 'lift the suspension of a rider or a staff member',
  'staff.identity.offboard': 'offboard a rider or a staff member',
  'permission.assignable_bundle.read': 'see the roles a profile can be given',
  // A change of a staff member's role (SLICE-009, Milestone D): the proposal and its decision, each behind its own key. Approved 6 December 2026 (D-09-17).
  'permission.bundle.assign': 'propose a change of a staff member’s role',
  'permission.bundle.approve': 'decide a change of a staff member’s role',
  'vendor.read': 'see vendor accounts',
  'vendor.organization.create': 'add a vendor',
  'vendor.pickup_location.manage': 'choose another of a vendor’s saved locations',
  'vendor.organization.approve': 'send a vendor a setup link',
  'vendor.allowance.enable': 'turn a vendor’s allowance on',
  'vendor.allowance.disable': 'turn a vendor’s allowance off',
  'vendor.suspension.create': 'suspend a vendor',
  'vendor.suspension.lift': 'lift a vendor’s suspension',
  'vendor.organization.terminate': 'end a vendor’s relationship',
  // D-08-15 (4) (SLICE-008): drafted for the Product Owner's approval with the panel's words.
  'vendor.contact.correct': 'correct a vendor’s business contact',
  // D-08-09 (SLICE-008): drafted for the Product Owner's approval with the panel's words.
  'vendor.sender_block.create': 'block a sender',
  'vendor.sender_block.lift': 'lift the block on a sender',
  'vendor.held_parcel.decide': 'decide what happens to a held item',
  'vendor.held_parcel.escalate': 'escalate a held item',
  'vendor.security_hold.manage': 'open or clear a security hold',
  'vendor.credential.recover': 'start a vendor’s recovery',
  'dispatch.read': 'see riders',
  // The delivery side of the day (SLICE-002, E2 to E4): the calls to recipients, the sender's exception, the run and its load, each behind its own key. The words are drafts for the Product Owner (OQ-048).
  'dispatch.recipient_confirmation.work': 'work the calls to recipients',
  'delivery.read': 'see what became of a sender’s notices',
  // The promised day of an order (SLICE-002, E5): moving it on a request is its own key. The words are a draft for the Product Owner (OQ-048).
  'delivery.commitment.revise': 'move a delivery day',
  'dispatch.run.create': 'build and change delivery runs',
  'dispatch.run.sequence': 'put the stops of a delivery run in order',
  'dispatch.run.assign': 'give a delivery run its rider and release it for calls',
  'dispatch.run.dispatch': 'approve a load, record its receipt and recall it',
  'dispatch.readiness.record': 'record a rider’s check-in and report a motorcycle',
  'dispatch.motorcycle.substitute': 'give a rider a motorcycle another rider holds',
  'dispatch.motorcycle.clear': 'clear a motorcycle for service',
} as const satisfies Readonly<Record<string, string>>;

/**
 * What a page reads with a key where that is not what the key's own words say, named once here so that the page writes no words of its own: the list and the pages of
 * a pickup run are read with `pickup.read`, the key that reads requests, and are told as "see pickup runs" (the review of 499399c: the list of runs was refused in the
 * words of the requests it is not about). The list of the collection disputes vendors raised is read with the same key and is told as "see collection disputes" (S1.30).
 */
const READ_WITH_THE_SAME_KEY = [
  'see pickup runs',
  'see collection disputes',
  'see the calls to recipients',
  'see held parcels',
  'see the ready pool',
  'see delivery runs',
  // `delivery.read` also reads the history of an order's promised days (SLICE-002, E5, R8), which is not what its own words say (the sender's notices).
  'see the days promised for a delivery',
  // `pricing.reprice.request` is also the key of the request for a day that changes the price (SLICE-002, E5, R8, B10-02), which is not what its own words say (an address in another service area).
  'ask for an order to be moved to a day that changes its price',
  // `pricing.reprice.request` is also the key of the officer who records what the recipient agreed to pay for a dearer change (the owner's decisions 1 and 7 of 22 December 2026; contract 5.208.0).
  'record what the recipient agreed to pay',
  'apply a corrected number to an order',
  'see vendor applications',
  'decide a vendor’s application',
  'manage a vendor’s saved locations',
  // Rider onboarding (SLICE-009): `staff.identity.create` and `staff.identity.approve` gate the rider's creation and decision as well as a staff profile's. Approved 6 December 2026 (D-09-17).
  'add a rider',
  'approve or reject a rider',
] as const;

/** Words of the table: what holding a key lets a person do, or what a page reads with it. The one type a refusal component or `cannotText` takes for them. */
export type CapabilityWords =
  (typeof CAPABILITY)[keyof typeof CAPABILITY] | (typeof READ_WITH_THE_SAME_KEY)[number];

/** The words of what the key lets a person do, after "can't": `undefined` for a key that has none. */
export function capabilityOf(permission: string): CapabilityWords | undefined {
  return Object.hasOwn(CAPABILITY, permission)
    ? CAPABILITY[permission as keyof typeof CAPABILITY]
    : undefined;
}

/** What to do when a refusal is for want of access: the one way out, whatever the key. */
export const ASK_FOR_ACCESS = 'Ask an administrator for access.';

/**
 * The refusal of a page, a panel or an act for want of a permission, as a sentence: "Your account can’t see pickup requests. Ask an administrator for access." A key with no words
 * is told as "do this", never as the key. A page that reads something else with the same key says what it is (`doing`, "see pickup runs"): the sentence is the table’s, the words are
 * a {@link CapabilityWords} and not free text, and the page makes none of its own.
 */
export function cannotText(permission: string | undefined, doing?: CapabilityWords): string {
  const words = doing ?? (permission === undefined ? undefined : capabilityOf(permission));
  return `Your account can’t ${words ?? 'do this'}. ${ASK_FOR_ACCESS}`;
}

/**
 * What a session cannot do, in ONE sentence, when it lacks several keys of one page (a draft pickup run offers three acts): "Your account can’t assign a rider to a pickup run or send a pickup run
 * out. Ask an administrator for access." Each key is told in its words (a key with none as "do this"), once, and the way out is said once at the end.
 */
export function cannotAllText(permissions: readonly string[]): string {
  const words = [
    ...new Set(permissions.map((permission) => capabilityOf(permission) ?? 'do this')),
  ];
  const last = words.at(-1);
  const list =
    last === undefined
      ? 'do this'
      : words.length === 1
        ? last
        : `${words.slice(0, -1).join(', ')} or ${last}`;
  return `Your account can’t ${list}. ${ASK_FOR_ACCESS}`;
}

/**
 * What a session lacks of the keys one page offers acts for, in one sentence ({@link cannotAllText}), or `undefined` when it holds every one: the page asks the session's `holds` and
 * names the keys, and writes no words.
 */
export function lackedText(
  holds: (permission: string) => boolean,
  permissions: readonly string[],
): string | undefined {
  const lacking = permissions.filter((permission) => !holds(permission));
  return lacking.length === 0 ? undefined : cannotAllText(lacking);
}

/**
 * What a refusal for a hub says of what a page holds, by what the page holds. A page names what it lists (`of: 'riders'`, a member of this list) and writes no sentence of its own (the review of
 * f6cf02b: six pages each wrote "These … are at a hub your account does not work in."), so that the words of a refusal are one table's whatever the screen. A list is "these"; a person and a
 * linked request are one.
 */
const OUTSIDE_HUBS_OF = {
  'pickup requests': 'These pickup requests are at a hub your account does not work in.',
  'pickup runs': 'These pickup runs are at a hub your account does not work in.',
  'failed pickups': 'These failed pickups are at a hub your account does not work in.',
  handshakes: 'These handshakes are at a hub your account does not work in.',
  'count differences': 'These count differences are at a hub your account does not work in.',
  'collection disputes': 'These collection disputes are at a hub your account does not work in.',
  'this stop': 'This stop is at a hub your account does not work in.',
  runs: 'These runs were handed over at a hub your account does not work in.',
  'this run': 'This run was handed over at a hub your account does not work in.',
  'missing parcels': 'These parcels went missing at a hub your account does not work in.',
  messages: 'These messages are at a hub your account does not work in.',
  orders: 'These orders are at a hub your account does not work in.',
  'this order': 'This order is at a hub your account does not work in.',
  'this vendor': 'This vendor is at a hub your account does not work in.',
  'closed vendors': 'These closed vendors are at a hub your account does not work in.',
  'changes of who pays': 'These changes of who pays are at a hub your account does not work in.',
  'changes of address': 'These changes of address are at a hub your account does not work in.',
  vendors: 'These vendors are at a hub your account does not work in.',
  riders: 'These riders are at a hub your account does not work in.',
  'vendor accounts': 'These vendor accounts are at a hub your account does not work in.',
  'vendor applications': 'These vendor applications are at a hub your account does not work in.',
  'staff profiles': 'These staff profiles are at a hub your account does not work in.',
  'this person': 'This person is at a hub your account does not work in.',
  'a linked request':
    'It belongs to a hub your account does not work in, or it is no longer there.',
} as const;

/** What a page can say it holds when a refusal is for a hub (see {@link refusalText}). */
export type HeldBy = keyof typeof OUTSIDE_HUBS_OF;

/**
 * The sentence of a refusal of authority, **one function for every screen** (PRODUCT_DESIGN_DIRECTION section 6.5): a missing permission is what the account cannot do, in plain words and never
 * the key ({@link cannotText}); a higher authority is told as that; a hub is told as the hub of what the page holds when it says what it holds (`of`), and as "this record" when it does not;
 * a different approver and an act the record does not allow are told as they are. The kit's refusal components (`ForbiddenState`, `ForbiddenPage`) and every page that words a refusal call it,
 * so that two screens never tell the same refusal in two ways (the staff list told every kind as a missing key). `kind` is `Problem.forbidden`; `undefined` is a refusal for want of a key.
 */
export function refusalText(
  kind: ForbiddenKind | undefined,
  permission: string | undefined,
  options: { readonly doing?: CapabilityWords; readonly of?: HeldBy } = {},
): string {
  switch (kind) {
    case 'insufficient-authority':
      return 'This needs a higher authority than your session has.';
    case 'outside-hubs':
      return options.of === undefined
        ? 'This record belongs to a hub your account does not work in.'
        : OUTSIDE_HUBS_OF[options.of];
    case 'approval-required':
      return 'A different approver decides this.';
    case 'unavailable-here':
      return 'This cannot be done for this record as it stands.';
    case 'permission-missing':
    case undefined:
      return cannotText(permission, options.doing);
  }
}

/** Every sentence a hub refusal can be, for the test that holds each to plain words with no key and no role in it. */
export const OUTSIDE_HUBS_SENTENCES: readonly string[] = Object.values(OUTSIDE_HUBS_OF);

/** The permission keys that have words, for the test that holds the table to the catalogue and to the source. */
export const CAPABILITY_KEYS: readonly string[] = Object.keys(CAPABILITY);

/** Every wording the table can give, for the test that holds each to a plain sentence with no key in it. */
export const CAPABILITY_WORDS: readonly CapabilityWords[] = [
  ...Object.values(CAPABILITY),
  ...READ_WITH_THE_SAME_KEY,
];
