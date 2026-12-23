import { defineConfig } from 'drizzle-kit';

/**
 * Drizzle Kit configuration. It exists to generate and check migrations; nothing here connects to a
 * database. There is one canonical migration history, in `migrations/` (DEVELOPMENT_EXECUTION_PLAN.md §5).
 *
 * Applying migrations is `pnpm db:migrate`, which runs as the migration identity. `drizzle-kit push`,
 * which synchronises a schema by itself, is never used: the plan forbids automatic schema synchronisation.
 */
export default defineConfig({
  dialect: 'postgresql',
  // The platform's tables, and the tables of a permission domain beside them: `src/staff/` holds the staff identity (S0.24) and the MFA
  // factor and challenge bound to it (S0.29, S0.32) and the trusted browser (migration 0033) and the rider identity (S0.53, migration
  // 0040) and its sign-in challenge (S0.59, migration 0041); `src/vendor/` the vendor organisation, account, credential and registered device (S0.47, migration 0034; the rider's part
  // of the device is S0.53's).
  schema: [
    './src/platform/database/schema/index.ts',
    './src/staff/staff-identity.schema.ts',
    './src/staff/mfa-factor.schema.ts',
    './src/staff/mfa-challenge.schema.ts',
    './src/staff/trusted-browser.schema.ts',
    './src/staff/rider-identity.schema.ts',
    './src/staff/rider-sign-in-challenge.schema.ts',
    // SLICE-009 (S9.27, Milestone D): the bundle change, one human decision on one staff member's assigned bundle.
    './src/staff/bundle-change.schema.ts',
    './src/vendor/vendor-organization.schema.ts',
    './src/vendor/vendor-account.schema.ts',
    './src/vendor/registered-device.schema.ts',
    // SLICE-008 (S8.8): the account allowance, one row for each organisation, `DISABLED_PREPAYMENT_ONLY` from its creation.
    './src/vendor/vendor-account-allowance.schema.ts',
    // SLICE-008 (S8.20, Milestone D): a suspension, the work items it holds and the vendor-level security holds.
    './src/vendor/vendor-suspension.schema.ts',
    // SLICE-001 (S1.10, S1.13): a vendor's saved pickup locations and financial standing, the ad-hoc sender and the pickup request.
    './src/vendor/vendor-pickup-location.schema.ts',
    './src/vendor/vendor-financial-standing.schema.ts',
    './src/pickup/ad-hoc-sender.schema.ts',
    // SLICE-008 (D-08-09): a block on an ad-hoc sender, hub-local or platform-wide, with its lift on the same record.
    './src/pickup/ad-hoc-sender-block.schema.ts',
    './src/pickup/pickup-request.schema.ts',
    // SLICE-001 (S1.20): the manifest (a run) and its stops, each the claim on one request.
    './src/pickup/pickup-manifest.schema.ts',
    './src/pickup/pickup-stop.schema.ts',
    // SLICE-001 (S1.24): the custody of a run's parcels moving from the rider who holds them to another rider or to the hub.
    './src/fleet/run-custody-handover.schema.ts',
    // SLICE-001 (S1.26): what the rider counted at the door, made at the count (D-04 option 1).
    './src/pickup/collection-record.schema.ts',
    // SLICE-001 (S1.27): the two-party handshake of a counted stop, which closes the stop when it ends well.
    './src/pickup/collection-handshake.schema.ts',
    './src/pickup/collection-dispute.schema.ts',
    // SLICE-001 (S1.28): the evidence photo of a failed stop, attached to the failure the rider reports (the evidence table is the platform's, S1.11).
    './src/pickup/pickup-stop-evidence.schema.ts',
    // SLICE-001 (Run A2, D-A10): the photo of every parcel at the door, attached to the count, and Ops's exception for the day the camera fails.
    './src/pickup/collection-parcel-photo.schema.ts',
    './src/pickup/collection-parcel-photo-staged.schema.ts',
    // SLICE-001 (Stage 5, 9a, D-CL22): the record of a staged photo the rider took back before the count was made.
    './src/pickup/collection-parcel-photo-release.schema.ts',
    './src/pickup/parcel-photo-exception.schema.ts',
    // SLICE-001 (S1.31): what the hub handover opens for each collected request of a run, to be counted blind at the hub.
    './src/hub/pickup-intake.schema.ts',
    // SLICE-001 (Run D, S1.35b): one parcel as the hub checks it: a row for each door photo of a photo intake, and one for each extra found at the hub.
    './src/hub/intake-parcel.schema.ts',
    // SLICE-001 (S1.34): what was found at an intake after its count: the receiver's conditions and Senior Ops's adjudications.
    './src/hub/pickup-intake-finding.schema.ts',
    // SLICE-001 (Stage 5, item 2, D-CL9): the reopen of a closed intake, appended with the close it undid.
    './src/hub/pickup-intake-reopen.schema.ts',
    // SLICE-001 (S1.36): the order made for a parcel at itemization, and what Melarc promised for it (its first commitment is written with it).
    './src/hub/order.schema.ts',
    './src/hub/delivery-commitment.schema.ts',
    // SLICE-001 (S1.39): the maker-checker record of a payer correction after the price froze.
    './src/hub/payer-correction.schema.ts',
    // SLICE-001 (Stage 7, the review of 19 November 2026): the record of an edit of an order that is not yet confirmed, and of the reversal of one that is.
    './src/hub/order-change.schema.ts',
    // SLICE-001 (Run G1, D-S7-12): a parcel the officer is waiting on the vendor's details for, marked on the server so that every officer and tablet sees it.
    './src/hub/intake-parcel-wait.schema.ts',
    // SLICE-001 (S1.39g, Run I): the maker-checker record of a change of where a confirmed order goes and of what it costs: a linked debit or credit beside the frozen price.
    './src/hub/order-terms-change.schema.ts',
    // SLICE-002 (task A2): the delivery run and its stops, and the recipient confirmation of a doorstep order with its contact attempts.
    './src/dispatch/delivery-run.schema.ts',
    './src/dispatch/delivery-stop.schema.ts',
    // SLICE-002 (task D1): the approval of a run's load, its judged parcels and the refused attempts.
    './src/dispatch/delivery-run-approval.schema.ts',
    // SLICE-002, task D2: the receipt of an approved load, its parcels and the amount expected for each parcel's issue.
    './src/dispatch/delivery-run-receipt.schema.ts',
    './src/dispatch/delivery-run-recovery.schema.ts',
    './src/dispatch/parcel-hold.schema.ts',
    // SLICE-002 (the repair pass over B4 to D1): what resolves a dispute, and what a cancelled run holds a carried parcel for.
    './src/dispatch/recipient-dispute-resolution.schema.ts',
    './src/dispatch/delivery-carry-restriction.schema.ts',
    './src/dispatch/recipient-call-claim.schema.ts',
    './src/dispatch/rider-readiness.schema.ts',
    './src/dispatch/recipient-confirmation.schema.ts',
    // SLICE-002 (task B4): the version of the facts a recipient's call is made about.
    './src/dispatch/recipient-contact-version.schema.ts',
    './src/dispatch/recipient-contact-attempt.schema.ts',
    // SLICE-002 (task B7): the contacts kept with one parcel, and their reconfirmation for each delivery day.
    './src/dispatch/order-contact.schema.ts',
    './src/dispatch/recipient-agreement.schema.ts',
    './src/dispatch/recipient-call-speaker.schema.ts',
    // SLICE-002 (the owner's decisions 1 and 7 of 22 December 2026): what an officer recorded of a payer's agreement to a dearer change, apart from any call.
    './src/dispatch/order-terms-agreement.schema.ts',
    './src/dispatch/vendor-contact-notice.schema.ts',
    // SLICE-002 (task B8): the decision to text a recipient before delivery, apart from the sender's notices.
    './src/dispatch/recipient-notice.schema.ts',
    './src/dispatch/recipient-hold.schema.ts',
    // SLICE-002 (task B1): a recipient's request to be delivered somewhere else, made by a call's address correction and decided by Ops (B5).
    './src/dispatch/location-change-request.schema.ts',
  ],
  out: './migrations',
  strict: true,
});
