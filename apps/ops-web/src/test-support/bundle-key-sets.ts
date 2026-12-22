/**
 * The permission keys each seeded staff bundle holds, written out here by hand, **for the navigation tests only**.
 *
 * The Ops Portal names no role and decides nothing from one: it sees the keys a session holds and nothing else (surfaces/ops-portal.md
 * section 4). A test that wants to know what a person of a given kind would see needs the keys that kind of person holds, and the one place
 * that says so is the seed (`apps/api/src/tools/seed/bundles.ts`, which the Ops Portal must not import). These are a copy of it, labelled
 * with the bundle's name so a reader of a test sees whose view it is, and `scripts/shell-bundles.test.ts` fails when the seed and this copy
 * drift apart, so a new grant cannot leave the navigation tests describing a person who no longer exists.
 *
 * This file is never imported by application code (`test/navigation-no-roles.test.ts` holds that).
 */
/**
 * The keys SLICE-001 gives Ops Staff (S1.8; `OPS_STAFF_KEYS_001` of the seed), and the keys that start at Senior Ops
 * (`SENIOR_ONLY_KEYS_001`): Senior Ops and Platform Admin hold both lists, Ops Staff the first.
 */
const OPS_STAFF_KEYS_001 = [
  'fleet.custody.accept',
  'fleet.custody.initiate',
  'fleet.custody.read',
  'hub.intake.close',
  'hub.intake.count',
  'hub.intake.itemize',
  'hub.read',
  'pickup.exception.approve',
  'pickup.exception.request',
  'pickup.failure.resolve',
  'pickup.handshake.override',
  'pickup.manifest.assign',
  'pickup.manifest.create',
  'pickup.manifest.dispatch',
  'pickup.read',
  'pickup.request.cancel',
  'pickup.request.cancel_chargeable',
  'pickup.request.confirm',
  'pickup.request.create',
  'pickup.stop.skip',
  'pricing.correction.create',
  'pricing.read',
  'vendor.pickup_location.manage',
] as const;

const SENIOR_ONLY_KEYS_001 = [
  'hub.intake.close_exception',
  'hub.osd.adjudicate',
  'pickup.attempt.extend',
  'pickup.cancellation_charge.waive',
  'pickup.handshake.resolve',
  'pricing.correction.approve',
] as const;

/**
 * The key of the Ops message log (S1.12e; `NOTIFICATION_READ_GRANTS` of the seed, "A S P · own hub, P at all hubs"): the three staff bundles hold it, and
 * Finance, a vendor and a rider do not.
 */
const NOTIFICATION_KEYS = ['notification.read'] as const;

/**
 * The keys of controlled repricing (S1.39g; `REPRICE_GRANTS` of the seed, permissions.md section 7): the request is Ops Staff's, Senior Ops' and the Platform Admin's, and the decision is Senior Ops' and the Platform Admin's.
 */
const REPRICE_REQUEST_KEYS = ['pricing.reprice.request'] as const;
const REPRICE_DECIDE_KEYS = ['pricing.reprice.approve'] as const;

/**
 * The keys of a vendor's suspension and its consequences (SLICE-008, Milestone D; `VENDOR_SUSPENSION_GRANTS` of the seed, permissions.md section 7): Senior Ops holds the three that are a hub's, and the Platform Admin those
 * three and the three that are its alone. Ops Staff hold none of them.
 */
const VENDOR_STANDING_HUB_KEYS = [
  'vendor.held_parcel.decide',
  'vendor.suspension.create',
  'vendor.suspension.lift',
] as const;
const VENDOR_STANDING_ADMIN_KEYS = [
  'vendor.held_parcel.escalate',
  'vendor.organization.terminate',
  'vendor.security_hold.manage',
] as const;

/** The two keys of a vendor's account allowance (SLICE-008, Milestone C; `VENDOR_ALLOWANCE_GRANTS` of the seed): the Platform Admin's alone. */
const VENDOR_ALLOWANCE_KEYS = ['vendor.allowance.disable', 'vendor.allowance.enable'] as const;

/**
 * The keys of a rider's standing (SLICE-009, Milestone B; `RIDER_STANDING_GRANTS` of the seed, permissions.md section 7): Ops Staff hold the availability key alone, and Senior Ops and the Platform Admin hold
 * all four (the other three are the staff keys of a suspension, of its lifting and of an offboarding, which a rider's acts reuse).
 */
