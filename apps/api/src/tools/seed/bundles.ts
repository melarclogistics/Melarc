import { BUILD_FIXED_POLICY } from '../../platform/auth/sessions/build-fixed-policy.js';
import type {
  BUNDLE_AUDIENCES,
  FIXED_POLICY_PRINCIPALS,
  GRANT_TIERS,
  HUB_SCOPES,
  OWNERSHIP_SCOPES,
} from '../../platform/database/schema/reference-data.js';

/**
 * The role bundles the reference seed writes (S0.9; MIGRATION_AND_SEEDING.md section 4; permissions.md section 8;
 * domain-model.md section 6.9): the confirmed staff bundles and the fixed Rider and Vendor bundles.
 *
 * **What a bundle holds is what the catalogue's "Holders" column says, and never what its name suggests, limited to what the slices
 * built so far need** (decision D-11: "grant only approved bundle contents needed by the slice"): the fifteen keys the operations of
 * SLICE-000 require (`SLICE_000_GRANTS`), the thirty-three of SLICE-001 (`SLICE_001_GRANTS`, S1.8) and the Ops message log's
 * `notification.read` (`NOTIFICATION_READ_GRANTS`, S1.12e). A key of a later slice is
 * granted by the migration that slice adds, which raises the bundle's revision as an addition (it ends no session). **A database that
 * was seeded before a slice's keys existed gets them from that slice's migrations (0043 and 0057 for SLICE-001); a new database gets
 * them from this seed, and `slice-001-grants.db.test.ts` holds the two to the same result.** Hub scope is written explicitly on every grant
 * (D-22): `all` only where the catalogue row says all hubs for that holder, `own` for "own hub", `none` where the key is global
 * configuration or the holder's reach is ownership, not a hub.
 *
 * **Not seeded:** Auditor and Executive/Report-consumer (`PROPOSED` in permissions.md section 8: a proposed bundle governs
 * nothing) and Fleet Manager (named only as a holder of `fleet.read`; no slice key reaches it and its contents are not specified
 * beyond "additive to Senior Ops"). The tier of a grant is the holder's letter (`A`, `S`, `P`); the catalogue gives Finance, Rider
 * and Vendor no tier, so theirs is null, which no tier-compared rule is satisfied by.
 *
 * **The Platform Admin holds every key it holds at all hubs** (Product Owner, 5 November 2026; permissions.md section 5; task P1). The
 * three lists of grants below (`SLICE_000_GRANTS`, `SLICE_001_GRANTS`, `NOTIFICATION_READ_GRANTS`) stay as they were written, because
 * they are the content that migrations 0043 and 0057 carry to a database seeded before them (the Platform Admin's operational grants at
 * `own`); `GRANTS`, what a new database is seeded with, is those lists with the Platform Admin's `own` grants made `all`
 * (`platformAdminAtEveryHub`), and migrations 0075 and 0077 bring a database seeded before the decisions to the same (0077 for
 * `staff.device.reregister`, which the decision of 5 November left at the actor's own hub and that of 6 November 2026 widened).
 * `slice-001-grants.db.test.ts` holds the stages to one result. The bundles are limited to the keys the slices built so
 * far need. The Vendor's six keys and the Rider's seven for SLICE-001 are inert until an operation checks them.
 */

/** Stable identifiers of the seeded bundles: what `StaffIdentity.role_bundle_id` and a session's lineage refer to. Never reused. */
export const BUNDLE_IDS = {
  opsStaff: '5eed0001-0000-4000-8000-000000000001',
  seniorOps: '5eed0001-0000-4000-8000-000000000002',
  platformAdmin: '5eed0001-0000-4000-8000-000000000003',
  finance: '5eed0001-0000-4000-8000-000000000004',
  rider: '5eed0001-0000-4000-8000-000000000005',
  vendor: '5eed0001-0000-4000-8000-000000000006',
} as const;

