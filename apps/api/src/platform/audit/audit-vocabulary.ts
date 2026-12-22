/**
 * The closed vocabularies and bounds of the audit event (audit.md §3), in one place so that the writer, the table's CHECK
 * constraints and the tests read the same lists. `0006_audit_event.sql` repeats the closed sets; a database test inserts every
 * value listed here and refuses one that is not, so the two cannot drift.
 */

/**
 * The version of the canonical serialisation (`canonical-audit-event.ts`) that an event was written under. A checkpoint hashes the
 * canonical form, so a change to that form is a new version and an old event is read under the version it carries (audit.md §2.1).
 */
export const AUDIT_SERIALISATION_VERSION = 1;

/**
 * `object_type` is "a closed set": the identity events use the entity names of domain-model.md §6.8, and `HUB` is admitted for
 * the list-level boundary event of audit.md §5.4, where the object is the foreign hub represented and not a row. Each slice
 * that introduces an event extends the set in the same change (and in the table's CHECK, by a forward migration).
 */
export const AUDIT_OBJECT_TYPES = [
  'StaffIdentity',
  'RiderIdentity',
  'VendorAccount',
  'VendorCredential',
  'Session',
  'MfaFactor',
  'MfaChallenge',
  'RiderSignInChallenge',
  'SetupGrant',
  'RecoveryRequest',
  'RegisteredDevice',
  'HUB',
  // SLICE-001 (S1.13): the entities the events of the pickup journey are about, named as domain-model.md names them. Added together so that
  // each task of the slice does not need a migration of the audit table's CHECK for the one it writes first.
  'PickupRequest',
  'AdHocSender',
  'PickupManifest',
  'PickupStop',
  'CollectionRecord',
  'CollectionHandshake',
  'CollectionDispute',
  'RunCustodyHandover',
  'PickupIntake',
  'Order',
  'PayerCorrection',
  'Evidence',
  // The role bundle (domain-model.md §6.9), the object of the event a widened bundle writes (audit.md §5.6; migration 0078, audit finding A3).
  'RoleBundle',
  // The compiled fixed policy of the Vendor or the Rider (SECURITY_DESIGN.md §13.10; the registry's `FixedPermissionPolicy`), the object of the event a release that
  // widens it writes (audit.md §5.6; migration 0079, task A3.4). It has no identifier: the policy of an audience is keyed by the audience.
  'FixedPermissionPolicy',
  // SLICE-008 (S8.9, migration 0141): the vendor's application, the object of `vendor.organization.created`, `.approved` and `.rejected` (audit.md §5.6b; domain-model.md §6.16).
  'VendorOrganization',
  // SLICE-008, Milestone B: a vendor's saved pickup location, the object of the four `vendor.pickup_location.*` events (audit.md section 5.6b; migration 0143).
  'VendorPickupLocation',
  // SLICE-008, Milestone C (S8.18): a vendor's account allowance, the object of `vendor.allowance.enabled` and `vendor.allowance.disabled` (audit.md section 5.6b; migration 0146).
  'VendorAccountAllowance',
  // SLICE-008, Milestone D (S8.20 to S8.26): a suspension, one of the items it holds and a vendor-level security hold, the objects of the `vendor.suspension.*`, `vendor.held_parcel.*` and `vendor.security_hold.*` events (migration 0149).
  'VendorSuspension',
  'VendorSuspensionHold',
  'SecurityRiskHold',
  // SLICE-009, Milestone D (S9.27, migration 0167): a staff member's bundle change, the object of `permission.bundle.assign_requested`, `permission.bundle.assigned` and `permission.bundle.change_refused` (audit.md section 5.6; domain-model.md section 6.8.2).
  'BundleChange',
  // SLICE-008 (D-08-09, migration 0189): a block on an ad-hoc sender, the object of `vendor.sender_block.created` and `vendor.sender_block.lifted` (audit.md section 5.6a; domain-model.md section 6.9).
  'AdHocSenderBlock',
  // SLICE-002, task C1 (migration 0203): a delivery run and one of its stops, the objects of the `dispatch.run.*` events (audit.md section 5.3).
  'DeliveryRun',
  'DeliveryStop',
  // SLICE-002, task C4 (migration 0205): a report of a motorcycle, the object of `dispatch.motorcycle.*`.
  'MotorcycleReport',
] as const;

export type AuditObjectType = (typeof AUDIT_OBJECT_TYPES)[number];

export const AUDIT_ACTOR_TYPES = ['STAFF', 'RIDER', 'VENDOR_ACCOUNT', 'SYSTEM'] as const;
export const AUDIT_SURFACES = ['OPS_PORTAL', 'VENDOR_PWA', 'RIDER_ANDROID', 'SYSTEM'] as const;

/**
 * Bounds on what an event may carry. An event is a fact about an act and not a copy of a request, and a ledger that cannot be
 * corrected (it is append-only) must not be able to receive an unbounded or unscreened value. They are engineering limits of
 * this writer, not product values; the table repeats the ones a column can hold.
 */
export const AUDIT_LIMITS = {
  /** Keys in one object of the structured facts. */
  maxKeys: 32,
  /** Nesting of the structured facts (an object in an object counts one). */
  maxDepth: 4,
  maxKeyLength: 64,
  maxStringLength: 512,
  /** The stored size of the structured facts of one field, in bytes of its JSON text. */
  maxJsonBytes: 4096,
  /**
   * The stored size of an event's related identifiers, in bytes of their JSON text: identifiers and nothing else, which the largest act of the delivery run's draft
   * carries in numbers: a run takes at most 64 orders, so its creation names 64 orders and 64 stops (about 5 KB) and the transfer of a whole run names three lists of 64
   * (about 7.7 KB). The other fields keep `maxJsonBytes`.
   */
  maxRelatedIdsBytes: 8192,
  maxNoteLength: 1000,
  maxLabelLength: 200,
  maxStateLength: 64,
  maxBundleLength: 128,
  maxCorrelationLength: 128,
} as const;