const RIDER_AVAILABILITY_KEYS = ['staff.rider_availability.set'] as const;
const RIDER_STANDING_KEYS = [
  'staff.identity.offboard',
  'staff.suspension.create',
  'staff.suspension.lift',
] as const;

/**
 * The two keys of a staff member's bundle change (SLICE-009, Milestone D; `BUNDLE_CHANGE_GRANTS` of the seed, permissions.md section 7): Senior Ops and the Platform Admin hold both, Ops Staff neither (D-09-09 (c)). No menu entry or route is behind
 * them: they open the acts of the *Authority* panel of a staff record.
 */
const BUNDLE_CHANGE_KEYS = ['permission.bundle.approve', 'permission.bundle.assign'] as const;

/**
 * The key of an officer's close of a run in the hub's name (SLICE-001 Stage 5, 1c; `RUN_CLOSE_GRANTS` of the seed, permissions.md section 7; D-CL2): Senior Ops and the Platform Admin hold it, Ops Staff do
 * not. It opens the act *Close the run* of a run's custody section, and no menu entry or route.
 */
const RUN_CLOSE_KEYS = ['hub.handover.record'] as const;

/**
 * The key of the reopen of a closed intake (SLICE-001 Stage 5, item 2; `INTAKE_REOPEN_GRANTS` of the seed, permissions.md section 7; D-CL9): Senior Ops and the Platform Admin hold it, Ops Staff do not. It opens
 * the act *Reopen this vendor* of the close page, and no menu entry or route.
 */
const INTAKE_REOPEN_KEYS = ['hub.intake.reopen'] as const;

/**
 * The key of the link to a first authenticator (D-09-22; `FIRST_AUTHENTICATOR_GRANTS` of the seed, permissions.md section 7, "S P · own hub, P at all hubs"): Senior Ops and the Platform Admin
 * hold it, Ops Staff do not. No menu entry is behind it: it opens an act of a staff record.
 */
const FIRST_AUTHENTICATOR_KEYS = ['staff.mfa.enrol'] as const;

/**
 * The key of the correction of a vendor's business contact (SLICE-008, D-08-15 (4); `CONTACT_CORRECTION_GRANTS` of the seed, permissions.md section 7, "S P · own hub, P at all hubs"): Senior Ops and the Platform Admin hold it,
 * Ops Staff do not (the approver reviewed the contact). No menu entry is behind it: it opens an act of a vendor's record.
 */
const CONTACT_CORRECTION_KEYS = ['vendor.contact.correct'] as const;

/**
 * The keys of blocking an ad-hoc sender and of lifting the block (SLICE-008, D-08-09; `SENDER_BLOCK_GRANTS` of the seed, permissions.md section 7, "S P · own hub, P at all hubs"): Senior Ops and the Platform Admin hold both,
 * Ops Staff neither. No menu entry is behind them: they open the acts of the *Sender block* panel of a walk-in's request.
 */
const SENDER_BLOCK_KEYS = ['vendor.sender_block.create', 'vendor.sender_block.lift'] as const;

/**
 * The key of the recipient's call before dispatch (SLICE-002, task B1; `RECIPIENT_CALL_GRANTS` of the seed, permissions.md section 7): Ops Staff, Senior Ops and the Platform Admin hold it (the Rider too, on its
 * assigned parcels). No menu entry or route is behind it yet: the screens of the call are a later step.
 */
const RECIPIENT_CALL_KEYS = ['dispatch.recipient_confirmation.work'] as const;

/**
 * The keys that build a draft delivery run, order its stops and name its rider (SLICE-002, task C1; `DELIVERY_PLAN_GRANTS` of the seed, permissions.md section 7): Ops Staff and Senior Ops at their hub, the Platform
 * Admin at every hub. No menu entry or route is behind them yet: the screens of a run are a later step.
 */
const DELIVERY_PLAN_KEYS = [
  'dispatch.run.assign',
  'dispatch.run.create',
  'dispatch.run.sequence',
] as const;

/**
 * The keys of a rider's readiness (SLICE-002, task C4; `DELIVERY_READINESS_GRANTS` of the seed): Ops Staff records it; Senior Ops and the Platform Admin also substitute and clear a motorcycle. The Rider holds its own
 * two. No menu entry or route is behind them yet.
 */
const READINESS_KEYS = ['dispatch.readiness.record'] as const;
const MOTORCYCLE_KEYS = ['dispatch.motorcycle.clear', 'dispatch.motorcycle.substitute'] as const;