export interface BundleSeed {
  readonly id: string;
  readonly name: string;
  readonly audience: (typeof BUNDLE_AUDIENCES)[number];
  readonly privileged: boolean;
}

export const BUNDLES: readonly BundleSeed[] = [
  { id: BUNDLE_IDS.opsStaff, name: 'Ops Staff', audience: 'STAFF', privileged: false },
  { id: BUNDLE_IDS.seniorOps, name: 'Senior Ops', audience: 'STAFF', privileged: true },
  { id: BUNDLE_IDS.platformAdmin, name: 'Platform Admin', audience: 'STAFF', privileged: true },
  { id: BUNDLE_IDS.finance, name: 'Finance/Reconciliation', audience: 'STAFF', privileged: false },
  { id: BUNDLE_IDS.rider, name: 'Rider', audience: 'RIDER', privileged: false },
  { id: BUNDLE_IDS.vendor, name: 'Vendor', audience: 'VENDOR', privileged: false },
];

export interface GrantSeed {
  readonly bundleId: string;
  readonly permissionKey: string;
  readonly hubScope: (typeof HUB_SCOPES)[number];
  readonly ownershipScope: (typeof OWNERSHIP_SCOPES)[number];
  readonly tier: (typeof GRANT_TIERS)[number] | null;
}

type Scope = (typeof HUB_SCOPES)[number];

const staff = (
  bundleId: string,
  tier: 'A' | 'S' | 'P',
  grants: readonly (readonly [key: string, hub: Scope])[],
): GrantSeed[] =>
  grants.map(([permissionKey, hubScope]) => ({
    bundleId,
    permissionKey,
    hubScope,
    ownershipScope: 'any',
    tier,
  }));

/** The grants SLICE-000 seeded (27 October 2026): the content of a database seeded before SLICE-001, which migration 0043 completes. */
export const SLICE_000_GRANTS: readonly GrantSeed[] = [
  // Ops Staff (holder A): the keys of the slice the catalogue gives A. Not staff.read (withheld from Ops Staff on purpose), not
  // staff.device.register or .reregister (Senior Ops and above: the act that grants access).
  ...staff(BUNDLE_IDS.opsStaff, 'A', [
    ['dispatch.read', 'own'],
    ['permission.assignable_bundle.read', 'none'],
    ['settings.reason.read', 'own'],
    ['staff.device.revoke', 'own'],
    ['staff.identity.create', 'own'],
    ['vendor.read', 'own'],
  ]),
  // Senior Ops (holder S). Not staff.mfa.reset, staff.credential.recover or vendor.credential.recover (Platform Admin alone).
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['dispatch.read', 'own'],
    ['permission.assignable_bundle.read', 'none'],
    ['settings.reason.read', 'own'],
    ['staff.device.register', 'own'],
    ['staff.device.reregister', 'own'],
    ['staff.device.revoke', 'own'],
    ['staff.identity.approve', 'own'],
    ['staff.identity.create', 'own'],
    ['staff.read', 'own'],
    ['staff.session.revoke', 'own'],
    ['vendor.organization.approve', 'own'],
    ['vendor.read', 'own'],
  ]),
  // Platform Admin (holder P), **as first written**: all hubs where the catalogue said P's reach is all hubs; own hub where it said own
  // hub. **The three keys of the staff identity's lifecycle that the catalogue gives `S: own hub · P: all hubs` (staff.read,
  // staff.identity.create, staff.identity.approve) were all-hub for Platform Admin** (Product decision, 22 October 2026): a seeded
  // Platform Admin has no primary hub, so its own hub is none, and it would read, create and approve no identity at all. The scope is
  // the grant's; being a Platform Admin is no bypass. The remaining `own` grants below became `all` on 5 November 2026, and the last of them, `staff.device.reregister`, on 6 November 2026 (GRANTS, below).
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['dispatch.read', 'own'],
    ['permission.assignable_bundle.read', 'none'],
    ['settings.reason.read', 'own'],
    ['staff.credential.recover', 'all'],
    ['staff.device.register', 'all'],
    ['staff.device.reregister', 'own'],
    ['staff.device.revoke', 'own'],
    ['staff.identity.approve', 'all'],
    ['staff.identity.create', 'all'],
    ['staff.mfa.reset', 'all'],
    ['staff.read', 'all'],
    ['staff.session.revoke', 'all'],
    ['vendor.credential.recover', 'all'],
    ['vendor.organization.approve', 'own'],
    ['vendor.read', 'all'],
  ]),
  // Finance/Reconciliation (holder Finance): vendor.read at all hubs, "Platform Admin and Finance at all hubs". No tier.
  {
    bundleId: BUNDLE_IDS.finance,
    permissionKey: 'vendor.read',
    hubScope: 'all',
    ownershipScope: 'any',
    tier: null,
  },
  // Rider (holder R): reads for its own assigned work. No hub reach (assignment is the boundary), no tier.
  {
    bundleId: BUNDLE_IDS.rider,
    permissionKey: 'dispatch.read',
    hubScope: 'none',
    ownershipScope: 'assigned',
    tier: null,
  },
  {
    bundleId: BUNDLE_IDS.rider,
    permissionKey: 'settings.reason.read',
    hubScope: 'none',
    ownershipScope: 'assigned',
    tier: null,
  },
  // Vendor (holder V): none of this slice's keys.
];

