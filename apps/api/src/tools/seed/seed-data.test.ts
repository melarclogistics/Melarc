import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BUNDLE_AUDIENCES,
  FIXED_POLICY_PRINCIPALS,
  GRANT_TIERS,
  HUB_SCOPES,
  IDENTITY_REASON_DOMAINS,
  OWNERSHIP_SCOPES,
  PERMISSION_DOMAINS,
  REASON_FAILURE_CATEGORIES,
  WORKFLOW_REASON_DOMAINS,
} from '../../platform/database/schema/reference-data.js';
import {
  parseCarryoverReasons,
  parseIdentityReasons,
  parseOverCountReasons,
  parsePermissionCatalogue,
  parsePickupCatalogueReasons,
  parseRecipientContactReasons,
  parseSettings,
  parseStopSkipReasons,
  statedGrantableKeys,
} from '../../test-support/seed-documents.js';
import { BUILD_FIXED_POLICY } from '../../platform/auth/sessions/build-fixed-policy.js';
import {
  BUNDLES,
  BUNDLE_IDS,
  FIXED_POLICIES,
  GRANTS,
  NOTIFICATION_READ_GRANTS,
  REPRICE_GRANTS,
  BUNDLE_CHANGE_GRANTS,
  CONTACT_CORRECTION_GRANTS,
  INTAKE_REOPEN_GRANTS,
  SENDER_BLOCK_GRANTS,
  FIRST_AUTHENTICATOR_GRANTS,
  RECIPIENT_CALL_GRANTS,
  DELIVERY_PLAN_GRANTS,
  DELIVERY_READINESS_GRANTS,
  DELIVERY_COMMITMENT_GRANTS,
  CONTACT_ASSISTANCE_GRANTS,
  RIDER_STANDING_GRANTS,
  RUN_CLOSE_GRANTS,
  SLICE_000_GRANTS,
  SLICE_001_GRANTS,
  VENDOR_ALLOWANCE_GRANTS,
  VENDOR_SUSPENSION_GRANTS,
  VENDOR_CREATE_GRANTS,
} from './bundles.js';
import { HUBS } from './hubs.js';
import { PERMISSION_KEYS } from './permission-keys.js';
import { IDENTITY_REASONS } from './reasons.js';
import { SETTINGS } from './settings.js';
import { WORKFLOW_REASONS } from './workflow-reasons.js';

const ROOT = resolve(import.meta.dirname, '../../../../..');
const read = (path: string): string =>
  readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r', '');
const PERMISSIONS = read('contracts/permissions.md');
const SETTINGS_DOC = read('contracts/settings.md');
const DOMAIN_MODEL = read('contracts/domain-model.md');
const OPENAPI = read('contracts/openapi.yaml');

const CATALOGUE = parsePermissionCatalogue(PERMISSIONS);

/**
 * The reference seeds against the documents that own them (S0.9; Family Z: the authority is read, not copied). Nothing here
 * compares a count with a number typed into the test: what a document states is read from the document.
 */
describe('the permission catalogue (permissions.md section 7)', () => {
  // Break caught: a key added to the document and not to the seed (an unseeded key is unknown, so denied), or seeded and not in the
  // document (an authority nobody approved).
  it('is exactly the keys of the document', () => {
    expect([...PERMISSION_KEYS].toSorted()).toEqual(CATALOGUE.map((row) => row.key).toSorted());
  });

  it('is as many keys as the document says it grants, each once', () => {
    expect(PERMISSION_KEYS.length).toBe(statedGrantableKeys(PERMISSIONS));
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
  });

  // Break caught: a key whose first part is not one of the seventeen domains (the table's own check would refuse the row at the seed).
  it('uses only the closed list of domains', () => {
    for (const key of PERMISSION_KEYS) {
      expect(PERMISSION_DOMAINS as readonly string[], key).toContain(key.split('.')[0]);
    }
  });
});