/**
 * The keys of a delivery promise (SLICE-002; `DELIVERY_COMMITMENT_GRANTS` of the seed, permissions.md section 7; the owner's approval of 16 December 2026): `delivery.commitment.revise` and `delivery.read` for Ops Staff and
 * Senior Ops at their hub and the Platform Admin at every hub. The Rider's and the Vendor's `delivery.read` are of their fixed policies, not of a staff bundle.
 */
const DELIVERY_COMMITMENT_KEYS = ['delivery.commitment.revise', 'delivery.read'] as const;

export const BUNDLE_KEY_SETS = {
  'Ops Staff': [
    'dispatch.read',
    'permission.assignable_bundle.read',
    'settings.reason.read',
    'staff.device.revoke',
    'staff.identity.create',
    'vendor.organization.create',
    'vendor.read',
    ...NOTIFICATION_KEYS,
    ...REPRICE_REQUEST_KEYS,
    ...OPS_STAFF_KEYS_001,
    ...RIDER_AVAILABILITY_KEYS,
    ...RECIPIENT_CALL_KEYS,
    ...DELIVERY_PLAN_KEYS,
    ...READINESS_KEYS,
    ...DELIVERY_COMMITMENT_KEYS,
  ],
  'Senior Ops': [
    ...OPS_STAFF_KEYS_001,
    ...SENIOR_ONLY_KEYS_001,
    ...NOTIFICATION_KEYS,
    ...REPRICE_REQUEST_KEYS,
    ...REPRICE_DECIDE_KEYS,
    ...VENDOR_STANDING_HUB_KEYS,
    ...RIDER_AVAILABILITY_KEYS,
    ...RIDER_STANDING_KEYS,
    ...BUNDLE_CHANGE_KEYS,
    ...RUN_CLOSE_KEYS,
    ...INTAKE_REOPEN_KEYS,
    ...FIRST_AUTHENTICATOR_KEYS,
    ...CONTACT_CORRECTION_KEYS,
    ...SENDER_BLOCK_KEYS,
    ...RECIPIENT_CALL_KEYS,
    ...DELIVERY_PLAN_KEYS,
    ...READINESS_KEYS,
    ...MOTORCYCLE_KEYS,
    ...DELIVERY_COMMITMENT_KEYS,
    'dispatch.read',
    'permission.assignable_bundle.read',
    'settings.reason.read',
    'staff.device.register',
    'staff.device.reregister',
    'staff.device.revoke',
    'staff.identity.approve',
    'staff.identity.create',
    'staff.read',
    'staff.session.revoke',
    'vendor.organization.approve',
    'vendor.organization.create',
    'vendor.read',
  ],
  'Platform Admin': [
    'dispatch.read',
    'permission.assignable_bundle.read',
    'settings.reason.read',
    'staff.credential.recover',
    'staff.device.register',
    'staff.device.reregister',
    'staff.device.revoke',
    'staff.identity.approve',
    'staff.identity.create',
    'staff.mfa.reset',
    'staff.read',
    'staff.session.revoke',
    'vendor.credential.recover',
    'vendor.organization.approve',
    'vendor.organization.create',
    'vendor.read',
    ...NOTIFICATION_KEYS,
    ...REPRICE_REQUEST_KEYS,
    ...REPRICE_DECIDE_KEYS,
    ...OPS_STAFF_KEYS_001,
    ...SENIOR_ONLY_KEYS_001,
    ...VENDOR_STANDING_HUB_KEYS,
    ...VENDOR_STANDING_ADMIN_KEYS,
    ...VENDOR_ALLOWANCE_KEYS,
    ...RIDER_AVAILABILITY_KEYS,
    ...RIDER_STANDING_KEYS,
    ...BUNDLE_CHANGE_KEYS,
    ...RUN_CLOSE_KEYS,
    ...INTAKE_REOPEN_KEYS,
    ...FIRST_AUTHENTICATOR_KEYS,
    ...CONTACT_CORRECTION_KEYS,
    ...SENDER_BLOCK_KEYS,
    ...RECIPIENT_CALL_KEYS,
    ...DELIVERY_PLAN_KEYS,
    ...READINESS_KEYS,
    ...MOTORCYCLE_KEYS,
    ...DELIVERY_COMMITMENT_KEYS,
  ],
  'Finance/Reconciliation': ['pricing.read', 'vendor.read'],
} as const satisfies Record<string, readonly string[]>;

export type BundleName = keyof typeof BUNDLE_KEY_SETS;