const own = (keys: readonly string[]): (readonly [key: string, hub: Scope])[] =>
  keys.map((key) => [key, 'own'] as const);

/** What a fixed audience holds: no hub reach (a Rider's boundary is its assignment, a Vendor's its own records) and no tier. */
const fixedAudience = (
  bundleId: string,
  ownershipScope: 'own' | 'assigned',
  keys: readonly string[],
): GrantSeed[] =>
  keys.map((permissionKey) => ({
    bundleId,
    permissionKey,
    hubScope: 'none',
    ownershipScope,
    tier: null,
  }));

/**
 * The keys Ops Staff hold for SLICE-001 (S1.8): every `A` of the catalogue rows the slice's operations name. Includes
 * `pickup.exception.approve`, which the Product Owner gave to every Ops Staff member on 29 October 2026 (D-14: the bundle holds it, and
 * the approving actor is audited; a requester still cannot approve their own request unless a Platform Admin). Not here, because the
 * operation waits for another slice or a decision: `pickup.request.reassign_hub` (SLICE-014), `pickup.request.override_window` and
 * `hub.parcel.assess_handling` (their own slices, D-09), `hub.intake.reopen` (Ops Staff do not hold it: `INTAKE_REOPEN_GRANTS`), `hub.setting.*` and `pricing.structure.*`
 * (no hub administration, D-02), the custody keys of a delivery
 * run's return (`return`, `receive`, `variance_resolve`). `pricing.reprice.*` is granted by `REPRICE_GRANTS` below (S1.39g).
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

/** The keys of the slice that start at Senior Ops (the catalogue's `S P` rows): Ops Staff do not hold them. */
const SENIOR_ONLY_KEYS_001 = [
  'hub.intake.close_exception',
  'hub.osd.adjudicate',
  'pickup.attempt.extend',
  'pickup.cancellation_charge.waive',
  'pickup.handshake.resolve',
  'pricing.correction.approve',
] as const;

const VENDOR_KEYS_001 = [
  'pickup.collection.confirm',
  'pickup.read',
  'pickup.request.cancel',
  'pickup.request.create',
  'pricing.read',
  'vendor.pickup_location.manage',
] as const;

const RIDER_KEYS_001 = [
  'fleet.custody.accept',
  'fleet.custody.read',
  'hub.handover.submit',
  'pickup.collection.confirm',
  'pickup.failure.report',
  'pickup.read',
  'pickup.run.execute',
] as const;