describe('the bundles', () => {
  const byId = new Map(BUNDLES.map((bundle) => [bundle.id, bundle]));
  const nameOf = (id: string) => byId.get(id)?.name ?? '?';
  /** The letter the catalogue's "Holders" column uses for each bundle. */
  const HOLDER_OF: Record<string, string> = {
    [BUNDLE_IDS.opsStaff]: 'A',
    [BUNDLE_IDS.seniorOps]: 'S',
    [BUNDLE_IDS.platformAdmin]: 'P',
    [BUNDLE_IDS.finance]: 'Finance',
    [BUNDLE_IDS.rider]: 'R',
    [BUNDLE_IDS.vendor]: 'V',
  };

  it('has the confirmed staff bundles and the two fixed ones, each once, with the privileged flag the contract states', () => {
    expect(BUNDLES.map((bundle) => bundle.name).toSorted()).toEqual([
      'Finance/Reconciliation',
      'Ops Staff',
      'Platform Admin',
      'Rider',
      'Senior Ops',
      'Vendor',
    ]);
    expect(new Set(BUNDLES.map((bundle) => bundle.id)).size).toBe(BUNDLES.length);
    expect(new Set(BUNDLES.map((bundle) => bundle.name)).size).toBe(BUNDLES.length);
    // domain-model.md section 6.9: privileged for Senior Ops and Platform Admin and for no other.
    expect(
      BUNDLES.filter((bundle) => bundle.privileged)
        .map((bundle) => bundle.name)
        .toSorted(),
    ).toEqual(['Platform Admin', 'Senior Ops']);
    for (const bundle of BUNDLES) {
      expect(BUNDLE_AUDIENCES as readonly string[], bundle.name).toContain(bundle.audience);
    }
  });

  // Break caught: a Rider or Vendor bundle assignable to a human staff identity, or a staff bundle that is not offered.
  it('gives Rider and Vendor their own fixed audiences, and the staff bundles STAFF', () => {
    expect(byId.get(BUNDLE_IDS.rider)?.audience).toBe('RIDER');
    expect(byId.get(BUNDLE_IDS.vendor)?.audience).toBe('VENDOR');
    for (const id of [
      BUNDLE_IDS.opsStaff,
      BUNDLE_IDS.seniorOps,
      BUNDLE_IDS.platformAdmin,
      BUNDLE_IDS.finance,
    ]) {
      expect(byId.get(id)?.audience, nameOf(id)).toBe('STAFF');
    }
  });

  // Break caught: a stable identifier that is not a UUID, which the table's primary key and a session's lineage would refuse.
  it('has stable UUID identifiers', () => {
    for (const bundle of BUNDLES)
      expect(bundle.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  describe('their grants', () => {
    // The keys SLICE-000's operations need (D-11: grant only the approved contents the slice needs). Derived from the contract:
    // every `x-permission` of an operation this slice builds that names a key of the catalogue.
    const SLICE_000_KEYS = [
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
      'vendor.read',
    ];
    // The keys the operations of SLICE-001 need (S1.8; its plan names the operations): the same rule, applied to the pickup, hub intake,
    // price correction, custody handover and saved-location operations. Left out on purpose, each because its operation waits for
    // another slice or for a decision: `pickup.request.reassign_hub` (SLICE-014), `pickup.request.override_window` and
    // `hub.parcel.assess_handling` (their own slices, D-09), `hub.intake.reopen` (Ops Staff do not hold it: `INTAKE_REOPEN_GRANTS`), `hub.setting.*` and
    // `pricing.structure.*` (no hub administration, D-02), the
    // `fleet.custody` keys of a delivery run's return (`return`, `receive`, `variance_resolve`).
    const SLICE_001_KEYS = [
      'fleet.custody.accept',
      'fleet.custody.initiate',
      'fleet.custody.read',
      'hub.handover.submit',
      'hub.intake.close',
      'hub.intake.close_exception',
      'hub.intake.count',
      'hub.intake.itemize',
      'hub.osd.adjudicate',
      'hub.read',
      'pickup.attempt.extend',
      'pickup.cancellation_charge.waive',
      'pickup.collection.confirm',
      'pickup.exception.approve',
      'pickup.exception.request',
      'pickup.failure.report',
      'pickup.failure.resolve',
      'pickup.handshake.override',
      'pickup.handshake.resolve',
      'pickup.manifest.assign',
      'pickup.manifest.create',
      'pickup.manifest.dispatch',
      'pickup.read',
      'pickup.request.cancel',
      'pickup.request.cancel_chargeable',
      'pickup.request.confirm',
      'pickup.request.create',
      'pickup.run.execute',
      'pickup.stop.skip',
      'pricing.correction.approve',
      'pricing.correction.create',
      'pricing.read',
      'vendor.pickup_location.manage',
    ];
    // S1.12e: the key of the Ops message log, granted by its own migration (0057) and its own list (NOTIFICATION_READ_GRANTS).
    const SLICE_001_NOTIFICATION_KEYS = ['notification.read'];
    // S1.39g: the two keys of controlled repricing, granted by their own migration (0130) and their own list (REPRICE_GRANTS).
    const SLICE_001_REPRICE_KEYS = ['pricing.reprice.approve', 'pricing.reprice.request'];
    // S8.5 (SLICE-008, Milestone A): the one key that lets Ops create a vendor, granted by its own migration (0136) and its own list (VENDOR_CREATE_GRANTS).
    // The other keys of the slice (the allowance, the suspension, the held items, the termination) are granted by the milestones that build them.
    const SLICE_008_ONBOARDING_KEYS = ['vendor.organization.create'];
    // S8.18 (SLICE-008, Milestone C): the two keys of the account allowance, Platform Admin alone, granted by migration 0148 and the list VENDOR_ALLOWANCE_GRANTS.
    const SLICE_008_ALLOWANCE_KEYS = ['vendor.allowance.disable', 'vendor.allowance.enable'];
    // S8.20 to S8.26 (SLICE-008, Milestone D): the six keys of suspension and its consequences, granted by migration 0151 and the list VENDOR_SUSPENSION_GRANTS.
    const SLICE_008_SUSPENSION_KEYS = [
      'vendor.held_parcel.decide',
      'vendor.held_parcel.escalate',
      'vendor.organization.terminate',
      'vendor.security_hold.manage',
      'vendor.suspension.create',
      'vendor.suspension.lift',
    ];
    // S9.13 (SLICE-009, Milestone B): the four keys of a rider's standing, granted by migration 0160 and the list RIDER_STANDING_GRANTS. The staff acts that share three of them are Milestone C's.
    const SLICE_009_STANDING_KEYS = [
      'staff.identity.offboard',
      'staff.rider_availability.set',
      'staff.suspension.create',
      'staff.suspension.lift',
    ];
    // S9.27 (SLICE-009, Milestone D): the two keys of a bundle change, granted by migration 0168 and the list BUNDLE_CHANGE_GRANTS: Senior Ops at its hub and the Platform Admin at every hub, and not Ops Staff (D-09-09 (c)).
    const SLICE_009_BUNDLE_CHANGE_KEYS = ['permission.bundle.approve', 'permission.bundle.assign'];
    // SLICE-001, Stage 5, 1c (D-CL2, approved on 8 December 2026): the key of the close of a run in the hub's name, granted by migration 0183 and the list RUN_CLOSE_GRANTS: Senior Ops at its hub
    // and the Platform Admin at every hub, and not Ops Staff.
    const SLICE_001_RUN_CLOSE_KEYS = ['hub.handover.record'];
    // D-09-22 (SLICE-009, 8 December 2026): the key of a first authenticator, granted by migration 0186 and the list FIRST_AUTHENTICATOR_GRANTS: Senior Ops at its hub and the Platform Admin at every hub.
    const SLICE_009_FIRST_AUTHENTICATOR_KEYS = ['staff.mfa.enrol'];
    // D-08-15 (4) (SLICE-008, 9 December 2026): the key of the correction of a vendor's business contact, granted by migration 0188 and the list CONTACT_CORRECTION_GRANTS: Senior Ops at its hub and the Platform
    // Admin at every hub, and not Ops Staff (the approver reviewed the contact).
    const SLICE_008_CONTACT_CORRECTION_KEYS = ['vendor.contact.correct'];
    // D-08-09 (SLICE-008, 9 December 2026): the keys of blocking an ad-hoc sender and of lifting the block, granted by migration 0190 and the list SENDER_BLOCK_GRANTS: Senior Ops at its hub and the Platform Admin at
    // every hub, and not Ops Staff. `vendor.sender_block.create` was in the catalogue since the first seed and granted to nobody; `vendor.sender_block.lift` is new.
    const SLICE_008_SENDER_BLOCK_KEYS = ['vendor.sender_block.create', 'vendor.sender_block.lift'];
    // SLICE-001, Stage 5, item 2 (D-CL9, the Product Owner's decisions of 5 and 9 December 2026): the key of the reopen of a closed intake, granted by migration 0192 and the list INTAKE_REOPEN_GRANTS: Senior Ops at its
    // hub and the Platform Admin at every hub, and not Ops Staff. It has been in the catalogue since the first seed and was granted to nobody.
    const SLICE_001_INTAKE_REOPEN_KEYS = ['hub.intake.reopen'];
    // SLICE-002, task B1: the key of the recipient's call before dispatch, granted by migration 0195 and the list RECIPIENT_CALL_GRANTS: Ops Staff and Senior Ops at their hub, the Platform Admin at every hub and the Rider on its assigned parcels.
    const SLICE_002_CALL_KEYS = ['dispatch.recipient_confirmation.work'];
    // SLICE-002, task C1: the keys of a draft run, granted by migration 0204 and the list DELIVERY_PLAN_GRANTS: Ops Staff and Senior Ops at their hub, the Platform Admin at every hub.
    const SLICE_002_PLAN_KEYS = [
      'dispatch.run.assign',
      'dispatch.run.create',
      'dispatch.run.sequence',
    ];
    // SLICE-002, task C4: the keys of a day's readiness, granted by migration 0206 and the list DELIVERY_READINESS_GRANTS (the Rider also gains `dispatch.run.execute`).
    const SLICE_002_READINESS_KEYS = [
      'dispatch.motorcycle.clear',
      'dispatch.motorcycle.substitute',
      'dispatch.readiness.record',
      'dispatch.run.execute',
    ];
    const SLICE_KEYS = [
      ...SLICE_000_KEYS,
      ...SLICE_001_KEYS,
      ...SLICE_001_NOTIFICATION_KEYS,
      ...SLICE_001_REPRICE_KEYS,
      ...SLICE_008_ONBOARDING_KEYS,
      ...SLICE_008_ALLOWANCE_KEYS,
      ...SLICE_008_SUSPENSION_KEYS,
      ...SLICE_009_STANDING_KEYS,
      ...SLICE_009_BUNDLE_CHANGE_KEYS,
      ...SLICE_001_RUN_CLOSE_KEYS,
      ...SLICE_009_FIRST_AUTHENTICATOR_KEYS,
      ...SLICE_008_CONTACT_CORRECTION_KEYS,
      ...SLICE_008_SENDER_BLOCK_KEYS,
      ...SLICE_001_INTAKE_REOPEN_KEYS,
      ...SLICE_002_CALL_KEYS,
      ...SLICE_002_PLAN_KEYS,
      ...SLICE_002_READINESS_KEYS,
      // SLICE-002: the keys of a delivery promise (migration 0223, DELIVERY_COMMITMENT_GRANTS).
      'delivery.commitment.revise',
      'delivery.read',
      // SLICE-002, task B3 (migration 0228, CONTACT_ASSISTANCE_GRANTS).
      'vendor.contact_assistance.submit',
    ];

    it('name only keys of the catalogue, once per bundle', () => {
      const keys = new Set(PERMISSION_KEYS);
      const seen = new Set<string>();
      for (const grant of GRANTS) {
        expect(keys.has(grant.permissionKey), grant.permissionKey).toBe(true);
        expect(byId.has(grant.bundleId), grant.permissionKey).toBe(true);
        const id = `${grant.bundleId}:${grant.permissionKey}`;
        expect(seen.has(id), id).toBe(false);
        seen.add(id);
      }
    });

    it('use only the closed scopes and tiers, with the tier of a staff bundle as its holder letter', () => {
      for (const grant of GRANTS) {
        expect(HUB_SCOPES as readonly string[], grant.permissionKey).toContain(grant.hubScope);
        expect(OWNERSHIP_SCOPES as readonly string[], grant.permissionKey).toContain(
          grant.ownershipScope,
        );
        if (grant.tier !== null) expect(GRANT_TIERS as readonly string[]).toContain(grant.tier);
        const holder = HOLDER_OF[grant.bundleId];
        const expectedTier = holder === 'A' || holder === 'S' || holder === 'P' ? holder : null;
        expect(grant.tier, `${nameOf(grant.bundleId)} ${grant.permissionKey}`).toBe(expectedTier);
      }
    });

    // Break caught (the bundle is not inferred from its name): a grant to a bundle the catalogue does not name as a holder of the
    // key, or a holder of a slice key that is left without its grant.
    it('are the holders of the catalogue, for the keys this slice needs: no more, no fewer', () => {
      const catalogue = new Map(CATALOGUE.map((row) => [row.key, row]));
      for (const grant of GRANTS) {
        const holders = catalogue.get(grant.permissionKey)?.holders ?? [];
        expect(holders, `${nameOf(grant.bundleId)} ${grant.permissionKey}`).toContain(
          HOLDER_OF[grant.bundleId],
        );
        expect(SLICE_KEYS).toContain(grant.permissionKey);
      }
      for (const key of SLICE_KEYS) {
        for (const holder of catalogue.get(key)?.holders ?? []) {
          const bundle = Object.entries(HOLDER_OF).find(([, letter]) => letter === holder)?.[0];
          // Auditor, Executive and Fleet Manager are not seeded (proposed, or not yet specified); every other holder is.
          if (bundle === undefined) continue;
          expect(
            GRANTS.some((grant) => grant.bundleId === bundle && grant.permissionKey === key),
            `${holder} ${key}`,
          ).toBe(true);
        }
      }
    });

    // Break caught: a hub scope the document does not give the key (an `all` where it says own hub only, which widens authority).
    it('give a hub scope the catalogue row supports', () => {
      const catalogue = new Map(CATALOGUE.map((row) => [row.key, row]));
      for (const grant of GRANTS) {
        const text = `${catalogue.get(grant.permissionKey)?.scope ?? ''} ${catalogue.get(grant.permissionKey)?.notes ?? ''}`;
        const label = `${nameOf(grant.bundleId)} ${grant.permissionKey}`;
        if (grant.hubScope === 'all') expect(text, label).toMatch(/all hubs|all-Hub/i);
        else if (grant.hubScope === 'own') expect(text, label).toMatch(/own hub/i);
        else {
          // A Rider's boundary is its assignment and a Vendor's is its own records: neither has a hub reach to read off the row.
          const fixedAudience =
            grant.bundleId === BUNDLE_IDS.rider || grant.bundleId === BUNDLE_IDS.vendor;
          expect(fixedAudience || /none/i.test(text), label).toBe(true);
        }
        if (grant.ownershipScope === 'assigned')
          expect(grant.bundleId, label).toBe(BUNDLE_IDS.rider);
        if (grant.ownershipScope === 'own') expect(grant.bundleId, label).toBe(BUNDLE_IDS.vendor);
        if (grant.bundleId === BUNDLE_IDS.vendor || grant.bundleId === BUNDLE_IDS.rider) {
          expect(grant.hubScope, label).toBe('none');
        }
      }
    });

    // Break caught: the staff grants of the slice given the ownership scope of a Vendor or a Rider (or the reverse), which would
    // make a hub's officer see only what they own, or a Vendor see everything of a hub.
    it('give staff ownership "any", a Vendor "own" and a Rider "assigned", for every key of the slice', () => {
      for (const grant of GRANTS) {
        const label = `${nameOf(grant.bundleId)} ${grant.permissionKey}`;
        if (grant.bundleId === BUNDLE_IDS.vendor) expect(grant.ownershipScope, label).toBe('own');
        else if (grant.bundleId === BUNDLE_IDS.rider)
          expect(grant.ownershipScope, label).toBe('assigned');
        else expect(grant.ownershipScope, label).toBe('any');
      }
    });

    // Break caught: the test above accepting a scope for a row that states two (it only looks for "own hub" or "all hubs" somewhere
    // in the row), so that Senior Ops given the Platform Admin's reach, or the reverse, would pass. These are the rows that give
    // different holders different reach, typed from permissions.md section 7 and pinned one by one.
    it('give each holder the reach its own part of a row states, where a row states two', () => {
      const scopeOf = (bundle: keyof typeof BUNDLE_IDS, key: string) =>
        GRANTS.find((grant) => grant.bundleId === BUNDLE_IDS[bundle] && grant.permissionKey === key)
          ?.hubScope;
      // staff.session.revoke: "P: all hubs · S: own hub".
      expect(scopeOf('seniorOps', 'staff.session.revoke')).toBe('own');
      expect(scopeOf('platformAdmin', 'staff.session.revoke')).toBe('all');
      // staff.device.register: "S: own hub · P: all hubs, each by the scope of its own grant".
      expect(scopeOf('seniorOps', 'staff.device.register')).toBe('own');
      expect(scopeOf('platformAdmin', 'staff.device.register')).toBe('all');
      // staff.device.reregister: "S: own hub · P: all hubs" (Product Owner, 6 November 2026, replacing the 8 October decision for P).
      expect(scopeOf('seniorOps', 'staff.device.reregister')).toBe('own');
      expect(scopeOf('platformAdmin', 'staff.device.reregister')).toBe('all');
      // vendor.read: "own hub · all hubs": Platform Admin and Finance at all hubs, the other staff holders at their own.
      expect(scopeOf('opsStaff', 'vendor.read')).toBe('own');
      expect(scopeOf('seniorOps', 'vendor.read')).toBe('own');
      expect(scopeOf('platformAdmin', 'vendor.read')).toBe('all');
      expect(scopeOf('finance', 'vendor.read')).toBe('all');
      // vendor.organization.create: "A S P · own hub · P: all hubs"; the maker's half only (the approval is Senior Ops's and Platform Admin's, the allowance is Platform Admin's).
      expect(scopeOf('opsStaff', 'vendor.organization.create')).toBe('own');
      expect(scopeOf('seniorOps', 'vendor.organization.create')).toBe('own');
      expect(scopeOf('platformAdmin', 'vendor.organization.create')).toBe('all');
      expect(scopeOf('finance', 'vendor.organization.create')).toBeUndefined();
      expect(scopeOf('rider', 'vendor.organization.create')).toBeUndefined();
      expect(scopeOf('vendor', 'vendor.organization.create')).toBeUndefined();
      // staff.rider_availability.set: "A S P · A S: own hub · P: all hubs": routine and reversible, so Ops Staff hold it; the suspension, its lift and the offboarding are a hub's Senior Ops's and the Platform Admin's, never Ops Staff's.
      expect(scopeOf('opsStaff', 'staff.rider_availability.set')).toBe('own');
      expect(scopeOf('seniorOps', 'staff.rider_availability.set')).toBe('own');
      expect(scopeOf('platformAdmin', 'staff.rider_availability.set')).toBe('all');
      for (const key of [
        'staff.suspension.create',
        'staff.suspension.lift',
        'staff.identity.offboard',
      ]) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
      }
      for (const key of SLICE_009_STANDING_KEYS) {
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The two keys of a bundle change (D-09-09 (c)): Senior Ops at its hub and the Platform Admin at every hub; **Ops Staff hold neither** (they hold no `staff.read`, so they could not read the version a proposal takes).
      for (const key of SLICE_009_BUNDLE_CHANGE_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The key of the close in the hub's name (D-CL2, approved on 8 December 2026): Senior Ops at its hub and the Platform Admin at every hub; **Ops Staff do not hold it**, nor anyone else.
      for (const key of SLICE_001_RUN_CLOSE_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The key of a first authenticator (D-09-22, the Product Owner's decision of 8 December 2026): Senior Ops at its hub and the Platform Admin at every hub; Ops Staff, Finance, the Rider and the Vendor never.
      for (const key of SLICE_009_FIRST_AUTHENTICATOR_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The key of the correction of a vendor's business contact (D-08-15 (4), the Product Owner's approval of 9 December 2026): Senior Ops at its hub and the Platform Admin at every hub; Ops Staff, Finance, the Rider and the Vendor never.
      for (const key of SLICE_008_CONTACT_CORRECTION_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The keys of blocking a sender and of lifting the block (D-08-09, the Product Owner's approval of 9 December 2026): Senior Ops at its hub and the Platform Admin at every hub; Ops Staff, Finance, the Rider and the
      // Vendor hold neither.
      for (const key of SLICE_008_SENDER_BLOCK_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The key of the reopen of a closed intake (D-CL9): Senior Ops at its hub and the Platform Admin at every hub; Ops Staff, Finance, the Rider and the Vendor hold it not.
      for (const key of SLICE_001_INTAKE_REOPEN_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // dispatch.recipient_confirmation.work: "A S P, R · A S: own hub · P: all hubs · R: assigned parcels" (SLICE-002, task B1).
      expect(scopeOf('opsStaff', 'dispatch.recipient_confirmation.work')).toBe('own');
      expect(scopeOf('seniorOps', 'dispatch.recipient_confirmation.work')).toBe('own');
      expect(scopeOf('platformAdmin', 'dispatch.recipient_confirmation.work')).toBe('all');
      expect(scopeOf('rider', 'dispatch.recipient_confirmation.work')).toBe('none');
      expect(scopeOf('finance', 'dispatch.recipient_confirmation.work')).toBeUndefined();
      expect(scopeOf('vendor', 'dispatch.recipient_confirmation.work')).toBeUndefined();
      // The keys of a draft run: "A S P · A S: own hub · P: all hubs" (SLICE-002, task C1); nobody else holds one.
      for (const key of SLICE_002_PLAN_KEYS) {
        expect(scopeOf('opsStaff', key), key).toBe('own');
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        for (const bundle of ['finance', 'rider', 'vendor'] as const) {
          expect(scopeOf(bundle, key), `${bundle} ${key}`).toBeUndefined();
        }
      }
      // The keys of a day's readiness (SLICE-002, task C4): Ops Staff records; Senior Ops and the Platform Admin also substitute and clear; the Rider records and works its own.
      expect(scopeOf('opsStaff', 'dispatch.readiness.record')).toBe('own');
      for (const key of ['dispatch.motorcycle.clear', 'dispatch.motorcycle.substitute']) {
        expect(scopeOf('opsStaff', key), key).toBeUndefined();
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        expect(scopeOf('rider', key), key).toBeUndefined();
      }
      expect(scopeOf('seniorOps', 'dispatch.readiness.record')).toBe('own');
      expect(scopeOf('platformAdmin', 'dispatch.readiness.record')).toBe('all');
      expect(scopeOf('rider', 'dispatch.readiness.record')).toBe('none');
      expect(scopeOf('rider', 'dispatch.run.execute')).toBe('none');
      // The delivery promise (owner, 16 December 2026): officers revise and read; the Rider and the Vendor only read, and Finance neither.
      for (const key of ['delivery.commitment.revise', 'delivery.read']) {
        expect(scopeOf('opsStaff', key), key).toBe('own');
        expect(scopeOf('seniorOps', key), key).toBe('own');
        expect(scopeOf('platformAdmin', key), key).toBe('all');
        expect(scopeOf('finance', key), key).toBeUndefined();
      }
      expect(scopeOf('rider', 'delivery.read')).toBe('none');
      expect(scopeOf('vendor', 'delivery.read')).toBe('none');
      expect(scopeOf('rider', 'delivery.commitment.revise')).toBeUndefined();
      expect(scopeOf('vendor', 'delivery.commitment.revise')).toBeUndefined();
      expect(scopeOf('opsStaff', 'dispatch.run.execute')).toBeUndefined();
      // vendor.organization.approve stays Senior Ops's and Platform Admin's: Ops Staff create and never decide.
      expect(scopeOf('opsStaff', 'vendor.organization.approve')).toBeUndefined();
      expect(scopeOf('seniorOps', 'vendor.organization.approve')).toBe('own');
      expect(scopeOf('platformAdmin', 'vendor.organization.approve')).toBe('all');
      // pickup.exception.approve: "own hub · P: all hubs"; every Ops Staff member holds it (Product Owner, 29 October 2026).
      expect(scopeOf('opsStaff', 'pickup.exception.approve')).toBe('own');
      expect(scopeOf('seniorOps', 'pickup.exception.approve')).toBe('own');
      expect(scopeOf('platformAdmin', 'pickup.exception.approve')).toBe('all');
      // pricing.read: "own hub (P: all hubs)" for staff; Finance's reach is all hubs (section 8); a Vendor reads the fee on its own orders.
      expect(scopeOf('opsStaff', 'pricing.read')).toBe('own');
      expect(scopeOf('seniorOps', 'pricing.read')).toBe('own');
      expect(scopeOf('platformAdmin', 'pricing.read')).toBe('all');
      expect(scopeOf('finance', 'pricing.read')).toBe('all');
      expect(scopeOf('vendor', 'pricing.read')).toBe('none');
      // Every other key of the slice is the own-hub reach of Ops Staff and Senior Ops, and the Platform Admin's is all hubs (Product Owner,
      // 5 November 2026: the Platform Admin holds every domain at every hub).
      for (const bundle of ['opsStaff', 'seniorOps', 'platformAdmin'] as const) {
        for (const key of SLICE_001_KEYS) {
          const scope = scopeOf(bundle, key);
          if (scope === undefined) continue;
          expect(scope, `${bundle} ${key}`).toBe(bundle === 'platformAdmin' ? 'all' : 'own');
        }
      }
    });

    // Break caught (task P1, P1.1, AC-SLICE-001-83): the Platform Admin left at its own hub on any key (the device replacement among them since
    // the decision of 6 November 2026), a grant of no hub given one, the tier or the ownership of a grant changed by the widening, or another
    // bundle touched by it.
    it('give the Platform Admin every key at all hubs but the one of no hub, and change nothing else', () => {
      const ofAdmin = GRANTS.filter((grant) => grant.bundleId === BUNDLE_IDS.platformAdmin);
      const keysAt = (scope: string) =>
        ofAdmin.filter((grant) => grant.hubScope === scope).map((grant) => grant.permissionKey);
      expect(keysAt('own')).toEqual([]);
      expect(keysAt('none')).toEqual(['permission.assignable_bundle.read']);
      expect(keysAt('all')).toHaveLength(ofAdmin.length - 1);
      for (const grant of ofAdmin) {
        expect(grant.tier, grant.permissionKey).toBe('P');
        expect(grant.ownershipScope, grant.permissionKey).toBe('any');
      }
      // What it was before the decision, by the constants that stay as they were written (the migrations carry them): the same keys in the
      // same order for the Platform Admin, and every other bundle exactly as it was.
      const before = [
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
      ];
      expect(GRANTS.map((grant) => `${grant.bundleId}|${grant.permissionKey}`)).toEqual(
        before.map((grant) => `${grant.bundleId}|${grant.permissionKey}`),
      );
      for (const bundle of Object.values(BUNDLE_IDS)) {
        if (bundle === BUNDLE_IDS.platformAdmin) continue;
        expect(GRANTS.filter((grant) => grant.bundleId === bundle)).toEqual(
          before.filter((grant) => grant.bundleId === bundle),
        );
      }
    });

    // Break caught: the only tiers a staff bundle may carry (its holder's letter) and none on a fixed audience; and a slice key
    // granted to a holder the catalogue does not name (a Rider holding a hub key, a Vendor an Ops one).
    it('give the Vendor and the Rider only the keys the catalogue names them as holders of', () => {
      const catalogue = new Map(CATALOGUE.map((row) => [row.key, row]));
      const keysOf = (bundle: string) =>
        GRANTS.filter((grant) => grant.bundleId === bundle).map((grant) => grant.permissionKey);
      for (const key of keysOf(BUNDLE_IDS.vendor)) {
        expect(catalogue.get(key)?.holders, key).toContain('V');
      }
      for (const key of keysOf(BUNDLE_IDS.rider)) {
        expect(catalogue.get(key)?.holders, key).toContain('R');
      }
      expect(keysOf(BUNDLE_IDS.vendor).toSorted()).toEqual([
        'delivery.read',
        'pickup.collection.confirm',
        'pickup.read',
        'pickup.request.cancel',
        'pickup.request.create',
        'pricing.read',
        'vendor.contact_assistance.submit',
        'vendor.pickup_location.manage',
      ]);
      expect(keysOf(BUNDLE_IDS.rider).toSorted()).toEqual([
        'delivery.read',
        'dispatch.read',
        'dispatch.readiness.record',
        'dispatch.recipient_confirmation.work',
        'dispatch.run.execute',
        'fleet.custody.accept',
        'fleet.custody.read',
        'hub.handover.submit',
        'pickup.collection.confirm',
        'pickup.failure.report',
        'pickup.read',
        'pickup.run.execute',
        'settings.reason.read',
      ]);
    });

    it('make all-hub scope explicit on the grants meant to have it: staff.mfa.reset and staff.credential.recover are Platform Admin’s at all hubs', () => {
      const admin = (key: string) =>
        GRANTS.find(
          (grant) => grant.bundleId === BUNDLE_IDS.platformAdmin && grant.permissionKey === key,
        );
      expect(admin('staff.mfa.reset')?.hubScope).toBe('all');
      expect(admin('staff.credential.recover')?.hubScope).toBe('all');
      expect(admin('vendor.credential.recover')?.hubScope).toBe('all');
      // Senior Ops never holds a key the catalogue gives to Platform Admin alone (AC-SLICE-000-114).
      expect(
        GRANTS.some(
          (grant) =>
            grant.bundleId === BUNDLE_IDS.seniorOps && grant.permissionKey === 'staff.mfa.reset',
        ),
      ).toBe(false);
      expect(
        GRANTS.some(
          (grant) =>
            grant.bundleId === BUNDLE_IDS.opsStaff &&
            grant.permissionKey === 'staff.device.reregister',
        ),
      ).toBe(false);
    });

    it('leave the proposed bundles and Fleet Manager unseeded', () => {
      expect(BUNDLES.map((bundle) => bundle.name.toLowerCase()).join(' ')).not.toMatch(
        /auditor|executive|fleet/,
      );
    });
  });
});

describe('the fixed policy (SECURITY_DESIGN.md section 13.10)', () => {
  // Break caught: a policy row left out, or a floor above 1 (a seed that starts reduced would end the first sessions it could issue).
  it('has one row for each of Vendor and Rider, at the revision of the build with floor 1', () => {
    expect(FIXED_POLICIES.map((row) => row.principalType).toSorted()).toEqual(
      [...FIXED_POLICY_PRINCIPALS].toSorted(),
    );
    for (const row of FIXED_POLICIES) {
      expect([row.revision, row.minimumRevision]).toEqual([
        BUILD_FIXED_POLICY[row.principalType],
        1,
      ]);
    }
  });
});

describe('the settings (settings.md section 7; Family Z)', () => {
  const doc = parseSettings(SETTINGS_DOC);
  const seeded = new Map(SETTINGS.map((setting) => [setting.key, setting]));
  const IN_SCOPE = new Set(['7.1', '7.5', '7.7', '7.8']);
  // The five handshake keys sit in the hub tables of the document and are platform settings (the Product Owner, 30 October 2026; seeded by S1.27).
  const HANDSHAKE_KEYS = new Set([
    'handshake_code_length',
    'handshake_code_ttl_minutes',
    'handshake_max_wrong_attempts',
    'sms_fallback_max_per_pickup',
    'sms_fallback_cooldown_seconds',
  ]);
  const inScope = (row: { readonly section: string; readonly key: string }): boolean =>
    IN_SCOPE.has(row.section) || HANDSHAKE_KEYS.has(row.key);
  // The two evidence limits are development values (the Product Owner, 29 October 2026, D-13; plan OB-S1-05): `PROVISIONAL` in the document, which says they are not citable as
  // product policy, and seeded all the same, so that a development and a test database have a ceiling and a set of types to enforce. The launch values stay the owner's.
  const DEVELOPMENT_KEYS = new Set([
    'evidence_upload_max_bytes',
    'evidence_upload_allowed_mime_types',
  ]);
  const seededStatus = (row: { readonly status: string; readonly key: string }): boolean =>
    row.status === 'CONFIRMED' || (row.status === 'PROVISIONAL' && DEVELOPMENT_KEYS.has(row.key));

  // Break caught: a confirmed company-wide or platform value left out (the setting would be missing at run time), or a value that
  // is not confirmed (open, retired, or hub-scoped) seeded as if it were.
  it('seeds every confirmed company-wide and platform key, and nothing else', () => {
    const confirmed = doc.filter((row) => inScope(row) && seededStatus(row)).map((row) => row.key);
    expect([...seeded.keys()].toSorted()).toEqual(confirmed.toSorted());
    for (const row of doc.filter((each) => !seededStatus(each))) {
      expect(seeded.has(row.key), `${row.key} is ${row.status}`).toBe(false);
    }
  });

  it('seeds the document’s scope: section 7.1 is company-wide, 7.5, 7.7 and 7.8 platform', () => {
    for (const row of doc.filter((each) => inScope(each) && seededStatus(each))) {
      expect(seeded.get(row.key)?.scope, row.key).toBe(
        row.section === '7.1' ? 'COMPANY' : 'PLATFORM',
      );
    }
  });

  // Break caught: a number typed differently from the document. Every number the document's value cell names is in the seeded value
  // (a money amount in pesewas, a minute in minutes), and the seeded value has no number the cell does not.
  it('carries the numbers of the document’s value cell, and no other', () => {
    const MONEY = new Set([
      'liability_cap_amount',
      'value_declaration_threshold',
      'global_vendor_account_limit_amount',
    ]);
    const numbersIn = (text: string): number[] =>
      [...text.replaceAll(',', '').matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
    const flat = (value: unknown): number[] =>
      typeof value === 'number'
        ? [value]
        : Array.isArray(value)
          ? value.flatMap(flat)
          : value !== null && typeof value === 'object'
            ? Object.values(value).flatMap(flat)
            : [];
    for (const row of doc.filter((each) => inScope(each) && seededStatus(each))) {
      const setting = seeded.get(row.key);
      if (setting === undefined) continue;
      // Words in a value cell that name no number the setting carries: the zone of an hours window, the three categories.
      if (setting.valueType === 'string' || setting.valueType === 'list') continue;
      const expected = numbersIn(row.value).map((n) => (MONEY.has(row.key) ? n * 100 : n));
      expect(
        flat(setting.value).toSorted((a, b) => a - b),
        row.key,
      ).toEqual(expected.toSorted((a, b) => a - b));
    }
  });

  it('carries the text of the document’s value cell for the settings that are words', () => {
    const get = (key: string) => seeded.get(key)?.value;
    expect(get('transaction_currency')).toBe('GHS');
    expect(get('service_window_days')).toBe('Monday–Saturday');
    expect(get('service_window_hours')).toBe('07:00–18:00 Africa/Accra');
    expect(get('return_fee_waiver_reasons')).toEqual([
      'Melarc-caused operational error',
      'Unresolved documented dispute at return-start',
      'One-time goodwill or service-recovery exception',
    ]);
  });

  it('has the per-tier values as named objects, the rider’s idle rule being none by rule', () => {
    expect(seeded.get('session_lifetime_minutes')?.value).toEqual({
      rider: 1440,
      standard: 720,
      privileged: 480,
    });
    expect(seeded.get('session_idle_timeout_minutes')?.value).toEqual({
      rider: null,
      standard: 30,
      privileged: 15,
    });
  });

  it('gives every setting a unit, a description and a type its value has', () => {
    for (const setting of SETTINGS) {
      expect(setting.unit.trim().length, setting.key).toBeGreaterThan(0);
      expect(setting.description.trim().length, setting.key).toBeGreaterThan(0);
      const kind = typeof setting.value;
      const ok =
        (setting.valueType === 'integer' && Number.isInteger(setting.value)) ||
        (setting.valueType === 'string' && kind === 'string') ||
        (setting.valueType === 'list' && Array.isArray(setting.value)) ||
        (setting.valueType === 'object' &&
          kind === 'object' &&
          setting.value !== null &&
          !Array.isArray(setting.value)) ||
        (setting.valueType === 'boolean' && kind === 'boolean') ||
        (setting.valueType === 'decimal' && kind === 'number');
      expect(ok, `${setting.key} is ${setting.valueType}`).toBe(true);
    }
  });
});

describe('the identity reasons (domain-model.md section 3.9)', () => {
  const doc = parseIdentityReasons(DOMAIN_MODEL);

  // Break caught: a reason the document does not list, a label that drifted, or a permitted operation that is not the document's.
  // Twelve rows were approved and seeded on 8 October 2026; `SLICE-009` (4 December 2026) adds the two codes of a rider's rejection and (5 December 2026, Milestone D) the three of a bundle change's proposal, approved by the Product Owner on 6 December 2026 (D-09-04),
  // and (8 December 2026, D-09-22) the one of a first authenticator's link, approved by him the same day.
  it('are the eighteen rows of the document: code, domain, label, permitted operations', () => {
    expect(doc).toHaveLength(18);
    expect(IDENTITY_REASONS.map((reason) => reason.code).toSorted()).toEqual(
      doc.map((row) => row.code).toSorted(),
    );
    for (const row of doc) {
      const reason = IDENTITY_REASONS.find((each) => each.code === row.code);
      expect([reason?.domain, reason?.label, reason?.permittedOperations]).toEqual([
        row.domain,
        row.label,
        row.permittedOperations,
      ]);
    }
  });

  it('cover the nine identity domains, and no workflow domain', () => {
    expect(new Set(IDENTITY_REASONS.map((reason) => reason.domain))).toEqual(
      new Set(IDENTITY_REASON_DOMAINS),
    );
  });

  // Break caught: the flags "For all eighteen" gives, written wrong (a note required where none is, an attribution other than MELARC).
  it('carry the flags the document gives all eighteen', () => {
    for (const reason of IDENTITY_REASONS) {
      expect(reason, reason.code).toMatchObject({
        active: true,
        validCheckpoints: null,
        consumesDeliveryAttempt: false,
        attribution: 'MELARC',
        requiresPhoto: false,
        requiresContactAttempt: false,
        requiresApproval: false,
        requiresOpsReview: false,
        requiresEscalation: false,
        requiresNote: false,
      });
    }
  });

  // OB-74: the database checks the form of a permitted operation, not that the operation exists. The contract is the closed set.
  it('name only operations the contract has, and the branches the document names', () => {
    const operations = new Set(
      [...OPENAPI.matchAll(/^\s+operationId:\s*(\w+)\s*$/gm)].map((match) => match[1]),
    );
    const BRANCHES = new Set(['APPROVAL_REJECTED', 'FACTOR_ACTIVE', 'ENROLMENT_UNFINISHED']);
    for (const reason of IDENTITY_REASONS) {
      for (const entry of reason.permittedOperations) {
        const [operation = '', branch] = entry.split('#');
        expect(operations.has(operation), `${reason.code} names ${operation}`).toBe(true);
        if (branch !== undefined)
          expect(BRANCHES.has(branch), `${reason.code} ${entry}`).toBe(true);
      }
    }
  });
});

describe('the workflow reasons (domain-model.md section 3.9)', () => {
  const doc = parseStopSkipReasons(DOMAIN_MODEL);
  const catalogue = parsePickupCatalogueReasons(DOMAIN_MODEL);
  // The three domains the Product Owner admitted on 29 October 2026 (SLICE-001, D-05) and whose 25 codes he approved the same day.
  const CATALOGUE_DOMAINS = ['PICKUP_CANCELLATION', 'PICKUP_FAILURE', 'PICKUP_SHORT_COUNT'];
  const stopSkip = WORKFLOW_REASONS.filter((reason) => reason.domain === 'PICKUP_STOP_SKIP');
  const pickupCatalogue = WORKFLOW_REASONS.filter((reason) =>
    CATALOGUE_DOMAINS.includes(reason.domain),
  );
  const carryover = WORKFLOW_REASONS.filter((reason) => reason.domain === 'PICKUP_CARRYOVER');
  const carryoverDoc = parseCarryoverReasons(DOMAIN_MODEL);
  const sentenceCase = (code: string): string => {
    const words = code.toLowerCase().split('_').join(' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
  const codesOf = (
    domain: string,
    flag?: 'requiresNote' | 'requiresPhoto' | 'requiresContactAttempt',
  ) =>
    pickupCatalogue
      .filter((reason) => reason.domain === domain && (flag === undefined || reason[flag]))
      .map((reason) => reason.code)
      .toSorted();

  // Break caught: a code, an attribution or a note requirement that drifted from the table, which decides what Ops sees and what
  // the stop skip records.
  it('are the four PICKUP_STOP_SKIP rows of the document: code, attribution, note', () => {
    expect(doc).toHaveLength(4);
    expect(stopSkip.map((reason) => reason.code).toSorted()).toEqual(
      doc.map((row) => row.code).toSorted(),
    );
    for (const row of doc) {
      const reason = WORKFLOW_REASONS.find((each) => each.code === row.code);
      expect([reason?.domain, reason?.attribution, reason?.requiresNote], row.code).toEqual([
        'PICKUP_STOP_SKIP',
        row.attribution,
        row.requiresNote,
      ]);
    }
  });

  // Break caught: a flag the document does not give the domain ("valid_checkpoints is null for this domain", "consumes_delivery_attempt
  // is false and inert here", a skip is Melarc's operational decision), which a reason would then enforce on every skip.
  it('carry the flags the document gives the stop skip, and a label of the words of the code', () => {
    for (const reason of stopSkip) {
      expect(reason, reason.code).toMatchObject({
        active: true,
        validCheckpoints: null,
        permittedOperations: null,
        consumesDeliveryAttempt: false,
        requiresPhoto: false,
        requiresContactAttempt: false,
        requiresApproval: false,
        requiresOpsReview: false,
        requiresEscalation: false,
      });
      // The document gives no label; the label is the code's own words, in sentence case, and nothing added.
      expect(reason.label, reason.code).toBe(sentenceCase(reason.code));
    }
  });

  // Break caught: a code, an attribution (which decides the cancellation charge) or a requirement of the three pickup catalogues that
  // drifted from the table the Product Owner approved.
  it('are the 25 rows of the three pickup catalogues of the document: code, attribution and the requirements', () => {
    expect(catalogue).toHaveLength(25);
    expect(pickupCatalogue).toHaveLength(25);
    expect(pickupCatalogue.map((reason) => reason.code).toSorted()).toEqual(
      catalogue.map((row) => row.code).toSorted(),
    );
    expect(new Set(WORKFLOW_REASONS.map((reason) => reason.code)).size).toBe(
      WORKFLOW_REASONS.length,
    );
    for (const row of catalogue) {
      const reason = WORKFLOW_REASONS.find((each) => each.code === row.code);
      expect(
        [
          reason?.domain,
          reason?.attribution,
          reason?.requiresNote,
          reason?.requiresContactAttempt,
          reason?.requiresPhoto,
          reason?.failureCategory,
        ],
        row.code,
      ).toEqual([
        row.domain,
        row.attribution,
        row.requiresNote,
        row.requiresContactAttempt,
        row.requiresPhoto,
        row.failureCategory,
      ]);
    }
  });

  // Break caught (D-A4, OB-S1-73): a failure reason bound to another category than the document gives it, or none, or a reason of another domain that carries one: the door wait
  // of VENDOR_UNAVAILABLE and the escalation-only rule of REFUSED_COLLECTION would then follow the pairing and not the reason. The mapping is the document's table, written out here
  // so that the table and the seed cannot drift together.
  it('binds each of the eight failure reasons to the one category the document gives it, two under each, and no other reason to any', () => {
    const bound = Object.fromEntries(
      WORKFLOW_REASONS.filter((reason) => reason.domain === 'PICKUP_FAILURE').map((reason) => [
        reason.code,
        reason.failureCategory,
      ]),
    );
    expect(bound).toEqual({
      VENDOR_NOT_AT_LOCATION: 'VENDOR_UNAVAILABLE',
      VENDOR_UNREACHABLE_BY_PHONE: 'VENDOR_UNAVAILABLE',
      ENTRY_REFUSED_BY_SECURITY: 'ACCESS_DENIED',
      LOCATION_CLOSED: 'ACCESS_DENIED',
      PARCELS_NOT_PACKED: 'PARCEL_NOT_READY',
      VENDOR_ASKED_TO_COME_BACK_LATER: 'PARCEL_NOT_READY',
      VENDOR_REFUSED_HANDOVER: 'REFUSED_COLLECTION',
      PARCEL_NOT_ACCEPTABLE: 'REFUSED_COLLECTION',
    });
    for (const category of REASON_FAILURE_CATEGORIES) {
      expect(Object.values(bound).filter((each) => each === category)).toHaveLength(2);
    }
    for (const reason of WORKFLOW_REASONS.filter((each) => each.domain !== 'PICKUP_FAILURE')) {
      expect(reason.failureCategory, reason.code).toBeNull();
    }
  });

  // Break caught: the document and the seed drifting together from what the Product Owner approved on 29 October 2026, which the
  // comparison above cannot see. These are his 25 codes, by domain, attribution and requirement.
  it('are the codes the Product Owner approved on 29 October 2026', () => {
    expect(codesOf('PICKUP_CANCELLATION')).toEqual(
      [
        'VENDOR_NO_LONGER_NEEDS_PICKUP',
        'VENDOR_PARCELS_NOT_READY',
        'VENDOR_WRONG_DETAILS',
        'DUPLICATE_REQUEST',
        'OTHER_CUSTOMER_REASON',
        'NO_RIDER_AVAILABLE',
        'HUB_SYSTEM_FAULT',
        'INTERNAL_ROUTING_ERROR',
        'OTHER_MELARC_REASON',
        'ROAD_OR_WEATHER_DISRUPTION',
        'GENUINE_EMERGENCY',
        'OTHER_EXTERNAL_REASON',
      ].toSorted(),
    );
    expect(codesOf('PICKUP_FAILURE')).toEqual(
      [
        'VENDOR_NOT_AT_LOCATION',
        'VENDOR_UNREACHABLE_BY_PHONE',
        'ENTRY_REFUSED_BY_SECURITY',
        'LOCATION_CLOSED',
        'PARCELS_NOT_PACKED',
        'VENDOR_ASKED_TO_COME_BACK_LATER',
        'VENDOR_REFUSED_HANDOVER',
        'PARCEL_NOT_ACCEPTABLE',
      ].toSorted(),
    );
    expect(codesOf('PICKUP_SHORT_COUNT')).toEqual(
      [
        'SOME_PARCELS_NOT_READY',
        'VENDOR_HELD_BACK_PARCELS',
        'PARCEL_DAMAGED_OR_UNSAFE',
        'BOOKED_COUNT_WRONG',
        'VENDOR_DISPUTES_COUNT',
      ].toSorted(),
    );
    const attributed = (attribution: string) =>
      pickupCatalogue
        .filter(
          (reason) => reason.domain === 'PICKUP_CANCELLATION' && reason.attribution === attribution,
        )
        .map((reason) => reason.code)
        .toSorted();
    expect(attributed('MELARC')).toEqual(
      [
        'HUB_SYSTEM_FAULT',
        'INTERNAL_ROUTING_ERROR',
        'NO_RIDER_AVAILABLE',
        'OTHER_MELARC_REASON',
      ].toSorted(),
    );
    expect(attributed('EXTERNAL')).toEqual(
      ['GENUINE_EMERGENCY', 'OTHER_EXTERNAL_REASON', 'ROAD_OR_WEATHER_DISRUPTION'].toSorted(),
    );
    expect(attributed('CUSTOMER')).toHaveLength(5);
    // The failure reasons: customer-caused except the two access refusals, which are external.
    expect(
      pickupCatalogue
        .filter((reason) => reason.domain === 'PICKUP_FAILURE' && reason.attribution === 'EXTERNAL')
        .map((reason) => reason.code)
        .toSorted(),
    ).toEqual(['ENTRY_REFUSED_BY_SECURITY', 'LOCATION_CLOSED']);
    expect(
      pickupCatalogue
        .filter((reason) => reason.domain === 'PICKUP_SHORT_COUNT')
        .every((reason) => reason.attribution === 'CUSTOMER'),
    ).toBe(true);
    // The requirements: a note for the catch-alls and the emergency, for every failure and for two short-count reasons; a contact attempt
    // where the vendor was not found; a photo where access was refused or a parcel was damaged.
    expect(codesOf('PICKUP_CANCELLATION', 'requiresNote')).toEqual(
      [
        'GENUINE_EMERGENCY',
        'OTHER_CUSTOMER_REASON',
        'OTHER_EXTERNAL_REASON',
        'OTHER_MELARC_REASON',
      ].toSorted(),
    );
    expect(codesOf('PICKUP_FAILURE', 'requiresNote')).toEqual(codesOf('PICKUP_FAILURE'));
    expect(codesOf('PICKUP_FAILURE', 'requiresContactAttempt')).toEqual(
      ['VENDOR_NOT_AT_LOCATION', 'VENDOR_UNREACHABLE_BY_PHONE'].toSorted(),
    );
    expect(codesOf('PICKUP_FAILURE', 'requiresPhoto')).toEqual([
      'ENTRY_REFUSED_BY_SECURITY',
      'LOCATION_CLOSED',
    ]);
    expect(codesOf('PICKUP_SHORT_COUNT', 'requiresNote')).toEqual(
      ['VENDOR_DISPUTES_COUNT', 'VENDOR_HELD_BACK_PARCELS'].toSorted(),
    );
    expect(codesOf('PICKUP_SHORT_COUNT', 'requiresPhoto')).toEqual(['PARCEL_DAMAGED_OR_UNSAFE']);
    expect(codesOf('PICKUP_CANCELLATION', 'requiresPhoto')).toEqual([]);
    expect(codesOf('PICKUP_CANCELLATION', 'requiresContactAttempt')).toEqual([]);
    expect(codesOf('PICKUP_SHORT_COUNT', 'requiresContactAttempt')).toEqual([]);
  });

  // Break caught: a flag the document does not give the three domains (no checkpoints, no permitted operations, no approval, no Ops
  // review, no escalation, no delivery attempt), which a reason would then enforce on every cancellation, failure and short count.
  it('carry the flags the document gives the pickup catalogues, and a label of the words of the code', () => {
    for (const reason of pickupCatalogue) {
      expect(reason, reason.code).toMatchObject({
        active: true,
        validCheckpoints: null,
        permittedOperations: null,
        consumesDeliveryAttempt: false,
        requiresApproval: false,
        requiresOpsReview: false,
        requiresEscalation: false,
      });
      expect(reason.label, reason.code).toBe(sentenceCase(reason.code));
    }
  });

  // Break caught: a carry-over code, attribution, note requirement or label that drifted from the table, which decides what Ops is offered
  // when it carries an overdue request over and what the report counts.
  it('are the eight PICKUP_CARRYOVER rows of the document: code, attribution, note and label', () => {
    expect(carryoverDoc).toHaveLength(8);
    expect(carryover.map((reason) => reason.code).toSorted()).toEqual(
      carryoverDoc.map((row) => row.code).toSorted(),
    );
    for (const row of carryoverDoc) {
      const reason = WORKFLOW_REASONS.find((each) => each.code === row.code);
      expect(
        [reason?.domain, reason?.attribution, reason?.requiresNote, reason?.label],
        row.code,
      ).toEqual(['PICKUP_CARRYOVER', row.attribution, row.requiresNote, row.label]);
    }
  });

  // Break caught: the document and the seed drifting together from what was decided on 2 November 2026, which the comparison above cannot
  // see; a carry-over reason that asks for no note where the reason is a judgement; and a name that collides with another domain's code (a
  // code is the table's primary key, so five of the eight names approved are held under a prefix).
  it('are the eight carry-over reasons decided on 2 November 2026, five of them under the prefix their names need', () => {
    expect(
      carryover.map((reason) => [reason.code, reason.attribution, reason.requiresNote]).toSorted(),
    ).toEqual(
      [
        ['CARRYOVER_NO_RIDER_AVAILABLE', 'MELARC', false],
        ['CARRYOVER_OTHER_CUSTOMER_REASON', 'CUSTOMER', true],
        ['CARRYOVER_OTHER_EXTERNAL_REASON', 'EXTERNAL', true],
        ['CARRYOVER_OTHER_MELARC_REASON', 'MELARC', true],
        ['CARRYOVER_ROAD_OR_WEATHER_DISRUPTION', 'EXTERNAL', true],
        ['HUB_OR_SYSTEM_FAULT', 'MELARC', true],
        ['RUN_FULL_OR_OUT_OF_TIME', 'MELARC', true],
        ['VENDOR_ASKED_FOR_LATER_PICKUP', 'CUSTOMER', true],
      ].toSorted(),
    );
    // A prefixed code is the approved name of a code the cancellation catalogue already holds, and an unprefixed one is free everywhere.
    const held = new Set(pickupCatalogue.map((reason) => reason.code));
    for (const reason of carryover) {
      const prefixed = reason.code.startsWith('CARRYOVER_');
      expect(held.has(reason.code), reason.code).toBe(false);
      expect(held.has(reason.code.replace(/^CARRYOVER_/, '')), reason.code).toBe(prefixed);
    }
  });

  // Break caught (D-D5): an over-count code, attribution, note requirement or label that drifted from the table, which decides what the rider is offered when it counts more parcels
  // than were booked and what the office reads of it.
  it('are the three PICKUP_OVER_COUNT rows of the document: code, attribution, note and label', () => {
    const rows = parseOverCountReasons(DOMAIN_MODEL);
    const seeded = WORKFLOW_REASONS.filter((reason) => reason.domain === 'PICKUP_OVER_COUNT');
    expect(rows).toHaveLength(3);
    expect(seeded.map((reason) => reason.code).toSorted()).toEqual(
      rows.map((row) => row.code).toSorted(),
    );
    for (const row of rows) {
      const reason = WORKFLOW_REASONS.find((each) => each.code === row.code);
      expect(
        [reason?.domain, reason?.attribution, reason?.requiresNote, reason?.label],
        row.code,
      ).toEqual(['PICKUP_OVER_COUNT', row.attribution, row.requiresNote, row.label]);
    }
  });

  // Break caught: the drafted words changed or lost in the document and the seed together (the comparison above cannot see it), the "Other" reason that asks for no note, a code another
  // domain already holds (a code is the table's primary key, so the second name of "the booked number was wrong" carries the OVER_ prefix), and a flag that would make an over-count
  // reason do more than say why (a photo, a contact attempt, an approval, a review, an escalation, a consumed attempt).
  it('are the three over-count reasons the Product Owner drafted on 16 November 2026, one of them asking for a note, none holding a code of another domain', () => {
    const seeded = WORKFLOW_REASONS.filter((reason) => reason.domain === 'PICKUP_OVER_COUNT');
    expect(
      seeded.map((reason) => [reason.code, reason.attribution, reason.requiresNote, reason.label]),
    ).toEqual([
      ['VENDOR_ADDED_PARCELS', 'CUSTOMER', false, 'Vendor added parcels after booking'],
      ['OVER_BOOKED_NUMBER_WRONG', 'CUSTOMER', false, 'Booked number was wrong'],
      ['OVER_OTHER', 'CUSTOMER', true, 'Other'],
    ]);
    const others = new Set(
      WORKFLOW_REASONS.filter((reason) => reason.domain !== 'PICKUP_OVER_COUNT').map(
        (reason) => reason.code,
      ),
    );
    for (const reason of seeded) {
      expect(others.has(reason.code), reason.code).toBe(false);
      expect(reason, reason.code).toMatchObject({
        active: true,
        validCheckpoints: null,
        permittedOperations: null,
        consumesDeliveryAttempt: false,
        requiresPhoto: false,
        requiresContactAttempt: false,
        requiresApproval: false,
        requiresOpsReview: false,
        requiresEscalation: false,
        failureCategory: null,
      });
    }
  });

  // Break caught (MSC-DEC-409 and the Product Owner's decisions of 7 December 2026): a recipient-contact code, checkpoint set, attribution or requirement that drifted from the table,
  // which decides which reasons a picker offers at the checkpoint before dispatch, at the next stop and at the door.
  it('are the eleven RECIPIENT_CONTACT rows of the document: code, checkpoints, attribution, note and Ops review', () => {
    const rows = parseRecipientContactReasons(DOMAIN_MODEL);
    const seeded = WORKFLOW_REASONS.filter((reason) => reason.domain === 'RECIPIENT_CONTACT');
    expect(rows).toHaveLength(11);
    expect(seeded.map((reason) => reason.code).toSorted()).toEqual(
      rows.map((row) => row.code).toSorted(),
    );
    for (const row of rows) {
      const reason = WORKFLOW_REASONS.find((each) => each.code === row.code);
      expect(
        [
          reason?.domain,
          reason?.validCheckpoints,
          reason?.attribution,
          reason?.requiresNote,
          reason?.requiresOpsReview,
        ],
        row.code,
      ).toEqual([
        'RECIPIENT_CONTACT',
        row.validCheckpoints,
        row.attribution,
        row.requiresNote,
        row.requiresOpsReview,
      ]);
    }
  });

  // Break caught: the document and the seed drifting together from what was decided on 25 September 2026 and on 7 December 2026 (the comparison above cannot see it); a door-only reason
  // offered before dispatch (it asserts physical presence, and the server refuses it there, so a picker that listed it would make the refusal discoverable only on submit); a flag that
  // would make a contact reason do more than say why the call failed (a consumed delivery attempt, an escalation by being selected, a photo, a contact attempt, an approval); a label
  // other than the words decided (the code's own words in sentence case for four, which the Product Owner kept on 7 December 2026, and his own words for the other four); and a code that
  // another domain already holds (a code is the table's primary key).
  it('are the eight contact reasons decided on 25 September and 7 December 2026 and the three of the delivery-day call, none doing more than say why the call failed', () => {
    const seeded = WORKFLOW_REASONS.filter((reason) => reason.domain === 'RECIPIENT_CONTACT');
    const everywhere = ['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP'];
    expect(
      seeded.map((reason) => [
        reason.code,
        reason.validCheckpoints,
        reason.attribution,
        reason.requiresNote,
        reason.requiresOpsReview,
      ]),
    ).toEqual([
      ['NO_ANSWER', everywhere, 'CUSTOMER', false, false],
      ['NUMBER_INCORRECT', everywhere, 'EXTERNAL', false, false],
      ['RECIPIENT_DECLINED', everywhere, 'CUSTOMER', true, true],
      ['RECIPIENT_NOT_AT_LOCATION', ['DOORSTEP'], 'CUSTOMER', false, false],
      ['CONTACT_NOT_POSSIBLE_MELARC', everywhere, 'MELARC', true, false],
      // The Product Owner's decisions of 7 December 2026: held at the hub until Ops resolves it, the Vendor told; offered at every call, the customer's side, no note.
      ['PHONE_SWITCHED_OFF', everywhere, 'CUSTOMER', false, false],
      ['NOT_REACHABLE', everywhere, 'CUSTOMER', false, false],
      ['WENT_TO_VOICEMAIL', everywhere, 'CUSTOMER', false, false],
      // SLICE-002, task B6: before dispatch alone; a third party's answer says who, a fee dispute and an order denied ask Ops.
      ['THIRD_PARTY_ANSWERED', ['PRE_DISPATCH'], 'CUSTOMER', true, false],
      ['FEE_DISPUTED', ['PRE_DISPATCH'], 'CUSTOMER', false, true],
      ['ORDER_DENIED', ['PRE_DISPATCH'], 'EXTERNAL', false, true],
    ]);
    // The document gives no label for four: they are the code's own words in sentence case, which the Product Owner kept on 7 December 2026. The other four are his words (6 and 7 December 2026).
    expect(seeded.map((reason) => [reason.code, reason.label])).toEqual([
      ['NO_ANSWER', 'No answer'],
      ['NUMBER_INCORRECT', 'Number incorrect'],
      ['RECIPIENT_DECLINED', 'Recipient declined'],
      ['RECIPIENT_NOT_AT_LOCATION', 'Recipient not at location'],
      ['CONTACT_NOT_POSSIBLE_MELARC', 'Melarc could not make the call'],
      ['PHONE_SWITCHED_OFF', 'Phone switched off'],
      ['NOT_REACHABLE', 'Not reachable'],
      ['WENT_TO_VOICEMAIL', 'Went to voicemail'],
      ['THIRD_PARTY_ANSWERED', 'Someone else answered'],
      ['FEE_DISPUTED', 'Fee disputed'],
      ['ORDER_DENIED', 'Order denied'],
    ]);
    const others = new Set(
      WORKFLOW_REASONS.filter((reason) => reason.domain !== 'RECIPIENT_CONTACT').map(
        (reason) => reason.code,
      ),
    );
    for (const reason of seeded) {
      expect(others.has(reason.code), reason.code).toBe(false);
      expect(reason, reason.code).toMatchObject({
        active: true,
        permittedOperations: null,
        consumesDeliveryAttempt: false,
        requiresPhoto: false,
        requiresContactAttempt: false,
        requiresApproval: false,
        requiresEscalation: false,
        failureCategory: null,
      });
    }
  });

  // Break caught: the label the Product Owner gave on 6 December 2026 living in the seed alone, so that the document which owns the catalogue says nothing of it and the officer's choice
  // between "No answer" (the phone rang and nobody answered) and this reason (a problem on Melarc's side prevented the call) is written down nowhere.
  it('states, in the document that owns the catalogue, the label of CONTACT_NOT_POSSIBLE_MELARC and the choice it gives the officer', () => {
    const start = DOMAIN_MODEL.indexOf('**The `RECIPIENT_CONTACT` contents are seeded**');
    const next = DOMAIN_MODEL.slice(start + 1).search(/\*\*The `[A-Z_]+` contents are seeded\*\*/);
    const region = DOMAIN_MODEL.slice(start, next < 0 ? undefined : start + 1 + next);
    const decided = 'Melarc could not make the call';
    expect(
      WORKFLOW_REASONS.find((reason) => reason.code === 'CONTACT_NOT_POSSIBLE_MELARC')?.label,
    ).toBe(decided);
    expect(region).toContain(`**The label of \`CONTACT_NOT_POSSIBLE_MELARC\` is "${decided}"**`);
    expect(region).toContain('select `NO_ANSWER`');
  });

  // Break caught: the words the Product Owner gave the three reasons of 7 December 2026 living in the seed alone, so that the document which owns the catalogue says nothing of them, or a
  // seed that gives one of them other words than his (a rider would then read words nobody decided).
  it('states, in the document that owns the catalogue, the Product Owner’s words for the three reasons of 7 December 2026, and the seed gives them', () => {
    const start = DOMAIN_MODEL.indexOf('**The `RECIPIENT_CONTACT` contents are seeded**');
    const next = DOMAIN_MODEL.slice(start + 1).search(/\*\*The `[A-Z_]+` contents are seeded\*\*/);
    const region = DOMAIN_MODEL.slice(start, next < 0 ? undefined : start + 1 + next);
    const decided = [
      ['PHONE_SWITCHED_OFF', 'Phone switched off'],
      ['NOT_REACHABLE', 'Not reachable'],
      ['WENT_TO_VOICEMAIL', 'Went to voicemail'],
    ] as const;
    expect(
      decided.map(([code]) => [
        code,
        WORKFLOW_REASONS.find((reason) => reason.code === code)?.label,
      ]),
    ).toEqual(decided);
    expect(region).toContain(
      `**The labels of \`PHONE_SWITCHED_OFF\`, \`NOT_REACHABLE\` and \`WENT_TO_VOICEMAIL\` are the Product Owner's words: "Phone switched off", "Not reachable" and "Went to voicemail"**`,
    );
  });

  // Break caught: a flag that would make a carry-over reason do more than explain (an approval, a review, an escalation, a consumed attempt),
  // or one that would hide a reason from the list.
  it('carry the flags that make a carry-over reason explain a carry-over and nothing else', () => {
    for (const reason of carryover) {
      expect(reason, reason.code).toMatchObject({
        active: true,
        validCheckpoints: null,
        permittedOperations: null,
        consumesDeliveryAttempt: false,
        requiresPhoto: false,
        requiresContactAttempt: false,
        requiresApproval: false,
        requiresOpsReview: false,
        requiresEscalation: false,
      });
    }
  });

  // Break caught: the closed set of domains and the document's list drifting apart, which the table's check would then refuse or admit.
  it('make the closed set of workflow domains the document’s list, the three pickup catalogues included', () => {
    const row = DOMAIN_MODEL.split('\n').find((line) =>
      line.startsWith('| `domain`| enum| no| Which workflow offers it.'),
    );
    const named = [...(row ?? '').matchAll(/`([A-Z_]{4,})`/g)].map((match) => match[1] ?? '');
    expect(named.toSorted()).toEqual([...WORKFLOW_REASON_DOMAINS].toSorted());
    for (const domain of CATALOGUE_DOMAINS)
      expect(WORKFLOW_REASON_DOMAINS as readonly string[]).toContain(domain);
  });
});

describe('the hub', () => {
  it('seeds one hub, with a name', () => {
    expect(HUBS).toHaveLength(1);
    expect(HUBS[0]?.name.trim().length).toBeGreaterThan(0);
    expect(HUBS[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