/**
 * The grants SLICE-001 adds (S1.8). Reach is the catalogue's: `own` for every staff grant whose row says own hub, and `all` only for
 * the Platform Admin's `pickup.exception.approve` ("own hub · P: all hubs") and Finance's `pricing.read` (section 8: Finance reads at
 * all hubs). **The Platform Admin's other grants were `own` here, and are `all` in `GRANTS`** (Product Owner, 5 November 2026): a Platform
 * Admin created by the bootstrap has no primary hub, so as first written these reached no hub; the widening is an addition that ends no
 * session (migration 0075). Exported for the migration test: migration 0043 carries these rows, as written, for a database seeded
 * before them.
 */
export const SLICE_001_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', own(OPS_STAFF_KEYS_001)),
  ...staff(BUNDLE_IDS.seniorOps, 'S', own([...OPS_STAFF_KEYS_001, ...SENIOR_ONLY_KEYS_001])),
  ...staff(
    BUNDLE_IDS.platformAdmin,
    'P',
    [...OPS_STAFF_KEYS_001, ...SENIOR_ONLY_KEYS_001].map(
      (key) => [key, key === 'pickup.exception.approve' ? 'all' : 'own'] as const,
    ),
  ),
  {
    bundleId: BUNDLE_IDS.finance,
    permissionKey: 'pricing.read',
    hubScope: 'all',
    ownershipScope: 'any',
    tier: null,
  },
  ...fixedAudience(BUNDLE_IDS.vendor, 'own', VENDOR_KEYS_001),
  ...fixedAudience(BUNDLE_IDS.rider, 'assigned', RIDER_KEYS_001),
];

/**
 * The one grant SLICE-001 adds after migration 0043 (S1.12e): `notification.read`, the key of the Ops message log (permissions.md section
 * 7: "A S P · own hub"). Reach is `own` at the holder's hub as first written, and the Platform Admin's is `all` in `GRANTS` (the same
 * decision as `SLICE_001_GRANTS`). Exported for the migration test: migration 0057 carries these rows, as written, for a database
 * seeded before them.
 */
export const NOTIFICATION_READ_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [['notification.read', 'own']]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['notification.read', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['notification.read', 'own']]),
];

/**
 * The Platform Admin holds every key it holds at all hubs (Product Owner, 5 November 2026; permissions.md section 5). **It is the scope of the
 * grants of the Platform Admin bundle** and not a bypass in code: the authorization step reads each grant's scope as it always did. Only a
 * grant of the Platform Admin bundle whose scope is `own` changes, and only its scope: the key, the ownership scope and the tier (which the
 * maker-checker exception reads) are carried over, a grant of no hub (global configuration) stays so, and no other bundle is touched.
 *
 * **No key is excepted.** `staff.device.reregister` was, from 5 November 2026, on the strength of the decision of 8 October 2026 (a rider's
 * device is replaced in person at a hub); the Product Owner's decision of 6 November 2026 overrides it for the Platform Admin alone, and Senior
 * Ops keep the key at their own hub (this function never touches their bundle). The rider still attends in person; the reason, the
 * verification note and the audit stay mandatory.
 */
export function platformAdminAtEveryHub(grants: readonly GrantSeed[]): GrantSeed[] {
  return grants.map((grant) =>
    grant.bundleId === BUNDLE_IDS.platformAdmin && grant.hubScope === 'own'
      ? { ...grant, hubScope: 'all' as const }
      : grant,
  );
}

/**
 * The grants controlled repricing adds (S1.39g, the Product Owner's brief of 27 November 2026; permissions.md section 7): pricing.reprice.request is A S P and pricing.reprice.approve is S P, at the holder's own hub (the
 * Platform Admin's at every hub, as GRANTS gives it). Exported for the migration test: migration 0130 carries these rows, as written, for a database seeded before them.
 */
export const REPRICE_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [['pricing.reprice.request', 'own']]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['pricing.reprice.request', 'own'],
    ['pricing.reprice.approve', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['pricing.reprice.request', 'own'],
    ['pricing.reprice.approve', 'own'],
  ]),
];

/**
 * The grant that lets Ops create a vendor (SLICE-008, Milestone A, S8.5; permissions.md section 7: `vendor.organization.create` is A S P, own hub, a
 * Platform Admin's at every hub, as GRANTS gives it). It is the maker's half only: `vendor.organization.approve` (Senior Ops, Platform Admin) and
 * `vendor.read` are held already, and the allowance, suspension and termination keys come with their own milestones. Exported for the migration
 * test: migration 0136 carries these rows, as written, for a database seeded before them.
 */
export const VENDOR_CREATE_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [['vendor.organization.create', 'own']]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['vendor.organization.create', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['vendor.organization.create', 'own']]),
];

/**
 * The two keys that let a Platform Admin enable and disable a vendor's account allowance (SLICE-008, Milestone C, S8.18; permissions.md section 7: `vendor.allowance.enable` and `.disable` are P only, at every hub). The keys were in
 * the catalogue and in no bundle: only the Platform Admin holds them, and no other bundle is touched. Exported for the migration test: migration 0148 carries these rows, as written, for a database seeded before them.
 */
export const VENDOR_ALLOWANCE_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['vendor.allowance.enable', 'own'],
    ['vendor.allowance.disable', 'own'],
  ]),
];

/**
 * The six keys of a vendor's suspension and its consequences (SLICE-008, Milestone D; permissions.md section 7): Senior Ops holds the three that are a hub's, each at its own hub, and the Platform Admin those three at every hub and the
 * three that are its alone. The keys were in the catalogue and in no bundle. Exported for the migration test: migration 0151 carries these rows, as written, for a database seeded before them.
 */
export const VENDOR_SUSPENSION_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['vendor.suspension.create', 'own'],
    ['vendor.suspension.lift', 'own'],
    ['vendor.held_parcel.decide', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['vendor.suspension.create', 'own'],
    ['vendor.suspension.lift', 'own'],
    ['vendor.held_parcel.decide', 'own'],
    ['vendor.held_parcel.escalate', 'own'],
    ['vendor.organization.terminate', 'own'],
    ['vendor.security_hold.manage', 'own'],
  ]),
];

/**
 * The four keys of a rider's standing (SLICE-009, Milestone B, S9.13; permissions.md section 7; the Product Owner's decision of 4 December 2026, D-09-03). Two were in the catalogue and in no bundle (`staff.suspension.create`,
 * `staff.identity.offboard`: their rows already said *Ops Staff member or Rider*), and two are new (`staff.suspension.lift`, `staff.rider_availability.set`). Senior Ops holds the three that are a hub's decision, each at its own hub;
 * Ops Staff hold only the availability, which is routine and reversible; the Platform Admin holds all four at every hub, as GRANTS gives it. Nobody else is given them, and the staff acts that share three of the keys (the
 * suspension, its lift and the offboarding of a staff member) are Milestone C's, which finds the keys held. Exported for the migration test: migration 0160 carries these rows, as written, for a database seeded before them.
 */
export const RIDER_STANDING_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [['staff.rider_availability.set', 'own']]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['staff.suspension.create', 'own'],
    ['staff.suspension.lift', 'own'],
    ['staff.identity.offboard', 'own'],
    ['staff.rider_availability.set', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['staff.suspension.create', 'own'],
    ['staff.suspension.lift', 'own'],
    ['staff.identity.offboard', 'own'],
    ['staff.rider_availability.set', 'own'],
  ]),
];

/**
 * The two keys of a bundle change (SLICE-009, Milestone D, S9.27; permissions.md sections 6 and 7; the Product Owner's decision of 5 December 2026, D-09-09). Both were in the catalogue and in no bundle. Senior Ops holds them at its own hub (tier S) and the Platform Admin at every hub (tier P, as GRANTS gives
 * it); **Ops Staff do not hold `permission.bundle.assign`** (D-09-09 (c): the key is narrowed to the two bundles that hold `staff.read`, which closes the reader gap of Gate PD-3R2). Nobody else is given them. Exported for the migration test: migration 0168 carries these rows, as written, for a database seeded before them.
 */
export const BUNDLE_CHANGE_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['permission.bundle.assign', 'own'],
    ['permission.bundle.approve', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['permission.bundle.assign', 'own'],
    ['permission.bundle.approve', 'own'],
  ]),
];

/**
 * The key of the reopen of a closed intake (SLICE-001, Stage 5, item 2; D-CL9; permissions.md section 7; the Product Owner's decisions of 5 and 9 December 2026): `hub.intake.reopen` has been in the catalogue since
 * the first seed and was granted to nobody (D-07 deferred it); Senior Ops now holds it at its own hub (tier S) and the Platform Admin at every hub (tier P, as GRANTS gives it). Ops Staff do not hold it, nor does
 * anyone else. Exported for the migration test: migration 0192 carries these rows (the Platform Admin's at every hub, as written there) for a database seeded before them.
 */
export const INTAKE_REOPEN_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['hub.intake.reopen', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['hub.intake.reopen', 'own']]),
];

/**
 * The key of the close of a run in the hub's name (SLICE-001, Stage 5, 1c; D-CL2; permissions.md section 7; the Product Owner's approval of 8 December 2026): `hub.handover.record` is a new key,
 * held by Senior Ops at its own hub (tier S) and the Platform Admin at every hub (tier P, as GRANTS gives it). Ops Staff do not hold it, nor does anyone else. Exported for the migration test:
 * migration 0183 carries these rows (the Platform Admin's at every hub, as written there) for a database seeded before them.
 */
export const RUN_CLOSE_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['hub.handover.record', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['hub.handover.record', 'own']]),
];

/**
 * The key of a first authenticator (SLICE-009, D-09-22; permissions.md section 7; the Product Owner's decision of 8 December 2026): Senior Ops
 * sends the link to a person of its own hub (tier S) and the Platform Admin to a person of any hub (tier P, as GRANTS gives it). The key is new;
 * nobody else is given it. Exported for the migration test: migration 0186 carries these rows, as written, for a database seeded before them,
 * and puts the key in its catalogue first.
 */
export const FIRST_AUTHENTICATOR_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['staff.mfa.enrol', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['staff.mfa.enrol', 'own']]),
];

/**
 * The key of the correction of a vendor's business contact (SLICE-008, D-08-15 (4); permissions.md section 7; the Product Owner's approval of 9 December 2026): Senior Ops
 * corrects the contact of a vendor of its own hub (tier S) and the Platform Admin that of a vendor of any hub (tier P, as GRANTS gives it). The key is new; Ops Staff are not
 * given it (the approver reviewed the contact, and an unreviewed change would undo that) and nobody else is. Exported for the migration test: migration 0188 carries these
 * rows, as written, for a database seeded before them, and puts the key in its catalogue first.
 */
export const CONTACT_CORRECTION_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['vendor.contact.correct', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['vendor.contact.correct', 'own']]),
];

/**
 * The keys of blocking an ad-hoc sender and of lifting the block (SLICE-008, D-08-09; permissions.md section 7; the Product Owner's approval of 9 December 2026): Senior Ops blocks a sender in its own hub and lifts a
 * block of its hub (tier S), and the Platform Admin blocks everywhere and lifts any block, alone a platform-wide one (tier P, as GRANTS gives it). `vendor.sender_block.create` has been in the catalogue since the first
 * seed and was granted to nobody (no operation used it); `vendor.sender_block.lift` is new. Ops Staff hold neither. Exported for the migration test: migration 0190 carries these rows, as written, for a database
 * seeded before them, and puts the new key in its catalogue first.
 */
export const SENDER_BLOCK_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['vendor.sender_block.create', 'own'],
    ['vendor.sender_block.lift', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['vendor.sender_block.create', 'own'],
    ['vendor.sender_block.lift', 'own'],
  ]),
];

/**
 * The key of the recipient's call before dispatch (SLICE-002, task B1; permissions.md section 7, `dispatch.recipient_confirmation.work`: "A S P, R ·
 * A S: own hub · P: all hubs · R: assigned parcels"; the Product Owner's ruling of 6 December 2026: the rider makes the first call, and Ops may call
 * too). It was in the catalogue and in no bundle. Ops Staff and Senior Ops hold it at their own hub, the Platform Admin at every hub (as GRANTS
 * gives it), and the Rider's fixed bundle on its assigned parcels, which raised the Rider's fixed-policy revision to 3 (BUILD_FIXED_POLICY).
 * Escalation and the location-change decision are Ops-only acts under the same key (the operations refuse a rider), and arrive with B2 and B5.
 * Exported for the migration test: migration 0195 carries these rows, as written, for a database seeded before them.
 */
export const RECIPIENT_CALL_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [['dispatch.recipient_confirmation.work', 'own']]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [['dispatch.recipient_confirmation.work', 'own']]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [['dispatch.recipient_confirmation.work', 'own']]),
  ...fixedAudience(BUNDLE_IDS.rider, 'assigned', ['dispatch.recipient_confirmation.work']),
];

/**
 * The keys that build a draft delivery run, order its stops and name its rider (SLICE-002, task C1; permissions.md section 7, `dispatch.run.create`, `dispatch.run.sequence` and
 * `dispatch.run.assign`: "A S P · A S: own hub · P: all hubs", MSC-DEC-232). They were in the catalogue and in no bundle. Ops Staff and Senior Ops hold them at their own hub, the Platform Admin at every
 * hub (as GRANTS gives it); no Rider, Vendor or Finance. Exported for the migration test: migration 0204 carries these rows, as written, for a database seeded before them.
 */
export const DELIVERY_PLAN_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [
    ['dispatch.run.create', 'own'],
    ['dispatch.run.sequence', 'own'],
    ['dispatch.run.assign', 'own'],
  ]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['dispatch.run.create', 'own'],
    ['dispatch.run.sequence', 'own'],
    ['dispatch.run.assign', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['dispatch.run.create', 'own'],
    ['dispatch.run.sequence', 'own'],
    ['dispatch.run.assign', 'own'],
  ]),
];

/**
 * The keys of a day's readiness (SLICE-002, task C4; permissions.md section 7): `dispatch.readiness.record` for Ops Staff and Senior Ops at their hub,
 * the Platform Admin at every hub and the Rider for itself; `dispatch.motorcycle.substitute` and `.clear` for Senior Ops at its hub and the Platform
 * Admin at every hub (`S P`). The Rider also gains `dispatch.run.execute` (its reorder, and later its receipt and start): one release of the Rider's
 * fixed policy for the whole slice's rider acts, to revision 4 (BUILD_FIXED_POLICY). New keys: migration 0206 puts them in the catalogue of a database
 * seeded before them. Exported for the migration test.
 */
export const DELIVERY_READINESS_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [['dispatch.readiness.record', 'own']]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['dispatch.readiness.record', 'own'],
    ['dispatch.motorcycle.substitute', 'own'],
    ['dispatch.motorcycle.clear', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['dispatch.readiness.record', 'own'],
    ['dispatch.motorcycle.substitute', 'own'],
    ['dispatch.motorcycle.clear', 'own'],
  ]),
  ...fixedAudience(BUNDLE_IDS.rider, 'assigned', [
    'dispatch.readiness.record',
    'dispatch.run.execute',
  ]),
];

/**
 * The keys of a delivery promise (permissions.md section 7; the owner's approval of 16 December 2026): `delivery.commitment.revise` for Ops Staff and Senior Ops at their hub and the Platform Admin at every
 * hub, and `delivery.read` for the same officers, the Rider on its assigned parcels and the Vendor on its own orders. A rider never revises. One release each of the Vendor's (revision 3) and the Rider's
 * (revision 5) fixed policy. Exported for the migration test: migration 0223 carries these rows, as written, for a database seeded before them.
 */
export const DELIVERY_COMMITMENT_GRANTS: readonly GrantSeed[] = [
  ...staff(BUNDLE_IDS.opsStaff, 'A', [
    ['delivery.commitment.revise', 'own'],
    ['delivery.read', 'own'],
  ]),
  ...staff(BUNDLE_IDS.seniorOps, 'S', [
    ['delivery.commitment.revise', 'own'],
    ['delivery.read', 'own'],
  ]),
  ...staff(BUNDLE_IDS.platformAdmin, 'P', [
    ['delivery.commitment.revise', 'own'],
    ['delivery.read', 'own'],
  ]),
  ...fixedAudience(BUNDLE_IDS.rider, 'assigned', ['delivery.read']),
  ...fixedAudience(BUNDLE_IDS.vendor, 'own', ['delivery.read']),
];

/**
 * The Vendor's own submissions about its held parcels (SLICE-002, task B3; permissions.md section 7; the owner's instruction of 16 December 2026): `vendor.contact_assistance.submit` for the Vendor on its own
 * orders. One release of the Vendor's fixed policy (revision 4). Exported for the migration test: migration 0228 carries these rows for a database seeded before them.
 */
export const CONTACT_ASSISTANCE_GRANTS: readonly GrantSeed[] = [
  ...fixedAudience(BUNDLE_IDS.vendor, 'own', ['vendor.contact_assistance.submit']),
];

/** What a new database is seeded with. */
export const GRANTS: readonly GrantSeed[] = platformAdminAtEveryHub([
  ...SLICE_000_GRANTS,
  ...SLICE_001_GRANTS,
  ...NOTIFICATION_READ_GRANTS,
  ...REPRICE_GRANTS,
  ...VENDOR_CREATE_GRANTS,
  ...VENDOR_ALLOWANCE_GRANTS,
  ...VENDOR_SUSPENSION_GRANTS,
  ...RIDER_STANDING_GRANTS,
  ...BUNDLE_CHANGE_GRANTS,
  ...RUN_CLOSE_GRANTS,
  ...FIRST_AUTHENTICATOR_GRANTS,
  ...CONTACT_CORRECTION_GRANTS,
  ...SENDER_BLOCK_GRANTS,
  ...INTAKE_REOPEN_GRANTS,
  ...RECIPIENT_CALL_GRANTS,
  ...DELIVERY_PLAN_GRANTS,
  ...DELIVERY_READINESS_GRANTS,
  ...DELIVERY_COMMITMENT_GRANTS,
  ...CONTACT_ASSISTANCE_GRANTS,
]);

export interface FixedPolicySeed {
  readonly principalType: (typeof FIXED_POLICY_PRINCIPALS)[number];
  readonly revision: number;
  readonly minimumRevision: number;
}

/**
 * One row for each of Vendor and Rider: **the revision of the build that seeds** and floor 1 (MIGRATION_AND_SEEDING.md section 5.1). The
 * revision is the latest released one (SECURITY_DESIGN.md section 13.10), so a database seeded today holds what a database seeded at the
 * first release and migrated since holds; and the floor is 1, because nothing has been reduced. A revision that trailed the build would
 * make the next reduction raise the floor from too low a number and end no session (found by the release of SLICE-001).
 */
export const FIXED_POLICIES: readonly FixedPolicySeed[] = [
  { principalType: 'VENDOR', revision: BUILD_FIXED_POLICY.VENDOR ?? 1, minimumRevision: 1 },
  { principalType: 'RIDER', revision: BUILD_FIXED_POLICY.RIDER ?? 1, minimumRevision: 1 },
];
